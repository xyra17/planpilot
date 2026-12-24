const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DETECTION_SCRIPT = [
  "import importlib.metadata, importlib.util, json, sys",
  "present = importlib.util.find_spec('mlx_lm') is not None",
  "version = importlib.metadata.version('mlx-lm') if present else None",
  "print(json.dumps({'present': present, 'version': version}))",
  "sys.exit(0 if present else 3)",
].join("; ");

function execFileResult(execFileImpl, command, args, options) {
  return new Promise((resolve, reject) => {
    execFileImpl(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

class MlxRuntimeAdapter {
  constructor(options = {}) {
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    this.execFileImpl = options.execFileImpl || childProcess.execFile;
    this.spawnImpl = options.spawnImpl || childProcess.spawn;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.existsSync = options.existsSync || fs.existsSync;
    this.statSync = options.statSync || fs.statSync;
    const userHome = os.homedir();
    this.pythonCandidates = options.pythonCandidates || [...new Set([
      process.env.PLANPILOT_MLX_PYTHON,
      path.join(userHome, ".local/share/uv/tools/mlx-lm/bin/python"),
      path.join(userHome, "miniconda3/bin/python"),
      path.join(userHome, "miniforge3/bin/python"),
      "/opt/homebrew/bin/python3",
      "/usr/local/bin/python3",
      "python3",
      "python",
    ].filter(Boolean))];
    this.child = null;
    this.startPromise = null;
    this.detected = null;
    this.state = "stopped";
    this.modelPath = null;
    this.host = "127.0.0.1";
    this.port = null;
    this.lastError = null;
    this.startedAt = null;
    this.logs = "";
  }

  async detect(options = {}) {
    if (this.detected && !options.refresh) return this.detected;
    if (this.platform !== "darwin" || this.arch !== "arm64") {
      this.detected = {
        available: false,
        runtime: "mlx-lm",
        platform: this.platform,
        arch: this.arch,
        reason: "MLX LM 仅支持 Apple Silicon Mac。",
      };
      if (!this.child) this.state = "unsupported";
      return this.detected;
    }
    for (const pythonPath of this.pythonCandidates) {
      try {
        const { stdout } = await execFileResult(this.execFileImpl, pythonPath, ["-c", DETECTION_SCRIPT], {
          encoding: "utf8",
          timeout: 5000,
          windowsHide: true,
        });
        const details = JSON.parse(stdout.trim());
        if (details.present) {
          this.detected = {
            available: true,
            runtime: "mlx-lm",
            pythonPath,
            version: details.version || "unknown",
            platform: this.platform,
            arch: this.arch,
            reason: null,
          };
          if (!this.child && ["unsupported", "missing"].includes(this.state)) this.state = "stopped";
          return this.detected;
        }
      } catch {
        // Try the next interpreter; failures are summarized without exposing local paths or stderr.
      }
    }
    this.detected = {
      available: false,
      runtime: "mlx-lm",
      platform: this.platform,
      arch: this.arch,
      reason: "未检测到可用的 mlx-lm Python 环境。",
    };
    if (!this.child) this.state = "missing";
    return this.detected;
  }

  status() {
    return {
      runtime: "mlx-lm",
      state: this.state,
      managed: Boolean(this.child),
      canStop: Boolean(this.child && this.child.exitCode == null),
      pid: this.child?.pid || null,
      processRunning: Boolean(this.child && this.child.exitCode == null),
      serverReady: this.state === "ready",
      piloConnected: false,
      integrationNotice: "本地 MLX 服务尚未接入 Pilo 路由；ready 只表示本机模型 HTTP 服务可响应。",
      modelPath: this.modelPath,
      endpoint: this.port ? `http://${this.host}:${this.port}/v1` : null,
      startedAt: this.startedAt,
      lastError: this.lastError,
      servedModelNames: this.servedModelNames || [],
      detected: this.detected,
    };
  }

  appendLogs(chunk) {
    this.logs = `${this.logs}${String(chunk || "")}`.slice(-65536);
  }

  async start(options) {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startOnce(options).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async startOnce({ modelPath, port = 8080 }) {
    if (this.child && this.child.exitCode == null) throw new Error("MLX 本地服务已经在运行。");
    if (!path.isAbsolute(modelPath || "") || !this.existsSync(modelPath) || !this.statSync(modelPath).isDirectory()) {
      throw new Error("MLX 模型目录不存在或不是绝对路径。");
    }
    const numericPort = Number(port);
    if (!Number.isInteger(numericPort) || numericPort < 1024 || numericPort > 65535) throw new Error("MLX 服务端口必须在 1024–65535 之间。");
    const detected = await this.detect({ refresh: this.detected?.available === false });
    if (!detected.available) throw new Error(detected.reason);
    if (this.child && this.child.exitCode == null) throw new Error("MLX 本地服务已经在运行。");
    const modelDirectory = path.resolve(modelPath);
    const cwd = path.dirname(modelDirectory);
    const modelArgument = `./${path.basename(modelDirectory)}`;
    this.state = "starting";
    this.lastError = null;
    this.logs = "";
    this.modelPath = modelDirectory;
    this.port = numericPort;
    this.startedAt = new Date().toISOString();
    this.servedModelNames = [];
    let child;
    try {
      child = this.spawnImpl(detected.pythonPath, [
        "-m",
        "mlx_lm",
        "server",
        "--model",
        modelArgument,
        "--host",
        this.host,
        "--port",
        String(numericPort),
      ], {
        cwd,
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      this.state = "failed";
      this.lastError = error.message;
      throw error;
    }
    this.child = child;
    child.stdout?.on("data", (chunk) => this.appendLogs(chunk));
    child.stderr?.on("data", (chunk) => this.appendLogs(chunk));
    child.once("error", (error) => {
      if (this.child !== child) return;
      this.child = null;
      this.lastError = error.message;
      this.state = "failed";
    });
    child.once("close", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.state === "stopping") {
        this.state = "stopped";
        return;
      }
      this.state = "failed";
      this.lastError = `MLX 服务已退出（code=${code ?? "null"}, signal=${signal ?? "none"}）。`;
    });
    return this.status();
  }

  async health(options = {}) {
    const child = this.child;
    if (!child || child.exitCode != null || !this.port) return { ...this.status(), healthy: false, modelAdvertised: false };
    const timeoutMs = options.timeoutMs || 2500;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(`http://${this.host}:${this.port}/v1/models`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload || !Array.isArray(payload.data)) throw new Error("响应不是兼容的模型列表");
      if (this.child !== child || child.exitCode != null) throw new Error("MLX 服务进程已退出");
      const servedModelNames = payload.data.map((item) => item?.id).filter((value) => typeof value === "string" && value);
      const workingDirectory = path.dirname(this.modelPath);
      const modelAdvertised = servedModelNames.some((value) => {
        if (value === this.modelPath) return true;
        try {
          return path.resolve(workingDirectory, value) === this.modelPath;
        } catch {
          return false;
        }
      });
      this.servedModelNames = servedModelNames;
      if (!modelAdvertised) throw new Error("服务未公布当前选中的本地模型");
      this.state = "ready";
      this.lastError = null;
      return { ...this.status(), healthy: true, modelAdvertised: true };
    } catch (error) {
      if (this.child === child && child.exitCode == null) {
        this.state = "starting";
        this.lastError = `健康检查尚未通过：${error.message}`;
      }
      return { ...this.status(), healthy: false, modelAdvertised: false };
    } finally {
      clearTimeout(timeout);
    }
  }

  async stop(options = {}) {
    const child = this.child;
    if (!child || child.exitCode != null) {
      this.child = null;
      this.state = this.detected?.available === false
        ? (this.platform === "darwin" && this.arch === "arm64" ? "missing" : "unsupported")
        : "stopped";
      return this.status();
    }
    this.state = "stopping";
    const graceMs = options.graceMs ?? 5000;
    const exited = await new Promise((resolve) => {
      let settled = false;
      let forceTimer = null;
      let finalTimer = null;
      const finish = (didExit) => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        clearTimeout(finalTimer);
        resolve(didExit);
      };
      child.once("close", () => finish(true));
      child.kill("SIGTERM");
      forceTimer = setTimeout(() => {
        if (child.exitCode == null) child.kill("SIGKILL");
        finalTimer = setTimeout(() => finish(child.exitCode != null), Math.max(1000, Math.min(graceMs, 3000)));
      }, graceMs);
    });
    if (!exited && child.exitCode == null) {
      this.state = "failed";
      this.lastError = "MLX 服务在强制停止后仍未确认退出。";
      return this.status();
    }
    if (this.child === child) this.child = null;
    this.state = "stopped";
    this.modelPath = null;
    this.port = null;
    this.startedAt = null;
    this.servedModelNames = [];
    return this.status();
  }
}

module.exports = { DETECTION_SCRIPT, MlxRuntimeAdapter };
