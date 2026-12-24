"use client";

import { ArchiveRestore, ChevronDown, Download, History, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import styles from "./WorkspaceBackup.module.css";

type Row = { name: string; size: number; created: number };
const dateTime = (ms: number) => new Date(ms).toLocaleString("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

export function WorkspaceBackup() {
  const [rows, setRows] = useState<Row[]>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const result = await window.planpilotDesktop?.workspaceBackup?.("list");
      if (result?.rows) {
        setRows(result.rows);
        setFailed(Boolean(result.failed));
      }
    } catch {
      setRows([]);
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  if (!rows) return null;

  async function act(action: "export" | "restore", name?: string) {
    setBusy(action);
    setNotice("");
    try {
      const result = await window.planpilotDesktop?.workspaceBackup?.(action, name);
      if (result) setNotice(action === "export" ? "已导出加密备份。" : "已确认，正在重新启动…");
    } catch {
      setNotice(action === "export" ? "导出失败，请检查可用空间和保存位置。" : "无法恢复。请检查文件是否完整，且来自当前工作区和相同数据版本。");
    } finally {
      setBusy("");
    }
  }

  return <article className={`settings-card settings-task-card ${styles.card}`} id="settings-backups">
    <header className="settings-compact-section-header">
      <span className="settings-compact-section-icon"><History size={18} /></span>
      <div className="settings-compact-section-copy">
        <h2>工作区备份</h2>
        <p>{failed ? "自动备份未完成，请检查磁盘空间后重试。" : rows.length ? "最近备份 " + dateTime(rows[0].created) : "尚无本机备份"} · 保留近 7 天</p>
      </div>
      <button type="button" className="settings-section-collapse" aria-controls="backup-list" aria-expanded={open}
        onClick={() => { if (!open) void refresh(); setOpen(!open); }}>
        <span>{open ? "收起" : "管理备份"}</span><ChevronDown size={16} />
      </button>
    </header>
    {open && <div id="backup-list" className={`privacy-data-actions ${styles.body}`} aria-busy={Boolean(busy)}>
      <p>工作台运行时每天自动保存一次，包含数据库和上传文件。导出的加密文件仅能在保留原密钥的同一工作区恢复，不含模型配置和未同步的本机缓存。</p>
      <div className={styles.actions}>
        <button type="button" disabled={!!busy} onClick={() => void act("export")}><Download size={15} />{busy === "export" ? "导出中…" : "导出当前备份"}</button>
        <button type="button" disabled={!!busy} onClick={() => void act("restore")}><ArchiveRestore size={15} />从文件恢复</button>
        {failed && <button type="button" onClick={() => void refresh()}>重新读取</button>}
      </div>
      <div role="status">{busy === "restore" ? "正在核对备份…" : notice}</div>
      {rows.map(row => <div key={row.name} className="privacy-data-row">
        <div><strong>{dateTime(row.created)}</strong><p>{row.name.startsWith("before-") ? "恢复前备份" : "自动备份"} · {Math.max(1, Math.round(row.size / 1024))} KB</p></div>
        <button type="button" disabled={!!busy} aria-label={`预览恢复 ${row.name}`} onClick={() => void act("restore", row.name)}><RotateCcw size={14} />预览恢复</button>
      </div>)}
    </div>}
  </article>;
}
