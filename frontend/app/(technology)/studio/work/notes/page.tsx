"use client";

import { formatDisplayDate } from "@/lib/technology/displayDate";
import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Heading1,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  Target,
  Trash2,
  Unlink2,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useAuth } from "@/components/technology/AuthProvider";
import { WorkRecordingDialog } from "@/components/notes/WorkRecordingDialog";
import { WorkspaceSkeleton } from "@/components/technology/WorkspaceSkeleton";
import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/Toast";
import { plainTextNoteToHtml } from "@/lib/technology/noteContent";
import { productApi, type ApiGoal, type ApiNote, type MeetingAction } from "@/lib/technology/productApi";
import {
  PRODUCT_STORAGE_KEYS,
  readProductArray,
  writeProductArray,
} from "@/lib/technology/productData";
import { signalPiloState } from "@/lib/technology/piloState";
import { signalPiloContext } from "@/lib/technology/piloContext";
import { readScopedJson, writeScopedJson } from "@/lib/technology/scopedStorage";
import { GUEST_NOTES, ensureGuestDatasetSeeded, guestApiGoals, readGuestGoalOptions } from "@/lib/technology/guestData";

const NotionResourceEditor = dynamic(
  () => import("@/components/technology/NotionResourceEditor"),
  {
    ssr: false,
    loading: () => <WorkspaceSkeleton variant="editor" label="正在准备笔记编辑器" />,
  },
);

type Note = {
  id: string | number;
  goalId?: string | null;
  title: string;
  date: string;
  goal: string;
  content: string;
  contentFormat?: "plain" | "html";
  createdAt?: string;
  updatedAt?: string;
};

type MarkdownWritable = {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
};

type MarkdownFileHandle = {
  createWritable(): Promise<MarkdownWritable>;
};

type MarkdownSavePicker = (options: {
  suggestedName: string;
  types: Array<{
    description: string;
    accept: Record<string, string[]>;
  }>;
}) => Promise<MarkdownFileHandle>;

const INITIAL_NOTES: Note[] = GUEST_NOTES.map((note) => ({ ...note }));
const GUEST_NOTE_GOALS = guestApiGoals();
const EMPTY_NOTE: Note = {
  id: "pending-note",
  goalId: null,
  title: "",
  date: "刚刚",
  goal: "未关联",
  content: "<p></p>",
  contentFormat: "html",
};

function createDraftId() {
  return `draft-${crypto.randomUUID()}`;
}

