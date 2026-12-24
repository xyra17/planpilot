const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const main = fs.readFileSync(path.join(__dirname, "../src/main.cjs"), "utf8");
const preload = fs.readFileSync(path.join(__dirname, "../src/preload.cjs"), "utf8");

test("desktop defaults to the shared web workspace", () => {
  assert.match(main, /127\.0\.0\.1:3000\/login/);
  assert.match(main, /desktop:start-mlx-runtime/);
  assert.match(main, /piloConnected: false|MlxRuntimeAdapter/);
  assert.match(main, /showCloud\(desktopLoginUrl\(configured\)\)/);
  assert.match(main, /openMainInterface\(\)/);
  assert.match(main, /停止本地服务/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "../src/setup.html"), "utf8"), /停止本地服务/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "../src/setup.html"), "utf8"), /details class="connection-options" open/);
});

test("desktop verification deep links open the shared workspace verification route", () => {
  assert.match(main, /startsWith\("planpilot:\/\/"\)/);
  assert.match(main, /parsed\.hostname !== "verify-email"/);
  assert.match(main, /verificationTokenFromProtocol/);
  assert.match(main, /target\.pathname = "\/verify-email"/);
  assert.match(main, /openVerificationInDesktop/);
});

test("desktop bridge exposes model and private-directory capabilities", () => {
  for (const method of [
    "getEnvironment",
    "getModelCatalog",
    "getModelPreferences",
    "chooseModelDirectory",
    "selectModel",
    "downloadModel",
    "getMlxRuntimeStatus",
    "detectMlxRuntime",
    "startMlxRuntime",
    "healthMlxRuntime",
    "stopMlxRuntime",
    "getPrivateSpacePreferences",
    "preparePrivateSpace",
    "createPrivateSpaceBackup",
    "restorePrivateSpaceBackup",
    "getLocalStatus",
    "startLocal",
    "stopLocal",
    "getLocalLogs",
    "onLocalStatus",
  ]) assert.match(preload, new RegExp(method));
});

test("model selection and downloads use the signed allowlist instead of raw model files", () => {
  assert.match(main, /verifyModelCatalog/);
  assert.match(main, /installCatalogModel/);
  assert.match(main, /verifyInstalledModel/);
  assert.doesNotMatch(main, /function validateModelDownload/);
  assert.doesNotMatch(main, /\.\(gguf\|safetensors\)\$/);
});

test("private-space recovery creates a new device-bound marker", () => {
  assert.match(main, /desktop:create-private-space-backup/);
  assert.match(main, /desktop:restore-private-space-backup/);
  assert.match(main, /safeStorage\.encryptString\(JSON\.stringify\(manifest\)\)/);
  assert.match(main, /privateSpaceRecoveredFrom/);
  assert.match(main, /nextAvailableDirectory/);
});
