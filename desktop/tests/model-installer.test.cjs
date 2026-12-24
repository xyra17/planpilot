const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  discoverInstalledModels,
  installCatalogModel,
  modelDirectoryName,
  verifyInstalledModel,
} = require("../src/model-installer.cjs");

function fixture(content = Buffer.from("model")) {
  const sha256 = crypto.createHash("sha256").update(content).digest("hex");
  const model = {
    id: "test-mlx-4bit",
    displayName: "Test MLX 4-bit",
    repository: "Qwen/Test-MLX-4bit",
    revision: "a".repeat(40),
    quantization: "4bit",
    downloadBytes: content.length,
    license: { id: "Apache-2.0", url: "https://example.test/license" },
    hardware: { minimumMemoryGb: 8, recommendedMemoryGb: 8 },
    files: [{ path: "model.safetensors", sizeBytes: content.length, sha256 }],
  };
  return {
    catalog: { schemaVersion: 1, catalogVersion: "test", runtime: "mlx-lm", models: [model] },
    content,
    model,
    root: fs.mkdtempSync(path.join(os.tmpdir(), "planpilot-model-install-")),
  };
}

function response(content, options = {}) {
  const value = new Response(content, {
    status: options.status || 200,
    headers: options.withoutLength ? {} : { "content-length": String(content.length) },
  });
  if (options.url) Object.defineProperty(value, "url", { value: options.url });
  return value;
}

test("installer downloads only a catalog model, verifies SHA-256, and atomically creates a receipt", async () => {
  const data = fixture();
  const progress = [];
  const installed = await installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async () => response(data.content),
    onProgress: (event) => progress.push(event),
  });
  assert.equal(installed.verified, true);
  assert.equal(installed.integrity, "sha256-at-install");
  assert.equal(progress.at(-1).receivedBytes, data.content.length);
  const finalDirectory = path.join(data.root, modelDirectoryName(data.model));
  assert.equal(fs.readFileSync(path.join(finalDirectory, "model.safetensors"), "utf8"), "model");
  assert.equal(fs.existsSync(path.join(finalDirectory, ".planpilot-model.json")), true);
  assert.equal(fs.readdirSync(data.root).some((entry) => entry.startsWith(".planpilot-install-")), false);

  const discovered = discoverInstalledModels(data.root, data.catalog);
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].verified, false);
  const verified = await verifyInstalledModel(finalDirectory, data.catalog, data.model.id);
  assert.equal(verified.verified, true);
});

test("installer rejects arbitrary URLs and unknown models before fetching", async () => {
  const data = fixture();
  let fetched = false;
  await assert.rejects(() => installCatalogModel("https://evil.test/model.safetensors", {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async () => { fetched = true; return response(data.content); },
  }), /只允许/);
  assert.equal(fetched, false);
});

test("hash mismatch leaves no selectable or partial installation", async () => {
  const data = fixture();
  await assert.rejects(() => installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async () => response(Buffer.from("other")),
  }), /SHA-256/);
  assert.equal(discoverInstalledModels(data.root, data.catalog).length, 0);
  assert.deepEqual(fs.readdirSync(data.root), []);
});

test("streaming size limit stops an oversized response even without Content-Length", async () => {
  const data = fixture(Buffer.from("abc"));
  await assert.rejects(() => installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async () => response(Buffer.from("abcd"), { withoutLength: true }),
  }), /超过清单声明/);
  assert.deepEqual(fs.readdirSync(data.root), []);
});

test("installer rejects a redirect outside Hugging Face before writing a final model", async () => {
  const data = fixture();
  await assert.rejects(() => installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async () => response(data.content, { url: "https://download.invalid/model.safetensors" }),
  }), /非受信 Hugging Face/);
  assert.deepEqual(fs.readdirSync(data.root), []);
});

test("installer follows only explicit HTTPS redirects to Hugging Face delivery hosts", async () => {
  const data = fixture();
  const calls = [];
  await installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (calls.length === 1) {
        return {
          status: 302,
          ok: false,
          headers: new Headers({ location: "https://cas-bridge.xethub.hf.co/signed/model" }),
          body: null,
          url,
        };
      }
      return response(data.content, { url });
    },
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.options.redirect === "manual"));
  assert.match(calls[1].url, /^https:\/\/cas-bridge\.xethub\.hf\.co\//);
});

test("installer rejects an insecure intermediate redirect before requesting it", async () => {
  const data = fixture();
  let calls = 0;
  await assert.rejects(() => installCatalogModel(data.model.id, {
    catalog: data.catalog,
    modelDirectory: data.root,
    fetchImpl: async (url) => {
      calls += 1;
      return {
        status: 302,
        ok: false,
        headers: new Headers({ location: "http://huggingface.co/insecure" }),
        body: null,
        url,
      };
    },
  }), /非受信 Hugging Face HTTPS/);
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(data.root), []);
});

test("manual model files without a signed-catalog receipt are never selectable", () => {
  const data = fixture();
  fs.writeFileSync(path.join(data.root, "manual.safetensors"), data.content);
  assert.deepEqual(discoverInstalledModels(data.root, data.catalog), []);
});
