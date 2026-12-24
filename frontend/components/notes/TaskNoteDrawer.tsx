"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/technology/AuthProvider";
import { getIsoDateForTimezone } from "@/lib/technology/dayScheduler";
import { GUEST_NOTES } from "@/lib/technology/guestData";
import { PRODUCT_STORAGE_KEYS, readProductArray, writeProductArray } from "@/lib/technology/productData";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import TiptapEditor from "./TiptapEditor";
import type { KnowledgeNote } from "@/lib/knowledge-context";
import type { Task } from "@/lib/tasks-context";

interface TaskNoteDrawerProps {
  task: Task | null;
  onClose: () => void;
}

export default function TaskNoteDrawer({ task, onClose }: TaskNoteDrawerProps) {
  const { status, user } = useAuth();
  if (!task || status === "loading") return null;
  return <TaskNoteSession key={JSON.stringify([user?.id, task.id])} task={task} guest={status === "unauthenticated"} onClose={onClose} />;
}

type LocalNote = { id: string | number; taskId?: string; goalId?: string | null; content: string; title: string };
function localNotes() {
  return readProductArray<LocalNote>(PRODUCT_STORAGE_KEYS.notes, [...GUEST_NOTES]);
}

function TaskNoteSession({ task, guest, onClose }: { task: Task; guest: boolean; onClose: () => void }) {
  const router = useRouter();
  const [content, setContent] = useState("");
  const [phase, setPhase] = useState<"loading" | "loadError" | "ready" | "dirty" | "saving" | "saved" | "saveError">("loading");
  const [attempt, setAttempt] = useState(0);
  const noteId = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      setPhase("loading");
      try {
        const note = guest
          ? localNotes().find((item) => item.taskId === task.id && item.goalId === task.goalId)
          : (await api.get<KnowledgeNote[]>(`/api/v1/knowledge/notes?task_id=${encodeURIComponent(task.id)}&note_type=task_note`))[0];
        if (!active) return;
        noteId.current = note ? String(note.id) : null;
        setContent(note?.content ?? "");
        setPhase("ready");
      } catch {
        if (active) setPhase("loadError");
      }
    }
    void load();
    return () => { active = false; };
  }, [attempt, guest, task.id, task.goalId]);

  async function saveChanges() {
    const title = `${task.title} — 笔记`;
    while (pending.current !== null) {
      const html = pending.current;
      pending.current = null;
      setPhase("saving");
      try {
        if (guest) {
          const notes = localNotes();
          const existing = notes.find((item) => String(item.id) === noteId.current);
          const now = new Date().toISOString();
          const next = {
            id: noteId.current ?? crypto.randomUUID(), title, taskId: task.id, goalId: task.goalId,
            goal: task.goalTitle, date: getIsoDateForTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone), createdAt: now, ...existing,
            updatedAt: now, content: html, contentFormat: "html",
          };
          writeProductArray(PRODUCT_STORAGE_KEYS.notes, [next, ...notes.filter((item) => item !== existing)]);
          noteId.current = String(next.id);
        } else if (noteId.current) {
          await api.patch(`/api/v1/knowledge/notes/${noteId.current}`, { content: html });
        } else {
          const note = await api.post<KnowledgeNote>("/api/v1/knowledge/notes", {
            taskId: task.id, goalId: task.goalId ?? null, content: html, noteType: "task_note", title,
          });
          noteId.current = note.id;
        }
        setPhase("saved");
      } catch {
        pending.current ??= html;
        setPhase("saveError");
        return false;
      }
    }
    return true;
  }

  function flush() {
    clearTimeout(timer.current);
    if (!saving.current) saving.current = saveChanges().finally(() => { saving.current = null; });
    return saving.current;
  }

  useEffect(() => () => {
    if (timer.current && pending.current !== null) void flush();
  // Each session is scoped to a single task and account.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function leave(openNotes = false) {
    if (leaving) return;
    setLeaving(true);
    if (!await flush()) { setLeaving(false); return; }
    if (openNotes) {
      const query = new URLSearchParams({ goalId: task.goalId, from: "work-item" });
      if (noteId.current) query.set("noteId", noteId.current);
      router.push(`/studio/work/notes?${query}`);
    }
    onClose();
  }

  return (
    <>
      {/* 遮罩 */}
      <div className="fixed inset-0 z-40 bg-black/10" onClick={() => void leave()} />

      {/* 抽屉 */}
      <div role="dialog" aria-modal="true" aria-label="任务笔记" className="journal-dialog fixed right-0 top-0 bottom-0 z-50 w-[420px] max-w-full bg-white shadow-2xl flex flex-col">
        {/* 头部 */}
        <div className="flex items-center gap-3 px-5 max-sm:pl-14 py-4 border-b border-gray-100">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-gray-400 mb-0.5">任务笔记</p>
            <p className="text-sm font-medium text-gray-800 truncate">{task.title}</p>
          </div>
          <button aria-label="关闭任务笔记" onClick={() => void leave()} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400">
            <X size={16} />
          </button>
        </div>

        {/* 编辑区 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {phase === "loadError" ? (
            <div role="alert">笔记加载失败，<button onClick={() => setAttempt((value) => value + 1)}>重新加载</button></div>
          ) : phase === "loading" ? (
            <div className="flex items-center justify-center h-32 text-gray-400 text-sm">加载中…</div>
          ) : (
            <TiptapEditor
              key={task.id}
              content={content}
              onChange={(html) => {
                setContent(html);
                pending.current = html;
                setPhase("dirty");
                clearTimeout(timer.current);
                timer.current = setTimeout(() => void flush(), 800);
              }}
              placeholder="记录任务相关的笔记、疑问、心得…"
              className="h-full min-h-[200px] [&_.ProseMirror]:min-h-full"
            />
          )}
        </div>

        {/* 底部提示 */}
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-gray-100">
          <div role="status" className="text-xs text-gray-500">
            {phase === "saveError" ? <>保存失败 <button onClick={() => void flush()}>重试</button>
              <button className="ml-2" onClick={() => { pending.current = null; onClose(); }}>放弃更改</button></>
              : phase === "saving" || phase === "dirty" ? "正在保存…"
              : phase === "saved" ? (guest ? "已保存到本机" : "已保存")
              : guest ? "自动保存到本机" : "自动保存至工作记录"}
          </div>
          <button disabled={leaving} onClick={() => void leave(true)} className="text-xs font-medium" style={{ color: "var(--accent)" }}>打开笔记页面</button>
        </div>
      </div>
    </>
  );
}
