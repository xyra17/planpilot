"use client";

import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ClipboardList,
  LibraryBig,
  Rocket,
  Sprout,
  ChevronRight,
  MoreHorizontal,
  Search,
  Pencil,
  Plus,
  SlidersHorizontal,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/technology/AuthProvider";
import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import { productApi, type ApiGoal, type ApiTask, type GoalProgress } from "@/lib/technology/productApi";
import {
  PRODUCT_STORAGE_KEYS,
  readProductArray,
  writeProductArray,
} from "@/lib/technology/productData";
import { signalPiloContext } from "@/lib/technology/piloContext";
import { ensureGuestDatasetSeeded, guestStoredGoals } from "@/lib/technology/guestData";
import { getIsoDateForTimezone } from "@/lib/technology/dayScheduler";
import { followUpStatus, daysUntilWorkDeadline, isWorkDeadlineNear, needsWorkAttention, todayWorkReminder, workBlocker, workFollowUpDate, workWait, type WorkWait } from "@/lib/technology/workFollowUp";

type GoalBaseStatus = ApiGoal["status"];
type GoalFilter = "全部" | "进行中" | "有风险" | "已完成" | "已暂停" | "已归档" | "尚未规划";
type ProgressState = "ready" | "loading" | "error";

type Goal = {
  id: string | number;
  name: string;
  type: string;
  contract?: ApiGoal["contract"];
  blocker?: string;
  waiting?: WorkWait | null;
  followUpDate?: string;
  progress: number;
  deadline: string;
  deadlineDate?: string;
  status: GoalBaseStatus;
  progressState: ProgressState;
  completedTasks: number | null;
  totalTasks: number | null;
  taskSummary?: string;
  debtCount?: number;
  scheduleDeltaDays?: number | null;
};

type GoalMilestone = {
  goalId: string;
  taskId?: string;
  waiting?: boolean;
  goalName: string;
  detail: string;
  meta: string;
  tone: "attention" | "active" | "neutral";
  priority: number;
  isCurrent: boolean;
};

type MilestoneScope = "all" | string;
type MilestoneFocus = "attention" | "risk" | "due";

const MILESTONE_FOCUS = {
  attention: { label: "今日提醒", description: "今天到期或需要跟进的事项", empty: "今天暂无提醒。", icon: CalendarClock },
  risk: { label: "异常与待跟进", description: "逾期、阻塞、待跟进或进度落后", empty: "目前没有需要关注的事项。", icon: AlertTriangle },
  due: { label: "临近截止", description: "含今天，7 天内到期", empty: "未来 7 天内暂无到期事项。", icon: CalendarClock },
} as const;

type SearchableTask = {
  id: string;
  title: string;
  description: string;
  goalId: string;
  goalTitle: string;
  date: string;
  done: boolean;
  status?: ApiTask["status"];
};

type StoredTask = Partial<ApiTask> & {
  goal?: string;
  duration?: number;
};

function todayIsoDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function formatTaskDate(value: string) {
  if (!value) return "未安排日期";
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(parsed);
}

const INITIAL_GOALS: Goal[] = guestStoredGoals();
const STATUS_FILTERS = ["全部", "进行中", "已完成", "已暂停", "已归档"] as const;