function deduplicateNotes(notes: Note[]) {
  const seen = new Set<string>();
  return notes.filter((note) => {
    const key = String(note.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function noteToEditorHtml(note: Note) {
  if (note.contentFormat === "html") return note.content || "<p></p>";
  return plainTextNoteToHtml(note.content);
}

function htmlToPlainText(value: string) {
  return value
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(p|h[1-6]|li|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function notePreview(note: Note) {
  return note.contentFormat === "html" ? htmlToPlainText(note.content) : note.content;
}

function isPlaceholderTitle(title: string) {
  return !title.trim() || title.trim() === "无标题笔记";
}

function deriveNoteTitle(note: Pick<Note, "title" | "content" | "contentFormat">) {
  if (!isPlaceholderTitle(note.title)) return note.title.trim();
  const body = notePreview(note as Note).replace(/\s+/g, " ").trim();
  if (!body) return "";
  const firstThought = body.split(/[。！？!?\n]/, 1)[0]?.trim() || body;
  return firstThought.length > 22 ? `${firstThought.slice(0, 22)}…` : firstThought;
}

function displayNoteTitle(note: Note) {
  const resolved = deriveNoteTitle(note);
  if (resolved) return resolved;
  const moment = displayUpdatedTime(note).replace(/^编辑于\s*/, "");
  return moment === "刚刚" ? "刚刚记录的想法" : `${moment}的想法`;
}

function displayUpdatedTime(note: Note) {
  if (!note.updatedAt) return formatDisplayDate(note.date);
  const updatedAt = new Date(note.updatedAt);
  if (Number.isNaN(updatedAt.getTime())) return formatDisplayDate(note.date);
  const today = new Date();
  const sameDay = updatedAt.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat("zh-CN", sameDay
    ? { hour: "2-digit", minute: "2-digit", hour12: false }
    : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    .format(updatedAt);
}

function displayCreatedDate(note: Note) {
  if (!note.createdAt) return formatDisplayDate(note.date.replace(/\s+\d{1,2}:\d{2}$/, ""));
  const createdAt = new Date(note.createdAt);
  if (Number.isNaN(createdAt.getTime())) return formatDisplayDate(note.date.replace(/\s+\d{1,2}:\d{2}$/, ""));
  const currentYear = new Date().getFullYear();
  return new Intl.DateTimeFormat("zh-CN", createdAt.getFullYear() === currentYear
    ? { month: "short", day: "numeric" }
    : { year: "numeric", month: "short", day: "numeric" })
    .format(createdAt);
}

function displayCreatedClock(note: Note) {
  if (!note.createdAt) return note.date.match(/(\d{1,2}:\d{2})$/)?.[1] ?? "";
  const createdAt = new Date(note.createdAt);
  if (Number.isNaN(createdAt.getTime())) return note.date.match(/(\d{1,2}:\d{2})$/)?.[1] ?? "";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(createdAt);
}

function displayCreatedExactTime(note: Note) {
  if (!note.createdAt) return formatDisplayDate(note.date);
  const createdAt = new Date(note.createdAt);
  if (Number.isNaN(createdAt.getTime())) return formatDisplayDate(note.date);
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(createdAt);
}

function editableNote(note: Note): Note {
  return { ...note, content: noteToEditorHtml(note), contentFormat: "html" };
}

function safeMarkdownName(title: string) {
  const cleaned = title.trim().replace(/[\\/:*?"<>|]/g, "-");
  return `${cleaned || "无标题笔记"}.md`;
}

function markdownExport(note: Note) {
  const content = note.contentFormat === "html" ? htmlToPlainText(note.content) : note.content;
  const resolvedTitle = displayNoteTitle(note);
  const body = `# ${resolvedTitle}\n\n${content}`;
  const blob = new Blob([body], { type: "text/markdown;charset=utf-8" });
  return { blob, filename: safeMarkdownName(resolvedTitle) };
}

function downloadMarkdown(note: Note) {
  const { blob, filename } = markdownExport(note);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function saveMarkdownAs(note: Note): Promise<"saved" | "unsupported" | "cancelled"> {
  const picker = (window as Window & { showSaveFilePicker?: MarkdownSavePicker }).showSaveFilePicker;
  if (!picker) return "unsupported";

  const { blob, filename } = markdownExport(note);
  try {
    const handle = await picker({
      suggestedName: filename,
      types: [{
        description: "Markdown 文档",
        accept: { "text/markdown": [".md"] },
      }],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return "saved";
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    throw error;
  }
}

export default function NotesPage() {
  const { status, user } = useAuth();
  return <NotesSession key={JSON.stringify([status, user?.id])} />;
}

function NotesSession() {
  const { status: authStatus, user } = useAuth();
  const { guidance } = useWorkspaceGuidance();
  const { confirmAction } = useConfirmDialog();
  const { showToast } = useToast();
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const [notes, setNotes] = useState<Note[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [selectedId, setSelectedId] = useState<string | number>(EMPTY_NOTE.id);
  const [draft, setDraft] = useState<Note>(() => editableNote(EMPTY_NOTE));
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftIsNew, setDraftIsNew] = useState(false);
  const [query, setQuery] = useState("");
  const [savingMarkdown, setSavingMarkdown] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenToolbarHost, setFullscreenToolbarHost] = useState<HTMLDivElement | null>(null);
  const [indexCollapsed, setIndexCollapsed] = useState(false);
  const [indexWidth, setIndexWidth] = useState(228);
  const [goalFilter, setGoalFilter] = useState("all");
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  const [filterTitleOverflowing, setFilterTitleOverflowing] = useState(false);
  const [sourceItemId, setSourceItemId] = useState<string | null>(null);
  const [goalOptions, setGoalOptions] = useState<Pick<ApiGoal, "id" | "title">[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState("");
  const [dataOwnerId, setDataOwnerId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [editorScrolling, setEditorScrolling] = useState(false);
  const [meetingPreview, setMeetingPreview] = useState<{ noteId: string; version: number; actions: (MeetingAction & { selected: boolean })[] } | null>(null);
  const [meetingBusy, setMeetingBusy] = useState(false);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const editorScrollTimerRef = useRef<number | null>(null);
  const scrollbarHideTimersRef = useRef(new Map<HTMLElement, number>());
  const draftRef = useRef<Note>(draft);
  const draftDirtyRef = useRef(draftDirty);
  const draftIsNewRef = useRef(draftIsNew);
  const filterPickerRef = useRef<HTMLDivElement>(null);
  const filterTitleRef = useRef<HTMLElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const indexDraggingRef = useRef(false);
  const indexDragStartRef = useRef(0);
  const indexDragWidthRef = useRef(228);

  function revealScrollbarWhileScrolling(event: UIEvent<HTMLElement>) {
    const container = event.currentTarget;
    const previousTimer = scrollbarHideTimersRef.current.get(container);
    if (previousTimer) window.clearTimeout(previousTimer);
    container.classList.add("is-scrolling");
    const nextTimer = window.setTimeout(() => {
      container.classList.remove("is-scrolling");
      scrollbarHideTimersRef.current.delete(container);
    }, 720);
    scrollbarHideTimersRef.current.set(container, nextTimer);
  }

  const startIndexResize = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (indexCollapsed) return;
    indexDraggingRef.current = true;
    indexDragStartRef.current = event.clientX;
    indexDragWidthRef.current = indexWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [indexCollapsed, indexWidth]);

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!indexDraggingRef.current) return;
      setIndexWidth(Math.min(380, Math.max(220, indexDragWidthRef.current + event.clientX - indexDragStartRef.current)));
    };
    const onUp = () => {
      if (!indexDraggingRef.current) return;
      indexDraggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  useEffect(() => {
    draftRef.current = draft;
    draftDirtyRef.current = draftDirty;
    draftIsNewRef.current = draftIsNew;
  }, [draft, draftDirty, draftIsNew]);

  useEffect(() => () => {
    if (editorScrollTimerRef.current !== null) window.clearTimeout(editorScrollTimerRef.current);
  }, []);

  function handleEditorScroll() {
    setEditorScrolling(true);
    if (editorScrollTimerRef.current !== null) window.clearTimeout(editorScrollTimerRef.current);
    editorScrollTimerRef.current = window.setTimeout(() => {
      setEditorScrolling(false);
      editorScrollTimerRef.current = null;
    }, 700);
  }

  useEffect(() => {
    if (!draftIsNew) return;
    window.requestAnimationFrame(() => titleInputRef.current?.focus());
  }, [draftIsNew, selectedId]);

  useEffect(() => {
    setIndexCollapsed(readScopedJson(
      "notes-index-collapsed",
      user?.id,
      false,
      "planpilot-notes-index-collapsed",
    ));
  }, [user?.id]);

  function toggleIndex() {
    setIndexCollapsed((current) => {
      const next = !current;
      writeScopedJson("notes-index-collapsed", user?.id, next, "planpilot-notes-index-collapsed");
      return next;
    });
  }

  useEffect(() => {
    if (!filterPickerOpen) return;
    function closeGoalPicker(event: MouseEvent) {
      if (!(event.target instanceof Node)) return;
      if (!filterPickerRef.current?.contains(event.target)) setFilterPickerOpen(false);
    }
    function closeGoalPickerOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setFilterPickerOpen(false);
    }
    document.addEventListener("mousedown", closeGoalPicker);
    window.addEventListener("keydown", closeGoalPickerOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeGoalPicker);
      window.removeEventListener("keydown", closeGoalPickerOnEscape);
    };
  }, [filterPickerOpen]);

  const noteGoalId = useCallback((note: Note) => {
    if (note.goalId) return note.goalId;
    if (authStatus === "authenticated") return null;
    return GUEST_NOTE_GOALS.find((goal) => goal.title === note.goal)?.id ?? null;
  }, [authStatus]);

  const noteMatchesGoal = useCallback((note: Note, filter: string) => {
    if (filter === "all") return true;
    const linkedGoalId = noteGoalId(note);
    if (filter === "unlinked") return !linkedGoalId;
    return linkedGoalId === filter;
  }, [noteGoalId]);

  const visibleNotes = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const displayNotes = notes.map((note) => note.id === selectedId && !draftIsNew ? draft : note);
    const filtered = displayNotes.filter((note) => {
      const searchable = `${note.title} ${note.goal} ${notePreview(note)}`.toLowerCase();
      return noteMatchesGoal(note, goalFilter) && searchable.includes(normalizedQuery);
    });
    return draftIsNew ? [draft, ...filtered] : filtered;
  }, [draft, draftIsNew, goalFilter, noteMatchesGoal, notes, query, selectedId]);

  const selectableGoals = useMemo(
    () => [...goalOptions.map(({ id, title }) => ({ id, title })), { id: "", title: "未关联" }],
    [goalOptions],
  );

  const filterGoals = useMemo(
    () => [
      { id: "all", title: "全部目标" },
      ...selectableGoals.filter((goal) => goal.id && goal.title !== "未关联"),
      { id: "unlinked", title: "未关联目标" },
    ],
    [selectableGoals],
  );

  const noteCountByGoal = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const displayNotes = notes.map((note) => note.id === selectedId && !draftIsNew ? draft : note);
    const countByGoal: Record<string, number> = { all: 0, unlinked: 0 };
    displayNotes.forEach((note) => {
      const searchable = `${note.title} ${note.goal} ${notePreview(note)}`.toLowerCase();
      if (normalizedQuery && !searchable.includes(normalizedQuery)) return;
      countByGoal.all += 1;
      const key = noteGoalId(note) || "unlinked";
      countByGoal[key] = (countByGoal[key] ?? 0) + 1;
    });
    if (draftIsNew) {
      const searchable = `${draft.title} ${draft.goal} ${notePreview(draft)}`.toLowerCase();
      if (!normalizedQuery || searchable.includes(normalizedQuery)) {
        countByGoal.all += 1;
        const key = noteGoalId(draft) || "unlinked";
        countByGoal[key] = (countByGoal[key] ?? 0) + 1;
      }
    }
    return countByGoal;
  }, [draft, draftIsNew, noteGoalId, notes, query, selectedId]);

  const selectedFilterTitle = filterGoals.find((goal) => goal.id === goalFilter)?.title ?? "全部目标";

  useEffect(() => {
    const title = filterTitleRef.current;
    if (!title) return;
    const measure = () => setFilterTitleOverflowing(title.scrollWidth > title.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    return () => observer.disconnect();
  }, [selectedFilterTitle]);

  useEffect(() => {
    if (authStatus === "loading") {
      setNotes([]);
      setGoalOptions([]);
      setSelectedId(EMPTY_NOTE.id);
      setDraft(editableNote(EMPTY_NOTE));
      setDraftDirty(false);
      setDraftIsNew(false);
      setDataOwnerId(null);
      setDataLoading(true);
      setDataError("");
      return;
    }
    if (authStatus === "unauthenticated") {
      ensureGuestDatasetSeeded();
      const nextNotes = deduplicateNotes(readProductArray<Note>(PRODUCT_STORAGE_KEYS.notes, INITIAL_NOTES));
      const params = new URLSearchParams(window.location.search);
      const guestGoals = readGuestGoalOptions();
      const requestedGoalId = params.get("goalId");
      const requestedGoal = guestGoals.find((goal) => goal.id === requestedGoalId);
      setSourceItemId(params.get("from") === "work-item" && requestedGoal ? requestedGoal.id : null);
      const requestedNoteId = params.get("noteId");
      const requestedNote = nextNotes.find((note) => String(note.id) === requestedNoteId);
      const requestedCreate = params.get("create") === "1";
      const validFilter = requestedNote ? noteGoalId(requestedNote) ?? "unlinked"
        : requestedGoalId === "unlinked" ? "unlinked" : requestedGoal?.id ?? "all";
      const initialNote: Note = requestedCreate ? {
        ...EMPTY_NOTE,
        id: createDraftId(),
        goalId: requestedGoal?.id ?? null,
        goal: requestedGoal?.title ?? "未关联",
        date: "刚刚",
      } : requestedNote ?? nextNotes.find((note) => noteMatchesGoal(note, validFilter)) ?? {
        ...EMPTY_NOTE, id: createDraftId(), goalId: requestedGoal?.id ?? null, goal: requestedGoal?.title ?? "未关联",
      };

      setGoalFilter(validFilter);
      setNotes(nextNotes);
      setSelectedId(initialNote.id);
      setDraft(editableNote(initialNote));
      setStorageReady(true);
      setGoalOptions(guestGoals);
      setDraftDirty(requestedCreate);
      setDraftIsNew(requestedCreate || !nextNotes.includes(initialNote));
      setDataOwnerId("guest");
      setDataLoading(false);
      setDataError("");
      if (requestedNoteId && !requestedNote && !requestedCreate) showToast("来源记录已删除或无法访问", "error");
      signalPiloContext({
        kind: requestedCreate ? "editing" : "object-opened",
        surface: "notes",
        itemCount: nextNotes.length,
        objectId: String(initialNote.id),
        objectTitle: displayNoteTitle(initialNote),
        goalIds: initialNote.goalId ? [initialNote.goalId] : [],
      });
      return;
    }
    if (!user?.id) return;
    const requestedUserId = user.id;
    let active = true;
    setNotes([]);
    setGoalOptions([]);
    setSelectedId(EMPTY_NOTE.id);
    setDraft(editableNote(EMPTY_NOTE));
    setDraftDirty(false);
    setDraftIsNew(false);
    setDataOwnerId(null);
    setDataLoading(true); setDataError("");
    void Promise.all([productApi.listNotes(), productApi.listGoals()]).then(([nextNotes, nextGoals]) => {
      if (!active) return;
      const mapped = nextNotes.map(noteFromApi);
      const params = new URLSearchParams(window.location.search);
      const requestedGoalId = params.get("goalId");
      const requestedGoal = nextGoals.find((goal) => goal.id === requestedGoalId);
      setSourceItemId(params.get("from") === "work-item" && requestedGoal ? requestedGoal.id : null);
      const requestedNoteId = params.get("noteId");
      const requestedNote = mapped.find((note) => String(note.id) === requestedNoteId);
      const initialFilter = requestedNote ? requestedNote.goalId ?? "unlinked"
        : requestedGoalId === "unlinked" ? "unlinked" : requestedGoal?.id ?? "all";
      const requestedCreate = params.get("create") === "1";
      setGoalFilter(initialFilter); setGoalOptions(nextGoals); setNotes(mapped);
      if (requestedCreate) {
        const empty: Note = {
          id: createDraftId(),
          goalId: requestedGoal?.id ?? null,
          title: "",
          date: "刚刚",
          goal: requestedGoal?.title ?? "未关联",
          content: "<p></p>",
          contentFormat: "html",
        };
        setSelectedId(empty.id); setDraft(empty); setDraftIsNew(true); setDraftDirty(true);
        signalPiloContext({ kind: "editing", surface: "notes", itemCount: mapped.length, objectId: String(empty.id), objectTitle: "新笔记", goalIds: empty.goalId ? [empty.goalId] : [] });
      } else if (mapped[0]) {
        const initialNote = requestedNote ?? mapped.find((note) => noteMatchesGoal(note, initialFilter)) ?? mapped[0];
        setSelectedId(initialNote.id); setDraft(editableNote(initialNote)); setDraftIsNew(false);
        signalPiloContext({
          kind: "object-opened",
          surface: "notes",
          itemCount: mapped.length,
          objectId: String(initialNote.id),
          objectTitle: displayNoteTitle(initialNote),
          goalIds: initialNote.goalId ? [initialNote.goalId] : [],
        });
      }
      else {
        const empty: Note = { id: createDraftId(), goalId: requestedGoal?.id ?? null, title: "", date: "刚刚", goal: requestedGoal?.title ?? "未关联", content: "<p></p>", contentFormat: "html" };
        setSelectedId(empty.id); setDraft(empty); setDraftIsNew(true);
        signalPiloContext({ kind: "scope", surface: "notes", itemCount: 0 });
      }
      if (requestedNoteId && !requestedNote && !requestedCreate) showToast("来源记录已删除或无法访问", "error");
      setDataOwnerId(requestedUserId);
    }).catch((reason) => {
      if (!active) return;
      setDataOwnerId(requestedUserId);
      setDataError(reason instanceof Error ? reason.message : "笔记加载失败");
    })
      .finally(() => { if (active) setDataLoading(false); });
    return () => { active = false; };
  }, [authStatus, noteGoalId, noteMatchesGoal, showToast, user?.id]);

  useEffect(() => {
    if (!storageReady || authStatus === "authenticated") return;
    writeProductArray(PRODUCT_STORAGE_KEYS.notes, notes);
  }, [authStatus, notes, storageReady]);

  function noteFromApi(note: ApiNote): Note {
    const contentFormat = /^\s*</.test(note.content) ? "html" : "plain";
    return { id: note.id, goalId: note.goalId || null, title: note.title || "", date: note.date || new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(note.createdAt)), createdAt: note.createdAt, updatedAt: note.updatedAt, goal: note.goalTitle || "未关联", content: note.content, contentFormat };
  }

  useEffect(() => {
    if (!fullscreen) return;
    function exitFullscreen(event: KeyboardEvent) {
      if (event.key === "Escape") setFullscreen(false);
    }
    window.addEventListener("keydown", exitFullscreen);
    return () => window.removeEventListener("keydown", exitFullscreen);
  }, [fullscreen]);

  useEffect(() => {
    function guardInternalNavigation(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement) || target.target === "_blank" || target.hasAttribute("download")) return;
      const nextUrl = new URL(target.href, window.location.href);
      if (nextUrl.origin !== window.location.origin || nextUrl.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      requestAfterDiscard(() => router.push(`${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`));
    }
    document.addEventListener("click", guardInternalNavigation, true);
    return () => document.removeEventListener("click", guardInternalNavigation, true);
  }, [router, authStatus]); // eslint-disable-line react-hooks/exhaustive-deps -- refs keep the navigation guard on the latest editor state

  function requestAfterDiscard(action: () => void) {
    if (!draftDirtyRef.current) {
      action();
      return;
    }
    void saveDraft().then((saved) => {
      if (saved) action();
    });
  }

  function selectNote(note: Note) {
    if (note.id === selectedId && !draftIsNew) return;
    requestAfterDiscard(() => {
      setSelectedId(note.id);
      setDraft(editableNote(note));
      setDraftIsNew(false);
      setDraftDirty(false);
      signalPiloContext({
        kind: "object-opened",
        surface: "notes",
        objectId: String(note.id),
        objectTitle: displayNoteTitle(note),
        goalIds: note.goalId ? [note.goalId] : [],
      });
    });
  }

  function selectGoalFilter(nextFilter: string) {
    setFilterPickerOpen(false);
    if (nextFilter === goalFilter) return;
    requestAfterDiscard(() => {
      const nextNote = notes.find((note) => noteMatchesGoal(note, nextFilter));
      setGoalFilter(nextFilter);
      if (nextNote) {
        setSelectedId(nextNote.id);
        setDraft(editableNote(nextNote));
        setDraftIsNew(false);
        setDraftDirty(false);
      }
      const nextUrl = nextFilter === "all"
        ? "/studio/work/notes"
        : `/studio/work/notes?goalId=${encodeURIComponent(nextFilter)}`;
      window.history.replaceState(null, "", nextUrl);
    });
  }

  function goalDefaultsForFilter() {
    if (goalFilter === "all" || goalFilter === "unlinked") return { goalId: null, goal: "未关联" };
    const goal = goalOptions.find((item) => item.id === goalFilter);
    return { goalId: goal?.id ?? null, goal: goal?.title ?? "未关联" };
  }

  function startNewNote(transcript = "") {
    const goalDefaults = goalDefaultsForFilter();
    const newNote: Note = {
      id: createDraftId(),
      goalId: goalDefaults.goalId,
      title: "",
      date: "刚刚",
      goal: goalDefaults.goal,
      content: plainTextNoteToHtml(transcript),
      contentFormat: "html",
      createdAt: new Date().toISOString(),
    };
    // Update the synchronous guards before the previous editor unmounts.
    // Tiptap may emit one final update during that transition; without these
    // refs it can write the old note back over the freshly created draft.
    draftRef.current = newNote;
    draftIsNewRef.current = true;
    draftDirtyRef.current = true;
    setSelectedId(newNote.id);
    setDraft(newNote);
    setDraftIsNew(true);
    setDraftDirty(true);
    signalPiloState("working", {
      source: "notes:capture-idea",
      reason: "你开始记录一条新笔记，Pilo 会先陪你把想法留下来",
      duration: 18_000,
      accessory: "glasses",
      lifeAction: "capture-idea",
    });
  }

  function createNote() {
    requestAfterDiscard(startNewNote);
  }

  async function createTranscribedNote(text: string) {
    if (draftDirtyRef.current && !await saveDraft()) return false;
    startNewNote(text);
    return true;
  }

  function updateDraft(patch: Partial<Note>) {
    const nextDraft = { ...draftRef.current, ...patch };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    draftDirtyRef.current = true;
    setDraftDirty(true);
    const nextGoalId = Object.prototype.hasOwnProperty.call(patch, "goalId") ? patch.goalId : nextDraft.goalId;
    signalPiloContext({
      kind: "editing",
      surface: "notes",
      objectId: String(selectedId),
      objectTitle: patch.title ?? nextDraft.title,
      goalIds: nextGoalId ? [String(nextGoalId)] : [],
    });
  }

  async function changeNoteGoal(note: Note, nextGoalId: string | null) {
    const currentNote = note.id === selectedId ? draftRef.current : note;
    const previousGoalId = currentNote.goalId ?? null;
    const previousGoalTitle = currentNote.goal;
    if (previousGoalId === nextGoalId) return;
    const nextGoal = selectableGoals.find((goal) => goal.id === nextGoalId);
    const nextGoalTitle = nextGoal?.title ?? "未关联";

    if (note.id === selectedId) {
      updateDraft({ goalId: nextGoalId, goal: nextGoalTitle });
      if (!(await saveDraft())) {
        const restoredDraft = { ...draftRef.current, goalId: previousGoalId, goal: previousGoalTitle };
        draftRef.current = restoredDraft;
        setDraft(restoredDraft);
        return;
      }
    } else if (authStatus === "authenticated") {
      try {
        const saved = await productApi.updateNote(String(note.id), { goalId: nextGoalId ?? "" });
        const nextNote = noteFromApi(saved);
        setNotes((current) => current.map((item) => item.id === note.id ? nextNote : item));
      } catch (reason) {
        showToast(reason instanceof Error ? reason.message : "目标关联保存失败，请重试", "error");
        return;
      }
    } else {
      setNotes((current) => {
        const nextNotes = current.map((item) => item.id === note.id
          ? { ...item, goalId: nextGoalId, goal: nextGoalTitle, updatedAt: new Date().toISOString() }
          : item);
        writeProductArray(PRODUCT_STORAGE_KEYS.notes, nextNotes);
        return nextNotes;
      });
    }

    showToast(nextGoalId ? `已关联到「${nextGoalTitle}」` : `已取消与「${currentNote.goal || "当前目标"}」的关联`, "success");
  }

  async function persistDraft(): Promise<boolean> {
    const currentDraft = draftRef.current;
    const currentIsNew = draftIsNewRef.current;
    const hasContent = Boolean(currentDraft.title.trim() || notePreview(currentDraft).trim());
    if (!hasContent) {
      draftDirtyRef.current = false;
      setDraftDirty(false);
      return true;
    }
    const resolvedTitle = deriveNoteTitle(currentDraft) || "新笔记";
    const committed: Note = {
      ...currentDraft,
      title: resolvedTitle,
      date: currentIsNew ? "刚刚" : currentDraft.date,
      createdAt: currentDraft.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      contentFormat: "html",
    };
    setSaving(true);
    setSaveFailed(false);
    setDataError("");
    if (authStatus === "authenticated") {
      try {
        const saved = currentIsNew
          ? await productApi.createNote({ goalId: committed.goalId ?? null, title: committed.title, content: committed.content, noteType: "quick_note" })
          : await productApi.updateNote(String(committed.id), { goalId: committed.goalId ?? "", title: committed.title, content: committed.content });
        const nextNote = noteFromApi(saved as ApiNote);
        setNotes((current) => currentIsNew ? [nextNote, ...current] : current.map((note) => note.id === committed.id ? nextNote : note));
        // The user may keep typing while the server assigns a new record ID.
        // Carry the unsent edits forward and update that same record before leaving.
        if (draftRef.current !== currentDraft) {
          if (draftRef.current.id !== currentDraft.id) {
            setSaving(false);
            return false;
          }
          draftRef.current = { ...draftRef.current, id: nextNote.id, createdAt: nextNote.createdAt };
          draftIsNewRef.current = false;
          setDraftIsNew(false);
          setDraft(draftRef.current);
          setSelectedId(nextNote.id);
          return persistDraft();
        }
        draftRef.current = editableNote(nextNote);
        setDraft(draftRef.current); setSelectedId(nextNote.id);
      } catch (reason) {
        signalPiloState("failure", { source: "notes:save", duration: 4_200 });
        setSaveFailed(true);
        setDataError(reason instanceof Error ? reason.message : "笔记自动保存失败，请稍后重试");
        setSaving(false);
        return false;
      }
    } else {
      setNotes((current) => {
        const nextNotes = currentIsNew
          ? [committed, ...current]
          : current.map((note) => note.id === committed.id ? committed : note);
        writeProductArray(PRODUCT_STORAGE_KEYS.notes, nextNotes);
        return nextNotes;
      });
      draftRef.current = committed;
      setDraft(committed); setSelectedId(committed.id);
    }
    draftIsNewRef.current = false;
    draftDirtyRef.current = false;
    setDraftIsNew(false); setDraftDirty(false);
    setSaving(false);
    signalPiloContext({ kind: "saved", surface: "notes", objectId: String(committed.id), objectTitle: committed.title, goalIds: committed.goalId ? [committed.goalId] : [] });
    return true;
  }

  function saveDraft() {
    if (saveInFlightRef.current) return saveInFlightRef.current;
    const save = persistDraft();
    saveInFlightRef.current = save;
    void save.finally(() => {
      if (saveInFlightRef.current === save) saveInFlightRef.current = null;
    });
    return save;
  }

  async function extractMeetingActions() {
    if (meetingBusy) return;
    if (authStatus !== "authenticated") {
      showToast("登录后可以从工作记录提取待办", "info");
      return;
    }
    setMeetingBusy(true);
    try {
      if (!await saveDraft()) return;
      const noteId = String(draftRef.current.id);
      const { version, actions } = await productApi.previewMeetingActions(noteId);
      setMeetingPreview({ noteId, version, actions: actions.map((item) => ({ ...item, selected: true })) });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "无法提取待办", "error");
    } finally {
      setMeetingBusy(false);
    }
  }

  async function saveMeetingActions() {
    if (!meetingPreview || meetingBusy) return;
    const selected = meetingPreview.actions.filter((item) => item.selected);
    if (!selected.length) return;
    setMeetingBusy(true);
    try {
      const tasks = await productApi.confirmMeetingActions(meetingPreview.noteId, meetingPreview.version, selected);
      setMeetingPreview(null);
      showToast(`已创建 ${tasks.length} 项待办，可在今日工作查看`, "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "待办保存失败", "error");
    } finally {
      setMeetingBusy(false);
    }
  }

  const handleSaveMarkdown = useCallback(async () => {
    if (savingMarkdown) return;
    setSavingMarkdown(true);
    try {
      const result = await saveMarkdownAs(draft);
      if (result === "saved") showToast("已保存为 Markdown", "success");
      if (result === "unsupported") {
        const confirmed = await confirmAction({
          title: "当前浏览器无法选择保存位置",
          description: "这个浏览器没有开放系统文件保存选择器。你可以改用支持该能力的 Chrome 或 Edge，或者将 Markdown 下载到浏览器的默认下载位置。",
          confirmLabel: "下载到默认位置",
          cancelLabel: "取消",
          tone: "primary",
        });
        if (confirmed) {
          downloadMarkdown(draft);
          showToast("已下载 Markdown", "success");
        }
      }
    } catch {
      showToast("无法写入所选位置，请检查文件权限后重试", "error");
    } finally {
      setSavingMarkdown(false);
    }
  }, [confirmAction, draft, savingMarkdown, showToast]);

  async function deleteNote(note: Note) {
    const deletingCurrent = note.id === selectedId;
    if (deletingCurrent && draftIsNew) {
      if (notes[0]) { setSelectedId(notes[0].id); setDraft(editableNote(notes[0])); setDraftIsNew(false); setDraftDirty(false); }
      return;
    }
    const confirmed = await confirmAction({
      title: `删除笔记“${displayNoteTitle(note)}”？`,
      description: "这篇笔记将从笔记列表中移除，此操作无法撤销。",
      confirmLabel: "确认删除",
      cancelLabel: "保留笔记",
      tone: "danger",
    });
    if (!confirmed) return;
    if (authStatus === "authenticated" && typeof note.id === "string") {
      try { await productApi.deleteNote(note.id); }
      catch (reason) { setDataError(reason instanceof Error ? reason.message : "笔记删除失败"); return; }
    }
    const remaining = notes.filter((item) => item.id !== note.id);
    setNotes(remaining);
    if (!deletingCurrent) return;
    if (remaining[0]) { setSelectedId(remaining[0].id); setDraft(editableNote(remaining[0])); }
    else {
      const empty: Note = { id: createDraftId(), goalId: null, title: "", date: "刚刚", goal: "未关联", content: "<p></p>", contentFormat: "html" };
      setSelectedId(empty.id); setDraft(empty); setDraftIsNew(true);
    }
    setDraftDirty(false);
  }

  useEffect(() => {
    if (!draftDirty || saving || saveFailed || (!draft.title.trim() && !notePreview(draft).trim())) return;
    const timer = window.setTimeout(() => {
      void saveDraft();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [authStatus, draft, draftDirty, draftIsNew, saving, saveFailed]); // eslint-disable-line react-hooks/exhaustive-deps -- saveDraft must persist the current render snapshot

  const expectedDataOwnerId = authStatus === "authenticated" ? user?.id : authStatus === "unauthenticated" ? "guest" : null;
  if (!expectedDataOwnerId || dataOwnerId !== expectedDataOwnerId) {
    return <WorkspaceSkeleton label="正在安全加载当前账号的笔记" />;
  }

  return (
    <div className="resource-page notes-page-redesign tech-notes-migrated">
      <header className="workspace-pagebar goals-redesign-heading notes-reference-header">
        <div className="workspace-page-title">
          <h1>工作记录</h1>
          {sourceItemId ? <Link className="work-item-return-link" href={`/studio/work/goals/${encodeURIComponent(sourceItemId)}?tab=records`}>
            <ArrowLeft size={14} aria-hidden="true" />返回事项
          </Link> : <span>{guidance.notes.intro}</span>}
        </div>
        <div className="notes-reference-actions" aria-label="笔记工具栏">
          <label className="notes-command-search">
            <Search size={16} />
            <input className="notes-search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、正文或关联事项" aria-label="搜索笔记" />
            {query && <button type="button" aria-label="清除搜索" onClick={() => setQuery("")}><X size={14} /></button>}
          </label>
          <div className="notes-capture-actions">
            <WorkRecordingDialog onUseTranscript={createTranscribedNote} />
            <button type="button" className="primary-action notes-create-action" onClick={createNote}>
              <Plus size={16} /> 新建记录
            </button>
          </div>
        </div>
      </header>

      {(dataLoading || dataError) && (
        <DataSyncNotice
          loading={dataLoading && !dataError}
          title={dataError ? "笔记同步失败" : "正在同步笔记"}
          message={dataError || undefined}
          retryLabel={saveFailed ? "重试保存" : "重新加载"}
          onRetry={() => { if (saveFailed) void saveDraft(); else window.location.reload(); }}
        />
      )}

      <section className={`notes-workspace ${indexCollapsed ? "is-index-collapsed" : ""}`} style={{ "--notes-index-width": `${indexWidth}px` } as React.CSSProperties}>
        <aside className="notes-list" aria-label="笔记列表">
          <button
            type="button"
            className="notes-index-collapse"
            onClick={toggleIndex}
            aria-label={indexCollapsed ? "展开笔记列表" : "收起笔记列表"}
            aria-expanded={!indexCollapsed}
          >
            {indexCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
          <header>
            <div className="notes-goal-control notes-filter-control" ref={filterPickerRef}>
              <button
                type="button"
                className={`notes-goal-trigger ${goalFilter !== "all" && goalFilter !== "unlinked" ? "is-specific-goal" : ""} ${filterTitleOverflowing ? "is-title-overflowing" : ""}`}
                aria-label="筛选笔记目标"
                aria-haspopup="listbox"
                aria-expanded={filterPickerOpen}
                onClick={() => setFilterPickerOpen((current) => !current)}
              >
                {(goalFilter === "all" || goalFilter === "unlinked") && <Target size={16} aria-hidden="true" />}
                <span className="notes-filter-copy">
                  <strong ref={filterTitleRef}>{selectedFilterTitle}</strong>
                  <span className="notes-filter-meta">
                    <small className="notes-filter-count" aria-label={`${visibleNotes.length} 篇笔记`}>
                      <b aria-hidden="true">{visibleNotes.length}</b>
                      <span aria-hidden="true">篇笔记</span>
                    </small>
                    <ChevronDown size={15} className={filterPickerOpen ? "is-open" : ""} aria-hidden="true" />
                  </span>
                </span>
              </button>
              <AnimatePresence>
                {filterPickerOpen && (
                  <motion.div
                    className="notes-goal-popover"
                    role="listbox"
                    aria-label="可筛选目标"
                    initial={reduceMotion ? false : { opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: "easeOut" }}
                  >
                    <div>
                      {filterGoals.map((goal) => {
                        const selected = goal.id === goalFilter;
                        return (
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={selected ? "is-selected" : ""}
                            key={goal.id}
                            onClick={() => selectGoalFilter(goal.id)}
                          >
                            <Target size={14} aria-hidden="true" />
                            <span>{goal.title}</span>
                            <small className="notes-goal-option-count">{noteCountByGoal[goal.id] ?? 0} 篇</small>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </header>
          <div className="notes-list-scroll" onScroll={revealScrollbarWhileScrolling}>
            <AnimatePresence initial={false} mode="popLayout">
              {visibleNotes.map((note, index) => {
                const active = selectedId === note.id;
                const visibleNote = active ? draft : note;
                const preview = notePreview(visibleNote);
                const resolvedTitle = displayNoteTitle(visibleNote);
                const linkedGoal = visibleNote.goal || "未关联";
                return (
                  <motion.article
                    layout={!reduceMotion}
                    initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: 0.18, delay: reduceMotion ? 0 : Math.min(index * 0.025, 0.12) }}
                    key={note.id}
                    className={`notes-list-row ${active ? "is-active" : ""}`}
                  >
                    <div className="note-list-topline">
                      <span className="note-list-meta">
                        <small
                          aria-label={`创建于 ${displayCreatedExactTime(visibleNote)}`}
                          title={`创建于 ${displayCreatedExactTime(visibleNote)}`}
                        >
                          <span>{displayCreatedDate(visibleNote)}</span>
                          {displayCreatedClock(visibleNote) && <time>{displayCreatedClock(visibleNote)}</time>}
                        </small>
                      </span>
                    </div>
                    <button type="button" className="note-list-select" onClick={() => selectNote(note)}>
                      <strong className={!deriveNoteTitle(visibleNote) ? "is-placeholder" : ""}>{resolvedTitle}</strong>
                      <span className={`note-list-preview ${preview ? "" : "is-empty"}`}>{preview || "还没有正文，写下第一句话吧"}</span>
                    </button>
                    <div className="note-list-footer">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className={`note-list-goal-label ${visibleNote.goalId ? "is-linked" : "is-unlinked"}`}
                            aria-label={`${visibleNote.goalId ? "修改" : "选择"}笔记“${resolvedTitle}”的关联目标，当前${visibleNote.goalId ? `为${linkedGoal}` : "未关联"}`}
                            title={visibleNote.goalId ? `关联到：${linkedGoal}` : "点击关联工作事项"}
                          >
                            <Target size={12} aria-hidden="true" />
                            <span>{linkedGoal}</span>
                            <ChevronDown size={11} aria-hidden="true" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="note-goal-menu" align="start" side="top" sideOffset={6} aria-label="选择关联目标">
                          <DropdownMenuLabel className="note-goal-menu-label">选择关联目标</DropdownMenuLabel>
                          {selectableGoals.filter((goal) => goal.id).map((goal) => {
                            const selected = visibleNote.goalId === goal.id;
                            return (
                              <DropdownMenuItem
                                key={goal.id}
                                className={`note-goal-menu-item ${selected ? "is-selected" : ""}`}
                                onSelect={() => void changeNoteGoal(visibleNote, goal.id)}
                              >
                                <Target size={14} aria-hidden="true" />
                                <span>{goal.title}</span>
                                {selected && <Check size={14} aria-hidden="true" />}
                              </DropdownMenuItem>
                            );
                          })}
                          {visibleNote.goalId && (
                            <>
                              <DropdownMenuSeparator className="note-goal-menu-separator" />
                              <DropdownMenuItem className="note-goal-menu-item is-unlink" onSelect={() => void changeNoteGoal(visibleNote, null)}>
                                <Unlink2 size={14} aria-hidden="true" /><span>取消目标关联</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <button type="button" className="note-card-action note-card-delete" aria-label={`删除笔记“${resolvedTitle}”`} title="删除笔记" onClick={() => void deleteNote(note)}><Trash2 size={14} /></button>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
            {!visibleNotes.length && (
              <div className="notes-empty-state">
                {query ? <Search size={18} /> : <Target size={18} />}
                <strong>{query ? "没有匹配的笔记" : "这个目标下还没有笔记"}</strong>
                <span>{query ? "试试其他关键词" : "新建记录时会自动关联当前目标"}</span>
              </div>
            )}
          </div>
        </aside>

        <div
          className="notes-column-resizer"
          onMouseDown={startIndexResize}
          role="separator"
          aria-label="调整笔记列表宽度"
          aria-orientation="vertical"
          aria-valuemin={220}
          aria-valuemax={380}
          aria-valuenow={indexWidth}
          tabIndex={0}
        />

        <article className={`note-editor ${fullscreen ? "is-fullscreen" : ""}`}>
          {fullscreen && (
            <header className="note-fullscreen-topbar">
              <button type="button" className="note-fullscreen-back" onClick={() => setFullscreen(false)}>
                <span className="note-fullscreen-back-icon" aria-hidden="true"><ArrowLeft size={17} /></span>
                <strong>返回笔记</strong>
              </button>
              <div ref={setFullscreenToolbarHost} className="note-fullscreen-actions" aria-label="全屏编辑操作" />
            </header>
          )}
          <motion.section
            key={selectedId}
            className={`notes-notion-canvas ${editorScrolling ? "is-scrolling" : ""}`}
            aria-label="工作记录编辑器"
            onScroll={handleEditorScroll}
            initial={reduceMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
          >
            <NotionResourceEditor
              content={draft.content}
              onChange={(content) => updateDraft({ content, contentFormat: "html" })}
              onEditorModeChange={(mode) => {
                if (mode === "split") setFullscreen(true);
              }}
              onTemplateApply={(title) => {
                if (isPlaceholderTitle(draftRef.current.title)) updateDraft({ title });
              }}
              placeholder={isPlaceholderTitle(draft.title) ? guidance.notes.start : ""}
              toolbarMount={fullscreen ? fullscreenToolbarHost : null}
              toolbarEnd={(
                <>
                  <button type="button" className="note-toolbar-save-as" disabled={meetingBusy} onClick={() => void extractMeetingActions()}>{meetingBusy ? "处理中…" : "提取待办"}</button>
                  <button
                    type="button"
                    className="note-toolbar-save-as"
                    aria-label={savingMarkdown ? "正在另存为 Markdown" : `将“${displayNoteTitle(draft)}”另存为 Markdown`}
                    aria-busy={savingMarkdown}
                    title={savingMarkdown ? "正在写入文件" : "选择位置并另存为 Markdown"}
                    disabled={savingMarkdown}
                    onClick={() => void handleSaveMarkdown()}
                  >
                    <span>{savingMarkdown ? "保存中" : "另存为"}</span>
                  </button>
                  <button type="button" className="note-toolbar-fullscreen" aria-label={fullscreen ? "退出全屏" : "全屏编辑"} title={fullscreen ? "退出全屏" : "全屏编辑"} onClick={() => setFullscreen((current) => !current)}>
                    {fullscreen ? <Minimize2 size={17} aria-hidden="true" /> : <Maximize2 size={17} aria-hidden="true" />}
                  </button>
                </>
              )}
              documentHeader={(
                <div className="note-document-heading">
                  <div className="note-document-main">
                    <label className="note-title-editor" title="笔记标题">
                      <span className="note-title-editor-icon" aria-hidden="true"><Heading1 size={16} /></span>
                      <input
                        ref={titleInputRef}
                        className="note-title-input"
                        value={draft.title}
                        onChange={(event) => updateDraft({ title: event.target.value })}
                        placeholder={guidance.notes.title}
                        aria-label="笔记标题"
                      />
                    </label>
                  </div>
                </div>
              )}
            />
            {meetingPreview?.noteId === String(selectedId) && (
              <section aria-label="候选待办" className="note-document-heading">
                <h2>候选待办</h2>
                {meetingPreview.actions.length === 0 && <p>这份记录里没有找到明确的行动项。</p>}
                {meetingPreview.actions.map((action, index) => (
                  <label key={`${action.title}-${index}`} className="block py-2">
                    <input type="checkbox" checked={action.selected} onChange={(event) => setMeetingPreview({ ...meetingPreview, actions: meetingPreview.actions.map((item, i) => i === index ? { ...item, selected: event.target.checked } : item) })} />
                    <strong> {action.title}</strong> · {action.date ? formatDisplayDate(action.date) : "待安排"}
                    <small className="block">原文 · {action.quote}</small>
                  </label>
                ))}
                <button type="button" onClick={() => setMeetingPreview(null)}>取消</button>
                <button type="button" className="primary-action" disabled={meetingBusy || !meetingPreview.actions.some((item) => item.selected)} onClick={() => void saveMeetingActions()}>确认创建所选待办</button>
              </section>
            )}
          </motion.section>
        </article>
      </section>

    </div>
  );
}
