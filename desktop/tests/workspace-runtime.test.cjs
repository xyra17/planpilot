const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { WorkspaceRuntimeManager } = require("../src/workspace-runtime.cjs");

test("workspace runtime validates the unified project root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-runtime-"));
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  assert.throws(() => runtime.validateRoot(), /不是有效的 PlanPilot 项目目录/);
});

test("workspace runtime stop contract never removes volumes", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/workspace-runtime.cjs"), "utf8");
  assert.match(source, /this\.run\(\[\.\.\.profileArgs, "stop"\]\)/);
  assert.doesNotMatch(source, /down.*-v/);
});

test("workspace runtime creates missing local secrets without overwriting model settings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-runtime-config-"));
  fs.mkdirSync(path.join(root, "backend"));
  fs.mkdirSync(path.join(root, "frontend"));
  fs.writeFileSync(path.join(root, "docker-compose.yml"), "services: {}\n");
  fs.writeFileSync(path.join(root, ".env"), "PLANPILOT_LOCAL_LLM_URL=http://host.docker.internal:8080/v1\n");
  fs.writeFileSync(path.join(root, "backend", ".env"), "MODEL_NAME=qwen\n");

  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  runtime.ensureConfiguration();

  const rootEnv = fs.readFileSync(path.join(root, ".env"), "utf8");
  const backendEnv = fs.readFileSync(path.join(root, "backend", ".env"), "utf8");
  for (const key of ["PLANPILOT_SECRET_KEY", "PLANPILOT_DB_PASSWORD", "PLANPILOT_MINIO_PASSWORD"]) {
    assert.match(rootEnv, new RegExp(`^${key}=[^\\n]+$`, "m"));
  }
  assert.match(rootEnv, /^PLANPILOT_LOCAL_LLM_URL=http:\/\/host\.docker\.internal:8080\/v1$/m);
  assert.match(backendEnv, /^MODEL_NAME=qwen$/m);
  assert.match(backendEnv, /^SECRET_KEY=[^\\n]+$/m);
});

test("workspace runtime passes the project env file to Compose", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/workspace-runtime.cjs"), "utf8");
  assert.match(source, /\"--env-file\", path\.join\(root, \"\.env\"\)/);
});

function validRuntimeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-runtime-run-"));
  fs.mkdirSync(path.join(root, "backend"));
  fs.mkdirSync(path.join(root, "frontend"));
  fs.writeFileSync(path.join(root, "docker-compose.yml"), "services: {}\n");
  fs.writeFileSync(path.join(root, ".env"), "PLANPILOT_SECRET_KEY=test\n");
  return root;
}

test("Finder-style PATH resolves Docker's sibling credential helper through a symlink", async (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const binDirectory = path.join(root, "Docker.app", "Contents", "Resources", "bin");
  const linksDirectory = path.join(root, "cli-links");
  fs.mkdirSync(binDirectory, { recursive: true });
  fs.mkdirSync(linksDirectory);
  fs.writeFileSync(path.join(binDirectory, "docker"), "", { mode: 0o755 });
  fs.writeFileSync(path.join(binDirectory, "docker-credential-desktop"), "#!/bin/sh\nprintf 'helper-found'\n", { mode: 0o755 });
  const dockerLink = path.join(linksDirectory, "docker");
  fs.symlinkSync(path.join(binDirectory, "docker"), dockerLink);
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  const originalPath = process.env.PATH;
  let env;
  try {
    process.env.PATH = "/usr/bin:/bin:/custom/tools";
    runtime.composeEnvironment = { PLANPILOT_EMBEDDING_URL: "" };
    env = runtime.dockerEnvironment(dockerLink);
    assert.equal(process.env.PATH, "/usr/bin:/bin:/custom/tools");
  } finally {
    process.env.PATH = originalPath;
  }
  const { execFileSync } = require("node:child_process");
  assert.equal(execFileSync("docker-credential-desktop", [], { env, encoding: "utf8" }), "helper-found");
  assert.ok(env.PATH.split(path.delimiter).includes("/custom/tools"));
  assert.equal(env.PLANPILOT_EMBEDDING_URL, "");
});