function goalRemainingLabel(goal: Goal, today: string) {
  if (goal.status !== "active") return "";
  const days = daysUntilWorkDeadline(goal.deadlineDate, today);
  if (days == null) return "未设截止日期";
  if (days < 0) return `已逾期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天到期";
  return `剩余 ${days} 天`;
}

function goalStatusLabel(goal: Goal, isRisk = false) {
  if (goal.status === "completed") return "已完成";
  if (goal.status === "paused") return "已暂停";
  if (goal.status === "abandoned") return "已归档";
  return isRisk ? "有风险" : "进行中";
}

function legacyStatus(value: unknown, progress: number): GoalBaseStatus {
  if (value === "paused" || value === "已暂停") return "paused";
  if (value === "abandoned" || value === "已归档" || value === "已放弃") return "abandoned";
  if (value === "completed" || value === "已完成" || progress >= 100) return "completed";
  return "active";
}

function normalizeLocalGoal(goal: Goal): Goal {
  const match = String(goal.taskSummary ?? "").match(/(\d+)\s*\/\s*(\d+)/);
  const progress = Number.isFinite(Number(goal.progress)) ? Number(goal.progress) : 0;
  const status = legacyStatus(goal.status, goal.type === "工作事项" ? 0 : progress);
  const blocker = workBlocker(goal.contract);
  return {
    ...goal,
    status,
    blocker,
    waiting: workWait(goal.contract),
    followUpDate: workFollowUpDate(goal.contract),
    progressState: goal.progressState ?? "ready",
    completedTasks: goal.completedTasks ?? (match ? Number(match[1]) : null),
    totalTasks: goal.totalTasks ?? (match ? Number(match[2]) : null),
  };
}

function isPendingAction(task: SearchableTask) {
  return !task.done && task.status !== "skipped" && task.status !== "abandoned";
}

function goalMilestones(
  goal: Goal,
  pendingAction: SearchableTask | undefined,
  focus: MilestoneFocus | null,
  today: string,
): GoalMilestone[] {
  const remaining = daysUntilWorkDeadline(goal.deadlineDate, today);
  const overdue = remaining !== null && remaining < 0;
  const waitingDue = Boolean(goal.waiting && goal.waiting.date <= today);
  const dueReminder = goal.followUpDate && goal.followUpDate <= today ? goal.followUpDate : "";
  const followUpDue = waitingDue || Boolean(dueReminder);
  const taskOverdue = Boolean(pendingAction?.date && pendingAction.date < today);
  const behindDays = Math.max(0, -(goal.scheduleDeltaDays ?? 0));
  const isRisk = needsWorkAttention(remaining, goal.blocker ?? "", goal.scheduleDeltaDays, followUpDue, taskOverdue);
  const deadlineDetail = remaining !== null && isWorkDeadlineNear(remaining)
    ? remaining === 0 ? "今天到期" : `距离截止还有 ${remaining} 天`
    : "";
  const item = { goalId: String(goal.id), goalName: goal.name, isCurrent: false };
  if (focus === "attention") {
    const reminder = todayWorkReminder(today, goal.deadlineDate, goal.followUpDate, goal.waiting);
    if (!reminder) return [];
    const { due, followUp, reply } = reminder;
    const action = reply ? `跟进${reply.person}：${reply.request}` : followUp ? "今天跟进" : "";
    return [{
      ...item, detail: [due && "今天到期", action].filter(Boolean).join(" · "),
      tone: "attention", priority: due ? 0 : 1, meta: due ? "今日截止" : "待跟进", waiting: Boolean(reply),
    }];
  }
  if (focus !== "due" && isRisk) {
    const waiting = waitingDue ? goal.waiting : null;
    const detail = waiting ? `该跟进 ${waiting.person}：${waiting.request}`
      : dueReminder ? `${formatTaskDate(dueReminder)}跟进`
        : goal.blocker || (overdue ? `已超过截止日期 ${Math.abs(remaining)} 天`
        : taskOverdue ? `待办逾期：${pendingAction?.title}` : `进度落后计划 ${behindDays} 天`);
    return [{
      ...item, detail, tone: "attention", priority: 0,
      meta: followUpDue ? "待跟进" : "优先处理",
      taskId: !followUpDue && !goal.blocker && !overdue && taskOverdue ? pendingAction?.id : undefined,
      waiting: Boolean(waiting),
    }];
  }

  if (focus !== "risk" && deadlineDetail) {
    return [{ ...item, detail: deadlineDetail, meta: "临近截止", tone: "attention", priority: 1 }];
  }

  if (focus) return [];
  if (goal.waiting) {
    const detail = `等待 ${goal.waiting.person}：${goal.waiting.request}`;
    return [{
      ...item, detail, waiting: true, tone: "neutral", priority: 2,
      meta: `${formatTaskDate(goal.waiting.date)}跟进`,
    }];
  }
  if (goal.followUpDate) {
    const detail = `${formatTaskDate(goal.followUpDate)}跟进`;
    return [{ ...item, detail, tone: "neutral", priority: 2, meta: "下次跟进" }];
  }
  if (!pendingAction) return [];
  const isCurrent = pendingAction.date === today;
  return [{
    ...item, taskId: pendingAction.id, detail: pendingAction.title,
    meta: isCurrent ? "今天" : formatTaskDate(pendingAction.date), tone: "active", priority: isCurrent ? 2 : 3, isCurrent,
  }];
}

export default function GoalsPage() {
  const { guidance } = useWorkspaceGuidance();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { status: authStatus, user } = useAuth();
  const requestedFocus = searchParams.get("focus");
  const milestoneFocus = requestedFocus === "attention" || requestedFocus === "risk" || requestedFocus === "due" ? requestedFocus : null;
  const milestoneToday = getIsoDateForTimezone(user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const { confirmAction } = useConfirmDialog();
  const [storedGoals, setGoals] = useState<Goal[]>([]);
  const goals = useMemo(() => storedGoals.map((goal) => ({
    ...goal,
    status: goal.progressState === "ready"
      ? followUpStatus(goal.status, goal.totalTasks, goal.completedTasks, goal.contract)
      : goal.status,
  })), [storedGoals]);
  const [storageReady, setStorageReady] = useState(false);
  const [filter, setFilter] = useState<GoalFilter>("全部");
  const [searchTerm, setSearchTerm] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [searchResultsOpen, setSearchResultsOpen] = useState(false);
  const [searchableTasks, setSearchableTasks] = useState<SearchableTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskSearchError, setTaskSearchError] = useState("");
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [milestoneScope, setMilestoneScope] = useState<MilestoneScope>("all");
  const [milestoneMenuOpen, setMilestoneMenuOpen] = useState(false);
  const [goalMutationVersion, setGoalMutationVersion] = useState(0);
  const [progressRetryVersion, setProgressRetryVersion] = useState(0);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState("");
  const [progressError, setProgressError] = useState("");
  const headingToolsRef = useRef<HTMLDivElement | null>(null);
  const milestoneSwitcherRef = useRef<HTMLDivElement | null>(null);
  const milestoneScrollbarTimerRef = useRef<number | null>(null);

  function revealMilestoneScrollbar(event: UIEvent<HTMLDivElement>) {
    const container = event.currentTarget;
    if (milestoneScrollbarTimerRef.current) window.clearTimeout(milestoneScrollbarTimerRef.current);
    container.classList.add("is-scrolling");
    milestoneScrollbarTimerRef.current = window.setTimeout(() => {
      container.classList.remove("is-scrolling");
      milestoneScrollbarTimerRef.current = null;
    }, 720);
  }

  useEffect(() => () => {
    if (milestoneScrollbarTimerRef.current) window.clearTimeout(milestoneScrollbarTimerRef.current);
  }, []);
  const taskSearchResults = useMemo(() => {
    const query = submittedSearch.trim().toLocaleLowerCase("zh-CN");
    if (!query) return [];

    return searchableTasks
      .map((task) => {
        const title = task.title.toLocaleLowerCase("zh-CN");
        const goalTitle = task.goalTitle.toLocaleLowerCase("zh-CN");
        const description = task.description.toLocaleLowerCase("zh-CN");
        const rank = title === query
          ? 0
          : title.startsWith(query)
            ? 1
            : title.includes(query)
              ? 2
              : goalTitle.includes(query)
                ? 3
                : description.includes(query)
                  ? 4
                  : Number.POSITIVE_INFINITY;
        return { task, rank };
      })
      .filter((result) => Number.isFinite(result.rank))
      .sort((first, second) => first.rank - second.rank || second.task.date.localeCompare(first.task.date))
      .map((result) => result.task);
  }, [searchableTasks, submittedSearch]);

  const nextActions = useMemo(() => {
    const byGoal = new Map<string, SearchableTask>();
    const goalsByName = new Map(goals.map((goal) => [goal.name, String(goal.id)]));
    for (const task of searchableTasks) {
      if (!isPendingAction(task)) continue;
      const key = task.goalId || goalsByName.get(task.goalTitle);
      if (!key) continue;
      const next = byGoal.get(key);
      if (!next || (task.date || "9999") < (next.date || "9999")) byGoal.set(key, task);
    }
    return byGoal;
  }, [goals, searchableTasks]);

  const riskIds = useMemo(() => new Set(goals.filter((goal) => goal.status === "active"
    && goalMilestones(goal, nextActions.get(String(goal.id)), "risk", milestoneToday).length > 0
  ).map((goal) => String(goal.id))), [goals, milestoneToday, nextActions]);

  const visibleGoals = useMemo(
    () => {
      const query = submittedSearch.trim().toLocaleLowerCase("zh-CN");
      const matchedGoalIds = new Set(taskSearchResults.map((task) => task.goalId));
      return goals.filter((goal) => {
        const matchesFilter =
          filter === "全部"
            || (filter === "进行中" && goal.status === "active")
            || (filter === "有风险" && riskIds.has(String(goal.id)))
            || (filter === "已完成" && goal.status === "completed")
            || (filter === "已暂停" && goal.status === "paused")
            || (filter === "已归档" && goal.status === "abandoned")
            || (filter === "尚未规划" && goal.status !== "abandoned" && goal.progressState === "ready" && goal.totalTasks === 0);
        const matchesQuery = !query
          || `${goal.name} ${goal.blocker ?? ""} ${goal.waiting?.person ?? ""} ${goal.waiting?.request ?? ""}`.toLocaleLowerCase("zh-CN").includes(query)
          || matchedGoalIds.has(String(goal.id));
        return matchesFilter && matchesQuery;
      });
    },
    [filter, goals, riskIds, submittedSearch, taskSearchResults],
  );

  const includedProgressGoals = goals.filter((goal) => goal.status !== "abandoned" && goal.progressState === "ready" && Number(goal.totalTasks) > 0);
  const completedTaskTotal = includedProgressGoals.reduce((total, goal) => total + Number(goal.completedTasks ?? 0), 0);
  const taskTotal = includedProgressGoals.reduce((total, goal) => total + Number(goal.totalTasks ?? 0), 0);
  const completionAverage = taskTotal > 0 ? Math.round((completedTaskTotal / taskTotal) * 100) : 0;
  const riskCount = riskIds.size;
  const completedCount = goals.filter((goal) => goal.status === "completed").length;
  const unplannedCount = goals.filter((goal) => goal.status !== "abandoned" && goal.progressState === "ready" && goal.totalTasks === 0).length;
  const reviewDueCount = goals.reduce((total, goal) => total + Number(goal.debtCount ?? 0), 0);
  useEffect(() => {
    const piloGoals = goals.filter((goal) => goal.status === "active" || goal.status === "completed");
    signalPiloContext({
      kind: "scope",
      surface: "goals",
      goalIds: piloGoals.filter((goal) => goal.status === "active").map((goal) => String(goal.id)),
      itemCount: piloGoals.length,
      completedCount,
      reviewDueCount,
    });
  }, [completedCount, goals, reviewDueCount]);
  const activeMilestoneGoals = useMemo(
    () => goals.filter((goal) => goal.status === "active"),
    [goals],
  );
  const selectedMilestoneGoal = milestoneFocus || milestoneScope === "all"
    ? null
    : activeMilestoneGoals.find((goal) => String(goal.id) === milestoneScope) ?? null;
  const milestoneScopeLabel = milestoneFocus ? MILESTONE_FOCUS[milestoneFocus].label : selectedMilestoneGoal?.name ?? "全部事项";
  const allMilestoneItems = useMemo(() => {
    const scopedGoals = milestoneFocus || milestoneScope === "all"
      ? activeMilestoneGoals
      : activeMilestoneGoals.filter((goal) => String(goal.id) === milestoneScope);
    const sortedGoals = milestoneFocus === "due" || milestoneFocus === "attention"
      ? [...scopedGoals].sort((first, second) => (first.deadlineDate ?? "").localeCompare(second.deadlineDate ?? ""))
      : scopedGoals;
    return sortedGoals
      .flatMap((goal) => goalMilestones(goal, nextActions.get(String(goal.id)), milestoneFocus, milestoneToday))
      .sort((first, second) => first.priority - second.priority);
  }, [activeMilestoneGoals, milestoneFocus, milestoneScope, milestoneToday, nextActions]);

  function selectMilestoneScope(scope: MilestoneScope, focus: MilestoneFocus | null = null) {
    setMilestoneScope(scope);
    setMilestoneMenuOpen(false);
    if (focus === milestoneFocus) return;
    const params = new URLSearchParams(searchParams);
    if (focus) params.set("focus", focus);
    else params.delete("focus");
    const query = params.toString();
    router.replace(`/studio/work/goals${query ? `?${query}` : ""}${window.location.hash}`, { scroll: false });
  }

  useEffect(() => {
    if (dataLoading || dataError || !milestoneFocus || window.location.hash !== "#goal-milestones") return;
    document.getElementById("goal-milestones")?.scrollIntoView({ block: "nearest" });
  }, [dataLoading, dataError, milestoneFocus]);

  useEffect(() => {
    if (milestoneScope !== "all" && !activeMilestoneGoals.some((goal) => String(goal.id) === milestoneScope)) {
      setMilestoneScope("all");
    }
  }, [activeMilestoneGoals, milestoneScope]);

  useEffect(() => {
    const closeTransientMenus = (event: PointerEvent) => {
      const target = event.target as Node;

      if (!headingToolsRef.current?.contains(target)) {
        setFilterMenuOpen(false);
        setSearchResultsOpen(false);
      }
      if (!milestoneSwitcherRef.current?.contains(target)) setMilestoneMenuOpen(false);
    };

    document.addEventListener("pointerdown", closeTransientMenus);
    return () => document.removeEventListener("pointerdown", closeTransientMenus);
  }, []);

  useEffect(() => {
    if (searchParams.get("create") !== "1") return;
    router.replace("/studio/work/goals/new", { scroll: false });
  }, [router, searchParams]);

  function goalFromApi(goal: ApiGoal, progress?: GoalProgress): Goal {
    const typeLabel: Record<ApiGoal["type"], string> = { work: "工作事项", exam: "考试备考", certification: "认证学习", skill: "技能提升", reading: "阅读计划", language: "语言学习", habit: "习惯养成" };
    const progressValue = progress?.total_tasks ? Math.round(progress.completed_tasks / progress.total_tasks * 100) : 0;
    const deadline = goal.deadline ? formatTaskDate(goal.deadline) : "";
    return {
      id: goal.id,
      name: goal.title,
      type: typeLabel[goal.type],
      contract: goal.contract,
      blocker: workBlocker(goal.contract),
      waiting: workWait(goal.contract),
      followUpDate: workFollowUpDate(goal.contract),
      progress: progress ? Math.min(100, progressValue) : 0,
      deadline,
      deadlineDate: goal.deadline,
      status: goal.status,
      progressState: progress ? "ready" : "error",
      completedTasks: progress?.completed_tasks ?? null,
      totalTasks: progress?.total_tasks ?? null,
      scheduleDeltaDays: progress?.days_ahead_or_behind,
    };
  }

  useEffect(() => {
    if (authStatus === "loading") {
      setGoals([]);
      setDataLoading(true);
      setDataError("");
      setProgressError("");
      return;
    }
    if (authStatus === "unauthenticated") {
      ensureGuestDatasetSeeded();
      setGoals(readProductArray<Goal>(PRODUCT_STORAGE_KEYS.goals, INITIAL_GOALS).map(normalizeLocalGoal));
      setStorageReady(true);
      setDataLoading(false);
      setDataError("");
      setProgressError("");
      return;
    }
    let active = true;
    setGoals([]);
    setDataLoading(true);
    setDataError("");
    setProgressError("");
    void productApi.listGoals().then(async (items) => {
      let progressRows: GoalProgress[] = [];
      try {
        if (items.length) progressRows = await productApi.getGoalsProgress();
      } catch (reason) {
        if (active) setProgressError(reason instanceof Error ? reason.message : "事项进度暂不可同步");
      }
      if (!active) return;
      const progressByGoal = new Map(progressRows.map((row) => [row.goal_id, row]));
      const mappedGoals = items.map((item) => goalFromApi(item, progressByGoal.get(item.id)));
      if (mappedGoals.some((goal) => goal.progressState === "error")) {
        setProgressError((error) => error || "部分事项进度暂不可同步");
      }
      setGoals(mappedGoals);
    }).catch((reason) => {
      if (!active) return;
      setGoals([]);
      setDataError(reason instanceof Error ? reason.message : "事项加载失败");
    })
      .finally(() => { if (active) setDataLoading(false); });
    return () => { active = false; };
  }, [authStatus, goalMutationVersion, progressRetryVersion]);

  useEffect(() => {
    if (authStatus === "loading") {
      setSearchableTasks([]);
      return;
    }

    if (authStatus === "unauthenticated") {
      const storedTasks = readProductArray<StoredTask>(PRODUCT_STORAGE_KEYS.tasks, []);
      setSearchableTasks(storedTasks
        .filter((task) => task.id != null && typeof task.title === "string")
        .map((task) => {
          const matchedGoal = goals.find((goal) =>
            String(goal.id) === String(task.goalId ?? "") || goal.name === (task.goalTitle ?? task.goal)
          );
          return {
            id: String(task.id),
            title: String(task.title),
            description: String(task.description ?? ""),
            goalId: String(task.goalId ?? matchedGoal?.id ?? ""),
            goalTitle: String(task.goalTitle ?? task.goal ?? matchedGoal?.name ?? "未关联事项"),
            date: String(task.date ?? ""),
            done: Boolean(task.done),
            status: task.status,
          };
        }));
      setTaskSearchError("");
      setTasksLoading(false);
      return;
    }

    let active = true;
    setSearchableTasks([]);
    setTasksLoading(true);
    setTaskSearchError("");
    void productApi.listTasks()
      .then((items) => {
        if (!active) return;
        setSearchableTasks(items.map((task) => ({
          id: task.id,
          title: task.title,
          description: task.description ?? "",
          goalId: task.goalId,
          goalTitle: task.goalTitle,
          date: task.date,
          done: task.done,
          status: task.status,
        })));
      })
      .catch((reason) => {
        if (!active) return;
        setTaskSearchError(reason instanceof Error ? reason.message : "任务索引加载失败");
      })
      .finally(() => { if (active) setTasksLoading(false); });
    return () => { active = false; };
  }, [authStatus, goals]);

  useEffect(() => {
    if (!storageReady || authStatus === "authenticated") return;
    writeProductArray(PRODUCT_STORAGE_KEYS.goals, storedGoals);
  }, [authStatus, storedGoals, storageReady]);

  function submitTaskSearch() {
    const query = searchTerm.trim();
    setSubmittedSearch(query);
    setSearchResultsOpen(Boolean(query));
    setFilterMenuOpen(false);
  }

  function openSearchResult(task: SearchableTask) {
    if (!task.goalId) {
      setTaskSearchError("这个历史任务没有关联事项，暂时无法定位详情。只保留在搜索结果中。");
      return;
    }
    router.push(`/studio/work/goals/${task.goalId}?taskId=${encodeURIComponent(task.id)}`);
  }

  async function removeGoal(goal: Goal) {
    const confirmed = await confirmAction({
      title: `删除事项“${goal.name}”？`,
      description: "关联的计划和行动将一并删除。此操作无法撤销。",
      confirmLabel: "确认删除",
      cancelLabel: "保留事项",
      tone: "danger",
    });
    if (!confirmed) return;
    if (authStatus === "authenticated" && typeof goal.id === "string") {
      try { await productApi.deleteGoal(goal.id); }
      catch (reason) { setDataError(reason instanceof Error ? reason.message : "事项删除失败"); return; }
    }
    if (authStatus === "unauthenticated") {
      const tasks = readProductArray<StoredTask>(PRODUCT_STORAGE_KEYS.tasks, []);
      writeProductArray(PRODUCT_STORAGE_KEYS.tasks, tasks.filter((task) => String(task.goalId) !== String(goal.id)));
    }
    setGoals((current) => current.filter((item) => item.id !== goal.id));
  }

  return (
    <div className="resource-page tech-goals-page">
      <header className="workspace-pagebar goals-redesign-heading">
        <div className="workspace-page-title">
          <h1>任务跟进</h1>
          <span>{guidance.followUp.intro}</span>
        </div>
        <div className="goals-heading-actions">
          <div className="goals-filter-actions goals-heading-tools" ref={headingToolsRef}>
            <label className="goals-heading-search-field">
              <Search size={15} />
              <input
                value={searchTerm}
                onChange={(event) => {
                  setSearchTerm(event.target.value);
                  if (!event.target.value) {
                    setSubmittedSearch("");
                    setSearchResultsOpen(false);
                  }
                }}
                onFocus={() => { if (submittedSearch) setSearchResultsOpen(true); }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitTaskSearch();
                  if (event.key === "Escape") setSearchResultsOpen(false);
                }}
                placeholder="搜索事项或行动"
                aria-label="搜索全部任务，包括历史任务"
              />
              {searchTerm && (
                <button
                  type="button"
                  className="goals-search-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setSearchTerm("");
                    setSubmittedSearch("");
                    setSearchResultsOpen(false);
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </label>
            <button
              type="button"
              className={`goals-search-icon-button ${searchResultsOpen ? "is-active" : ""}`}
              aria-label="执行任务搜索"
              data-tooltip="搜索全部任务，包含已完成和历史任务"
              onClick={submitTaskSearch}
            >
              <Search size={17} />
            </button>
            <button
              type="button"
              className={`goals-filter-button ${filterMenuOpen || !STATUS_FILTERS.some((item) => item === filter) ? "is-active" : ""}`}
              aria-label="高级筛选事项"
              aria-expanded={filterMenuOpen}
              data-tooltip={filterMenuOpen ? undefined : "按事项状态筛选"}
              onClick={() => setFilterMenuOpen((current) => !current)}
            >
              <SlidersHorizontal size={17} />
            </button>
            {filterMenuOpen && (
              <div className="goals-filter-menu" role="menu" aria-label="高级事项筛选">
                <button className={filter === "有风险" ? "is-selected" : ""} type="button" role="menuitem" onClick={() => { setFilter("有风险"); setFilterMenuOpen(false); }}><Target size={15} aria-hidden="true" /><span>只看有风险</span>{filter === "有风险" && <Check size={14} aria-hidden="true" />}</button>
                <button className={filter === "尚未规划" ? "is-selected" : ""} type="button" role="menuitem" onClick={() => { setFilter("尚未规划"); setFilterMenuOpen(false); }}><ClipboardList size={15} aria-hidden="true" /><span>只看未安排任务</span>{filter === "尚未规划" && <Check size={14} aria-hidden="true" />}</button>
                <button type="button" role="menuitem" onClick={() => { setFilter("全部"); setFilterMenuOpen(false); }}><X size={15} aria-hidden="true" /><span>清除筛选</span></button>
              </div>
            )}
            {searchResultsOpen && (
              <section className="goals-task-search-results" aria-label="任务搜索结果" aria-live="polite">
                <header>
                  <div>
                    <strong>任务搜索</strong>
                    <span>{tasksLoading ? "正在检索全部任务…" : `找到 ${taskSearchResults.length} 个任务`}</span>
                  </div>
                  <button type="button" aria-label="关闭任务搜索结果" onClick={() => setSearchResultsOpen(false)}><X size={14} /></button>
                </header>
                  {taskSearchError && <p className="goals-task-search-message is-error">{taskSearchError}</p>}
                  {!tasksLoading && !taskSearchError && taskSearchResults.length === 0 && (
                    <p className="goals-task-search-message">没有找到“{submittedSearch}”对应的任务，请检查完整名称或关键词。</p>
                  )}
                  <div className="goals-task-search-list">
                    {taskSearchResults.map((task) => {
                      const associatedGoal = goals.find((goal) => String(goal.id) === task.goalId);
                      const isArchived = associatedGoal?.status === "abandoned";
                      const isHistorical = Boolean(task.date && task.date < todayIsoDate());
                      const statusLabel = isArchived ? "已归档" : task.done ? "已完成" : isHistorical ? "历史任务" : "待完成";
                      return (
                        <button type="button" key={task.id} className="goals-task-search-result" onClick={() => openSearchResult(task)}>
                          <span className="goals-task-search-copy">
                            <strong>{task.title}</strong>
                            <small>{task.goalTitle} · {formatTaskDate(task.date)}</small>
                          </span>
                          <span className={`goals-task-search-status is-${isArchived || task.done || isHistorical ? "history" : "active"}`}>{statusLabel}</span>
                          <ChevronRight size={15} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>
      </header>

      {(dataLoading || dataError || progressError) && (
        <DataSyncNotice
          loading={dataLoading && !dataError}
          title={dataError ? "事项同步失败" : progressError ? "事项进度同步失败" : "正在同步事项"}
          message={dataError || progressError || undefined}
          retryLabel="重新加载"
          onRetry={dataError
            ? () => setGoalMutationVersion((version) => version + 1)
            : progressError
              ? () => setProgressRetryVersion((version) => version + 1)
              : undefined}
        />
      )}
      {!dataLoading && dataError && (
        <div className="product-empty-state" role="status">
          <Target size={22} aria-hidden="true" />
          <strong>跟进列表暂未显示</strong>
          <p>连接恢复后，点击“重新加载”可查看跟进事项。</p>
        </div>
      )}
      {!dataLoading && !dataError && <div className="goals-redesign-grid">
        <section className="goals-list-panel" aria-labelledby="my-goals-heading">
          <header className="goals-panel-heading">
            <h2 id="my-goals-heading" className="sr-only">跟进事项</h2>
            <div className="goals-panel-heading-actions">
              <div className="filter-tabs" role="tablist" aria-label="跟进状态筛选">
                {STATUS_FILTERS.map((item) => (
                  <button type="button" role="tab" aria-selected={filter === item} data-filter={item} className={filter === item ? "is-active" : ""} key={item} onClick={() => setFilter(item)}>{item}</button>
                ))}
              </div>
              <button type="button" className="primary-action goals-panel-create" onClick={() => router.push("/studio/work/goals/new")}>
                <Plus size={15} aria-hidden="true" />新建事项
              </button>
            </div>
          </header>
          {(!STATUS_FILTERS.some((item) => item === filter) || submittedSearch) && (
            <div className="work-follow-up-selection">
              <span>{filter !== "全部" ? filter : "搜索结果"}{submittedSearch ? ` · “${submittedSearch}”` : ""} · {visibleGoals.length} 项</span>
              <button type="button" onClick={() => { setFilter("全部"); setSearchTerm(""); setSubmittedSearch(""); setSearchResultsOpen(false); }}>清除条件</button>
            </div>
          )}
          <div className={`goals-list ${visibleGoals.length === 0 ? "is-empty" : ""}`}>
            {visibleGoals.map((goal, index) => {
              const GoalIcon = [Rocket, LibraryBig, Sprout][Math.min(index, 2)];
              const hasProgress = goal.progressState === "ready" && Number(goal.totalTasks) > 0;
              const deadlineLabel = goal.deadlineDate ? formatTaskDate(goal.deadlineDate) : "";
              const isRisk = riskIds.has(String(goal.id));
              const statusLabel = goalStatusLabel(goal, isRisk);
              const pending = nextActions.get(String(goal.id));
              const nextLabel = goal.blocker ? "阻塞" : goal.waiting ? "等待回复" : "下一项待办";
              const nextAction = goal.blocker || (goal.waiting
                ? `${goal.waiting.person} · ${goal.waiting.request}`
                : pending?.title);
              return (
                <article className={`goal-list-row tech-goal-card is-${statusLabel}`} key={goal.id} style={{ "--goal-list-delay": `${Math.min(index, 6) * 45}ms` } as CSSProperties}>
                  <Link className="goal-list-item-link" href={`/studio/work/goals/${goal.id}`} aria-label={`查看事项 ${goal.name}`} />
                  <span className={`goal-list-icon goal-list-icon-${index % 3}`}><GoalIcon size={18} aria-hidden="true" /></span>
                  <div className="goal-list-main">
                    <div className="goal-list-title-line">
                      <strong title={goal.name}>{goal.name}</strong>
                      <small className={`goal-list-status status-${statusLabel}`}>{statusLabel}</small>
                    </div>
                    {goal.status === "active" && nextAction && <p className="goal-list-next" title={nextAction}><span>{nextLabel} </span>{nextAction}</p>}
                    <div className="goal-list-detail-line">
                      <i aria-hidden="true"><span style={{ width: hasProgress ? `${goal.progress}%` : "0%" }} /></i>
                      <small>
                        {hasProgress ? `${goal.completedTasks} / ${goal.totalTasks} 个任务` : goal.progressState === "ready" ? "未安排任务" : "进度暂不可用"}
                        {deadlineLabel ? <> · <time dateTime={goal.deadlineDate}>{deadlineLabel}</time>截止</> : goal.followUpDate ? <> · 跟进 <time dateTime={goal.followUpDate}>{formatTaskDate(goal.followUpDate)}</time></> : null}
                        {goal.status === "active" && (deadlineLabel || !goal.followUpDate) ? ` · ${goalRemainingLabel(goal, milestoneToday)}` : ""}
                      </small>
                    </div>
                  </div>
                  <div className="goal-list-progress"><strong>{hasProgress ? `${goal.progress}%` : "—"}</strong></div>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger className="goal-list-menu goal-list-menu-button" aria-label={`管理事项 ${goal.name}`}>
                      <MoreHorizontal size={17} aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem aria-label={`编辑事项 ${goal.name}`} onSelect={() => router.push(`/studio/work/goals/${goal.id}/edit`)}>
                        <Pencil aria-hidden="true" />编辑
                      </DropdownMenuItem>
                      <DropdownMenuItem aria-label={`删除事项 ${goal.name}`} onSelect={() => void removeGoal(goal)}>
                        <Trash2 aria-hidden="true" />删除
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </article>
              );
            })}
            {visibleGoals.length === 0 && (
              <div className="product-empty-state" role="status">
                <ClipboardList size={24} aria-hidden="true" />
                <strong>{goals.length ? "没有符合条件的事项" : "还没有跟进事项"}</strong>
                <p>{goals.length ? "试试其他状态或搜索关键词。" : "新建事项后，可以在今日任务中关联它。"}</p>
                {!goals.length && <button type="button" onClick={() => router.push("/studio/work/goals/new")}><Plus size={15} aria-hidden="true" />新建事项</button>}
              </div>
            )}
          </div>
        </section>

        <aside className="goals-side-stack">
          <section className="goal-insight-panel" aria-labelledby="goal-overview-heading">
            <header className="goals-panel-heading">
              <div className="goal-overview-heading-copy">
                <h2 id="goal-overview-heading">总体进度</h2>
                <small>{progressError ? "任务进度暂不可同步" : "按未归档事项的已安排任务计算"}</small>
              </div>
            </header>
            <div className="goal-donut-layout">
              <div className={`goal-donut ${progressError ? "is-unavailable" : ""}`} style={{ "--goal-progress-value": `${completionAverage}%` } as CSSProperties}
                role="img" aria-label={progressError ? "总体进度暂不可同步" : `未归档事项任务进度 ${completionAverage}%`}>
                <div><strong>{progressError ? "—" : `${completionAverage}%`}</strong><span>任务进度</span></div>
              </div>
              <div className="goal-legend">
                <span data-tone="progress"><i className="is-planned" />任务完成<strong>{progressError ? "—" : `${completedTaskTotal}/${taskTotal}`}</strong></span>
                {([
                  ["有风险", "风险事项", riskCount, "risk", "is-risk"],
                  ["已完成", "已完成事项", completedCount, "done", "is-done"],
                  ["尚未规划", "未安排任务", unplannedCount, "unplanned", "is-unplanned"],
                ] as const).filter(([value, , count]) => value !== "尚未规划" || count > 0 || filter === value).map(([value, label, count, tone, dot]) => (
                  <button type="button" data-tone={tone} key={value} aria-pressed={filter === value}
                    onClick={() => setFilter(filter === value ? "全部" : value)}>
                    <i className={dot} />{label}<strong>{count} 个</strong>
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section className="goal-insight-panel goal-milestones-panel" id="goal-milestones" aria-labelledby="goal-milestones-heading">
            <header className="goals-panel-heading">
              <h2 id="goal-milestones-heading">接下来关注</h2>
              {(activeMilestoneGoals.length >= 2 || milestoneFocus) && (
                <div className="goal-milestone-switcher" ref={milestoneSwitcherRef}>
                  <button
                    type="button"
                    className="goal-milestone-switcher-trigger"
                    aria-label={`切换关注范围：${milestoneScopeLabel}`}
                    aria-haspopup="listbox"
                    aria-expanded={milestoneMenuOpen}
                    data-tooltip="切换关注范围"
                    onClick={() => setMilestoneMenuOpen((open) => !open)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setMilestoneMenuOpen(false);
                    }}
                  >
                    <span>{milestoneScopeLabel}</span>
                    <ChevronDown size={13} aria-hidden="true" />
                  </button>
                  {milestoneMenuOpen && (
                    <div className="goal-milestone-switcher-menu" role="listbox" aria-label="关注范围">
                      <button
                        type="button"
                        role="option"
                        aria-selected={!milestoneFocus && milestoneScope === "all"}
                        className={!milestoneFocus && milestoneScope === "all" ? "is-selected" : ""}
                        onClick={() => selectMilestoneScope("all")}
                      >
                        <Target size={15} aria-hidden="true" />
                        <span><strong>全部进行中事项</strong><small>按优先级聚合</small></span>
                        {!milestoneFocus && milestoneScope === "all" && <Check size={13} aria-hidden="true" />}
                      </button>
                      {(["attention", "risk", "due"] as const).map((focus) => {
                        const { label, description, icon: Icon } = MILESTONE_FOCUS[focus];
                        const selected = milestoneFocus === focus;
                        return (
                          <button key={focus} type="button" role="option" aria-selected={selected} className={selected ? "is-selected" : ""} onClick={() => selectMilestoneScope("all", focus)}>
                            <Icon size={15} aria-hidden="true" />
                            <span><strong>{label}</strong><small>{description}</small></span>
                            {selected && <Check size={13} aria-hidden="true" />}
                          </button>
                        );
                      })}
                      {activeMilestoneGoals.map((goal) => (
                        <button
                          type="button"
                          role="option"
                          aria-selected={selectedMilestoneGoal?.id === goal.id}
                          className={selectedMilestoneGoal?.id === goal.id ? "is-selected" : ""}
                          key={goal.id}
                          onClick={() => selectMilestoneScope(String(goal.id))}
                        >
                          <ClipboardList size={15} aria-hidden="true" />
                          <span><strong>{goal.name}</strong><small>{goalStatusLabel(goal, riskIds.has(String(goal.id)))} · {goalRemainingLabel(goal, milestoneToday)}</small></span>
                          {selectedMilestoneGoal?.id === goal.id && <Check size={13} aria-hidden="true" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </header>
            <div className="goal-milestones-list" onScroll={revealMilestoneScrollbar}>
              {allMilestoneItems.map((milestone, index) => (
                <Link
                  className={`goal-milestone tone-${milestone.tone}`}
                  key={milestone.goalId}
                  style={{ "--goal-milestone-delay": `${Math.min(index, 6) * 45}ms` } as CSSProperties}
                  href={`/studio/work/goals/${milestone.goalId}${milestone.waiting ? "?focus=follow-up" : milestone.taskId ? `?taskId=${encodeURIComponent(milestone.taskId)}` : ""}`}
                >
                  <span className={`goal-milestone-dot ${milestone.isCurrent ? "is-current" : ""}`} aria-hidden="true" />
                  <div>
                    <span className="goal-milestone-title">
                      <strong>{milestone.goalName}</strong>
                      <span>{milestone.detail}</span>
                    </span>
                    <small className={`goal-milestone-status ${milestone.meta === "优先处理" ? "is-priority" : milestone.meta === "临近截止" ? "is-deadline" : ""}`}>{milestone.meta}</small>
                  </div>
                </Link>
              ))}
              {allMilestoneItems.length === 0 && <p className="goal-milestone-empty">{milestoneFocus ? MILESTONE_FOCUS[milestoneFocus].empty : "暂无截止提醒或待跟进的行动。"}</p>}
            </div>
          </section>
        </aside>

      </div>}
    </div>
  );
}
