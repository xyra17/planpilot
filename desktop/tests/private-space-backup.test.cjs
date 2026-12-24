const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  createEncryptedBackup,
  readManifest,
  restoreEncryptedBackup,
  safeRelativePath,
} = require("../src/private-space-backup.cjs");

async function temporaryDirectory(t) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "planpilot-private-backup-"));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  return root;
}

test("encrypted backup restores private data only into a new directory", async (t) => {
  const root = await temporaryDirectory(t);
  const space = path.join(root, "space");
  await fs.promises.mkdir(path.join(space, "files", "课程"), { recursive: true });
  await fs.promises.mkdir(path.join(space, "index"), { recursive: true });
  await fs.promises.mkdir(path.join(space, "backups"), { recursive: true });
  await fs.promises.writeFile(path.join(space, "files", "课程", "笔记.txt"), "只保存在本机");
  await fs.promises.writeFile(path.join(space, "index", "vectors.db"), Buffer.from([1, 2, 3, 4]));
  await fs.promises.writeFile(path.join(space, "backups", "ignored.txt"), "do not recurse");

  const backup = path.join(root, "space-backup.ppbackup");
  const created = await createEncryptedBackup({
    spaceRoot: space,
    backupDirectory: backup,
    password: "correct horse battery staple",
    metadata: { name: "我的私密空间", spaceId: "private-1" },
  });
  assert.equal(created.fileCount, 2);
  const headerText = await fs.promises.readFile(path.join(backup, "backup.json"), "utf8");
  assert.doesNotMatch(headerText, /笔记|只保存在本机|我的私密空间/);

  const restored = path.join(root, "restored");
  const result = await restoreEncryptedBackup({
    backupDirectory: backup,
    targetDirectory: restored,
    password: "correct horse battery staple",
  });
  assert.equal(result.fileCount, 2);
  assert.equal(result.metadata.name, "我的私密空间");
  assert.equal(await fs.promises.readFile(path.join(restored, "files", "课程", "笔记.txt"), "utf8"), "只保存在本机");
  assert.deepEqual(await fs.promises.readFile(path.join(restored, "index", "vectors.db")), Buffer.from([1, 2, 3, 4]));
  assert.equal(fs.existsSync(path.join(restored, "backups", "ignored.txt")), false);
});

test("wrong password and existing restore targets never overwrite data", async (t) => {
  const root = await temporaryDirectory(t);
  const space = path.join(root, "space");
  await fs.promises.mkdir(path.join(space, "files"), { recursive: true });
  await fs.promises.writeFile(path.join(space, "files", "secret.txt"), "secret");
  const backup = path.join(root, "backup.ppbackup");
  await createEncryptedBackup({ spaceRoot: space, backupDirectory: backup, password: "long-password-one" });

  await assert.rejects(
    readManifest(backup, "long-password-two"),
    /密码错误|已损坏/,
  );
  const existing = path.join(root, "existing");
  await fs.promises.mkdir(existing);
  await fs.promises.writeFile(path.join(existing, "keep.txt"), "keep");
  await assert.rejects(
    restoreEncryptedBackup({ backupDirectory: backup, targetDirectory: existing, password: "long-password-one" }),
    /恢复目标已经存在/,
  );
  assert.equal(await fs.promises.readFile(path.join(existing, "keep.txt"), "utf8"), "keep");
});

test("backup paths reject traversal", () => {
  assert.throws(() => safeRelativePath("../outside"), /不安全路径/);
  assert.throws(() => safeRelativePath("/absolute"), /无效路径/);
});
