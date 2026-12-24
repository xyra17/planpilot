const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_CATALOG_PATH = path.join(__dirname, "../assets/models/catalog.json");
const DEFAULT_SIGNATURE_PATH = path.join(__dirname, "../assets/models/catalog.signature.json");
const HUGGING_FACE_ORIGIN = "https://huggingface.co";
const MODEL_ID_PATTERN = /^[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?$/;
const REPOSITORY_PATTERN = /^Qwen\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REVISION_PATTERN = /^[a-f0-9]{40}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
// This trust anchor is intentionally compiled into the signed application. Keeping a
// replacement key beside the catalog would let an attacker replace all three files.
const TRUSTED_PUBLIC_KEYS = Object.freeze({
  "planpilot-model-catalog-2026-09": [
    "-----BEGIN PUBLIC KEY-----",
    "MCowBQYDK2VwAyEAVlMUV5vvM1CHfzAa5jZu8/C8DqMtgHddv6cuNmt11HE=",
    "-----END PUBLIC KEY-----",
  ].join("\n"),
});

function fail(message) {
  throw new Error(`模型目录无效：${message}`);
}

function assertSafeArtifactPath(value) {
  if (typeof value !== "string" || !value || value.includes("\\")) fail("文件路径必须使用安全的相对路径");
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) {
    fail(`文件路径越界：${value}`);
  }
}

function validateModelCatalog(catalog) {
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) fail("根节点必须是对象");
  if (catalog.schemaVersion !== 1) fail("不支持的 schemaVersion");
  if (typeof catalog.catalogVersion !== "string" || !catalog.catalogVersion.trim()) fail("缺少 catalogVersion");
  if (catalog.runtime !== "mlx-lm") fail("当前目录只允许 MLX LM 模型");
  if (!Array.isArray(catalog.models) || catalog.models.length < 1 || catalog.models.length > 20) fail("模型数量超出允许范围");

  const ids = new Set();
  const repositories = new Set();
  for (const model of catalog.models) {
    if (!model || typeof model !== "object" || Array.isArray(model)) fail("模型条目必须是对象");
    if (!MODEL_ID_PATTERN.test(model.id || "")) fail(`非法模型 ID：${model.id || "(empty)"}`);
    if (ids.has(model.id)) fail(`模型 ID 重复：${model.id}`);
    ids.add(model.id);
    if (!REPOSITORY_PATTERN.test(model.repository || "")) fail(`仓库不在受信 Qwen 发布者范围：${model.repository || "(empty)"}`);
    if (repositories.has(model.repository)) fail(`模型仓库重复：${model.repository}`);
    repositories.add(model.repository);
    if (!REVISION_PATTERN.test(model.revision || "")) fail(`模型 ${model.id} 没有固定到提交 revision`);
    if (typeof model.displayName !== "string" || !model.displayName.trim()) fail(`模型 ${model.id} 缺少显示名称`);
    if (model.quantization !== "4bit") fail(`模型 ${model.id} 不是允许的 4bit 量化格式`);
    if (!model.license || typeof model.license.id !== "string") fail(`模型 ${model.id} 缺少许可证`);
    try {
      const licenseUrl = new URL(model.license.url);
      if (licenseUrl.protocol !== "https:") fail(`模型 ${model.id} 的许可证地址必须使用 HTTPS`);
    } catch (error) {
      if (error.message.startsWith("模型目录无效：")) throw error;
      fail(`模型 ${model.id} 的许可证地址无效`);
    }
    const minimumMemoryGb = model.hardware?.minimumMemoryGb;
    const recommendedMemoryGb = model.hardware?.recommendedMemoryGb;
    if (!Number.isInteger(minimumMemoryGb) || !Number.isInteger(recommendedMemoryGb) || minimumMemoryGb < 8 || recommendedMemoryGb < minimumMemoryGb) {
      fail(`模型 ${model.id} 的内存建议无效`);
    }
    if (!Number.isSafeInteger(model.downloadBytes) || model.downloadBytes <= 0) fail(`模型 ${model.id} 的下载大小无效`);
    if (!Array.isArray(model.files) || !model.files.length) fail(`模型 ${model.id} 没有受校验文件`);
    let calculatedBytes = 0;
    let hasWeights = false;
    const files = new Set();
    for (const artifact of model.files) {
      assertSafeArtifactPath(artifact.path);
      if (files.has(artifact.path)) fail(`模型 ${model.id} 的文件重复：${artifact.path}`);
      files.add(artifact.path);
      if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0) fail(`模型 ${model.id} 的文件大小无效：${artifact.path}`);
      if (!SHA256_PATTERN.test(artifact.sha256 || "")) fail(`模型 ${model.id} 的 SHA-256 无效：${artifact.path}`);
      calculatedBytes += artifact.sizeBytes;
      hasWeights ||= artifact.path.endsWith(".safetensors");
    }
    if (!hasWeights) fail(`模型 ${model.id} 缺少 Safetensors 权重`);
    if (calculatedBytes !== model.downloadBytes) fail(`模型 ${model.id} 的下载大小与文件清单不一致`);
  }
  return catalog;
}

