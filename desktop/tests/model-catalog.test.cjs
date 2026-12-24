const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  getDeviceProfile,
  modelArtifactUrl,
  recommendCatalogModels,
  resolveCatalogModelRequest,
  verifyModelCatalog,
} = require("../src/model-catalog.cjs");

function signedFixture(mutate = (value) => value, keyId = "test-key") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "planpilot-model-catalog-"));
  const source = JSON.parse(fs.readFileSync(path.join(__dirname, "../assets/models/catalog.json"), "utf8"));
  const catalog = mutate(structuredClone(source));
  const bytes = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const signature = crypto.sign(null, bytes, privateKey).toString("base64");
  const catalogPath = path.join(directory, "catalog.json");
  const signaturePath = path.join(directory, "catalog.signature.json");
  fs.writeFileSync(catalogPath, bytes);
  fs.writeFileSync(signaturePath, JSON.stringify({
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId,
    catalogSha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    signature,
  }));
  return {
    catalogPath,
    directory,
    signaturePath,
    trustedKeys: { [keyId]: publicKey.export({ type: "spki", format: "pem" }) },
  };
}

test("bundled catalog has a valid pinned signature and six official Qwen models", () => {
  const catalog = verifyModelCatalog();
  assert.equal(catalog.models.length, 6);
  assert.equal(new Set(catalog.models.map((model) => model.id)).size, 6);
  for (const model of catalog.models) {
    assert.match(model.repository, /^Qwen\//);
    assert.match(model.revision, /^[a-f0-9]{40}$/);
    assert.equal(model.license.id, "Apache-2.0");
    assert.equal(model.quantization, "4bit");
    assert.ok(model.files.some((artifact) => artifact.path.endsWith(".safetensors")));
    assert.ok(model.files.every((artifact) => /^[a-f0-9]{64}$/.test(artifact.sha256)));
  }
});

test("catalog hash and Ed25519 signature both fail closed on tampering", () => {
  const fixture = signedFixture();
  const bytes = fs.readFileSync(fixture.catalogPath);
  fs.writeFileSync(fixture.catalogPath, Buffer.concat([bytes, Buffer.from(" ")]));
  assert.throws(() => verifyModelCatalog(fixture), /SHA-256/);

  const envelope = JSON.parse(fs.readFileSync(fixture.signaturePath, "utf8"));
  envelope.catalogSha256 = crypto.createHash("sha256").update(fs.readFileSync(fixture.catalogPath)).digest("hex");
  fs.writeFileSync(fixture.signaturePath, JSON.stringify(envelope));
  assert.throws(() => verifyModelCatalog(fixture), /签名验证失败/);
});

test("catalog rejects an unknown signing key before accepting a replacement key", () => {
  const fixture = signedFixture(undefined, "untrusted-key");
  assert.throws(() => verifyModelCatalog({
    catalogPath: fixture.catalogPath,
    signaturePath: fixture.signaturePath,
    trustedKeys: {},
  }), /keyId 不受信/);
});

for (const [name, mutate, pattern] of [
  ["schema", (catalog) => ({ ...catalog, schemaVersion: 2 }), /schemaVersion/],
  ["duplicate model id", (catalog) => { catalog.models[1].id = catalog.models[0].id; return catalog; }, /模型 ID 重复/],
  ["floating revision", (catalog) => { catalog.models[0].revision = "main"; return catalog; }, /固定到提交/],
  ["artifact traversal", (catalog) => { catalog.models[0].files[0].path = "../secret"; return catalog; }, /文件路径/],
]) {
  test(`catalog shape rejects ${name}`, () => {
    const fixture = signedFixture(mutate);
    assert.throws(() => verifyModelCatalog(fixture), pattern);
  });
}

test("model requests allow only catalog IDs, repositories, or exact pinned artifact URLs", () => {
  const catalog = verifyModelCatalog();
  const model = catalog.models[0];
  const artifactUrl = modelArtifactUrl(model, model.files[0]);
  assert.equal(resolveCatalogModelRequest(catalog, model.id).id, model.id);
  assert.equal(resolveCatalogModelRequest(catalog, model.repository).id, model.id);
  assert.equal(resolveCatalogModelRequest(catalog, artifactUrl).id, model.id);
  assert.throws(() => resolveCatalogModelRequest(catalog, `https://huggingface.co/${model.repository}/resolve/main/model.safetensors`), /不在/);
  assert.throws(() => resolveCatalogModelRequest(catalog, "https://models.invalid/model.safetensors"), /只允许/);
});

test("device recommendations use exact byte thresholds and prefer a comfortably fitting model", () => {
  const catalog = verifyModelCatalog();
  const below16 = getDeviceProfile({ platform: "darwin", arch: "arm64", totalMemoryBytes: 16 * 1024 ** 3 - 1 });
  const exact16 = getDeviceProfile({ platform: "darwin", arch: "arm64", totalMemoryBytes: 16 * 1024 ** 3 });
  assert.equal(recommendCatalogModels(catalog, below16).recommendedModelId, "qwen3-1.7b-mlx-4bit");
  assert.equal(recommendCatalogModels(catalog, exact16).recommendedModelId, "qwen3-4b-mlx-4bit");

  const exact24 = getDeviceProfile({ platform: "darwin", arch: "arm64", totalMemoryBytes: 24 * 1024 ** 3 });
  const result = recommendCatalogModels(catalog, exact24);
  assert.equal(result.recommendedModelId, "qwen3-8b-mlx-4bit");
  assert.equal(result.models.find((model) => model.id === "qwen3-14b-mlx-4bit").compatible, true);
  assert.equal(result.models.find((model) => model.id === "qwen3-14b-mlx-4bit").recommended, false);
});

test("non-Apple devices receive no MLX recommendation", () => {
  const catalog = verifyModelCatalog();
  const profile = getDeviceProfile({ platform: "win32", arch: "x64", totalMemoryBytes: 64 * 1024 ** 3 });
  const result = recommendCatalogModels(catalog, profile);
  assert.equal(result.recommendedModelId, null);
  assert.match(result.reason, /Apple Silicon/);
  assert.ok(result.models.every((model) => !model.compatible));
});