test("credential helper lookup errors show a concise actionable message", async (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root, spawnImpl: () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => {
      child.stderr.end('Image redis:7-alpine Pulling error getting credentials - err: exec: "docker-credential-desktop": executable file not found in $PATH');
      child.emit("close", 1);
    });
    return child;
  }});
  await assert.rejects(runtime.run(["pull"]), /找不到 Docker 凭据助手/);
});

test("workspace runtime preserves Compose stderr and explains occupied ports", async () => {
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => {
      child.stderr.end("Bind for 0.0.0.0:8000 failed: port is already allocated\n");
      child.emit("close", 1);
    });
    return child;
  };
  const runtime = new WorkspaceRuntimeManager({ projectRoot: validRuntimeRoot(), spawnImpl });
  await assert.rejects(runtime.run(["up", "-d"]), /端口 8000 已被其他程序占用/);
});

test("workspace runtime summarizes migration failures instead of exposing Compose progress", async () => {
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => {
      child.stderr.end('Container planpilot-migrate-1 Error service "migrate" didn\'t complete successfully: exit 255\n');
      child.emit("close", 1);
    });
    return child;
  };
  const runtime = new WorkspaceRuntimeManager({ projectRoot: validRuntimeRoot(), spawnImpl });
  await assert.rejects(runtime.run(["up", "-d"]), /数据库升级未完成/);
});

test("workspace runtime explains an out-of-sync Alembic revision", async () => {
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => {
      child.stderr.end("Can't locate revision identified by 'n7o8p9q0r1'\nservice \"migrate\" didn't complete successfully: exit 255\n");
      child.emit("close", 1);
    });
    return child;
  };
  const runtime = new WorkspaceRuntimeManager({ projectRoot: validRuntimeRoot(), spawnImpl });
  await assert.rejects(runtime.run(["up", "-d"]), /数据库迁移版本与本地程序不一致/);
});

test("workspace runtime persists an available fallback API port", async () => {
  const root = validRuntimeRoot();
  const runtime = new WorkspaceRuntimeManager({
    projectRoot: root,
    portAvailableImpl: async (port) => port === 8001,
  });
  runtime.run = async () => "";
  assert.equal(await runtime.ensureApiPort(), 8001);
  assert.match(fs.readFileSync(path.join(root, ".env"), "utf8"), /^PLANPILOT_API_PORT=8001$/m);
});

test("workspace runtime does not trust an API container without a published port", async () => {
  const root = validRuntimeRoot();
  const runtime = new WorkspaceRuntimeManager({
    projectRoot: root,
    portAvailableImpl: async (port) => port === 8001,
  });
  runtime.run = async (args) => args[0] === "port" ? "" : "unexpected";
  assert.equal(await runtime.ensureApiPort(), 8001);
});

test("workspace runtime enables the embedding profile for a configured GGUF model", () => {
  const root = validRuntimeRoot();
  const modelDirectory = path.join(root, "models");
  fs.mkdirSync(modelDirectory);
  fs.writeFileSync(path.join(modelDirectory, "embedding.gguf"), "model");
  fs.appendFileSync(
    path.join(root, ".env"),
    `PLANPILOT_EMBEDDING_MODEL_DIR=${modelDirectory}\nPLANPILOT_EMBEDDING_MODEL_FILE=embedding.gguf\n`,
  );
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  assert.deepEqual(runtime.embeddingProfileArgs(), ["--profile", "embedding"]);
});

