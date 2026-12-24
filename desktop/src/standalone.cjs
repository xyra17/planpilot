const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

class Standalone {
  constructor(root, userData, onFailure) {
    this.root = root;
    this.data = path.join(userData, "Workspace");
    this.onFailure = onFailure;
  }

  async start(session) {
    fs.mkdirSync(this.data, { recursive: true, mode: 0o700 });
    const log = path.join(this.data, "startup.log");
    const fd = fs.openSync(log, "w", 0o600);
    try {
      this.child = spawn(path.join(this.root, "python/bin/python"),
        ["-IB", path.join(this.root, "launch.py")], {
          cwd: this.data, stdio: ["pipe", "pipe", fd],
          env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
        });
    } finally {
      fs.closeSync(fd);
    }
    const error = new Error(`本机工作台启动失败，请检查 38472 至 38475 端口是否被占用。日志位于 ${log}`);
    this.closed = new Promise(resolve => this.child.once("close", resolve));
    const { url, token, cookies, restored } = await new Promise((resolve, reject) => {
      this.child.once("error", reject);
      this.closed.then(() => {
        if (this.url && !this.stopping) this.onFailure(error);
        reject(error);
      });
      createInterface({ input: this.child.stdout }).once("line", line => {
        try { resolve(JSON.parse(line)); } catch { reject(error); }
      });
    });
    if (restored === "restored") {
      await session.clearStorageData({origin: new URL(url).origin, storages:["localstorage","indexdb","cachestorage"]});
    }
    this.url = url;
    const origin = new URL(url).origin;
    session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders;
      if (details.url.startsWith(origin + "/api/backend/")) headers["X-PlanPilot-Local"] = token;
      callback({ requestHeaders: headers });
    });
    for (const [name, value] of Object.entries(cookies)) {
      await session.cookies.set({ url: origin, name, value, path: "/", httpOnly: name !== "pp_csrf", sameSite: "lax" });
    }
    return restored;
  }

  async stop() {
    this.stopping = true;
    this.child?.stdin.end();
    await this.closed;
  }
}

module.exports = { Standalone };
