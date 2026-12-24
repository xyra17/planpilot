const path = require("node:path");
const fs = require("node:fs");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);

function installBackups({ app, dialog, ipcMain, runtime, trusted, window }) {
  let busy = false, failed = false;
  const run = async (...args) => {
    const { stdout } = await exec(path.join(runtime.root, "python/bin/python"),
      ["-IB", path.join(runtime.root, "workspace_backup.py"), ...args],
      { cwd: runtime.data, timeout: 180000 });
    return JSON.parse(stdout);
  };
  const daily = async () => {
    if (busy || runtime.stopping) return;
    try { await run("daily"); failed = false; } catch { failed = true; }
  };
  void daily();
  setInterval(daily, 3600000).unref();
  ipcMain.handle("desktop:workspace-backup", async (event, action, name) => {
    if (!trusted(event)) return null;
    if (action === "list") return { rows: await run("list"), failed };
    if (busy) throw Error("正在处理备份");
    busy = true;
    try {
      const filters = [{ name: "PlanPilot 工作区", extensions: ["ppbackup"] }];
      if (action === "export") {
        const result = await dialog.showSaveDialog(window(), {filters, defaultPath: "PlanPilot-" + Date.now() + ".ppbackup"});
        if (result.canceled || !trusted(event)) return null;
        const file = result.filePath;
        const dir = fs.realpathSync(path.dirname(file)) + path.sep;
        if (!file.endsWith(".ppbackup") || dir.startsWith(fs.realpathSync(app.getPath("userData")) + path.sep))
          throw Error("请另选位置");
        return await run("export", file);
      }
      if (action !== "restore") return null;
      if (name === undefined) {
        const picked = await dialog.showOpenDialog(window(), {filters, properties:["openFile"]});
        if (picked.canceled || !trusted(event)) return null;
        name = picked.filePaths[0];
      } else if (typeof name !== "string" || !/^(daily|before)-\d{4}-\d\d-\d\d(?:-\d{12})?\.ppbackup$/.test(name)) return null;
      const data = await run("preview", name);
      if (!trusted(event)) return null;
      const c = data.counts;
      const { response } = await dialog.showMessageBox(window(), {
        type:"warning", message:"恢复工作区并重新启动？",
        detail: new Date(data.created).toLocaleString("zh-CN") + " 的备份包含 " + c.goals + " 个事项、" + c.tasks +
          " 个任务、" + c.coach_conversations + " 个会话和 " + c.knowledge_items +
          " 份资料。\n\n将替换当前数据库和上传文件，清除本机网页缓存。请先保存编辑。恢复前会自动备份当前工作区。",
        buttons:["取消","恢复并重启"], defaultId:0, cancelId:0, noLink:true,
      });
      if (response !== 1 || !trusted(event)) return null;
      await run("confirm");
      app.relaunch();
      app.quit();
      return true;
    } catch {
      throw Error("备份操作失败");
    } finally {
      await fs.promises.unlink(path.join(runtime.data,"../DailyBackups/.preview")).catch(()=>{});
      busy = false;
    }
  });
}
module.exports = { installBackups };