test("workspace runtime starts without a missing embedding model and preserves its configuration", async (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.appendFileSync(
    path.join(root, ".env"),
    `PLANPILOT_EMBEDDING_URL=http://embedding:8080/v1\nPLANPILOT_EMBEDDING_MODEL_DIR=${path.join(root, "models")}\nPLANPILOT_EMBEDDING_MODEL_FILE=missing.gguf\n`,
  );
  const invocations = [];
  const runtime = new WorkspaceRuntimeManager({
    projectRoot: root,
    portAvailableImpl: async () => true,
    spawnImpl: (_bin, args, options) => {
      invocations.push({ args, env: options.env });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      process.nextTick(() => child.emit("close", 0));
      return child;
    },
  });
  let checkedReady = false;
  runtime.waitReady = async () => { checkedReady = true; };
  const status = await runtime.start();
  assert.equal(status.phase, "ready");
  assert.equal(checkedReady, true);
  assert.match(status.warnings[0], /找不到本地语义检索模型/);
  assert.match(status.warnings[0], /关键词检索/);
  const up = invocations.find(({ args }) => args.includes("up"));
  assert.ok(up);
  assert.equal(up.args.includes("--profile"), false);
  assert.equal(up.env.PLANPILOT_EMBEDDING_URL, "");
  assert.equal(up.env.COMPOSE_PROFILES, "");
  const saved = fs.readFileSync(path.join(root, ".env"), "utf8");
  assert.match(saved, /PLANPILOT_EMBEDDING_URL=http:\/\/embedding:8080\/v1/);
  assert.match(saved, /PLANPILOT_EMBEDDING_MODEL_FILE=missing.gguf/);

  // Restoring the file on the next attempt re-enables local embeddings.
  fs.mkdirSync(path.join(root, "models"));
  fs.writeFileSync(path.join(root, "models", "missing.gguf"), "model");
  assert.deepEqual(runtime.embeddingProfileArgs(), ["--profile", "embedding"]);
  assert.deepEqual(runtime.status().warnings, []);
  assert.deepEqual(runtime.composeEnvironment, {});
});

test("missing local embeddings preserve a separate remote endpoint", (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.appendFileSync(path.join(root, ".env"),
    `PLANPILOT_EMBEDDING_URL=https://models.example.com/v1\nPLANPILOT_EMBEDDING_MODEL_DIR=${root}/models\nPLANPILOT_EMBEDDING_MODEL_FILE=missing.gguf\n`);
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  assert.deepEqual(runtime.embeddingProfileArgs(), []);
  assert.equal(Object.hasOwn(runtime.composeEnvironment, "PLANPILOT_EMBEDDING_URL"), false);
  assert.match(runtime.status().warnings[0], /继续使用已配置的 Embedding 服务/);
});

test("incomplete or unsafe optional embedding paths are skipped without mounting them", (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  for (const configuration of [
    "",
    `PLANPILOT_EMBEDDING_MODEL_DIR=${root}/models\n`,
    "PLANPILOT_EMBEDDING_MODEL_DIR=relative\nPLANPILOT_EMBEDDING_MODEL_FILE=embedding.gguf\n",
    `PLANPILOT_EMBEDDING_MODEL_DIR=${root}/models\nPLANPILOT_EMBEDDING_MODEL_FILE=../outside.gguf\n`,
  ]) {
    fs.writeFileSync(path.join(root, ".env"), configuration);
    assert.deepEqual(runtime.embeddingProfileArgs(), []);
    assert.equal(runtime.status().warnings.length, 1);
  }
});

test("core service failures remain errors when embedding is skipped", async (t) => {
  const root = validRuntimeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = new WorkspaceRuntimeManager({ projectRoot: root });
  runtime.ensureDocker = async () => {};
  runtime.ensureApiPort = async () => {};
  runtime.run = async () => { throw new Error("数据库升级未完成"); };
  await assert.rejects(runtime.start(), /数据库升级未完成/);
  assert.equal(runtime.status().phase, "error");
  assert.equal(runtime.status().warnings.length, 1);
});

test("workspace Compose exposes the API through the configurable host port", () => {
  const compose = fs.readFileSync(path.join(__dirname, "../../docker-compose.yml"), "utf8");
  assert.match(compose, /PLANPILOT_API_PORT:-8000/);
  assert.match(compose, /migrate:[\s\S]*\.\/backend:\/app/);
  assert.match(compose, /embedding:[\s\S]*profiles: \["embedding"\][\s\S]*--embedding/);
  assert.match(compose, /PLANPILOT_EMBEDDING_MODEL_DIR/);
});
