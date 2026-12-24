"use client";

import { formatDisplayDate } from "@/lib/technology/displayDate";
import { DatePicker } from "@/components/technology/DatePicker";
import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

import { useState, useRef, useEffect, useCallback, type CSSProperties } from "react";


import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  ArrowLeft, CheckCircle2, Circle, Clock,
  Plus, Trash2, Pencil, FileText,
  Check, ChevronLeft, ChevronRight, ChevronDown,
  Loader2, BookOpen, Calendar, ArrowUpRight, CalendarPlus,
  Flag, ListChecks, MessageCircle,
} from "lucide-react";
import { useTasks, type Task, type Priority } from "@/lib/tasks-context";
import { cn } from "@/lib/utils";
import PlanModeSelector, { type KbMode, type PacingMode } from "@/components/goal/PlanModeSelector";
import PlanDraftPreview, { type MacroPlanDraft, type PlanExecutionGuide } from "@/components/goal/PlanDraftPreview";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import { api, ApiError } from "@/lib/api";
import type { Goal } from "@/lib/stores/goalStore";
import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import TaskNoteDrawer from "@/components/notes/TaskNoteDrawer";
import { signalPiloContext } from "@/lib/technology/piloContext";
import { ensureGuestDatasetSeeded, guestApiGoals } from "@/lib/technology/guestData";
import { useAuth } from "@/components/technology/AuthProvider";
import { PRODUCT_STORAGE_KEYS, readProductArray, writeProductArray } from "@/lib/technology/productData";
import { followUpStatus, daysUntilWorkDeadline, workBlocker, workFollowUpDate, workWait, type WorkWait } from "@/lib/technology/workFollowUp";

import { getIsoDateForTimezone, type DayScheduleBlock } from "@/lib/technology/dayScheduler";
import { productApi } from "@/lib/technology/productApi";
import WorkItemSources from "@/components/technology/WorkItemSources";
import { readScopedJson, writeScopedJson } from "@/lib/technology/scopedStorage";
import { buildPiloCoachHref } from "@/lib/technology/piloCoachRoute";
import { WEEKLY_WORK_REPORT_PROMPT } from "@/lib/technology/workspaceGuidance";

const TODAY = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; })();
const MONTH_NAMES = ["一月","二月","三月","四月","五月","六月","七月","八月","九月","十月","十一月","十二月"];
const DAY_NAMES_SHORT = ["一","二","三","四","五","六","日"];

const STATUS_LABEL: Record<string, string> = {
  active: "进行中", completed: "已完成", paused: "暂停", abandoned: "已归档",
};

const GUEST_DEMO_GOALS: Record<string, Goal> = Object.fromEntries(
  guestApiGoals().map((goal) => [goal.id, { ...goal, work_schedule: goal.work_schedule ?? "all", meta: {}, kb_id: null }]),
);

const LOCAL_GOAL_TYPES: Record<string, Goal["type"]> = {
  "工作事项": "work",
  "考试备考": "exam",
  "认证学习": "certification",
  "技能提升": "skill",
  "阅读计划": "reading",
  "语言学习": "language",
  "习惯养成": "habit",
};

function readLocalGoal(id: string): Goal | null {
  const stored = readProductArray<Record<string, unknown>>(PRODUCT_STORAGE_KEYS.goals, [])
    .find((item) => String(item.id) === id);
  if (!stored || typeof stored.name !== "string") return null;
  const dailyText = String(stored.daily ?? "");
  const dailyMinutes = Number.parseFloat(dailyText.match(/[\d.]+/)?.[0] ?? "0");
  const status = stored.status === "paused" || stored.status === "已暂停" ? "paused"
    : stored.status === "completed" || stored.status === "已完成" ? "completed"
      : stored.status === "abandoned" || stored.status === "已归档" ? "abandoned" : "active";
  return {
    id,
    type: (typeof stored.apiType === "string" ? stored.apiType : LOCAL_GOAL_TYPES[String(stored.type)]) as Goal["type"] ?? "skill",
    title: stored.name,
    deadline: String(stored.deadlineDate ?? ""),
    daily_hours: dailyMinutes / 60,
    current_level: "beginner",
    status,
    meta: {},
    created_at: new Date().toISOString(),
    work_schedule: stored.work_schedule === "weekday" || stored.work_schedule === "weekend" ? stored.work_schedule : "all",
    contract: stored.contract as Goal["contract"],
    kb_id: null,
  };
}

function planErrorMessage(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return "当前账号没有权限读取这份执行计划，请重新登录后重试。";
    if (error.status === 404) return "事项或执行计划不存在，请返回任务跟进确认当前账号。";
  }
  return fallback;
}

