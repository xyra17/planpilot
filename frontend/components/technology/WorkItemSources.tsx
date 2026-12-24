"use client";

import { formatDisplayDate } from "@/lib/technology/displayDate";
import Link from "next/link";
import { ArrowUpRight, Download, FileText, FolderOpen, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { GUEST_NOTES, GUEST_RESOURCES } from "@/lib/technology/guestData";
import { PRODUCT_STORAGE_KEYS, readProductArray } from "@/lib/technology/productData";
import { productApi } from "@/lib/technology/productApi";

const PREVIEW_LIMIT = 5;

type SourceRow = { id: string | number; title: string; date?: string; goalId?: string | null };
type SourceState = { rows: SourceRow[] } | { error: true } | null;

function SourceList({ state, kind, href, onRetry }: {
  state: SourceState;
  kind: "notes" | "files";
  href: string;
  onRetry: () => void;
}) {
  const notes = kind === "notes";
  const Icon = notes ? FileText : FolderOpen;
  if (!state) return <p className="work-source-empty" role="status">正在加载…</p>;
  if ("error" in state) return <p className="work-source-empty" role="alert">
    {notes ? "工作记录加载失败" : "关联资料加载失败"} <button className="goal-work-quiet" type="button" onClick={onRetry}>重试</button>
  </p>;
  if (!state.rows.length) return <div className="work-panel-empty">
    <span><Icon size={23} aria-hidden="true" /></span>
    <strong>{notes ? "还没有记录" : "还没有关联资料"}</strong>
    <p>{notes ? "新建一条记录，记下沟通结果或会议决定。" : "在资料库中把文档、表格或网页关联到此事项。"}</p>
  </div>;

  return (
    <>
      <ul className="work-source-list">
        {state.rows.slice(0, PREVIEW_LIMIT).map((item) => (
          <li key={item.id}>
            <Link href={`${href}&${notes ? "noteId" : "fileId"}=${encodeURIComponent(item.id)}&from=work-item`}>
              <Icon size={16} aria-hidden="true" />
              <span title={item.title}>{item.title || "无标题工作记录"}</span>
              {item.date && <small>{formatDisplayDate(item.date)}</small>}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      {state.rows.length > PREVIEW_LIMIT && <Link className="goal-work-quiet work-source-more" href={`${href}&from=work-item`}>查看全部{notes ? "工作记录" : "关联资料"}<ArrowUpRight size={14} aria-hidden="true" /></Link>}
    </>
  );
}

export default function WorkItemSources({ goalId, authenticated, canImportIma }: {
  goalId: string;
  authenticated: boolean;
  canImportIma: boolean;
}) {
  const [files, setFiles] = useState<SourceState>(null);
  const [notes, setNotes] = useState<SourceState>(null);
  const [fileAttempt, setFileAttempt] = useState(0);
  const [noteAttempt, setNoteAttempt] = useState(0);
  const query = `goalId=${encodeURIComponent(goalId)}`;
  const notesHref = `/studio/work/notes?${query}`;
  const filesHref = `/studio/work/knowledge?${query}`;

  useEffect(() => {
    if (!authenticated) {
      setNotes({ rows: readProductArray<SourceRow>(PRODUCT_STORAGE_KEYS.notes, [...GUEST_NOTES]).filter((note) => note.goalId === goalId) });
      return;
    }
    let active = true;
    setNotes(null);
    void productApi.listNotes(goalId).then((result) => {
      if (!active) return;
      const rows = [...result].sort((a, b) =>
        (b.date || b.createdAt || "").localeCompare(a.date || a.createdAt || "") ||
        (b.updatedAt || b.createdAt || "").localeCompare(a.updatedAt || a.createdAt || ""));
      setNotes({ rows });
    }).catch(() => { if (active) setNotes({ error: true }); });
    return () => { active = false; };
  }, [authenticated, goalId, noteAttempt]);

  useEffect(() => {
    if (!authenticated) {
      setFiles({ rows: GUEST_RESOURCES.filter((file) => file.goalIds.some((id) => id === goalId)).map((file) => ({ id: file.id, title: file.name })) });
      return;
    }
    let active = true;
    setFiles(null);
    void productApi.listKnowledgeFiles({ goalId, limit: PREVIEW_LIMIT + 1 }).then((result) => {
      if (active) setFiles({ rows: result.map((file) => ({ id: file.id, title: file.name, date: file.uploadDate })) });
    }).catch(() => { if (active) setFiles({ error: true }); });
    return () => { active = false; };
  }, [authenticated, fileAttempt, goalId]);

  return (
    <div className="work-item-sources tech-goals-page">
      <section className="work-source-section goal-insight-panel" aria-labelledby="work-item-notes-title">
        <div className="work-section-heading">
          <h2 id="work-item-notes-title">工作记录</h2>
          <Link href={`${notesHref}&create=1&from=work-item`} className="primary-action goals-panel-create"><Plus size={16} aria-hidden="true" />新建记录</Link>
        </div>
        <SourceList state={notes} kind="notes" href={notesHref} onRetry={() => setNoteAttempt((attempt) => attempt + 1)} />
      </section>

      <section className="work-source-section goal-insight-panel" aria-labelledby="work-item-files-title">
        <div className="work-section-heading">
          <h2 id="work-item-files-title">关联资料</h2>
          {canImportIma && <Link className="goal-work-quiet work-source-import" href={`${filesHref}&import=ima&from=work-item`}><Download size={14} aria-hidden="true" />从 ima 导入</Link>}
          <Link href={`${filesHref}&from=work-item`} className="primary-action goals-panel-create">打开资料库<ArrowUpRight size={14} aria-hidden="true" /></Link>
        </div>
        <SourceList state={files} kind="files" href={filesHref} onRetry={() => setFileAttempt((attempt) => attempt + 1)} />
      </section>
    </div>
  );
}