function verifyModelCatalog(options = {}) {
  const catalogPath = options.catalogPath || DEFAULT_CATALOG_PATH;
  const signaturePath = options.signaturePath || DEFAULT_SIGNATURE_PATH;
  const trustedKeys = options.trustedKeys || TRUSTED_PUBLIC_KEYS;
  const catalogBytes = fs.readFileSync(catalogPath);
  const signatureEnvelope = JSON.parse(fs.readFileSync(signaturePath, "utf8"));
  if (signatureEnvelope.schemaVersion !== 1 || signatureEnvelope.algorithm !== "Ed25519") {
    fail("签名格式或算法不受支持");
  }
  if (typeof signatureEnvelope.keyId !== "string" || !signatureEnvelope.keyId) fail("签名缺少 keyId");
  const publicKey = trustedKeys[signatureEnvelope.keyId];
  if (!publicKey) fail(`签名 keyId 不受信：${signatureEnvelope.keyId}`);
  const digest = crypto.createHash("sha256").update(catalogBytes).digest("hex");
  if (!SHA256_PATTERN.test(signatureEnvelope.catalogSha256 || "") || digest !== signatureEnvelope.catalogSha256) {
    fail("目录文件 SHA-256 不匹配");
  }
  let signature;
  try {
    if (!BASE64_PATTERN.test(signatureEnvelope.signature || "")) fail("签名不是有效的 Base64");
    signature = Buffer.from(signatureEnvelope.signature, "base64");
    if (signature.length !== 64) fail("Ed25519 签名长度无效");
  } catch {
    fail("签名不是有效的 Base64");
  }
  if (!crypto.verify(null, catalogBytes, publicKey, signature)) fail("Ed25519 签名验证失败");
  return validateModelCatalog(JSON.parse(catalogBytes.toString("utf8")));
}

function getCatalogModel(catalog, modelId) {
  const model = validateModelCatalog(catalog).models.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error("该模型不在 PlanPilot 官方允许清单中。");
  return model;
}

function resolveCatalogModelRequest(catalog, value) {
  const request = String(value || "").trim();
  const direct = catalog.models.find((candidate) => candidate.id === request || candidate.repository === request);
  if (direct) return direct;
  let target;
  try {
    target = new URL(request);
  } catch {
    throw new Error("请选择 PlanPilot 模型清单中的模型。");
  }
  if (target.origin !== HUGGING_FACE_ORIGIN) throw new Error("模型下载只允许 PlanPilot 清单中固定版本的 Hugging Face 仓库。");
  const pathname = decodeURIComponent(target.pathname).replace(/^\/+|\/+$/g, "");
  const matched = catalog.models.find((candidate) => {
    if (pathname === candidate.repository) return true;
    const prefix = `${candidate.repository}/resolve/${candidate.revision}/`;
    return pathname.startsWith(prefix) && candidate.files.some((artifact) => `${prefix}${artifact.path}` === pathname);
  });
  if (!matched) throw new Error("该模型或版本不在 PlanPilot 官方允许清单中。");
  return matched;
}

function modelArtifactUrl(model, artifact) {
  assertSafeArtifactPath(artifact.path);
  const repository = model.repository.split("/").map(encodeURIComponent).join("/");
  const filePath = artifact.path.split("/").map(encodeURIComponent).join("/");
  return `${HUGGING_FACE_ORIGIN}/${repository}/resolve/${model.revision}/${filePath}?download=true`;
}

function getDeviceProfile(overrides = {}) {
  const platform = overrides.platform || process.platform;
  const arch = overrides.arch || process.arch;
  const totalMemoryBytes = overrides.totalMemoryBytes ?? os.totalmem();
  if (!Number.isFinite(totalMemoryBytes) || totalMemoryBytes <= 0) throw new Error("无法读取设备内存。");
  const totalMemoryGb = Math.max(1, Math.round(totalMemoryBytes / 1024 ** 3));
  return {
    platform,
    arch,
    totalMemoryBytes,
    totalMemoryGb,
    mlxSupported: platform === "darwin" && arch === "arm64",
  };
}

function recommendCatalogModels(catalog, profile = getDeviceProfile()) {
  validateModelCatalog(catalog);
  const ranked = catalog.models.map((model) => ({
    ...model,
    compatible: profile.mlxSupported && profile.totalMemoryBytes >= model.hardware.minimumMemoryGb * 1024 ** 3,
    recommended: profile.mlxSupported && profile.totalMemoryBytes >= model.hardware.recommendedMemoryGb * 1024 ** 3,
  }));
  const candidates = ranked.filter((model) => model.compatible);
  const preferredPool = ranked.some((model) => model.recommended) ? ranked.filter((model) => model.recommended) : candidates;
  const preferred = [...preferredPool]
    .sort((left, right) => left.hardware.minimumMemoryGb - right.hardware.minimumMemoryGb || left.downloadBytes - right.downloadBytes)
    .at(-1);
  return {
    device: profile,
    recommendedModelId: preferred?.id || null,
    models: ranked,
    reason: !profile.mlxSupported
      ? "MLX LM 仅支持 Apple Silicon Mac。"
      : preferred
        ? `按约 ${profile.totalMemoryGb} GB 统一内存推荐 ${preferred.displayName}。`
        : "设备内存低于当前清单的最低建议；不会自动选择模型。",
  };
}

module.exports = {
  DEFAULT_CATALOG_PATH,
  DEFAULT_SIGNATURE_PATH,
  TRUSTED_PUBLIC_KEYS,
  getCatalogModel,
  getDeviceProfile,
  modelArtifactUrl,
  recommendCatalogModels,
  resolveCatalogModelRequest,
  validateModelCatalog,
  verifyModelCatalog,
};
