const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const MAX_COMMAND_OUTPUT = 256 * 1024;
const DEFAULT_API_PORT = 8000;
const API_PORT_SEARCH_LIMIT = 20;

function appendOutput(current, chunk) {
  const next = current + String(chunk || "");
  return next.length > MAX_COMMAND_OUTPUT ? next.slice(-MAX_COMMAND_OUTPUT) : next;
}

function composeErrorMessage(stderr, stdout, code) {
  const detail = String(stderr || stdout || "").trim();
  if (/docker-credential-[\w-]+[\s\S]*executable file not found/i.test(detail)) {
    return "找不到 Docker 凭据助手，无法下载服务镜像。请确认 Docker Desktop 安装完整，并重新打开 PlanPilot 后重试。";
  }
  const deniedImage = detail.match(/pull access denied for ([\w./-]+)/i)?.[1];
  if (deniedImage) {
    return `服务镜像 ${deniedImage} 下载失败：镜像源拒绝访问或该镜像已不可用。需要恢复镜像访问或更新镜像来源后重试。`;
  }
  if (/port is already allocated|address already in use|bind:.*failed/i.test(detail)) {
    const port = detail.match(/(?:0\.0\.0\.0|127\.0\.0\.1|\[::\]):(\d+)/)?.[1];
    return port
      ? `端口 ${port} 已被其他程序占用，PlanPilot 无法启动。请关闭占用该端口的程序后重试。`
      : "PlanPilot 所需端口已被其他程序占用，请关闭占用程序后重试。";
  }
  if (/can't locate revision identified by/i.test(detail)) {
    return "数据库迁移版本与本地程序不一致。请重新启动 PlanPilot 以同步当前版本。";
  }
  if (/service ["']?migrate["']? didn't complete successfully|planpilot-migrate-\d+.*(?:error|exited)/i.test(detail)) {
    return "数据库升级未完成。请再次点击启动；如果仍然失败，请打开本地日志查看具体迁移错误。";
  }
  return detail || `Docker Compose 退出码 ${code}`;
}

class WorkspaceRuntimeManager {
  constructor({ projectRoot, onStatus, spawnImpl, portAvailableImpl } = {}) {
    this.projectRoot = projectRoot || process.env.PLANPILOT_PROJECT_ROOT || path.resolve(__dirname, "../..");
    this.onStatus = onStatus || (() => {});
    this.phase = "idle";
    this.detail = "";
    this.warnings = [];
    this.composeEnvironment = {};
    this.startPromise = null;
    this.spawnImpl = spawnImpl || spawn;
    this.portAvailableImpl = portAvailableImpl || ((port) => this.isPortAvailable(port));
    this.apiPort = DEFAULT_API_PORT;
  }

  status() { return { phase: this.phase, detail: this.detail, warnings: [...this.warnings], projectRoot: this.projectRoot }; }
  setStatus(phase, detail = "") { this.phase = phase; this.detail = detail; this.onStatus(this.status()); }
  validateRoot() {
    const root = path.resolve(this.projectRoot);
    if (!fs.existsSync(path.join(root, "docker-compose.yml")) || !fs.existsSync(path.join(root, "backend")) || !fs.existsSync(path.join(root, "frontend"))) {
      throw new Error(`不是有效的 PlanPilot 项目目录：${root}`);
    }
    return root;
  }
  ensureConfiguration() {
    const root = this.validateRoot();
    const rootEnvPath = path.join(root, ".env");
    const backendEnvPath = path.join(root, "backend", ".env");
    const updateEnv = (filePath, updates) => {
      let contents = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
      for (const [key, value] of Object.entries(updates)) {
        const line = `${key}=${value}`;
        const matcher = new RegExp(`^${key}=[^\\n]*$`, "m");
        contents = matcher.test(contents) ? contents.replace(matcher, line) : `${contents}${contents && !contents.endsWith("\n") ? "\n" : ""}${line}\n`;
      }
      fs.writeFileSync(filePath, contents, { encoding: "utf8", mode: 0o600 });
    };
    const randomSecret = (bytes) => crypto.randomBytes(bytes).toString("hex");
    const existing = (filePath, key) => {
      if (!fs.existsSync(filePath)) return "";
      const match = fs.readFileSync(filePath, "utf8").match(new RegExp(`^${key}=(.*)$`, "m"));
      return match?.[1]?.trim() || "";
    };
    updateEnv(rootEnvPath, {
      PLANPILOT_SECRET_KEY: existing(rootEnvPath, "PLANPILOT_SECRET_KEY") || randomSecret(32),
      PLANPILOT_DB_PASSWORD: existing(rootEnvPath, "PLANPILOT_DB_PASSWORD") || randomSecret(20),
      PLANPILOT_MINIO_PASSWORD: existing(rootEnvPath, "PLANPILOT_MINIO_PASSWORD") || randomSecret(20),
    });
    if (!fs.existsSync(backendEnvPath)) {
      const examplePath = path.join(root, "backend", ".env.example");
      if (fs.existsSync(examplePath)) fs.copyFileSync(examplePath, backendEnvPath);
    }
    updateEnv(backendEnvPath, {
      SECRET_KEY: existing(backendEnvPath, "SECRET_KEY") || existing(rootEnvPath, "PLANPILOT_SECRET_KEY"),
    });
    return { root, envFile: rootEnvPath };
  }
  readRootEnv(key) {
    const envPath = path.join(this.validateRoot(), ".env");
    if (!fs.existsSync(envPath)) return "";
    return fs.readFileSync(envPath, "utf8").match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim() || "";
  }
  writeRootEnv(key, value) {
    const envPath = path.join(this.validateRoot(), ".env");
    let contents = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
    const line = `${key}=${value}`;
    const matcher = new RegExp(`^${key}=[^\\n]*$`, "m");
    contents = matcher.test(contents)
      ? contents.replace(matcher, line)
      : `${contents}${contents && !contents.endsWith("\n") ? "\n" : ""}${line}\n`;
    fs.writeFileSync(envPath, contents, { encoding: "utf8", mode: 0o600 });
  }
  dockerPath() {
    for (const candidate of [process.env.PLANPILOT_DOCKER_BIN, path.join(os.homedir(), ".docker/bin/docker"), "/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker", "/usr/bin/docker"]) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
    return "docker";
  }
  dockerEnvironment(dockerBin) {
    const env = { ...process.env, ...this.composeEnvironment };
    const directories = [];
    if (path.isAbsolute(dockerBin)) {
      directories.push(path.dirname(dockerBin));
      // Finder-launched apps have a minimal PATH. Resolve Docker's symlink
      // so its credential helpers remain available even without CLI links.
      try { directories.push(path.dirname(fs.realpathSync(dockerBin))); } catch {}
    }
    directories.push(
      "/Applications/Docker.app/Contents/Resources/bin",
      path.join(os.homedir(), ".docker/bin"),
      "/usr/local/bin",
      "/opt/homebrew/bin",
      ...(env.PATH || "").split(path.delimiter).filter(Boolean),
      "/usr/bin", "/bin", "/usr/sbin", "/sbin",
    );
    env.PATH = [...new Set(directories)].join(path.delimiter);
    return env;
  }
  run(args, { capture = false } = {}) {
    return new Promise((resolve, reject) => {
      const root = this.validateRoot();
      const dockerBin = this.dockerPath();
      // Always drain Compose output. It contains the only useful explanation
      // for failures such as occupied ports, invalid images, and build errors.
      const child = this.spawnImpl(dockerBin, ["compose", "--project-directory", root, "--env-file", path.join(root, ".env"), ...args], {
        stdio: ["ignore", "pipe", "pipe"],
        env: this.dockerEnvironment(dockerBin),
      });
      let stdout = "", stderr = "";
      child.stdout?.on("data", (d) => { stdout = appendOutput(stdout, d); });
      child.stderr?.on("data", (d) => { stderr = appendOutput(stderr, d); });
      child.on("error", reject);
      child.on("close", (code) => code === 0
        ? resolve(capture ? stdout : "")
        : reject(new Error(composeErrorMessage(stderr, stdout, code))));
    });
  }
  isPortAvailable(port) {
    return new Promise((resolve) => {
      // Docker Desktop may proxy a published port inside its VM without a
      // host process that prevents Node from binding the same loopback port.
      // A connection probe therefore detects Docker-published ports more
      // reliably than bind-only checks on macOS.
      const socket = net.createConnection({ host: "127.0.0.1", port });
      let settled = false;
      const finish = (available) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(available);
      };
      socket.unref();
      socket.setTimeout(500);
      socket.once("connect", () => finish(false));
      socket.once("error", () => finish(true));
      socket.once("timeout", () => finish(false));
    });
  }
  configuredApiPort() {
    const value = Number(this.readRootEnv("PLANPILOT_API_PORT"));
    return Number.isInteger(value) && value > 0 && value <= 65535 ? value : DEFAULT_API_PORT;
  }
  embeddingProfileArgs() {
    this.warnings = [];
    this.composeEnvironment = {};
    const modelDirectory = this.readRootEnv("PLANPILOT_EMBEDDING_MODEL_DIR");
    const modelFile = this.readRootEnv("PLANPILOT_EMBEDDING_MODEL_FILE");
    const embeddingUrl = this.readRootEnv("PLANPILOT_EMBEDDING_URL");
    let usesLocalEmbedding = false;
    try { usesLocalEmbedding = new URL(embeddingUrl).hostname === "embedding"; } catch {}
    const skipEmbedding = (reason) => {
      // Override only this launch. Keep the saved model path for later recovery
      // and preserve any separately configured remote embedding endpoint.
      if (usesLocalEmbedding) this.composeEnvironment.PLANPILOT_EMBEDDING_URL = "";
      this.composeEnvironment.COMPOSE_PROFILES = "";
      const fallback = !embeddingUrl || usesLocalEmbedding
        ? "知识库暂用关键词检索，语义检索不可用。"
        : "将继续使用已配置的 Embedding 服务。";
      this.warnings = [`${reason}，已跳过本地 Embedding。PlanPilot 可正常启动；${fallback}可在模型配置中补充或重新选择模型。`];
      return [];
    };
    if (!modelDirectory && !modelFile) {
      return !embeddingUrl || usesLocalEmbedding ? skipEmbedding("未配置本地语义检索模型") : [];
    }
    if (!modelDirectory || !modelFile) {
      return skipEmbedding("本地语义检索模型配置不完整");
    }
    if (!path.isAbsolute(modelDirectory)) {
      return skipEmbedding("本地语义检索模型目录无效");
    }
    const resolvedDirectory = path.resolve(modelDirectory);
    const resolvedModel = path.resolve(resolvedDirectory, modelFile);
    if (resolvedModel === resolvedDirectory || !resolvedModel.startsWith(`${resolvedDirectory}${path.sep}`)) {
      return skipEmbedding("本地语义检索模型文件不在指定目录中");
    }
    let stat;
    try { stat = fs.statSync(resolvedModel); } catch {}
    if (!stat?.isFile() || path.extname(resolvedModel).toLowerCase() !== ".gguf") {
      return skipEmbedding("找不到本地语义检索模型");
    }
    return ["--profile", "embedding"];
  }
  async ensureApiPort() {
    const configuredPort = this.configuredApiPort();
    // A failed Compose start can leave an API process running without a host
    // port or network attachment. Only a real published port is reusable.
    const publishedApi = await this.run(["port", "api", "8000"], { capture: true }).catch(() => "");
    const publishedPort = Number(publishedApi.trim().match(/:(\d+)$/)?.[1]);
    if (Number.isInteger(publishedPort) && publishedPort > 0) {
      this.apiPort = publishedPort;
      if (publishedPort !== configuredPort) this.writeRootEnv("PLANPILOT_API_PORT", publishedPort);
      return publishedPort;
    }
    for (let offset = 0; offset < API_PORT_SEARCH_LIMIT; offset += 1) {
      const candidate = offset === 0 ? configuredPort : DEFAULT_API_PORT + offset;
      if (await this.portAvailableImpl(candidate)) {
        this.apiPort = candidate;
        if (candidate !== configuredPort || !this.readRootEnv("PLANPILOT_API_PORT")) {
          this.writeRootEnv("PLANPILOT_API_PORT", candidate);
        }
        if (candidate !== configuredPort) {
          this.setStatus("starting", `端口 ${configuredPort} 已被占用，已切换到 ${candidate}…`);
        }
        return candidate;
      }
    }
    throw new Error(`端口 ${DEFAULT_API_PORT}-${DEFAULT_API_PORT + API_PORT_SEARCH_LIMIT - 1} 均被占用，PlanPilot 无法启动。`);
  }
  async ensureDocker() {
    this.setStatus("checking", "正在检查 Docker Desktop…");
    try { await this.run(["version"]); return; } catch {}
    if (process.platform === "darwin") spawn("/usr/bin/open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
    this.setStatus("docker", "正在启动 Docker Desktop…");
    for (let i = 0; i < 30; i += 1) { await new Promise((r) => setTimeout(r, 1000)); try { await this.run(["version"]); return; } catch {} }
    throw new Error("Docker Desktop 未能启动，请确认已安装并允许其运行。");
  }
  async waitReady() {
    for (let i = 0; i < 45; i += 1) {
      try { const response = await fetch(`http://127.0.0.1:${this.apiPort}/ready`); if (response.ok) return; } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("PlanPilot API 尚未就绪，请查看日志后重试。");
  }
  async start() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => { try { this.ensureConfiguration(); const profileArgs = this.embeddingProfileArgs(); await this.ensureDocker(); this.setStatus("starting", profileArgs.length ? "正在启动 PlanPilot 与语义检索服务…" : "正在启动 PlanPilot 服务…"); await this.ensureApiPort(); await this.run([...profileArgs, "up", "-d", "--remove-orphans"]); await this.waitReady(); this.setStatus("ready", "PlanPilot 已就绪"); return this.status(); } catch (error) { this.setStatus("error", error.message); throw error; } finally { this.startPromise = null; } })();
    return this.startPromise;
  }
  async stop() { const profileArgs = this.readRootEnv("PLANPILOT_EMBEDDING_MODEL_DIR") ? ["--profile", "embedding"] : []; this.setStatus("stopping", "正在停止 PlanPilot 服务…"); await this.run([...profileArgs, "stop"]); this.setStatus("stopped", "服务已停止，数据仍保留"); return this.status(); }
  async logs() { const profileArgs = this.readRootEnv("PLANPILOT_EMBEDDING_MODEL_DIR") ? ["--profile", "embedding"] : []; return this.run([...profileArgs, "logs", "--tail", "120", "api", "frontend", "worker", "embedding"], { capture: true }); }
  async inspect() { try { this.ensureConfiguration(); if (!this.startPromise) this.embeddingProfileArgs(); const output = await this.run(["ps", "--format", "json"], { capture: true }); return { ...this.status(), output }; } catch (error) { return { ...this.status(), error: error.message }; } }
}

module.exports = { WorkspaceRuntimeManager };
