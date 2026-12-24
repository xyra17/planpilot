const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { getCatalogModel, modelArtifactUrl, resolveCatalogModelRequest } = require("./model-catalog.cjs");

const RECEIPT_FILENAME = ".planpilot-model.json";
const MAX_MODEL_BYTES = 40 * 1024 ** 3;

function modelDirectoryName(model) {
  return model.id.replace(/[^a-z0-9.-]/g, "-");
}

function isTrustedDownloadUrl(value) {
  const target = new URL(value);
  return target.protocol === "https:" && (
    target.hostname === "huggingface.co"
    || target.hostname.endsWith(".huggingface.co")
    || target.hostname.endsWith(".hf.co")
  );
}

async function fetchArtifact(fetchImpl, initialUrl) {
  let currentUrl = initialUrl;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (!isTrustedDownloadUrl(currentUrl)) throw new Error("模型下载重定向到了非受信 Hugging Face HTTPS 主机。");
    const response = await fetchImpl(currentUrl, { redirect: "manual" });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers?.get?.("location");
      if (!location) throw new Error("模型下载重定向缺少目标地址。");
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    const finalUrl = response.url || currentUrl;
    if (!isTrustedDownloadUrl(finalUrl)) throw new Error("模型下载重定向到了非受信 Hugging Face HTTPS 主机。");
    return response;
  }
  throw new Error("模型下载重定向次数过多。");
}

function readReceipt(directory) {
  try {
    return JSON.parse(fs.readFileSync(path.join(directory, RECEIPT_FILENAME), "utf8"));
  } catch {
    return null;
  }
}

function safeChild(root, child) {
  const resolvedRoot = path.resolve(root);
  const resolvedChild = path.resolve(root, child);
  if (resolvedChild === resolvedRoot || !resolvedChild.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error("模型文件路径超出模型目录。");
  }
  return resolvedChild;
}

async function sha256File(filename) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(filename), new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback();
    },
  }));
  return hash.digest("hex");
}

function receiptMatches(receipt, catalog, model) {
  return Boolean(
    receipt
      && receipt.schemaVersion === 1
      && receipt.catalogVersion === catalog.catalogVersion
      && receipt.modelId === model.id
      && receipt.repository === model.repository
      && receipt.revision === model.revision,
  );
}

async function verifyInstalledModel(directory, catalog, modelId, options = {}) {
  const model = getCatalogModel(catalog, modelId);
  const receipt = readReceipt(directory);
  if (!receiptMatches(receipt, catalog, model)) throw new Error("本地模型安装凭据与官方清单不匹配。");
  for (const artifact of model.files) {
    const filename = safeChild(directory, artifact.path);
    let stat;
    try {
      stat = fs.statSync(filename);
    } catch {
      throw new Error(`本地模型缺少文件：${artifact.path}`);
    }
    if (!stat.isFile() || stat.size !== artifact.sizeBytes) throw new Error(`本地模型文件大小不匹配：${artifact.path}`);
    if (options.verifyHashes !== false && await sha256File(filename) !== artifact.sha256) {
      throw new Error(`本地模型文件 SHA-256 不匹配：${artifact.path}`);
    }
  }
  return {
    id: model.id,
    name: model.displayName,
    path: path.resolve(directory),
    sizeBytes: model.downloadBytes,
    kind: "generation",
    repository: model.repository,
    revision: model.revision,
    license: model.license,
    verified: options.verifyHashes !== false,
  };
}

function discoverInstalledModels(root, catalog) {
  if (!root || !fs.existsSync(root)) return [];
  const results = [];
  for (const model of catalog.models) {
    const directory = safeChild(root, modelDirectoryName(model));
    const receipt = readReceipt(directory);
    if (!receiptMatches(receipt, catalog, model)) continue;
    const filesPresent = model.files.every((artifact) => {
      try {
        const stat = fs.statSync(safeChild(directory, artifact.path));
        return stat.isFile() && stat.size === artifact.sizeBytes;
      } catch {
        return false;
      }
    });
    if (!filesPresent) continue;
    results.push({
      id: model.id,
      name: model.displayName,
      path: directory,
      sizeBytes: model.downloadBytes,
      kind: "generation",
      repository: model.repository,
      revision: model.revision,
      license: model.license,
      verified: false,
      integrity: "receipt-and-size-only",
    });
  }
  return results;
}

