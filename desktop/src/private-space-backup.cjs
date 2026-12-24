const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");

const scrypt = promisify(crypto.scrypt);
const BACKUP_VERSION = 1;
const KDF_OPTIONS = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const MANIFEST_AAD = Buffer.from("planpilot-private-space-backup-manifest-v1", "utf8");
const DEFAULT_DATA_ROOTS = Object.freeze(["files", "index"]);

function assertPassword(password) {
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("备份密码至少需要 10 个字符。");
  }
}

function safeRelativePath(value) {
  const normalized = String(value || "").replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) {
    throw new Error("备份中包含无效路径。");
  }
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("备份中包含不安全路径。");
  }
  return parts.join(path.sep);
}

async function deriveKey(password, salt) {
  return Buffer.from(await scrypt(password, salt, 32, KDF_OPTIONS));
}

function encryptJson(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MANIFEST_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return {
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function decryptJson(envelope, key) {
  try {
    if (envelope?.algorithm !== "aes-256-gcm") throw new Error("unsupported cipher");
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.iv, "base64"),
    );
    decipher.setAAD(MANIFEST_AAD);
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new Error("备份密码错误，或备份文件已损坏。");
  }
}

async function listDataFiles(spaceRoot, dataRoots = DEFAULT_DATA_ROOTS) {
  const root = path.resolve(spaceRoot);
  const files = [];

  async function visit(absoluteDirectory, relativeDirectory) {
    const entries = await fs.promises.readdir(absoluteDirectory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolute = path.join(absoluteDirectory, entry.name);
      const relative = path.join(relativeDirectory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`私密空间包含不受支持的符号链接：${relative}`);
      if (entry.isDirectory()) await visit(absolute, relative);
      else if (entry.isFile()) files.push({ absolute, relative });
    }
  }

  for (const name of dataRoots) {
    const relative = safeRelativePath(name);
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error("备份数据目录越出私密空间。");
    try {
      const stat = await fs.promises.lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error(`私密空间包含不受支持的符号链接：${name}`);
      if (stat.isDirectory()) await visit(absolute, relative);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return files;
}

async function encryptFile(sourcePath, destinationPath, relativePath, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(relativePath, "utf8"));
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      callback(null, chunk);
    },
  });
  await pipeline(
    fs.createReadStream(sourcePath),
    meter,
    cipher,
    fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
  );
  return {
    sizeBytes,
    sha256: hash.digest("hex"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

async function decryptFile(sourcePath, destinationPath, file, key) {
  const relative = safeRelativePath(file.path);
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(file.iv, "base64"),
  );
  decipher.setAAD(Buffer.from(file.path, "utf8"));
  decipher.setAuthTag(Buffer.from(file.authTag, "base64"));
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      callback(null, chunk);
    },
  });
  await fs.promises.mkdir(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
  try {
    await pipeline(
      fs.createReadStream(sourcePath),
      decipher,
      meter,
      fs.createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
    );
  } catch {
    throw new Error(`备份内容无法解密：${relative}`);
  }
  if (sizeBytes !== file.sizeBytes || hash.digest("hex") !== file.sha256) {
    throw new Error(`备份内容完整性校验失败：${relative}`);
  }
}

