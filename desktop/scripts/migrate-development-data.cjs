const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const desktopRoot = path.resolve(__dirname, "..");
const sourceRoot = path.resolve(process.argv[2] || path.join(desktopRoot, ".."));
const manifest = JSON.parse(fs.readFileSync(path.join(desktopRoot, "local-stack", "runtime-manifest.json"), "utf8"));
const userDataRoot = path.join(os.homedir(), "Library", "Application Support", "planpilot-desktop");
const runtimeRoot = path.join(userDataRoot, "local-runtime");
const runtimeDir = path.join(runtimeRoot, manifest.runtimeVersion);
const composePath = path.join(runtimeDir, "compose.yml");
const envPath = path.join(runtimeRoot, ".env");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = path.join(desktopRoot, "release", "migration-backups", stamp);
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false, ...options });
  if (result.status !== 0) process.exit(result.status || 1);
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: false });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout).trim());
  return result.stdout.trim();
}

function dump(container, target) {
  const descriptor = fs.openSync(target, "w", 0o600);
  const result = spawnSync("docker", ["exec", container, "pg_dump", "-U", "planpilot", "-d", "planpilot", "--format=custom", "--no-owner", "--no-privileges"], { stdio: ["ignore", descriptor, "inherit"], shell: false });
  fs.closeSync(descriptor);
  if (result.status !== 0) process.exit(result.status || 1);
}

function compose(...args) {
  run("docker", ["compose", "--project-name", manifest.composeProject, "--env-file", envPath, "--file", composePath, ...args], { cwd: runtimeDir });
}

if (!fs.existsSync(composePath) || !fs.existsSync(envPath)) {
  throw new Error("桌面本地运行时尚未安装，请先在桌面端完成一次一键启动。");
}

const sourceUsers = Number(capture("docker", ["exec", "planpilot-postgres-1", "psql", "-U", "planpilot", "-d", "planpilot", "-Atc", "select count(*) from users"]));
if (!Number.isFinite(sourceUsers) || sourceUsers < 1) throw new Error("开发数据库没有可迁移用户，已停止。");

console.log(`Backup directory: ${backupDir}`);
dump("planpilot-desktop-local-postgres-1", path.join(backupDir, "desktop-before.dump"));
dump("planpilot-postgres-1", path.join(backupDir, "development-source.dump"));
run("docker", ["run", "--rm", "-v", "planpilot-desktop-local_backend_uploads:/data:ro", "redis:7-alpine", "tar", "-czf", "-", "-C", "/data", "."], { stdio: ["ignore", fs.openSync(path.join(backupDir, "desktop-uploads-before.tar.gz"), "w", 0o600), "inherit"] });

compose("stop", "frontend", "api", "worker", "beat");
const sourceDump = fs.openSync(path.join(backupDir, "development-source.dump"), "r");
const restore = spawnSync("docker", ["exec", "-i", "planpilot-desktop-local-postgres-1", "pg_restore", "-U", "planpilot", "-d", "planpilot", "--clean", "--if-exists", "--no-owner", "--no-privileges"], { stdio: [sourceDump, "inherit", "inherit"], shell: false });
fs.closeSync(sourceDump);
if (restore.status !== 0) process.exit(restore.status || 1);

const sourceUploads = path.join(sourceRoot, "backend", "uploads");
if (fs.existsSync(sourceUploads)) {
  run("docker", ["run", "--rm", "-v", `${sourceUploads}:/source:ro`, "-v", "planpilot-desktop-local_backend_uploads:/target", "redis:7-alpine", "sh", "-c", "cp -a /source/. /target/"]);
}
compose("run", "--rm", "migrate");
compose("up", "-d", "--no-build", "--remove-orphans");

const migratedUsers = capture("docker", ["exec", "planpilot-desktop-local-postgres-1", "psql", "-U", "planpilot", "-d", "planpilot", "-Atc", "select count(*) from users"]);
const migratedAdmins = capture("docker", ["exec", "planpilot-desktop-local-postgres-1", "psql", "-U", "planpilot", "-d", "planpilot", "-Atc", "select count(*) from users where is_admin"]);
console.log(`Migration complete: users=${migratedUsers}, admins=${migratedAdmins}`);