function GoalExecutionPanel({
  goal,
  tasks,
  daysLeft,
  today,
  taskSync,
  onSelectDate,
}: {
  goal: Goal;
  tasks: Task[];
  daysLeft: number | null;
  today: string;
  taskSync: { loading: boolean; error: string | null; retry: () => void };
  onSelectDate: (date: string) => void;
}) {
  const trackedTasks = tasks.filter((task) => task.status !== "skipped" && task.status !== "abandoned");
  const incompleteTasks = trackedTasks.filter((task) => !task.done);
  const remainingMinutes = incompleteTasks.reduce((total, task) => total + task.estimatedMinutes, 0);
  const dailyCapacityMinutes = Math.max(0, Math.round(goal.daily_hours * 60));
  const hasCapacityPlan = dailyCapacityMinutes > 0 && daysLeft !== null;
  const requiredMinutesPerDay = daysLeft === null ? 0 : Math.ceil(remainingMinutes / Math.max(daysLeft, 1));
  const loadRatio = dailyCapacityMinutes
    ? requiredMinutesPerDay / dailyCapacityMinutes
    : requiredMinutesPerDay > 0 ? 2 : 0;
  const isOverCapacity = dailyCapacityMinutes > 0 && loadRatio > 1;
  const overloadMinutes = Math.max(0, requiredMinutesPerDay - dailyCapacityMinutes);
  const overloadPercent = dailyCapacityMinutes
    ? Math.round((overloadMinutes / dailyCapacityMinutes) * 100)
    : 0;
  const capacityScale = isOverCapacity ? Math.max(1.2, loadRatio * 1.08) : 1;
  const capacityMarkerPercent = dailyCapacityMinutes
    ? Math.min(100, 1 / capacityScale * 100)
    : 0;
  const requiredFillPercent = dailyCapacityMinutes
    ? Math.min(100, loadRatio / capacityScale * 100)
    : requiredMinutesPerDay > 0 ? 100 : 0;
  const dateAtOffset = (offset: number) => {
    const date = new Date(`${today}T12:00:00`);
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  const weekDays = Array.from({ length: 7 }, (_, offset) => {
    const date = dateAtOffset(offset);
    const dateTasks = trackedTasks.filter((task) => task.date === date);
    const day = new Date(`${date}T12:00:00`);
    const labels = ["日", "一", "二", "三", "四", "五", "六"];
    return {
      date,
      label: offset === 0 ? "今天" : `周${labels[day.getDay()]}`,
      dateLabel: formatDisplayDate(date, { includeYear: false }),
      total: dateTasks.length,
      done: dateTasks.filter((task) => task.done).length,
      plannedMinutes: dateTasks.reduce((total, task) => total + task.estimatedMinutes, 0),
      completedMinutes: dateTasks.filter((task) => task.done).reduce((total, task) => total + task.estimatedMinutes, 0),
    };
  });
  const analysisRef = useRef<HTMLDetailsElement>(null);
  function closeAnalysis() {
    if (!analysisRef.current) return;
    analysisRef.current.open = false;
    analysisRef.current.querySelector("summary")?.focus({ preventScroll: true });
  }
  useEffect(() => {
    const element = analysisRef.current;
    if (!element) return;
    function dismiss(event: Event) {
      if (element?.open && !element.contains(event.target as Node)) element.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && element?.open) {
        closeAnalysis();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [taskSync.loading, taskSync.error, trackedTasks.length]);
  const upcomingCount = weekDays.reduce((total, day) => total + day.total, 0);
  const maxWeekMinutes = Math.max(dailyCapacityMinutes, ...weekDays.map((day) => day.plannedMinutes), 1);
  if (taskSync.loading || taskSync.error || !trackedTasks.length) return null;

  const completedTasks = trackedTasks.length - incompleteTasks.length;
  const missing = incompleteTasks.filter((task) => !task.estimatedMinutes).length;
  const duration = remainingMinutes < 60
    ? `${remainingMinutes} 分钟`
    : `${Math.round(remainingMinutes / 6) / 10} 小时`;
  const remaining = missing === 0 ? `剩余 ${duration}`
    : remainingMinutes ? `已估 ${duration} · ${missing} 项未估时` : `${missing} 项未估时`;
  const capacityStatus = dailyCapacityMinutes === 0
    ? "未设置日投入"
    : isOverCapacity
      ? `超出 ${overloadPercent}%`
      : loadRatio > 0.8
        ? "接近投入上限"
        : "时间充足";
  const capacityStatusTone = dailyCapacityMinutes === 0
    ? "is-unset"
    : isOverCapacity
      ? "is-overloaded"
      : loadRatio > 0.8
        ? "is-near"
        : "is-sufficient";
  const capacityUsagePercent = dailyCapacityMinutes > 0 ? Math.round(loadRatio * 100) : 0;
  const capacitySummary = dailyCapacityMinutes === 0
    ? "设置每日可投入时间后显示占用比例"
    : isOverCapacity
      ? `超出每日可投入 ${overloadMinutes} 分钟`
      : `占用 ${capacityUsagePercent}%，还可安排 ${Math.max(0, dailyCapacityMinutes - requiredMinutesPerDay)} 分钟/日`;
  return (
    <details ref={analysisRef} className="work-task-analysis" onToggle={(event) => {
      if (event.currentTarget.open) event.currentTarget.querySelector<HTMLButtonElement>(".work-analysis-close")?.focus({ preventScroll: true });
    }}>
      <summary>
        <span>进度与排期</span>
        <small>已完成 {completedTasks}/{trackedTasks.length} · {remaining}</small>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="goal-work-chart-pane">
        <button type="button" className="work-analysis-close" onClick={closeAnalysis} aria-label="收起排期">
          收起 <ChevronDown size={14} aria-hidden="true" />
        </button>
        <section className="goal-execution" aria-label="当前事项执行节奏">
          <progress value={completedTasks} max={trackedTasks.length} aria-label="事项完成进度" />
          {hasCapacityPlan && incompleteTasks.length > 0 && !missing && <section className={`goal-execution-capacity ${isOverCapacity ? "is-overloaded" : ""}`} aria-label="每日投入">
            <header className="goal-execution-section-header">
              <span><Clock size={14} aria-hidden="true" />每日投入</span>
              <em className={`goal-execution-section-status goal-capacity-status ${capacityStatusTone}`}>{capacityStatus}</em>
            </header>
            <div className="goal-execution-capacity-summary">
              <div>
                <span>计划所需</span>
                <strong>{requiredMinutesPerDay}<small>分钟/日</small></strong>
              </div>
            </div>
            <div
              className={`goal-execution-capacity-track ${isOverCapacity ? "is-overloaded" : ""}`}
              role="img"
              aria-label={`每天计划需要 ${requiredMinutesPerDay} 分钟，每日可投入 ${dailyCapacityMinutes} 分钟${isOverCapacity ? `，超出 ${overloadMinutes} 分钟，超出比例 ${overloadPercent}%` : ""}`}
            >
              <i style={{ width: `${isOverCapacity ? capacityMarkerPercent : requiredFillPercent}%` }} />
              {isOverCapacity && (
                <em
                  aria-hidden="true"
                  style={{
                    left: `${capacityMarkerPercent}%`,
                    width: `${Math.max(0, requiredFillPercent - capacityMarkerPercent)}%`,
                  }}
                />
              )}
              {dailyCapacityMinutes > 0 && <span aria-hidden="true" style={{ left: `${capacityMarkerPercent}%` }} />}
            </div>
            <footer>
              <span>{capacitySummary}</span>
            </footer>
          </section>}

          <section className="goal-execution-week" aria-label="未来一周任务安排">
            <header className="goal-execution-section-header">
              <span><Calendar size={14} aria-hidden="true" />未来一周安排</span>
              <strong className="goal-execution-section-status">{upcomingCount} 项已安排</strong>
            </header>
            <div className="goal-execution-week-chart" role="group" aria-label={`未来七天共安排 ${upcomingCount} 项任务`}>
              {weekDays.map((day, index) => (
                <button
                  type="button"
                  key={day.date}
                  className={`${index === 0 ? "is-today" : ""} ${day.total ? "is-planned" : "is-empty"} ${day.done === day.total && day.total > 0 ? "is-complete" : ""} ${day.plannedMinutes > dailyCapacityMinutes && dailyCapacityMinutes > 0 ? "is-risk" : ""}`}
                  style={{ animationDelay: `${120 + index * 40}ms` }}
                  aria-label={`打开${day.dateLabel}${day.label}的任务日历，计划 ${day.plannedMinutes} 分钟，完成 ${day.completedMinutes} 分钟`}
                  onClick={() => {
                    if (analysisRef.current) analysisRef.current.open = false;
                    onSelectDate(day.date);
                  }}
                >
                  <b>{!day.total ? "—" : <>{day.plannedMinutes}<small>分</small></>}</b>
                  <span className="goal-execution-week-track" aria-hidden="true">
                    <i style={{ height: `${Math.max(day.plannedMinutes ? 8 : 0, day.plannedMinutes / maxWeekMinutes * 100)}%` }} />
                    <em style={{ height: `${Math.max(day.completedMinutes ? 4 : 0, day.completedMinutes / maxWeekMinutes * 100)}%` }} />
                    {dailyCapacityMinutes > 0 && <u style={{ bottom: `${Math.min(100, dailyCapacityMinutes / maxWeekMinutes * 100)}%` }} />}
                  </span>
                  <strong>{day.label}</strong>
                  <small>{Number(day.date.slice(5, 7))}/{Number(day.date.slice(8))}</small>
                  <span className="goal-execution-week-tooltip" role="tooltip">
                    <strong>{day.dateLabel} · {day.label}</strong>
                    <small>{day.total} 项任务，计划 {day.plannedMinutes} 分钟</small>
                    <small>已完成 {day.completedMinutes} 分钟，剩余 {Math.max(0, day.plannedMinutes - day.completedMinutes)} 分钟</small>
                  </span>
                </button>
              ))}
            </div>
            <footer><span><i className="is-planned" />计划量</span><span><i className="is-done" />已完成量</span>{dailyCapacityMinutes > 0 && <span><i className="is-capacity" />可投入上限</span>}</footer>
          </section>
        </section>
      </div>
    </details>
  );
}

// ── 月历组件 ─────────────────────────────────────────────────
function MiniCalendar({
  tasksByDate, selectedDate, onSelect,
}: {
  tasksByDate: Record<string, Task[]>; selectedDate: string; onSelect: (d: string) => void;
}) {
  const todayParts = TODAY.split("-");
  const [viewYear, setViewYear] = useState(Number(todayParts[0]));
  const [viewMonth, setViewMonth] = useState(Number(todayParts[1]) - 1);

  useEffect(() => {
    const [year, month] = selectedDate.split("-").map(Number);
    if (!year || !month) return;
    setViewYear(year);
    setViewMonth(month - 1);
  }, [selectedDate]);

  function prevMonth() {
    if (viewMonth === 0) { setViewMonth(11); setViewYear((y) => y - 1); }
    else setViewMonth((m) => m - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewMonth(0); setViewYear((y) => y + 1); }
    else setViewMonth((m) => m + 1);
  }

  function fmt(y: number, m: number, d: number) {
    return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstDow = new Date(viewYear, viewMonth, 1).getDay();
  const startOffset = firstDow === 0 ? 6 : firstDow - 1;

  const cells: (number | null)[] = [
    ...Array(startOffset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="goal-mini-calendar w-full">
      <div className="goal-mini-calendar-header mb-1.5 flex items-center justify-between">
        <button type="button" aria-label="上个月" onClick={prevMonth} className="p-1 rounded-lg hover:bg-gray-100 text-gray-500 transition">
          <ChevronLeft size={14} />
        </button>
        <div className="goal-mini-calendar-heading">
          <span className="goal-mini-calendar-title text-gray-700">{viewYear}年 {MONTH_NAMES[viewMonth]}</span>
          <div className="goal-mini-calendar-legend text-gray-400" aria-label="任务状态图例">
            <span>
              <i style={{ backgroundColor: "var(--accent)" }} />已完成
            </span>
            <span>
              <i className="bg-amber-400" />待完成
            </span>
          </div>
        </div>
        <button type="button" aria-label="下个月" onClick={nextMonth} className="p-1 rounded-lg hover:bg-gray-100 text-gray-500 transition">
          <ChevronRight size={14} />
        </button>
      </div>

      <div className="goal-mini-calendar-body">
        <div className="goal-mini-calendar-weekdays mb-0.5 grid grid-cols-7">
          {DAY_NAMES_SHORT.map((d) => (
            <div key={d} className="py-0.5 text-center text-gray-300">{d}</div>
          ))}
        </div>

        <div className="goal-mini-calendar-days grid grid-cols-7 gap-y-px">
          {cells.map((day, i) => {
            if (!day) return <div key={i} />;
            const dateStr = fmt(viewYear, viewMonth, day);
            const hasTasks = !!tasksByDate[dateStr]?.length;
            const allDone = hasTasks && tasksByDate[dateStr].every((t) => t.done);
            const isToday = dateStr === TODAY;
            const isSelected = dateStr === selectedDate;
            return (
              <button key={i} onClick={() => onSelect(dateStr)}
                className={cn(
                  "relative flex flex-col items-center justify-center rounded-md leading-none transition",
                  isSelected ? "text-white font-semibold"
                  : isToday ? "font-bold text-gray-900 ring-1 ring-inset ring-gray-300"
                  : "text-gray-600 hover:bg-gray-100",
                )}
                style={isSelected ? { backgroundColor: "var(--accent)" } : {}}
              >
                {day}
                {hasTasks && (
                  <span className="absolute bottom-0.5 w-1 h-1 rounded-full"
                    style={{ backgroundColor: isSelected ? "rgba(255,255,255,0.7)" : allDone ? "var(--accent)" : "#f59e0b" }} />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const PRIORITY_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };
const PRIORITY_DOT: Record<string, string> = { high: "bg-red-400", medium: "bg-yellow-400", low: "bg-gray-300" };
function TaskGuide({ guide }: { guide: Task["executionGuide"] }) {
  if (!guide) return null;
  const clean = (items?: string[]) => items?.map((text) => text.trim()).filter(Boolean) ?? [];
  const steps = guide.steps?.filter((step) => (typeof step === "string" ? step : step.instruction)?.trim()) ?? [];
  const deliverable = guide.deliverable?.trim() || guide.project_task?.deliverable?.trim();
  const criteria = [...new Set([...clean(guide.done_criteria), ...clean(guide.pass_criteria)])];
  const notes = [
    ["为什么现在做", guide.why_now?.trim()],
    ["必须覆盖", clean(guide.boundaries?.must_master).join("；")],
    ["简要确认", clean(guide.boundaries?.understand).join("；")],
    ["本次跳过", clean(guide.boundaries?.may_skip).join("；")],
    ["必查", clean(guide.assessment?.must_answer).join("；")],
    ["追问", clean(guide.assessment?.follow_ups).join("；")],
    ["实操", clean(guide.assessment?.practical).join("；")],
  ].filter(([, value]) => value);
  if (!notes.length && !steps.length && !deliverable && !criteria.length) return null;
  return (
    <details className="goal-today-task-guide">
      <summary>任务说明</summary>
      {notes.map(([label, value]) => <p key={label}><strong>{label}</strong>{value}</p>)}
      {steps.length > 0 && <ol>{steps.map((step, index) => <li key={index}>{typeof step === "string" ? step : step.instruction}{typeof step !== "string" && step.estimated_mins > 0 && `（${step.estimated_mins} 分钟）`}</li>)}</ol>}
      {deliverable && <p><strong>产出</strong>{deliverable}</p>}
      {criteria.length > 0 && <><strong>验收标准</strong><ul>{criteria.map((text) => <li key={text}>{text}</li>)}</ul></>}
    </details>
  );
}

function MeetingTaskSources({ task }: { task: Task }) {
  const sources = task.executionGuide?.source_refs?.filter((source) => source.locator === "工作记录" && source.item_id) ?? [];
  if (!sources.length) return null;
  return (
    <ul className="goal-task-sources">
      {sources.map((source) => (
        <li key={source.item_id}>
          <Link href={`/studio/work/notes?noteId=${encodeURIComponent(source.item_id)}`}>
            <FileText size={13} aria-hidden="true" /> 查看原文：{source.item_title || "工作记录"}
          </Link>
          {source.snippet && <blockquote>{source.snippet}</blockquote>}
        </li>
      ))}
    </ul>
  );
}

type TaskView = "all" | "today" | "calendar";

function GoalTasksWorkspace({
  goal,
  tasks,
  view,
  onViewChange,
  selectedDate,
  onSelectDate,
  onToggleTask,
  focusTaskId,
  today,
  taskSync,
}: {
  goal: Goal;
  tasks: Task[];
  view: TaskView;
  onViewChange: (view: TaskView) => void;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onToggleTask: (taskId: string) => void;
  focusTaskId?: string | null;
  today: string;
  taskSync: { loading: boolean; error: string | null; retry: () => void };
}) {
  const { addTask, updateTask, deleteTask } = useTasks();
  const { confirmAction } = useConfirmDialog();
  const { showToast } = useToast();
  const [savingEdit, setSavingEdit] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState(today);
  const [addError, setAddError] = useState("");
  const [noteTask, setNoteTask] = useState<Task | null>(null);
  const createLock = useRef(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [newMinutes, setNewMinutes] = useState(30);
  const [newPriority, setNewPriority] = useState<Priority>("medium");
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editMinutes, setEditMinutes] = useState(30);
  const [editPriority, setEditPriority] = useState<Priority>("medium");
  const addRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (showAdd) addRef.current?.focus();
  }, [showAdd]);

  useEffect(() => {
    if (!focusTaskId) return;
    const timer = window.setTimeout(() => {
      workspaceRef.current?.querySelector<HTMLElement>('[data-search-target="true"]')?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusTaskId, selectedDate, view]);

  const visibleTasks = view === "all"
    ? [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || (a.date || "9999").localeCompare(b.date || "9999"))
    : tasks.filter((task) => task.date === (view === "today" ? today : selectedDate));
  const doneTasks = visibleTasks.filter((task) => task.done).length;
  const tasksByDate = tasks.reduce<Record<string, Task[]>>((acc, task) => {
    if (!acc[task.date]) acc[task.date] = [];
    acc[task.date].push(task);
    return acc;
  }, {});

  function beginAdd() {
    workspaceRef.current?.querySelector(".work-list-scroll")?.scrollTo({ top: 0 });
    setNewDate(view === "calendar" ? selectedDate : today);
    setShowAdd(true);
  }

  function cancelAdd() {
    setShowAdd(false);
    setNewTitle("");
    setNewMinutes(30);
    setNewPriority("medium");
    setAddError("");
  }

  async function submitAdd() {
    const title = newTitle.trim();
    if (!title || !newDate || createLock.current) return;
    createLock.current = true;
    setIsCreating(true);
    setAddError("");
    try {
      await addTask({
        title,
        goalId: goal.id,
        goalTitle: goal.title,
        done: false,
        estimatedMinutes: Math.min(480, Math.max(5, newMinutes || 30)),
        date: newDate,
        priority: newPriority,
      });
      if (view === "calendar") onSelectDate(newDate);
      if (view === "today" && newDate !== today) onViewChange("all");
      cancelAdd();
      requestAnimationFrame(() => addButtonRef.current?.focus());
    } catch (error) {
      setAddError(error instanceof Error ? error.message : "任务保存失败，请重试。");
    } finally {
      createLock.current = false;
      setIsCreating(false);
    }
  }

  function beginEdit(task: Task) {
    setEditingId(task.id);
    setEditTitle(task.title);
    setEditMinutes(task.estimatedMinutes);
    setEditPriority(task.priority ?? "medium");
  }

  async function saveEdit(taskId: string) {
    const title = editTitle.trim();
    if (!title || savingEdit) return;
    setSavingEdit(true);
    try {
      await updateTask(taskId, {
        title,
        estimatedMinutes: Math.min(480, Math.max(5, editMinutes || 30)),
        priority: editPriority,
      });
      setEditingId(null);
    } catch {
      showToast("任务修改未保存，请重试", "error");
    } finally {
      setSavingEdit(false);
    }
  }

  async function removeTask(task: Task) {
    if (!await confirmAction({
      title: `删除任务“${task.title}”？`,
      description: "删除后无法恢复。",
      confirmLabel: "确认删除", cancelLabel: "保留任务", tone: "danger",
    })) return;
    try {
      await deleteTask(task.id);
    } catch {
      showToast("任务删除失败，请重试", "error");
    }
  }

  return (
    <div ref={workspaceRef} className="goal-tasks-workspace work-task-list">
      <div className="work-section-heading work-list-toolbar">
        <h2>任务清单{view === "today" && visibleTasks.length > 0 && (
          <small aria-label={`今日已完成 ${doneTasks}/${visibleTasks.length}`}>{doneTasks}/{visibleTasks.length}</small>
        )}</h2>
        <div className="work-task-filters" role="group" aria-label="查看任务">
          <button type="button" className={view === "all" ? "is-active" : ""} aria-pressed={view === "all"} onClick={() => onViewChange("all")}>全部</button>
          <button type="button" className={view === "today" ? "is-active" : ""} aria-pressed={view === "today"} onClick={() => onViewChange("today")}>今日</button>
          <button type="button" className={view === "calendar" ? "is-active" : ""} aria-pressed={view === "calendar"} onClick={() => onViewChange("calendar")}><Calendar size={14} aria-hidden="true" />日历</button>
        </div>
        {!taskSync.loading && !taskSync.error && (
          <button ref={addButtonRef} type="button" className="primary-action work-new-task"
            aria-expanded={showAdd} onClick={() => showAdd ? addRef.current?.focus() : beginAdd()}>
            <Plus size={16} aria-hidden="true" />新建任务
          </button>
        )}
      </div>

      <div className="work-list-scroll" key={view}>
      {showAdd && !taskSync.loading && !taskSync.error && (
        <form className="work-task-composer" onSubmit={(event) => { event.preventDefault(); void submitAdd(); }} onKeyDown={(event) => {
          if (event.key !== "Escape" || isCreating || event.nativeEvent.isComposing) return;
          event.preventDefault();
          cancelAdd();
          requestAnimationFrame(() => addButtonRef.current?.focus());
        }}>
          <div className="work-quick-entry">
            <input ref={addRef} aria-label="任务名称" required disabled={isCreating} value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder={tasks.length ? "接下来要做什么？" : "输入第一项任务，回车保存"} />
            <button type="button" className="goal-work-quiet" disabled={isCreating} onClick={() => {
                cancelAdd();
                requestAnimationFrame(() => addButtonRef.current?.focus());
              }}>取消</button>
            <button type="submit" className="primary-action goals-panel-create" disabled={!newTitle.trim() || isCreating}>{isCreating ? "正在保存…" : "保存任务"}</button>
          </div>
            <div className="work-task-composer-options">
              <div className="work-date-field"><span>安排日期</span><DatePicker inline floating label="安排日期" value={newDate} today={today} clearable={false} onChange={setNewDate} /></div>
              <label>预计分钟<input type="number" min={5} max={480} value={newMinutes || ""} onChange={(event) => setNewMinutes(Number(event.target.value))} /></label>
              <label>优先级<select value={newPriority} onChange={(event) => setNewPriority(event.target.value as Priority)}>
                {(["high", "medium", "low"] as const).map((priority) => <option key={priority} value={priority}>{PRIORITY_LABEL[priority]}</option>)}
              </select></label>
            </div>
            {addError && <p role="alert">{addError}</p>}
        </form>
      )}

      {view === "calendar" && (
        <>
          <MiniCalendar tasksByDate={tasksByDate} selectedDate={selectedDate} onSelect={onSelectDate} />
          <div className="work-calendar-caption">
            <h3>{selectedDate === today ? "今日任务" : formatDisplayDate(selectedDate)}</h3>
            {visibleTasks.length > 0 && <span>{doneTasks} / {visibleTasks.length} 已完成</span>}
            {selectedDate !== today && <button type="button" className="goal-work-quiet" onClick={() => onSelectDate(today)}>回到今天</button>}
          </div>
        </>
      )}

      {taskSync.loading ? <p className="work-task-placeholder" role="status">正在加载任务…</p>
        : taskSync.error ? <p className="work-task-placeholder" role="alert">任务加载失败 <button type="button" className="goal-work-quiet" onClick={taskSync.retry}>重试</button></p>
        : visibleTasks.length === 0 && !showAdd && (view === "all" ? (
          <div className="product-empty-state work-list-empty">
            <ListChecks size={26} aria-hidden="true" />
            <strong>还没有任务</strong>
            <p>点击「新建任务」记下下一步，或<Link href={`/studio/work/goals/${encodeURIComponent(goal.id)}?tab=plan`} scroll={false}>查看执行计划</Link>。</p>
          </div>
        ) : (
          <div className="work-task-placeholder">
            <ListChecks size={21} aria-hidden="true" />
            <strong>当天没有任务</strong>
          </div>
        ))}

      <div className="work-task-rows">
        {visibleTasks.map((task) => (
          <div
            key={task.id}
            data-search-target={focusTaskId === task.id ? "true" : undefined}
            className={cn("goal-task-item group flex items-start gap-2 rounded-xl px-2.5 py-2.5 transition", focusTaskId === task.id && "is-search-target")}
          >
            <button type="button" onClick={() => onToggleTask(task.id)} className="mt-0.5 flex-shrink-0" aria-label={task.done ? "标记为未完成" : "标记为已完成"}>
              {task.done
                ? <CheckCircle2 size={15} style={{ color: "var(--accent)" }} />
                : <Circle size={15} className="flex-shrink-0 text-gray-300 transition group-hover:text-gray-400" />}
            </button>
            {editingId === task.id ? (
              <fieldset disabled={savingEdit} className="goal-task-inline-editor min-w-0 flex-1">
                <input
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveEdit(task.id);
                    if (event.key === "Escape") setEditingId(null);
                  }}
                  aria-label="编辑任务名称"
                  className="goal-task-editor-title w-full outline-none"
                  autoFocus
                />
                <div className="goal-task-editor-controls">
                  <label className="goal-task-duration-control">
                    <span className="goal-task-control-label">预计时长</span>
                    <Clock size={13} aria-hidden="true" />
                    <input
                      type="number"
                      min={5}
                      max={480}
                      value={editMinutes}
                      onChange={(event) => setEditMinutes(Number(event.target.value))}
                      className="goal-task-minutes text-center outline-none"
                    />
                    <em>分钟</em>
                  </label>
                  <div className="goal-task-priority-options" aria-label="任务优先级">
                    <span className="goal-task-control-label">优先级</span>
                    {(["high", "medium", "low"] as Priority[]).map((priority) => (
                      <button
                        key={priority}
                        type="button"
                        onClick={() => setEditPriority(priority)}
                        aria-pressed={editPriority === priority}
                        className={`goal-task-priority-option is-${priority}`}
                      >
                        {PRIORITY_LABEL[priority]}
                      </button>
                    ))}
                    </div>
                    <div className="goal-task-editor-actions">
                      <button type="button" onClick={() => void saveEdit(task.id)} className="goal-task-editor-save" aria-label="应用编辑">
                        应用
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} className="goal-task-editor-cancel" aria-label="取消编辑">
                        取消
                      </button>
                    </div>
                  </div>
                </fieldset>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <p className={cn("text-[13px] font-medium leading-snug", task.done ? "text-gray-400 line-through" : "text-gray-700")}>{task.title}</p>
                    {task.description && <p className="goal-task-description mt-1 text-[11px] leading-relaxed">{task.description}</p>}
                    <MeetingTaskSources task={task} />
                    <TaskGuide guide={task.executionGuide} />
                    <span className="goal-task-meta mt-1.5 flex w-fit flex-wrap items-center gap-1 rounded-full py-0.5 text-[11px]">
                      <span className={cn("h-1.5 w-1.5 rounded-full", PRIORITY_DOT[task.priority ?? "medium"])} />
                      <Clock size={10} />{task.estimatedMinutes ? `${task.estimatedMinutes} 分钟` : "未估时"}
                      {view === "all" && <span>· {task.date === today ? "今天" : formatDisplayDate(task.date) || "未排期"}</span>}
                    </span>
                  </div>
                  <div className="goal-task-actions flex shrink-0 items-center gap-0.5">
                    <button type="button" onClick={() => setNoteTask(task)} className="rounded-md p-1.5 transition hover:bg-gray-100" aria-label={`为“${task.title}”记笔记`}>
                      <FileText size={13} />
                    </button>
                    <button type="button" onClick={() => beginEdit(task)} className="rounded-md p-1.5 text-gray-400 transition hover:bg-gray-100" aria-label={`编辑任务“${task.title}”`}>
                      <Pencil size={12} />
                    </button>
                    <button type="button" onClick={() => void removeTask(task)} className="rounded-md p-1.5 text-gray-400 transition hover:bg-red-50 hover:text-red-500" aria-label={`删除任务“${task.title}”`}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
        ))}
      </div>
      </div>
      <TaskNoteDrawer task={noteTask} onClose={() => setNoteTask(null)} />
    </div>
  );
}

interface PlanTask {
  id: string;
  title: string;
  estimated_mins: number;
  status: string;
  scheduled_date: string;
  objective: string;
  execution_guide: PlanExecutionGuide;
}

interface MacroPlan {
  id: string;
  version: number;
  created_at: string;
  phases: { name: string; focus: string; days: number; start_date?: string; end_date?: string; total: number; done: number; tasks: PlanTask[] }[];
  total_tasks: number;
  completed_tasks: number;
  can_undo?: boolean;
  contract_version?: number;
  next_window_strategy?: string;
  generation?: { kind: "model" | "fallback"; fallback_used: boolean; latency_ms: number };
}

function fmtDate(iso: string) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
function buildDayMapFromPlan(phases: MacroPlan["phases"]): Map<string, number> {
  const dates = new Set<string>();
  for (const p of phases) for (const t of p.tasks) if (t.scheduled_date) dates.add(t.scheduled_date);
  const sorted = Array.from(dates).sort();
  const map = new Map<string, number>();
  sorted.forEach((d, i) => map.set(d, i + 1));
  return map;
}
function dayLabel(n: number) { return `第 ${n} 天`; }

function formatDailyHours(hours: number) {
  return hours >= 1 ? `${hours} 小时` : `${Math.round(hours * 60)} 分钟`;
}

function PlanOverview({ goal, onScheduleSaved, refreshKey }: {
  goal: Goal;
  onScheduleSaved: (goal: Goal) => void;
  refreshKey?: number;
}) {
  const { id: goalId, title: goalTitle, type } = goal;
  const { refresh: refreshTasks } = useTasks();
  const { status: authStatus } = useAuth();
  const [plan, setPlan] = useState<MacroPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [showPlanMode, setShowPlanMode] = useState(false);
  const [draft, setDraft] = useState<MacroPlanDraft | null>(null);
  const [expandedPhases, setExpandedPhases] = useState<Set<number>>(new Set());
  const [planError, setPlanError] = useState<string | null>(null);
  const [windowMessage, setWindowMessage] = useState("");
  const fetchPlan = useCallback(async () => {
    if (authStatus !== "authenticated") {
      setLoading(false);
      return;
    }
    setPlanError(null);
    try {
      const res = await api.get<{ plan: MacroPlan | null }>(`/api/v1/goals/${goalId}/plan`);
      setPlan(res.plan);
    } catch (error) {
      setPlan(null);
      setPlanError(planErrorMessage(error, "执行计划同步失败，请重试。"));
    } finally {
      setLoading(false);
    }
  }, [authStatus, goalId]);

  useEffect(() => { fetchPlan(); }, [fetchPlan, refreshKey]);

  async function handleRegenerate(mode: KbMode = "no_kb", intentSupplement = "", pacingMode: PacingMode = "fixed") {
    if (authStatus !== "authenticated") {
      setPlanError("当前事项保存在本机，请登录后生成执行计划。");
      return;
    }
    setRegenerating(true);
    setPlanError(null);
    try {
      const nextDraft = await api.post<MacroPlanDraft>(`/api/v1/agent/macro-plan/${goalId}`, {
        kb_mode: mode,
        user_intent_supplement: type !== "work"
          ? ["按工作事项制定执行计划，围绕实际产出、协作依赖与验收拆分行动。", intentSupplement].filter(Boolean).join("\n")
          : intentSupplement,
        pacing_mode: pacingMode,
      });
      setShowPlanMode(false);
      setDraft(nextDraft);
    } catch (error) {
      setPlanError(planErrorMessage(error, "执行计划生成失败，请检查服务后重试。"));
    } finally {
      setRegenerating(false);
    }
  }

  async function handleConfirmDraft() {
    if (!draft) return;
    setRegenerating(true);
    setPlanError(null);
    try {
      await api.post(`/api/v1/agent/macro-plan/${goalId}/${draft.plan_id}/confirm`, {});
      setDraft(null);
      refreshTasks();
      await fetchPlan();
    } catch (error) {
      setPlanError(planErrorMessage(error, "计划写入失败，请重试。"));
    } finally {
      setRegenerating(false);
    }
  }

  async function handleCancelDraft() {
    if (!draft || regenerating) return;
    const planId = draft.plan_id;
    setDraft(null);
    try {
      await api.post(`/api/v1/agent/macro-plan/${goalId}/${planId}/cancel`, {});
    } catch {
      // The draft remains inactive even if the lifecycle audit update cannot be synced.
    }
  }

  async function handleEditDraft(
    action: "too_slow" | "add_project" | "reduce_video" | "keep_front_change_back" | "skip_mastered" | "free_text",
    instruction: string,
    lockedIds: string[],
  ) {
    if (!draft || draft.contract_version !== 2) return;
    setRegenerating(true);
    setPlanError(null);
    try {
      const updated = await api.patch<MacroPlanDraft>(`/api/v1/agent/plan-drafts/${draft.plan_id}`, {
        action,
        instruction,
        locked_unit_ids: lockedIds,
        expected_revision: draft.draft_revision ?? 1,
      });
      setDraft(updated);
    } catch (error) {
      setPlanError(planErrorMessage(error, "草案修改失败，可能已在其他窗口更新。"));
    } finally {
      setRegenerating(false);
    }
  }

  async function handleExpandWindow() {
    if (plan?.contract_version !== 2 || regenerating) return;
    setRegenerating(true);
    setWindowMessage("");
    try {
      const result = await api.post<{ status: string; created_tasks: number; generation?: { kind: string } }>(`/api/v1/agent/plans/${goalId}/expand-window`, {});
      setWindowMessage(result.status === "complete" ? "计划已到截止日期" : `已根据执行证据展开 ${result.created_tasks} 天的任务（${result.generation?.kind === "fallback" ? "安全降级" : "模型生成"}）`);
      refreshTasks();
      await fetchPlan();
    } catch (error) {
      setWindowMessage(planErrorMessage(error, "请先完成或跳过当前窗口。"));
    } finally {
      setRegenerating(false);
    }
  }

  async function handleUndoPlan() {
    if (!plan?.can_undo || regenerating) return;
    setRegenerating(true);
    setPlanError(null);
    try {
      await api.post(`/api/v1/agent/macro-plan/${goalId}/${plan.id}/undo`, {});
      refreshTasks();
      await fetchPlan();
    } catch (error) {
      setPlanError(planErrorMessage(error, "无法撤销这次计划替换。"));
    } finally {
      setRegenerating(false);
    }
  }

  function togglePhase(i: number) {
    setExpandedPhases((prev) => {
      const next = new Set(prev);
      if (next.has(i)) { next.delete(i); } else { next.add(i); }
      return next;
    });
  }

  if (loading) return <div className="py-3 text-xs text-gray-400 text-center">加载中…</div>;

  if (planError && !draft && !showPlanMode) {
    return (
      <>
        <DataSyncNotice
          title="执行计划同步失败"
          message={planError}
          retryLabel="重新加载"
          onRetry={() => void fetchPlan()}
        />
        <div className="goal-plan-error goal-execution-empty-content" role="status">
          <span className="goal-execution-empty-icon" aria-hidden="true"><BookOpen size={20} /></span>
          <strong>执行计划暂未显示</strong>
          <p>事项和任务仍可正常使用</p>
        </div>
      </>
    );
  }

  if (!plan) {
    return (
      <>
        <div className="work-panel-empty">
          <span><ListChecks size={24} aria-hidden="true" /></span>
          <strong>还没有执行计划</strong>
          <p>{authStatus === "authenticated"
            ? "先预览阶段和任务，确认后再加入任务清单。"
            : "登录后可以按截止日期与可用时间生成执行计划。"}</p>
          {authStatus === "authenticated" ? (
            <button type="button" onClick={() => setShowPlanMode(true)} disabled={regenerating} className="primary-action goals-panel-create">
              {regenerating ? <><Loader2 size={15} className="animate-spin" />生成中…</> : <><Plus size={16} aria-hidden="true" />生成执行计划</>}
            </button>
          ) : <Link className="primary-action goals-panel-create" href="/login">登录</Link>}
        </div>
        <PlanModeSelector open={showPlanMode} busy={regenerating} error={planError ?? undefined} guestMode={authStatus === "unauthenticated"} hasKb={false} goalId={goalId} goalType="work" goalTitle={goalTitle} goal={goal} onScheduleSaved={onScheduleSaved} onClose={() => { setShowPlanMode(false); setPlanError(null); }} onConfirm={(mode, intent, pacing) => void handleRegenerate(mode, intent, pacing)} />
        {draft && <PlanDraftPreview draft={draft} goalTitle={goalTitle} busy={regenerating} error={planError ?? undefined} onEdit={(action, instruction, lockedIds) => void handleEditDraft(action, instruction, lockedIds)} onCancel={() => void handleCancelDraft()} onConfirm={() => void handleConfirmDraft()} />}
      </>
    );
  }

  const pct = plan.total_tasks > 0 ? Math.round(plan.completed_tasks / plan.total_tasks * 100) : 0;
  const dayMap = buildDayMapFromPlan(plan.phases);
  const totalDays = dayMap.size;
  const firstDate = plan.phases[0]?.start_date;
  const lastDate = plan.phases[plan.phases.length - 1]?.end_date;
  return (
    <>
    <div className="goal-plan-overview space-y-3">
      {/* 整体进度 */}
      <div className="goal-plan-summary flex items-center justify-between text-xs">
        <span className="text-gray-500">总体进度 <span className="font-semibold text-gray-800">{pct}%</span></span>
        <span className="text-gray-400">{plan.completed_tasks}/{plan.total_tasks} 已完成</span>
      </div>
      <div className="plan-progress-track w-full bg-gray-100 rounded-full h-1.5">
        <div className="goal-plan-progress-fill h-1.5 rounded-full transition-all" style={{ width: `${pct}%` }} />
      </div>
      {totalDays > 0 && firstDate && lastDate && (
        <p className="text-xs text-gray-400">
          预计 {totalDays} 天（{fmtDate(firstDate)} - {fmtDate(lastDate)}）
        </p>
      )}

      {/* 阶段列表 */}
      <div className="goal-plan-phase-list space-y-1.5 mt-1">
        {plan.phases.map((phase, i) => {
          const tasks = phase.tasks ?? [];
          const phasePct = phase.total > 0 ? Math.round(phase.done / phase.total * 100) : 0;
          const isComplete = phase.total > 0 && phase.done === phase.total;
          const isExpanded = expandedPhases.has(i);
          const startDay = phase.start_date ? dayMap.get(phase.start_date) : undefined;
          const endDay = phase.end_date ? dayMap.get(phase.end_date) : undefined;
          const phaseRange = startDay != null && endDay != null
            ? (startDay === endDay ? dayLabel(startDay) : `${dayLabel(startDay)}-${dayLabel(endDay)}`)
            : null;
          const phaseRangeTitle = phase.start_date && phase.end_date
            ? `${fmtDate(phase.start_date)} - ${fmtDate(phase.end_date)}`
            : "";
          return (
            <div key={i} className={`goal-plan-phase tone-${i % 3} rounded-xl border border-gray-100 overflow-hidden`}>
              {/* 阶段头 */}
              <button
                aria-expanded={isExpanded}
                onClick={() => togglePhase(i)}
                className="goal-plan-phase-heading w-full flex items-center gap-2 px-2.5 py-2 bg-gray-50 hover:bg-gray-100 transition text-left"
              >
                {isExpanded ? <ChevronDown size={12} className="text-gray-400 flex-shrink-0" /> : <ChevronRight size={12} className="text-gray-400 flex-shrink-0" />}
                <span
                  className={cn("plan-phase-title flex-1 truncate text-xs font-medium", isComplete ? "is-complete" : "text-gray-700")}
                  style={isComplete ? { color: "var(--accent)" } : {}}
                >
                  {isComplete ? "✓ " : ""}{phase.name}
                </span>
                {phaseRange && (
                  <span
                    className="text-xs font-mono text-gray-400 flex-shrink-0 cursor-default"
                    title={phaseRangeTitle}
                  >
                    {phaseRange}
                  </span>
                )}
                <span className="text-xs text-gray-400 flex-shrink-0">{phase.done}/{phase.total}</span>
              </button>

              {/* 进度条 */}
              <div className="plan-phase-progress-track h-1 bg-gray-200">
                <div className="goal-plan-phase-fill h-1 transition-all" style={{ width: `${phasePct}%` }} />
              </div>

              {/* 阶段焦点 + 任务列表 */}
              {isExpanded && (
                <div className="bg-white">
                  {phase.focus && (
                    <p className="text-xs text-gray-400 px-3 pt-2 pb-1 leading-snug">{phase.focus}</p>
                  )}
                  {tasks.length === 0 && (
                    <p className="text-xs text-gray-400 px-3 py-3 text-center">暂无任务数据</p>
                  )}
                  {tasks.map((task, ti) => {
                    const isDone = task.status === "completed" || task.status === "done";
                    const dn = task.scheduled_date ? dayMap.get(task.scheduled_date) : undefined;
                    return (
                      <article key={task.id} className="goal-plan-task border-t border-gray-50 transition group">
                        <div className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50">
                        {/* 任务序号用于定位 */}
                        <span
                          title={isDone ? "任务已完成" : "任务序号"}
                          className="plan-task-number flex h-5 w-5 flex-shrink-0 cursor-default items-center justify-center rounded border border-gray-200 text-[10px] font-semibold text-gray-400"
                        >
                          {ti + 1}
                        </span>

                        {dn != null && (
                          <span
                            className="text-xs text-gray-400 flex-shrink-0 cursor-default"
                            title={task.scheduled_date ? fmtDate(task.scheduled_date) : ""}
                          >
                            {dayLabel(dn)}
                          </span>
                        )}

                        {/* 任务标题 */}
                        <span className={cn("work-plan-task-title flex-1 text-xs leading-snug", isDone ? "line-through text-gray-400" : "text-gray-700")}>
                          {task.title}
                        </span>

                        {/* 时长 */}
                        <span className="flex items-center gap-0.5 text-xs text-gray-400 flex-shrink-0">
                          <Clock size={9} />{task.estimated_mins} 分钟
                        </span>

                        {isDone && <span className="text-xs text-gray-500">已完成</span>}
                        </div>
                        {task.execution_guide && (task.execution_guide.steps?.length ?? 0) > 0 && (
                          <details className="goal-plan-task-guide">
                            <summary>查看执行方法与验收标准</summary>
                            <div>
                              {task.execution_guide.why_now && <p><strong>为什么现在做</strong>{task.execution_guide.why_now}</p>}
                              {task.execution_guide.boundaries && <p><strong>工作范围</strong>必须覆盖：{task.execution_guide.boundaries.must_master.join("；")}；简要确认：{task.execution_guide.boundaries.understand.join("；") || "无"}；本次跳过：{task.execution_guide.boundaries.may_skip.join("；") || "无"}</p>}
                              <p><strong>怎么执行</strong></p>
                              <ol>{task.execution_guide.steps?.map((step, index) => <li key={typeof step === "string" ? step : `${step.mode}-${index}`}>{typeof step === "string" ? step : `${step.instruction}（${step.estimated_mins} 分钟）`}</li>)}</ol>
                              <p><strong>本次产出</strong>{task.execution_guide.deliverable || task.execution_guide.project_task?.deliverable}</p>
                              {task.execution_guide.assessment && <p><strong>当天验收</strong>必查：{task.execution_guide.assessment.must_answer.join("；")}；追问：{task.execution_guide.assessment.follow_ups.join("；") || "无"}；实操：{task.execution_guide.assessment.practical.join("；")}</p>}
                              <p><strong>完成标准</strong></p>
                              <ul>{(task.execution_guide.done_criteria || task.execution_guide.pass_criteria || []).map((criterion) => <li key={criterion}>{criterion}</li>)}</ul>
                              {(task.execution_guide.remediation?.length ?? 0) > 0 && <p><strong>未通过补救</strong>{task.execution_guide.remediation?.join("；")}</p>}
                              {((task.execution_guide.source_refs?.length ?? 0) > 0 || (task.execution_guide.resources?.length ?? 0) > 0) && <p><strong>依据资料</strong>{(task.execution_guide.source_refs || task.execution_guide.resources || []).map((source) => source.locator).join("、")}</p>}
                            </div>
                          </details>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="goal-plan-overview-actions">
      {plan.can_undo && <button type="button" disabled={regenerating} onClick={() => void handleUndoPlan()}>撤销本次替换</button>}
      {plan.contract_version === 2 && <button type="button" disabled={regenerating} onClick={() => void handleExpandWindow()}>根据证据展开下一窗口</button>}
      {windowMessage && <p className="goal-plan-window-message" role="status">{windowMessage}</p>}
        <button type="button" disabled={regenerating} onClick={() => setShowPlanMode(true)}>重新生成草案</button>
      </div>

    </div>
    <PlanModeSelector open={showPlanMode} busy={regenerating} error={planError ?? undefined} guestMode={authStatus === "unauthenticated"} hasKb={false} goalId={goalId} goalType="work" goalTitle={goalTitle} goal={goal} onScheduleSaved={onScheduleSaved} onClose={() => { setShowPlanMode(false); setPlanError(null); }} onConfirm={(mode, intent, pacing) => void handleRegenerate(mode, intent, pacing)} />
    {draft && <PlanDraftPreview draft={draft} goalTitle={goalTitle} busy={regenerating} error={planError ?? undefined} onEdit={(action, instruction, lockedIds) => void handleEditDraft(action, instruction, lockedIds)} onCancel={() => void handleCancelDraft()} onConfirm={() => void handleConfirmDraft()} />}
    </>
  );
}

export default function GoalDetailPage() {
  const { guidance } = useWorkspaceGuidance();
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const { status: authStatus, user } = useAuth();
  const today = getIsoDateForTimezone(user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const focusedTaskId = searchParams.get("taskId");
  const goalsHref = "/studio/work/goals";
  const [goal, setGoal] = useState<Goal | null>(null);
  const [loading, setLoading] = useState(true);
  const [goalLoadError, setGoalLoadError] = useState<string | null>(null);
  const [goalLoadAttempt, setGoalLoadAttempt] = useState(0);
  const [waitingDraft, setWaitingDraft] = useState<WorkWait | null>(null);
  const [waitingSaving, setWaitingSaving] = useState(false);
  const [waitingError, setWaitingError] = useState("");
  const [schedulingTask, setSchedulingTask] = useState(false);
  const [scheduleFeedback, setScheduleFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const schedulingLock = useRef(false);
  const followUpRef = useRef<HTMLElement>(null);
  const taskPaneRef = useRef<HTMLElement>(null);
  const waitingInputRef = useRef<HTMLInputElement>(null);
  const waitingEditRef = useRef<HTMLButtonElement>(null);
  const focusFollowUp = searchParams.get("focus") === "follow-up";
  const announcedGoalIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (authStatus === "loading") return;
    let active = true;
    setLoading(true);
    setGoalLoadError(null);
    const loadGoal = async () => {
      if (authStatus === "unauthenticated") {
        ensureGuestDatasetSeeded();
        const localGoal = readLocalGoal(params.id) ?? GUEST_DEMO_GOALS[params.id] ?? null;
        if (active) {
          setGoal(localGoal);
          if (!localGoal) setGoalLoadError("本地事项不存在或已被清理。");
          setLoading(false);
        }
        return;
      }
      try {
        const remoteGoal = await api.get<Goal>(`/api/v1/goals/${params.id}`);
        if (active) setGoal(remoteGoal);
      } catch (error) {
        if (active) {
          setGoal(null);
          setGoalLoadError(planErrorMessage(error, "事项数据同步失败，请重试。"));
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadGoal();
    return () => { active = false; };
  }, [authStatus, goalLoadAttempt, params.id]);

  const { tasks, isLoading: tasksLoading, error: tasksError, toggleTask, updateTask, refresh } = useTasks();
  // Today's quick entry writes directly to the API or guest storage, while
  // the shared provider survives client-side navigation between work pages.
  useEffect(() => { refresh(); }, [params.id, refresh]);
  const goalTasks = goal ? tasks.filter((t) => t.goalId === goal.id) : [];
  const completedGoalTasks = goalTasks.filter((task) => task.done).length;
  const goalProgress = goalTasks.length ? Math.round((completedGoalTasks / goalTasks.length) * 100) : 0;

  const { showToast } = useToast();
  const handleToggleTask = async (taskId: string) => {
    const target = goalTasks.find((task) => task.id === taskId);
    try {
      await toggleTask(taskId);
    } catch {
      showToast("任务状态未保存，请重试", "error");
      return;
    }
    setPlanRefreshKey((key) => key + 1);
    if (target && !target.done) {
      signalPiloContext({
        kind: "completed",
        surface: "goals",
        objectId: goal?.id,
        objectTitle: goal?.title,
        message: `“${target.title}”完成了。先把这一步留住就好。`,
      });
    }
  };

  const tab = searchParams.get("tab");
  const workspaceView = focusFollowUp || focusedTaskId ? "tasks" : tab === "plan" || tab === "records" ? tab : "tasks";
  const [taskView, setTaskView] = useState<TaskView>("all");
  const [requestedDate, setSelectedDate] = useState<string | null>(null);
  const selectedDate = requestedDate ?? today;
  const [planRefreshKey, setPlanRefreshKey] = useState(0);

  useEffect(() => {
    if (!focusedTaskId) return;
    setTaskView("all");
  }, [focusedTaskId]);

  useEffect(() => {
    if (!focusFollowUp || loading) return;
    followUpRef.current?.focus({ preventScroll: true });
    followUpRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusFollowUp, goal?.id, loading]);

  const waitingEditorOpen = Boolean(waitingDraft);
  useEffect(() => {
    if (waitingEditorOpen) waitingInputRef.current?.focus();
  }, [waitingEditorOpen]);

  useEffect(() => {
    if (!goal) return;
    signalPiloContext({
      kind: announcedGoalIdRef.current === goal.id ? "scope" : "object-opened",
      surface: "goals",
      objectId: goal.id,
      objectTitle: goal.title,
      progress: goalProgress,
      itemCount: goalTasks.length,
      completedCount: completedGoalTasks,
    });
    announcedGoalIdRef.current = goal.id;
  }, [completedGoalTasks, goal, goalProgress, goalTasks.length]);

  // 从其他页面（打卡、首页任务完成）回来时刷新计划数据
  useEffect(() => {
    const handleVisible = () => {
      if (document.visibilityState === "visible") {
        setPlanRefreshKey((k) => k + 1);
      }
    };
    document.addEventListener("visibilitychange", handleVisible);
    return () => document.removeEventListener("visibilitychange", handleVisible);
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-gray-400">
        <Loader2 size={24} className="animate-spin" />
      </div>
    );
  }

  if (!goal) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-gray-400 gap-3" role="status">
        {goalLoadError && (
          <DataSyncNotice
            title="事项数据同步失败"
            message={goalLoadError}
            retryLabel="重新加载"
            onRetry={() => setGoalLoadAttempt((attempt) => attempt + 1)}
          />
        )}
        <p className="text-sm">{goalLoadError ? "目标内容暂未显示" : "目标不存在或无权访问"}</p>
        {goalLoadError && <span className="text-xs text-gray-400">目标数据没有被清空，连接恢复后可重新加载。</span>}
        <Link href={goalsHref} className="text-accent text-sm hover:underline">返回任务跟进</Link>
      </div>
    );
  }

  const displayStatus = tasksLoading || tasksError ? goal.status
    : followUpStatus(goal.status, goalTasks.length, completedGoalTasks, goal.contract);
  const daysLeft = daysUntilWorkDeadline(goal.deadline, today);
  const followUpDate = workFollowUpDate(goal.contract);
  const blocker = workBlocker(goal.contract);
  const nextTask = goalTasks
    .filter((task) => !task.done && task.status !== "abandoned" && task.status !== "skipped")
    .sort((first, second) => (first.date || "9999").localeCompare(second.date || "9999"))[0];
  const detailHref = `/studio/work/goals/${encodeURIComponent(goal.id)}`;
  const taskLink = nextTask ? `${detailHref}?taskId=${encodeURIComponent(nextTask.id)}` : "";
  const itemReport = buildPiloCoachHref({
    surface: "goals",
    goalId: goal.id,
    objectTitle: goal.title,
    actionLabel: "起草本事项周报",
    prompt: WEEKLY_WORK_REPORT_PROMPT,
    returnTo: `/studio/work/goals/${encodeURIComponent(goal.id)}`,
  });
  const canImportIma = authStatus === "authenticated" && typeof window !== "undefined" && Boolean(window.planpilotDesktop?.readIma);
  async function scheduleNextTask(task: Task) {
    if (schedulingLock.current || task.date === today) return;
    schedulingLock.current = true;
    setSchedulingTask(true);
    setScheduleFeedback(null);
    try {
      if (authStatus === "authenticated") {
        await productApi.updateTask(task.id, { date: today, expectedVersion: task.version });
        refresh();
      } else {
        await updateTask(task.id, { date: today });
        if (task.date) {
          const key = `planpilot.technology.schedule.${task.date}`;
          const blocks = readScopedJson<DayScheduleBlock[] | null>(key, null, null, key);
          if (blocks) writeScopedJson(key, null, blocks.filter((block) => String(block.taskId) !== task.id));
        }
      }
      setTaskView("today");
      setSelectedDate(today);
      setScheduleFeedback({ text: `已把「${task.title}」排进今日工作` });
    } catch (error) {
      setScheduleFeedback({ text: error instanceof Error ? error.message : "排期失败，请重试。", error: true });
      refresh();
    } finally {
      schedulingLock.current = false;
      setSchedulingTask(false);
    }
  }
  const waiting = workWait(goal.contract);

  async function saveWaiting(value: WorkWait | null) {
    if (!goal || waitingSaving) return;
    const constraints = { ...goal.contract?.constraints, waiting: value };
    setWaitingSaving(true);
    setWaitingError("");
    try {
      if (authStatus === "authenticated") {
        setGoal(await api.patch<Goal>(`/api/v1/goals/${goal.id}`, { constraints, expected_version: goal.version }));
      } else {
        const contract = { ...goal.contract, constraints };
        const stored = readProductArray<Record<string, unknown>>(PRODUCT_STORAGE_KEYS.goals, []);
        writeProductArray(PRODUCT_STORAGE_KEYS.goals, stored.map((item) => String(item.id) === goal.id ? { ...item, contract } : item));
        setGoal({ ...goal, contract });
      }
      setWaitingDraft(null);
      requestAnimationFrame(() => waitingEditRef.current?.focus());
    } catch (error) {
      setWaitingError(error instanceof Error ? error.message : "跟进信息保存失败");
    } finally {
      setWaitingSaving(false);
    }
  }
  const workFacts = [
    { label: "当前进展", description: goal.contract?.baseline },
    { label: "验收标准", description: goal.contract?.success_criteria?.join("、") },
  ].filter((fact) => Boolean(fact.description));

  return (
    <div className="goal-detail-page is-work-item flex flex-col h-full overflow-hidden bg-gray-50">
      <header className="goal-detail-header flex-shrink-0">
        <div className="goal-detail-heading-row">
          <Link href={goalsHref} className="goal-detail-back" aria-label="返回任务跟进">
            <ArrowLeft size={18} />
          </Link>
          <div className="goal-detail-heading-copy">
            <div className="goal-detail-title-line">
              <h1>{goal.title}</h1>
              <span className="goal-status">{STATUS_LABEL[displayStatus] ?? displayStatus}</span>
            </div>
            {(goal.deadline || followUpDate || goal.daily_hours > 0) && <p>
              {goal.deadline && <span>截止 {formatDisplayDate(goal.deadline)}</span>}
              {followUpDate && <span>下次跟进 {formatDisplayDate(followUpDate)}</span>}
              {goal.daily_hours > 0 && <span>每日计划投入 {formatDailyHours(goal.daily_hours)}</span>}
            </p>}
          </div>
          <nav className="goal-work-tools" aria-label="事项快捷入口">
            <Link href={`/studio/work/goals/${encodeURIComponent(goal.id)}/edit`}><Pencil size={15} aria-hidden="true" />编辑事项</Link>
            {authStatus === "authenticated" && <Link href={itemReport}><ListChecks size={15} aria-hidden="true" />起草本事项周报</Link>}
          </nav>
        </div>
        <nav className="goal-work-desk-heading" aria-label="事项视图">
          <div className="goal-work-desk-views">
            <Link href={detailHref} scroll={false} aria-current={workspaceView === "tasks" ? "page" : undefined}>
              <ListChecks size={16} aria-hidden="true" />任务与跟进
            </Link>
            <Link href={`${detailHref}?tab=records`} scroll={false} aria-current={workspaceView === "records" ? "page" : undefined}>
              <FileText size={16} aria-hidden="true" />记录与资料
            </Link>
            <Link href={`${detailHref}?tab=plan`} scroll={false} aria-current={workspaceView === "plan" ? "page" : undefined}>
              <BookOpen size={16} aria-hidden="true" />执行计划
            </Link>
          </div>
        </nav>
      </header>

      <section className={cn("goal-work-desk", workspaceView === "tasks" && "is-task-view")} aria-label="事项执行工作区">
        <div hidden={workspaceView !== "tasks"}>
          <div className="goal-work-desk-body tech-goals-page">
            <section ref={taskPaneRef} className="goal-work-task-pane goals-list-panel" aria-label="事项任务">
              {focusedTaskId && !tasksLoading && !tasksError && !goalTasks.some((task) => task.id === focusedTaskId) && (
                <p className="goal-work-source-status" role="status">该待办已删除或不在此事项中。</p>
              )}
              <GoalTasksWorkspace
                key={goal.id}
                goal={goal}
                tasks={goalTasks}
                view={taskView}
                onViewChange={setTaskView}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onToggleTask={handleToggleTask}
                focusTaskId={focusedTaskId}
                today={today}
                taskSync={{ loading: tasksLoading, error: tasksError, retry: refresh }}
              />
              <GoalExecutionPanel
                goal={goal}
                tasks={goalTasks}
                daysLeft={daysLeft}
                today={today}
                taskSync={{ loading: tasksLoading, error: tasksError, retry: refresh }}
                onSelectDate={(date) => {
                  setTaskView("calendar");
                  setSelectedDate(date);
                  taskPaneRef.current?.scrollIntoView({ block: "nearest" });
                }}
              />
            </section>

            <section ref={followUpRef} className="work-follow-up-panel" tabIndex={-1} aria-label="工作事项概览">
              {!tasksLoading && !tasksError && (
                <section className="goal-insight-panel work-item-progress">
                  <h2>任务进度</h2>
                  <div className="goal-donut-layout">
                    <div className={cn("goal-donut", !goalTasks.length && "is-unavailable")} style={{ "--goal-progress-value": `${goalProgress}%` } as CSSProperties} aria-hidden="true">
                      <div><strong>{goalTasks.length ? `${goalProgress}%` : "—"}</strong><span>{goalTasks.length ? "完成率" : "暂无任务"}</span></div>
                    </div>
                    <div className="goal-legend">
                      <span><i className="is-planned" />待完成<strong>{goalTasks.length - completedGoalTasks}</strong></span>
                      <span data-tone="done"><i className="is-done" />已完成<strong>{completedGoalTasks}</strong></span>
                    </div>
                  </div>
                  <progress className="sr-only" aria-label="任务完成比例" value={completedGoalTasks} max={goalTasks.length || 1} />
                  <span className="sr-only">已完成 {completedGoalTasks} / {goalTasks.length} 项</span>
                </section>
              )}
              <section className="goal-insight-panel work-follow-up-details">
                <h2>跟进动态</h2>
                <div className="work-follow-up-row">
                  <MessageCircle size={16} aria-hidden="true" />
                  <div>
                    <h3>等待回复</h3>
                    {waiting ? <>
                      <p className="work-follow-up-value">{waiting.person} · {waiting.request}</p>
                      <time dateTime={waiting.date}>{formatDisplayDate(waiting.date)} 跟进</time>
                    </> : !waitingDraft && <p>暂无待回复事项</p>}
                    {!waitingDraft && <div className="goal-work-reply-actions">
                      <button ref={waitingEditRef} type="button" className="goal-work-quiet" disabled={waitingSaving} onClick={() => {
                        setWaitingError("");
                        setWaitingDraft(waiting ?? { person: "", request: "", date: today });
                      }}>{waiting ? "编辑等待事项" : "记录等待回复"}</button>
                      {waiting && <button type="button" className="goal-work-quiet" disabled={waitingSaving} onClick={() => void saveWaiting(null)}><Check size={14} aria-hidden="true" />已收到回复</button>}
                    </div>}
                  </div>
                </div>
                {waitingDraft && <form className="work-follow-up-form" onSubmit={(event) => {
                  event.preventDefault();
                  if (waitingDraft.person.trim() && waitingDraft.request.trim() && waitingDraft.date) void saveWaiting({ ...waitingDraft, person: waitingDraft.person.trim(), request: waitingDraft.request.trim() });
                }}>
                  <label>等谁<input ref={waitingInputRef} required maxLength={80} placeholder={guidance.followUp.person} value={waitingDraft.person} onChange={(event) => setWaitingDraft({ ...waitingDraft, person: event.target.value })} /></label>
                  <label>等什么<input required maxLength={240} placeholder={guidance.followUp.request} value={waitingDraft.request} onChange={(event) => setWaitingDraft({ ...waitingDraft, request: event.target.value })} /></label>
                  <div className="work-date-field"><span>跟进日期</span><DatePicker inline floating label="跟进日期" value={waitingDraft.date} today={today} clearable={false} onChange={(date) => setWaitingDraft({ ...waitingDraft, date })} /></div>
                  <div className="work-task-composer-actions">
                    <button type="button" className="goal-work-quiet" disabled={waitingSaving} onClick={() => {
                      setWaitingDraft(null);
                      setWaitingError("");
                      requestAnimationFrame(() => waitingEditRef.current?.focus());
                    }}>取消</button>
                    <button type="submit" className="primary-action goals-panel-create" disabled={waitingSaving || !waitingDraft.person.trim() || !waitingDraft.request.trim()}>{waitingSaving ? "正在保存…" : "保存跟进"}</button>
                  </div>
                </form>}
                {waitingError && <p role="alert">{waitingError}</p>}
                {nextTask && !tasksError && <div className="work-follow-up-row">
                  <Calendar size={16} aria-hidden="true" />
                  <div>
                    <h3>下一项待办</h3>
                    <Link className="goal-work-next-link work-follow-up-value" href={taskLink} scroll={false} onClick={() => setTaskView("all")}>{nextTask.title}<ArrowUpRight size={13} aria-hidden="true" /></Link>
                    <div className="work-next-task-date">
                      {nextTask.date ? <time dateTime={nextTask.date}>{nextTask.date === today ? "已安排在今天" : `计划 ${formatDisplayDate(nextTask.date)}`}</time> : <span>未排期</span>}
                      {goal.status === "active" && nextTask.date !== today && <button type="button" className="goal-work-quiet" disabled={schedulingTask} onClick={() => void scheduleNextTask(nextTask)}>
                        <CalendarPlus size={14} aria-hidden="true" />{schedulingTask ? "正在排期" : "排进今天"}
                      </button>}
                    </div>
                  </div>
                </div>}
                {scheduleFeedback && <p role={scheduleFeedback.error ? "alert" : "status"}>{scheduleFeedback.text}</p>}
                {blocker && <div className="work-follow-up-row work-follow-up-blocker">
                  <Flag size={16} aria-hidden="true" /><div><h3>当前阻塞</h3><p className="work-follow-up-value">{blocker}</p></div>
                </div>}
                {workFacts.map(({ label, description }) => (
                  <div className="work-follow-up-row" key={label}>
                    <FileText size={16} aria-hidden="true" /><div><h3>{label}</h3><p className="work-follow-up-value">{description}</p></div>
                  </div>
                ))}
              </section>
            </section>
          </div>

        </div>

        {workspaceView === "records" && (
          <WorkItemSources key={`${user?.id ?? "guest"}:${goal.id}`} goalId={goal.id} authenticated={authStatus === "authenticated"} canImportIma={canImportIma} />
        )}
        {workspaceView === "plan" && (
          <div className="goal-work-desk-body tech-goals-page work-plan-layout">
            <section className="goal-work-plan-pane goals-list-panel" aria-labelledby="work-plan-title">
              <div className="work-section-heading"><h2 id="work-plan-title">阶段与任务</h2></div>
              <PlanOverview goal={goal} onScheduleSaved={setGoal} refreshKey={planRefreshKey} />
            </section>
            <aside className="goal-insight-panel work-plan-schedule" aria-labelledby="work-plan-schedule-title">
              <div className="work-section-heading"><h2 id="work-plan-schedule-title">排期设置</h2></div>
              <dl>
                <div><dt><Flag size={15} aria-hidden="true" />截止日期</dt><dd>{goal.deadline ? formatDisplayDate(goal.deadline) : "未设置"}</dd></div>
                <div><dt><Calendar size={15} aria-hidden="true" />可用日期</dt><dd>{!goal.daily_hours ? "未设置" : goal.work_schedule === "all" ? "每天" : goal.work_schedule === "weekend" ? "仅周末" : "仅工作日"}</dd></div>
                <div><dt><Clock size={15} aria-hidden="true" />每日投入</dt><dd>{goal.daily_hours > 0 ? formatDailyHours(goal.daily_hours) : "未设置"}</dd></div>
              </dl>
              <p>生成草案时可以调整排期。</p>
            </aside>
          </div>
        )}
      </section>
    </div>
  );
}
