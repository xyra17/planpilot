const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { MlxRuntimeAdapter } = require("../src/mlx-runtime.cjs");

function fakeChild(options = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    if (options.exitOnKill !== false) {
      child.exitCode = 0;
      queueMicrotask(() => child.emit("close", 0, signal));
    }
    return true;
  };
  return child;
}

function availableExec(delay = 0) {
  return (_command, _args, _options, callback) => {
    setTimeout(() => callback(null, JSON.stringify({ present: true, version: "0.31.3" }), ""), delay);
  };
}

function modelDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "planpilot-mlx-model-"));
}

test("runtime is explicitly unsupported off Apple Silicon and never probes Python", async () => {
  let executed = false;
  const runtime = new MlxRuntimeAdapter({
    platform: "win32",
    arch: "x64",
    execFileImpl: () => { executed = true; },
  });
  const result = await runtime.detect();
  assert.equal(result.available, false);
  assert.equal(runtime.status().state, "unsupported");
  assert.equal(executed, false);
});

test("runtime distinguishes a missing mlx-lm environment", async () => {
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python-a", "python-b"],
    execFileImpl: (_command, _args, _options, callback) => callback(Object.assign(new Error("missing"), { code: "ENOENT" }), "", ""),
  });
  const result = await runtime.detect();
  assert.equal(result.available, false);
  assert.equal(runtime.status().state, "missing");
  assert.match(result.reason, /未检测到/);
});

test("start is single-flight and uses a loopback, shell-free MLX command", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild();
  const calls = [];
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["/trusted/python"],
    execFileImpl: availableExec(10),
    spawnImpl: (command, args, options) => { calls.push({ command, args, options }); return child; },
  });
  const [first, second] = await Promise.all([
    runtime.start({ modelPath, port: 9082 }),
    runtime.start({ modelPath, port: 9082 }),
  ]);
  assert.equal(calls.length, 1);
  assert.equal(first.state, "starting");
  assert.equal(second.state, "starting");
  assert.equal(calls[0].command, "/trusted/python");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-m", "mlx_lm", "server"]);
  assert.ok(calls[0].args.includes("127.0.0.1"));
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.cwd, path.dirname(modelPath));
  await runtime.stop({ graceMs: 10 });
});

test("health is ready only when /v1/models advertises the selected local directory", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild();
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python"],
    execFileImpl: availableExec(),
    spawnImpl: () => child,
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: `./${path.basename(modelPath)}` }] }) }),
  });
  await runtime.start({ modelPath });
  const result = await runtime.health();
  assert.equal(result.healthy, true);
  assert.equal(result.modelAdvertised, true);
  assert.equal(result.serverReady, true);
  assert.equal(result.piloConnected, false);
  assert.match(result.integrationNotice, /尚未接入 Pilo/);
  await runtime.stop({ graceMs: 10 });
});

test("a 200 response with an empty or wrong model list never reports ready", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild();
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python"],
    execFileImpl: availableExec(),
    spawnImpl: () => child,
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [] }) }),
  });
  await runtime.start({ modelPath });
  const empty = await runtime.health();
  assert.equal(empty.healthy, false);
  assert.equal(empty.serverReady, false);
  assert.equal(empty.state, "starting");
  assert.match(empty.lastError, /未公布/);
  runtime.fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ id: "/another/model" }] }) });
  const wrong = await runtime.health();
  assert.equal(wrong.healthy, false);
  await runtime.stop({ graceMs: 10 });
});

test("empty HTTP bodies are handled as unhealthy instead of being inferred from status 200", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild();
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python"],
    execFileImpl: availableExec(),
    spawnImpl: () => child,
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } }),
  });
  await runtime.start({ modelPath });
  assert.equal((await runtime.health()).healthy, false);
  await runtime.stop({ graceMs: 10 });
});

test("stop signals only the child owned by this adapter and waits for close", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild();
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python"],
    execFileImpl: availableExec(),
    spawnImpl: () => child,
  });
  assert.equal((await runtime.stop()).state, "stopped");
  assert.deepEqual(child.kills, []);
  await runtime.start({ modelPath });
  const stopped = await runtime.stop({ graceMs: 10 });
  assert.deepEqual(child.kills, ["SIGTERM"]);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.processRunning, false);
});

test("an unexpected child close becomes a failed state", async () => {
  const modelPath = modelDirectory();
  const child = fakeChild({ exitOnKill: false });
  const runtime = new MlxRuntimeAdapter({
    platform: "darwin",
    arch: "arm64",
    pythonCandidates: ["python"],
    execFileImpl: availableExec(),
    spawnImpl: () => child,
  });
  await runtime.start({ modelPath });
  child.exitCode = 2;
  child.emit("close", 2, null);
  assert.equal(runtime.status().state, "failed");
  assert.match(runtime.status().lastError, /code=2/);
});