async function downloadArtifact(model, artifact, destination, options) {
  const url = modelArtifactUrl(model, artifact);
  const response = await fetchArtifact(options.fetchImpl, url);
  if (!response.ok || !response.body) throw new Error(`下载 ${artifact.path} 失败（HTTP ${response.status}）。`);
  const contentLength = Number(response.headers?.get?.("content-length") || 0);
  if (contentLength && contentLength !== artifact.sizeBytes) throw new Error(`下载 ${artifact.path} 的响应大小与清单不匹配。`);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  const partialPath = `${destination}.part`;
  const hash = crypto.createHash("sha256");
  let received = 0;
  const verifier = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > artifact.sizeBytes) {
        callback(new Error(`下载 ${artifact.path} 超过清单声明的文件大小。`));
        return;
      }
      hash.update(chunk);
      options.onProgress?.({
        modelId: model.id,
        filename: artifact.path,
        receivedBytes: options.completedBytes + received,
        totalBytes: model.downloadBytes,
      });
      callback(null, chunk);
    },
  });
  const source = typeof response.body.getReader === "function" ? Readable.fromWeb(response.body) : response.body;
  await pipeline(source, verifier, fs.createWriteStream(partialPath, { mode: 0o600 }));
  if (received !== artifact.sizeBytes) throw new Error(`下载 ${artifact.path} 的文件大小与清单不匹配。`);
  if (hash.digest("hex") !== artifact.sha256) throw new Error(`下载 ${artifact.path} 的 SHA-256 校验失败。`);
  fs.renameSync(partialPath, destination);
}

async function installCatalogModel(request, options) {
  const { catalog, modelDirectory } = options;
  if (!modelDirectory) throw new Error("请先选择模型存储目录。");
  const model = resolveCatalogModelRequest(catalog, request);
  if (model.downloadBytes > MAX_MODEL_BYTES) throw new Error("模型超过 40 GB 的桌面端下载上限。");
  const root = path.resolve(modelDirectory);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const finalDirectory = safeChild(root, modelDirectoryName(model));
  if (fs.existsSync(finalDirectory)) throw new Error("该官方模型目录已经存在；请先校验现有安装。");
  if (typeof fs.statfsSync === "function") {
    const disk = fs.statfsSync(root);
    const freeBytes = disk.bavail * disk.bsize;
    if (freeBytes < model.downloadBytes + 1024 ** 3) throw new Error("模型目录可用空间不足；安装后至少需要保留 1 GB 空间。");
  }
  const stagingDirectory = safeChild(root, `.planpilot-install-${modelDirectoryName(model)}-${crypto.randomUUID()}`);
  fs.mkdirSync(stagingDirectory, { recursive: false, mode: 0o700 });
  let completedBytes = 0;
  try {
    for (const artifact of model.files) {
      await downloadArtifact(model, artifact, safeChild(stagingDirectory, artifact.path), {
        completedBytes,
        fetchImpl: options.fetchImpl || globalThis.fetch,
        onProgress: options.onProgress,
      });
      completedBytes += artifact.sizeBytes;
    }
    const receipt = {
      schemaVersion: 1,
      catalogVersion: catalog.catalogVersion,
      modelId: model.id,
      repository: model.repository,
      revision: model.revision,
      verifiedAt: new Date().toISOString(),
      files: model.files.map((artifact) => ({ path: artifact.path, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 })),
    };
    fs.writeFileSync(path.join(stagingDirectory, RECEIPT_FILENAME), `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(stagingDirectory, finalDirectory);
    const installed = await verifyInstalledModel(finalDirectory, catalog, model.id, { verifyHashes: false });
    return { ...installed, verified: true, integrity: "sha256-at-install" };
  } catch (error) {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}

module.exports = {
  MAX_MODEL_BYTES,
  RECEIPT_FILENAME,
  discoverInstalledModels,
  fetchArtifact,
  installCatalogModel,
  modelDirectoryName,
  sha256File,
  verifyInstalledModel,
};
