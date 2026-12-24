"use client";

import { Bookmark, Check, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import styles from "./ChatMemory.module.css";

const url = "/api/v1/coach/memories";
type Preference = { content: string; goal_id: string | null };
type Saved = Preference & { id: string; revision: string; expires_at: string | null; updated_at: string };
type Preview = Preference & { previous: Saved | null };
type Evidence = Preference & { reason: string };
type Notice = { preview?: Preview; items?: Evidence[]; status?: string };

export function useMemoryNotices() {
  const [notices, set] = useState<Record<string, Notice>>({});
  function receive(id: string, event: string, data: Record<string, unknown>) {
    if (event === "memory_suggestion" || event === "memory_used") {
      const notice = event === "memory_suggestion" ? { preview: data as Preview } : { items: data.items as Evidence[] };
      set(old => ({ ...old, [id]: notice }));
    }
  }
  function render(id: string) {
    const notice = notices[id];
    if (!notice) return null;
    if (notice.preview) return <Editor preview={notice.preview} onDone={row =>
      set(old => ({ ...old, [id]: { status: row ? "已保存偏好" : "未保存" } }))} />;
    if (notice.status) return <small className={styles.meta} role="status">{notice.status}
      {notice.status === "已保存偏好" && <Link href="/studio/coach/memory">管理记忆</Link>}</small>;
    return <details className={styles.evidence}>
      <summary>本次参考了 {notice.items?.length} 条偏好</summary>
      {notice.items?.map((item, i) => <div key={i}><small>{scope(item)} · {item.reason}</small><div>{item.content}</div></div>)}
      <Link href="/studio/coach/memory">管理记忆</Link>
    </details>;
  }
  return { receive, render, evidence: (id: string) => notices[id]?.items ?? [] };
}

function scope(item: Preference) { return item.goal_id ? "仅当前项目" : "个人偏好 · 跨项目"; }
function expired(row: Saved) { return !!row.expires_at && Date.parse(row.expires_at) <= Date.now(); }
function date(value: string) { return new Date(value).toLocaleDateString("zh-CN"); }

export function Editor({ preview, editing = false, onDone }: {
  preview: Preview; editing?: boolean; onDone: (row?: Saved) => void;
}) {
  const { previous, goal_id } = preview;
  const [content, setContent] = useState(preview.content);
  const [days, setDays] = useState(previous && !expired(previous) ? "" : "90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      onDone(await api.put<Saved>(url, {
        content: content.trim(), goal_id, days: days === "" ? null : Number(days),
        revision: previous?.revision, confirmed: true,
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试");
    } finally { setBusy(false); }
  }
  return <div className={styles.editor}>
    <div className={styles.meta}><Bookmark size={15} /><strong>{editing ? "修正偏好" : previous ? "核对变更" : "待确认"}</strong>{scope(preview)}</div>
    {previous && <div className={styles.before}>原记录 · {previous.content}</div>}
    <textarea aria-label="偏好内容" rows={2} maxLength={160} disabled={busy} value={content} onChange={e => setContent(e.target.value)} />
    <div className={styles.actions}>
      <select aria-label="记忆有效期" disabled={busy} value={days} onChange={e => setDays(e.target.value)}>
        {previous && !expired(previous) && <option value="">保留原有效期</option>}
        <option value="30">30 天</option><option value="90">90 天</option><option value="0">长期有效</option>
      </select>
      <button type="button" disabled={busy} onClick={() => onDone()}>{editing ? "取消" : "不保存"}</button>
      <button type="button" className={styles.save} disabled={busy || content.trim().length < 2} onClick={save}>
        <Check size={14} />{busy ? "保存中…" : previous ? "确认替换" : "确认保存"}
      </button>
    </div>
    {error && <div role="alert">{error} <Link href="/studio/coach/memory">查看记忆</Link></div>}
  </div>;
}

export function ChatMemories({ goalId, goals }: { goalId: string; goals: { id: string; title: string }[] }) {
  const [data, setData] = useState<{items: Saved[]; enabled: boolean}>();
  const [edit, setEdit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, refresh] = useState(0);
  const [status, setStatus] = useState("");
  const { confirmAction } = useConfirmDialog();
  useEffect(() => {
    let active = true;
    setError("");
    api.get<{items: Saved[]; enabled: boolean}>(url).then(result => {
      if (active) setData(result);
    }).catch(() => { if (active) setError("对话记忆加载失败"); });
    return () => { active = false; };
  }, [reload]);
  const rows = data?.items.filter(row => !goalId || row.goal_id === goalId);
  async function forget(row: Saved) {
    if (!await confirmAction({title:"遗忘这条偏好？", description:"以后不会再从长期记忆中引用它。原始聊天记录会保留。", confirmLabel:"确认遗忘", tone:"danger"})) return;
    setBusy(true); setError("");
    try {
      await api.del(url + "/" + row.id + "?revision=" + encodeURIComponent(row.revision));
      setData(old => old && ({...old, items: old.items.filter(item => item.id !== row.id)}));
      setStatus("已遗忘这条偏好");
    } catch { setError("无法遗忘，请刷新后重试"); } finally { setBusy(false); }
  }
  return <section className={styles.list} aria-label="对话记忆">
    <h2><Bookmark size={18}/>对话记忆 <small>{rows?.length}</small></h2>
    <div className={styles.meta}>{data?.enabled === false ? "个性化已关闭，现有记忆不会用于回答。" : "在对话中说「请记住，我习惯上午写报告」，确认后才会保存。"}</div>
    <div role="status">{status || (!data && !error ? "正在读取…" : "")}</div>
    {error && <div role="alert">{error} <button onClick={() => {setEdit(""); refresh(n => n+1);}}>重新加载</button></div>}
    {rows?.map(row => edit === row.id ? <Editor key={row.revision} editing preview={{...row,previous:row}} onDone={updated => {
      setEdit("");
      if (updated) {
        setData(old => old && ({...old, items:old.items.map(r => r.id === row.id ? updated : r)}));
        setStatus("已更新偏好");
      }
    }}/> : <div className={styles.row} key={row.id}>
      <div><div className={styles.meta}>{row.goal_id ? goals.find(g => g.id === row.goal_id)?.title || "指定项目" : "个人偏好"}
        <span>{date(row.updated_at)} 确认</span><span>{expired(row) ? "已过期" : row.expires_at ? date(row.expires_at)+" 到期" : "长期有效"}</span></div>
        <strong>{row.content}</strong></div>
      <div className={styles.actions}>
        {data?.enabled && <button disabled={busy || !!edit} onClick={() => {setStatus(""); setEdit(row.id);}}><Pencil size={14}/>修正</button>}
        <button disabled={busy || !!edit} onClick={() => void forget(row)}><Trash2 size={14}/>遗忘</button>
      </div>
    </div>)}
  </section>;
}
