"use client";

import { useMemoryNotices } from "@/components/technology/ChatMemory";

import Image from "next/image";
import Link from "next/link";
import { ArrowUp, CalendarDays, ListChecks, Sparkles, ArrowUpRight, Check, ChevronRight, FilePenLine, Minus, Moon, Pin, Plus, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { useAuth } from "@/components/technology/AuthProvider";
import { getIsoDateForTimezone } from "@/lib/technology/dayScheduler";
import { plainTextNoteToHtml } from "@/lib/technology/noteContent";
import { productApi, streamAgentMessage, type ApiTask, type CoachArchiveMessage } from "@/lib/technology/productApi";
import { saveCompletion, watchCompletion } from "@/lib/technology/taskCompletion";
import styles from "./quick-workbench.module.css";

const tabs = [
  { id: "today", label: "今日待办", path: "/studio/work#today-plan" },
  { id: "notes", label: "快速记录", path: "/studio/work/notes" },
  { id: "coach", label: "AI 助手", path: "/studio/coach" },
] as const;

type Tab = (typeof tabs)[number];
type Appearance = "light" | "dark";
const appearanceKey = "planpilot-quick-workbench-appearance";

export default function QuickWorkbenchPage() {
  const { user, status } = useAuth();
  return <QuickWorkbench key={user?.id ?? status} userId={user?.id} authStatus={status} timezone={user?.timezone} />;
}

function QuickWorkbench({ userId, authStatus, timezone }: {
  userId?: string;
  authStatus: "loading" | "authenticated" | "unauthenticated";
  timezone?: string;
}) {
  const [active, setActive] = useState<Tab>(tabs[0]);
  const [appearance, setAppearance] = useState<Appearance>();
  const [hasWindowControls, setHasWindowControls] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [completionError, setCompletionError] = useState("");
  const [pending, setPending] = useState<Set<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const [taskError, setTaskError] = useState(false);
  const [taskRefresh, setTaskRefresh] = useState(0);
  const [note, setNote] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [noteStatus, setNoteStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [question, setQuestion] = useState("");
  const memoryNotices = useMemoryNotices();
  const [messages, setMessages] = useState<CoachArchiveMessage[]>([]);
  const [chatError, setChatError] = useState("");
  const [needsMain, setNeedsMain] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [windowError, setWindowError] = useState("");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const sessionId = useRef("");
  const request = useRef<AbortController | null>(null);
  const noteInFlight = useRef(false);

  useEffect(() => {
    const saved = localStorage.getItem(appearanceKey);
    const workspaceTheme = localStorage.getItem("planpilot-surface-theme");
    setAppearance(saved === "light" || saved === "dark" ? saved : workspaceTheme
      ? workspaceTheme === "dark" ? "dark" : "light"
      : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setHasWindowControls(Boolean(window.planpilotDesktop?.controlQuickWorkbench));
  }, []);

  useEffect(() => {
    if (!userId) return;
    let current = true;
    let generation = 0;
    const refresh = () => {
      const id = ++generation;
      const date = getIsoDateForTimezone(timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
      setTaskError(false);
      void productApi.listTasks(date).then((rows) => {
        if (current && id === generation) setTasks(rows.filter((task) => task.status !== "skipped" && task.status !== "abandoned"));
      }).catch(() => {
        if (current && id === generation) {
          setTaskError(true);
          setTasks(null);
        }
      });
    };
    refresh();
    const unsubscribe = watchCompletion(userId, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      unsubscribe?.();
      window.removeEventListener("focus", refresh);
    };
  }, [userId, timezone, taskRefresh]);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (active.id === "coach" && transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [active.id, messages]);

  const unfinished = tasks?.filter(task => !task.done && task.status !== "completed") ?? [];
  const completed = tasks?.filter(task => task.done || task.status === "completed") ?? [];

  async function toggle(task: ApiTask, done: boolean) {
    if (!userId || inFlight.current.has(task.id)) return;
    inFlight.current.add(task.id);
    setPending(new Set(inFlight.current));
    setCompletionError("");
    try {
      const updated = await saveCompletion(userId, task.id, done);
      setTasks(rows => rows?.map(row => row.id === task.id ? updated : row) ?? null);
      setTaskRefresh(version => version + 1);
    } catch {
      setCompletionError("任务状态未保存，请重新勾选。");
    } finally {
      inFlight.current.delete(task.id);
      setPending(new Set(inFlight.current));
    }
  }

  function taskRow(task: ApiTask) {
    const done = task.done || task.status === "completed";
    return <li key={task.id} data-done={done}>
      <button type="button" role="checkbox" aria-checked={done}
        aria-label={task.title} disabled={pending.has(task.id)}
        className={styles.check} onClick={() => void toggle(task, !done)}>
        <span>{done && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
      </button>
      <div className={styles.taskCopy}>
        <strong>{task.title}</strong>
        {task.goalTitle && <small>{task.goalTitle}</small>}
      </div>
    </li>;
  }

  function changeAppearance(mode: Appearance) {
    setAppearance(mode);
    localStorage.setItem(appearanceKey, mode);
  }

  async function changeWindow(action: "pin" | "collapse" | "expand" | "close") {
    setWindowError("");
    const control = window.planpilotDesktop?.controlQuickWorkbench;
    try {
      if (control) {
        const state = await control(action);
        if (action === "pin") setPinned(state);
      } else if (action === "close") {
        if (window.opener) window.close();
        else window.location.assign("/studio/work");
      }
      if (action === "collapse" || action === "expand") setCollapsed(action === "collapse");
    } catch {
      setWindowError("窗口操作失败，请重试。");
    }
  }

  async function openMain(tab: Tab) {
    const control = window.planpilotDesktop?.controlQuickWorkbench;
    if (control) {
      try {
        if (await control(tab.id)) return;
      } catch {
        // The page link is available when the native window is no longer connected.
      }
    }
    try {
      if (window.opener && !window.opener.closed && window.opener.location.origin === window.location.origin) {
        window.opener.location.assign(tab.path);
        window.opener.focus();
        return;
      }
    } catch {
      // The opener can move to a different site after launching the window.
    }
    window.location.assign(tab.path);
  }

  async function saveNote() {
    const content = note.trim();
    if (!userId || !content || noteInFlight.current) return;
    noteInFlight.current = true;
    setSaving(true);
    setNoteStatus("");
    try {
      const title = Array.from(content.split("\n")[0]).slice(0, 48).join("");
      await productApi.createNote({ goalId: null, title, content: plainTextNoteToHtml(content), noteType: "quick_note" });
      setSavedNote(content);
      setNote("");
      setNoteStatus("已保存到工作记录");
    } catch {
      setNoteStatus("保存失败，请重试。");
    } finally {
      noteInFlight.current = false;
      setSaving(false);
    }
  }

  async function sendQuestion(value: string) {
    const message = value.trim();
    if (!userId || !message || request.current) return;

    const now = new Date().toISOString();
    const userMessage: CoachArchiveMessage = { id: crypto.randomUUID(), role: "user", content: message, created_at: now };
    const assistantMessage: CoachArchiveMessage = { id: crypto.randomUUID(), role: "assistant", content: "", created_at: now };
    const thread = [...messages.filter((item) => item.content), userMessage];
    sessionId.current ||= crypto.randomUUID();
    const controller = new AbortController();
    request.current = controller;
    setMessages([...thread, assistantMessage]);
    setQuestion("");
    setChatError("");
    setNeedsMain(false);
    setStreaming(true);

    let reply = "";
    try {
      let preferences;
      try {
        const key = `planpilot:pilo-preferences:${userId}`;
        const raw = window.localStorage.getItem(key + ":pending") ? window.localStorage.getItem(key) : null;
        if (raw) preferences = JSON.parse(raw);
      } catch { /* The server resolves the signed-in account's saved preferences. */ }
      await streamAgentMessage({ message, session_id: sessionId.current, pilo_preferences: preferences }, ({ event, data }) => {
        memoryNotices.receive(assistantMessage.id, event, data);
        if (event === "error") throw new Error(typeof data.message === "string" ? data.message : "AI 助手暂时无法回答。");
        if (event === "action_run") {
          setNeedsMain(true);
          return;
        }
        if (event === "token" && typeof data.text === "string") {
          reply += data.text;
          const content = reply;
          setMessages([...thread, { ...assistantMessage, content }]);
        }
      }, controller.signal);
      if (reply.trim() && !controller.signal.aborted) {
        const first = thread[0];
        try {
          await productApi.saveCoachConversation({
            id: sessionId.current, session_id: sessionId.current, goal_id: null, goal_title: "跨目标对话",
            title: Array.from(first.content).slice(0, 48).join(""), summary: "", pilo_feedback: "",
            messages: [...thread, { ...assistantMessage, content: reply }], association: "QuickDesk",
            is_favorite: false, created_at: first.created_at ?? now, updated_at: now,
          });
        } catch {
          if (!controller.signal.aborted) setChatError("对话暂时无法同步到历史记录。");
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) setChatError(error instanceof Error ? error.message : "AI 助手暂时无法回答。");
    } finally {
      if (!controller.signal.aborted) {
        if (!reply) setMessages(thread);
        setStreaming(false);
      }
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <main className={styles.window} data-appearance={appearance}>
      <header className={styles.chrome}>
        <div className={styles.brand}>
          <Image src="/pilo/outfits/pilo-glasses.webp" alt="Pilo" width={42} height={42} className={styles.pilo} priority />
          <div><h1>QuickDesk</h1><small>{new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short", timeZone: timezone }).format(new Date())}</small></div>
        </div>
        <div className={styles.windowActions} aria-label="窗口操作">
          {hasWindowControls && <button type="button" aria-label="置顶" aria-pressed={pinned} title="置顶" onClick={() => void changeWindow("pin")}><Pin size={15} /></button>}
          <button type="button" aria-label={collapsed ? "展开窗口" : "收起窗口"} aria-expanded={!collapsed} onClick={() => void changeWindow(collapsed ? "expand" : "collapse")}>
            {collapsed ? <Plus size={16} /> : <Minus size={16} />}
          </button>
          <button type="button" aria-label="在主窗口打开" title="在主窗口打开" onClick={() => void openMain(active)}><ArrowUpRight size={16} /></button>
          <button type="button" aria-label="关闭 QuickDesk" title="关闭 QuickDesk" onClick={() => void changeWindow("close")}><X size={15} /></button>
        </div>
      </header>
      {!collapsed && <>
        <nav className={styles.tabs} role="tablist" aria-label="QuickDesk">
          {tabs.map((tab, index) => <button
            key={tab.id}
            type="button"
            role="tab"
            id={`quick-tab-${tab.id}`}
            aria-selected={active.id === tab.id}
            aria-controls="quick-content"
            tabIndex={active.id === tab.id ? 0 : -1}
            onClick={() => setActive(tab)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const offset = event.key === "ArrowRight" ? 1 : -1;
              const next = tabs[(index + offset + tabs.length) % tabs.length];
              setActive(next);
              document.getElementById(`quick-tab-${next.id}`)?.focus();
            }}
          >{tab.id === "today" ? <ListChecks size={14} /> : tab.id === "notes" ? <FilePenLine size={14} /> : <Sparkles size={14} />}{tab.label}</button>)}
        </nav>
        <section className={styles.pane} id="quick-content" role="tabpanel" aria-labelledby={`quick-tab-${active.id}`}>
          {!userId ? <p className={styles.notice}>{authStatus === "loading" ? "正在连接工作台…" : <Link href="/login?next=%2Fquick-workbench">登录后使用 QuickDesk</Link>}</p>
          : active.id === "today" ? <>
            <div className={styles.scroll}>
              {taskError ? <p role="alert" className={styles.notice}>待办暂时无法加载。<button type="button" onClick={() => setTaskRefresh((version) => version + 1)}>重试</button></p>
                : !tasks ? <p className={styles.notice}>正在读取今日待办…</p>
                : tasks.length === 0 ? <div className={styles.empty}>
                    <Image className={styles.rest} alt="" width={96} height={96}
                      src={appearance === "dark" ? "/pilo/life/nap/03.png" : "/pilo/life/tea-break/03.png"} />
                    <strong>今天暂无待办任务</strong>
                    <button type="button" onClick={() => void openMain(tabs[0])}>打开今日工作<ArrowUpRight size={14} /></button>
                  </div>
                : <>
                  {unfinished.length > 0 && <ul className={styles.tasks}>{unfinished.map(taskRow)}</ul>}
                  {completed.length > 0 && <details className={styles.finished}>
                    <summary><ChevronRight size={14} aria-hidden="true" />已完成 {completed.length} 项</summary>
                    <ul className={styles.tasks}>{completed.map(taskRow)}</ul>
                  </details>}
                </>}
            </div>
            {completionError && <p className={styles.notice} role="alert">{completionError}</p>}
          </> : active.id === "notes" ? <>
            <form className={styles.editor} onSubmit={(event) => { event.preventDefault(); void saveNote(); }}>
              <div className={styles.noteHeading}>
                <FilePenLine size={15} />工作记录
                <time>{new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short", timeZone: timezone }).format(new Date())}</time>
              </div>
              {savedNote && !note && <details className={styles.previous}>
                <summary>上一条 · {savedNote}</summary><p>{savedNote}</p>
              </details>}
              <textarea ref={noteRef} aria-label="快速记录内容" placeholder="记下结论、卡点或下一步…" maxLength={500} value={note} readOnly={saving}
                onChange={(event) => { setNote(event.target.value); setNoteStatus(""); }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void saveNote();
                  }
                }} />
              <div className={styles.noteBar}>
                {noteStatus ? <small role="status">{noteStatus}</small> : <small>{note.length} / 500</small>}
                <button type="submit" className={styles.primary} title="保存记录 (⌘ Enter)" disabled={!note.trim() || saving}>{saving ? "保存中…" : "保存记录"}</button>
              </div>
            </form>
          </> : <>
            <div className={`${styles.scroll} ${styles.transcript}`} ref={transcriptRef} aria-live="polite">
              {!messages.length && <div className={styles.suggestions}>
                <strong><Sparkles size={17} />想先看看什么？</strong>
                <button type="button" onClick={() => void sendQuestion("今天先做什么？")}><ListChecks size={16} />今天先做什么？<ArrowUpRight size={14} /></button>
                <button type="button" onClick={() => void sendQuestion("请梳理本周工作进度和接下来需要跟进的事项。")}><CalendarDays size={16} />梳理本周进度<ArrowUpRight size={14} /></button>
              </div>}
              {messages.map((message) => message.role === "user"
                ? <p className={styles.message} key={message.id}>{message.content}</p>
                : message.content ? <div className={styles.answer} key={message.id}><ReactMarkdown>{message.content}</ReactMarkdown>{memoryNotices.render(message.id)}</div> : null)}
              {streaming && <p className={styles.notice}>正在回答…</p>}
              {chatError && <p role="alert" className={styles.notice}>{chatError}</p>}
              {needsMain && <p className={styles.notice}><button type="button" onClick={() => void openMain(tabs[2])}>到主窗口查看行动</button></p>}
            </div>
            <form className={styles.compose} onSubmit={(event) => { event.preventDefault(); void sendQuestion(question); }}>
              <input aria-label="输入消息" placeholder="问任务、进度或下一步…" value={question} maxLength={500} onChange={(event) => setQuestion(event.target.value)} />
              <button type="submit" className={styles.primary} aria-label="发送" title="发送" disabled={!question.trim() || streaming}><ArrowUp size={18} strokeWidth={2.4} /></button>
            </form>
          </>}
        </section>
        <footer className={styles.footer}>
          <span aria-live="polite">{tasks?.length ? `${unfinished.length} 项未完成` : ""}</span>
          {active.id === "today" && userId && <button type="button" className={styles.jot} onClick={() => {
            setActive(tabs[1]);
            requestAnimationFrame(() => noteRef.current?.focus());
          }}><FilePenLine size={14} />记一笔</button>}
          <div className={styles.appearance} role="group" aria-label="窗口外观">
            <button type="button" aria-label="白昼" title="白昼" aria-pressed={appearance === "light"} onClick={() => changeAppearance("light")}><Sun size={15} /></button>
            <button type="button" aria-label="夜间" title="夜间" aria-pressed={appearance === "dark"} onClick={() => changeAppearance("dark")}><Moon size={15} /></button>
          </div>
        </footer>
      </>}
      {windowError && <p className={styles.notice} role="alert">{windowError}</p>}
    </main>
  );
}