async function createEncryptedBackup({ spaceRoot, backupDirectory, password, metadata = {} }) {
  assertPassword(password);
  const sourceRoot = path.resolve(spaceRoot);
  const target = path.resolve(backupDirectory);
  await fs.promises.access(sourceRoot, fs.constants.R_OK);
  try {
    await fs.promises.lstat(target);
    throw new Error("备份目标已经存在，请选择新的备份名称。");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const temporary = `${target}.tmp-${crypto.randomUUID()}`;
  const objectsDirectory = path.join(temporary, "objects");
  const salt = crypto.randomBytes(16);
  const key = await deriveKey(password, salt);
  const files = await listDataFiles(sourceRoot);
  try {
    await fs.promises.mkdir(objectsDirectory, { recursive: true, mode: 0o700 });
    const manifestFiles = [];
    for (const [index, file] of files.entries()) {
      const objectName = `${String(index + 1).padStart(6, "0")}.bin`;
      const relativePath = file.relative.split(path.sep).join("/");
      const detail = await encryptFile(
        file.absolute,
        path.join(objectsDirectory, objectName),
        relativePath,
        key,
      );
      manifestFiles.push({ path: relativePath, object: objectName, ...detail });
    }
    const manifest = {
      schemaVersion: BACKUP_VERSION,
      createdAt: new Date().toISOString(),
      metadata,
      files: manifestFiles,
    };
    const header = {
      format: "planpilot-private-space-backup",
      version: BACKUP_VERSION,
      kdf: {
        name: "scrypt",
        salt: salt.toString("base64"),
        N: KDF_OPTIONS.N,
        r: KDF_OPTIONS.r,
        p: KDF_OPTIONS.p,
      },
      manifest: encryptJson(manifest, key),
    };
    await fs.promises.writeFile(
      path.join(temporary, "backup.json"),
      `${JSON.stringify(header, null, 2)}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.promises.rename(temporary, target);
    return { backupDirectory: target, createdAt: manifest.createdAt, fileCount: manifestFiles.length };
  } catch (error) {
    await fs.promises.rm(temporary, { recursive: true, force: true });
    throw error;
  } finally {
    key.fill(0);
  }
}

async function readManifest(backupDirectory, password) {
  assertPassword(password);
  const root = path.resolve(backupDirectory);
  let header;
  try {
    header = JSON.parse(await fs.promises.readFile(path.join(root, "backup.json"), "utf8"));
  } catch {
    throw new Error("所选目录不是有效的 PlanPilot 私密空间备份。");
  }
  if (header.format !== "planpilot-private-space-backup" || header.version !== BACKUP_VERSION) {
    throw new Error("当前版本不支持此私密空间备份。");
  }
  const salt = Buffer.from(header.kdf?.salt || "", "base64");
  if (header.kdf?.name !== "scrypt" || salt.length !== 16) {
    throw new Error("备份的密钥派生参数无效。");
  }
  const key = await deriveKey(password, salt);
  const manifest = decryptJson(header.manifest, key);
  if (manifest.schemaVersion !== BACKUP_VERSION || !Array.isArray(manifest.files)) {
    key.fill(0);
    throw new Error("备份清单格式无效。");
  }
  return { root, key, manifest };
}

async function restoreEncryptedBackup({ backupDirectory, targetDirectory, password }) {
  const target = path.resolve(targetDirectory);
  try {
    await fs.promises.lstat(target);
    throw new Error("恢复目标已经存在；为避免覆盖，请恢复到新的目录。");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const { root, key, manifest } = await readManifest(backupDirectory, password);
  const temporary = `${target}.tmp-${crypto.randomUUID()}`;
  try {
    await fs.promises.mkdir(temporary, { recursive: true, mode: 0o700 });
    for (const file of manifest.files) {
      const relative = safeRelativePath(file.path);
      const destination = path.resolve(temporary, relative);
      if (!destination.startsWith(`${temporary}${path.sep}`)) {
        throw new Error("备份路径越出恢复目录。");
      }
      const objectName = path.basename(String(file.object || ""));
      if (!/^\d{6}\.bin$/.test(objectName)) throw new Error("备份对象名称无效。");
      await decryptFile(path.join(root, "objects", objectName), destination, file, key);
    }
    await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.promises.rename(temporary, target);
    return {
      targetDirectory: target,
      fileCount: manifest.files.length,
      createdAt: manifest.createdAt,
      metadata: manifest.metadata || {},
    };
  } catch (error) {
    await fs.promises.rm(temporary, { recursive: true, force: true });
    throw error;
  } finally {
    key.fill(0);
  }
}

module.exports = {
  BACKUP_VERSION,
  createEncryptedBackup,
  readManifest,
  restoreEncryptedBackup,
  safeRelativePath,
};
