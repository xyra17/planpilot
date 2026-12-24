"use client";

import type { ApiGoal } from "@/lib/technology/productApi";
import { readScopedJson, scopedStorageKey } from "@/lib/technology/scopedStorage";

// Bump when the deterministic showcase fixtures change so stale localStorage
// does not leave the current-day demo with an empty task list.
export const GUEST_DATASET_VERSION = 8;
export const GUEST_DATASET_VERSION_KEY = "planpilot:guest-dataset-version";

const PRODUCT_KEYS = {
  goals: "planpilot-v2-goals",
  tasks: "planpilot-v2-tasks",
  notes: "planpilot-v2-notes",
} as const;

function localDate(offset: number) {
  const value = new Date();
  value.setHours(12, 0, 0, 0);
  value.setDate(value.getDate() + offset);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function localTimestamp(daysAgo: number, hour: number, minute: number) {
  const value = new Date();
  value.setDate(value.getDate() - daysAgo);
  value.setHours(hour, minute, 0, 0);
  return value.toISOString();
}

function deadlineLabel(iso: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(new Date(`${iso}T12:00:00`));
}

const goalBlueprints = [
  { id: "guest-exam", apiType: "work", type: "工作事项", title: "北辰客户上线", days: 4, dailyHours: 1.25, level: "intermediate", progress: 42, completed: 8, total: 19, streakDays: 4, next: "确认客户的交付时间", rhythm: "已核对测试范围", status: "active", isRisk: false },
  { id: "guest-cert", apiType: "work", type: "工作事项", title: "青岚采购评审", days: 12, dailyHours: 0.75, level: "beginner", progress: 28, completed: 5, total: 18, streakDays: 6, next: "补齐比价材料", rhythm: "已整理初版预算", status: "active", isRisk: false },
  { id: "guest-skill", apiType: "work", type: "工作事项", title: "客户调研报告", days: 6, dailyHours: 1, level: "intermediate", progress: 63, completed: 12, total: 19, streakDays: 5, next: "完成调研报告初稿", rhythm: "已完成访谈与归纳", status: "active", isRisk: false },
  { id: "guest-reading", apiType: "work", type: "工作事项", title: "内部流程优化", days: 18, dailyHours: 0.5, level: "beginner", progress: 55, completed: 6, total: 11, streakDays: 3, next: "收集团队试用意见", rhythm: "已完成第一轮试用", status: "active", isRisk: false },
  { id: "guest-language", apiType: "work", type: "工作事项", title: "供应商履约检查", days: 9, dailyHours: 0.75, level: "intermediate", progress: 36, completed: 7, total: 20, streakDays: 2, next: "跟进供应商回复", rhythm: "等待补充验收清单", status: "active", isRisk: true },
  { id: "guest-habit", apiType: "work", type: "工作事项", title: "团队交付例会", days: 15, dailyHours: 0.33, level: "beginner", progress: 70, completed: 21, total: 30, streakDays: 7, next: "准备下次例会材料", rhythm: "已同步本周进展", status: "active", isRisk: false },
] as const;

export type GuestStoredGoal = {
  id: string;
  name: string;
  title: string;
  type: string;
  apiType: ApiGoal["type"];
  progress: number;
  deadline: string;
  deadlineDate: string;
  daily: string;
  daily_hours: number;
  current_level: string;
  status: ApiGoal["status"];
  isRisk: boolean;
  progressState: "ready";
  completedTasks: number;
  totalTasks: number;
  next: string;
  taskSummary: string;
  rhythmSummary: string;
  debtCount: number;
  scheduleDeltaDays: number;
  created_at: string;
  work_schedule: "all";
};

export function guestStoredGoals(): GuestStoredGoal[] {
  return goalBlueprints.map((goal, index) => {
    const deadlineDate = localDate(goal.days);
    return {
      id: goal.id,
      name: goal.title,
      title: goal.title,
      type: goal.type,
      apiType: goal.apiType,
      progress: goal.progress,
      deadline: deadlineLabel(deadlineDate),
      deadlineDate,
      daily: `${Math.round(goal.dailyHours * 60)} 分钟`,
      daily_hours: goal.dailyHours,
      current_level: goal.level,
      status: goal.status,
      isRisk: goal.isRisk,
      progressState: "ready",
      completedTasks: goal.completed,
      totalTasks: goal.total,
      next: goal.next,
      taskSummary: `${goal.completed} / ${goal.total} 个任务`,
      rhythmSummary: goal.rhythm,
      debtCount: goal.isRisk ? 2 : 0,
      scheduleDeltaDays: goal.isRisk ? -2 : index % 3,
      created_at: localTimestamp(34 - index * 3, 9, 0),
      work_schedule: "all",
    };
  });
}

export function guestApiGoals(): ApiGoal[] {
  return guestStoredGoals().map((goal) => ({
    id: goal.id,
    type: goal.apiType,
    title: goal.title,
    deadline: goal.deadlineDate,
    daily_hours: goal.daily_hours,
    current_level: goal.current_level,
    status: goal.status,
    created_at: goal.created_at,
    work_schedule: goal.work_schedule,
  }));
}

export function readGuestGoalOptions(): Pick<ApiGoal, "id" | "title">[] {
  const fallback = guestStoredGoals();
  const stored = readScopedJson<{ id: string | number; name: string }[]>(PRODUCT_KEYS.goals, null, fallback, PRODUCT_KEYS.goals);
  return (Array.isArray(stored) ? stored : fallback).map((goal) => ({ id: String(goal.id), title: goal.name }));
}

export type GuestGoalProgress = {
  goal_id: string;
  title: string;
  deadline: string;
  total_tasks: number;
  completed_tasks: number;
  avg_completion_rate: number;
  streak_days: number;
  debt_count: number;
  days_ahead_or_behind: number | null;
};

export function guestGoalProgress(goalId: string): GuestGoalProgress | null {
  const goal = guestStoredGoals().find((item) => item.id === goalId);
  const blueprint = goalBlueprints.find((item) => item.id === goalId);
  if (!goal || !blueprint) return null;
  return {
    goal_id: goal.id,
    title: goal.title,
    deadline: goal.deadlineDate,
    total_tasks: goal.totalTasks,
    completed_tasks: goal.completedTasks,
    avg_completion_rate: goal.progress / 100,
    streak_days: blueprint.streakDays,
    debt_count: goal.debtCount,
    days_ahead_or_behind: goal.scheduleDeltaDays,
  };
}

export type GuestTask = {
  id: string;
  goalId: string;
  goalTitle: string;
  goal: string;
  date: string;
  title: string;
  description: string;
  duration: string;
  estimatedMinutes: number;
  actualMinutes: number | null;
  time: string;
  done: boolean;
  priority: "核心" | "普通优先级" | "低优先级";
  masteryLevel: string;
};

const demoTitle = (id: string) => goalBlueprints.find((goal) => goal.id === id)?.title ?? "未关联事项";

export function guestTasks(): GuestTask[] {
  const task = (id: string, goalId: string, goal: string, offset: number, title: string, description: string, minutes: number, time: string, done: boolean, priority: GuestTask["priority"]): GuestTask => ({
    id, goalId, goalTitle: goal, goal, date: localDate(offset), title, description,
    duration: `${minutes} 分钟`, estimatedMinutes: minutes, actualMinutes: done ? Math.max(15, minutes - 5) : null,
    time, done, priority, masteryLevel: "unknown",
  });
  return [
    task("guest-task-1", "guest-skill", demoTitle("guest-skill"), 0, "完成调研报告初稿", "汇总访谈结论和下一步建议。", 45, "14:00", false, "核心"),
    task("guest-task-2", "guest-exam", demoTitle("guest-exam"), 0, "确认客户的交付时间", "核对客户排期和内部验收安排。", 35, "15:00", false, "普通优先级"),
    task("guest-task-3", "guest-habit", demoTitle("guest-habit"), 0, "发送项目例会纪要", "记录决定和负责人。", 20, "09:30", true, "低优先级"),
    task("guest-task-4", "guest-reading", demoTitle("guest-reading"), 1, "汇总流程试用反馈", "按影响分组并记录原文。", 30, "10:30", false, "普通优先级"),
    task("guest-task-5", "guest-cert", demoTitle("guest-cert"), 1, "补齐采购比价材料", "确认各供应商的报价范围。", 40, "11:00", false, "核心"),
    task("guest-task-6", "guest-language", demoTitle("guest-language"), 2, "跟进供应商回复", "确认何时能补交验收清单。", 30, "09:20", false, "普通优先级"),
    task("guest-task-7", "guest-skill", demoTitle("guest-skill"), -1, "整理访谈原始记录", "核对记录与原始反馈。", 50, "14:00", true, "核心"),
    task("guest-task-8", "guest-exam", demoTitle("guest-exam"), -2, "更新客户上线安排", "确认本周交付范围。", 30, "15:20", true, "普通优先级"),
    task("guest-task-9", "guest-reading", demoTitle("guest-reading"), -3, "梳理审批流程卡点", "记录常见问题与负责人。", 35, "09:00", true, "普通优先级"),
    task("guest-task-10", "guest-skill", demoTitle("guest-skill"), 1, "复核报告数据口径", "核对样本范围和去重规则。", 45, "14:00", false, "核心"),
    task("guest-task-11", "guest-skill", demoTitle("guest-skill"), 2, "与业务确认报告结论", "收集业务同事的意见。", 60, "15:00", false, "核心"),
    task("guest-task-12", "guest-skill", demoTitle("guest-skill"), 3, "补充调研报告图表", "统一图表数据口径。", 50, "14:10", false, "普通优先级"),
    task("guest-task-13", "guest-skill", demoTitle("guest-skill"), 4, "处理报告评审意见", "将修改结果写入评审记录。", 40, "14:20", false, "核心"),
    task("guest-task-14", "guest-skill", demoTitle("guest-skill"), 5, "提交客户调研报告", "交付报告和原始记录索引。", 55, "10:00", false, "普通优先级"),
    task("guest-task-15", "guest-skill", demoTitle("guest-skill"), 6, "归档调研交付物", "保存最终版和评审记录。", 45, "10:30", false, "核心"),
  ];
}

export const GUEST_NOTES = [
  { id: "guest-note-python", goalId: "guest-skill", goal: demoTitle("guest-skill"), title: "客户调研访谈纪要", date: "今天 10:06", content: "已完成三场访谈。客户最关心交付状态和异常处理。\n\n行动项：完成调研报告初稿，并请交付同事复核。" },
  { id: "guest-note-design", goalId: "guest-reading", goal: demoTitle("guest-reading"), title: "审批流程试用记录", date: "昨天 16:14", content: "审批入口已合并。下一步请各部门反馈实际使用情况。" },
  { id: "guest-note-exam", goalId: "guest-exam", goal: demoTitle("guest-exam"), title: "客户上线沟通纪要", date: "昨天 15:42", content: "客户希望先确认验收日期。还需内部核对联调窗口。" },
  { id: "guest-note-pmp", goalId: "guest-cert", goal: demoTitle("guest-cert"), title: "采购评审要点", date: "今天 11:36", content: "需要把供应商报价和交付周期放在同一张表中比较。" },
  { id: "guest-note-japanese", goalId: "guest-language", goal: demoTitle("guest-language"), title: "供应商履约跟进", date: "今天 10:30", content: "阻塞：供应商尚未提供验收清单。周五前确认交付安排。" },
] as const;

export const GUEST_RESOURCES = [
  { id: "guest-resource-python", name: "客户调研提纲.md", type: "Markdown", library: "未归档", libraries: [], status: "可用于 AI", updated: "今天", size: "2.6 KB", source: "sample", isDemo: true, goalIds: ["guest-skill"], goalTitles: [demoTitle("guest-skill")], summary: "记录访谈范围、问题和交付物。", contentFormat: "markdown", content: "# 客户调研提纲\n\n- 确认交付状态如何同步\n- 收集异常处理案例\n- 汇总前三项待改进的问题" },
  { id: "guest-resource-english", name: "客户上线验收清单.md", type: "Markdown", library: "常用模板", libraries: ["常用模板"], status: "可用于 AI", updated: "昨天", size: "1.4 KB", source: "sample", isDemo: true, goalIds: ["guest-exam"], goalTitles: [demoTitle("guest-exam")], summary: "核对上线范围、验收和交接。", contentFormat: "markdown", content: "# 客户上线验收清单\n\n- 核对交付范围\n- 确认测试通过\n- 更新交接联系人" },
  { id: "guest-resource-design", name: "采购评审模板.md", type: "Markdown", library: "常用模板", libraries: ["常用模板"], status: "可用于 AI", updated: "昨天", size: "1.8 KB", source: "sample", isDemo: true, goalIds: ["guest-cert"], goalTitles: [demoTitle("guest-cert")], summary: "统一对比采购范围、报价和交付日期。", contentFormat: "markdown", content: "# 采购评审模板\n\n供应商、报价、交付日期、尚待确认的信息。" },
] as const;

export type GuestConversation = {
  id: string;
  sessionId: string;
  goalId: string | null;
  goalTitle: string;
  title: string;
  summary: string;
  piloFeedback: string;
  association: string;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt?: string }>;
};

export function guestConversations(): GuestConversation[] {
  const conversation = (id: string, goalId: string | null, goalTitle: string, title: string, summary: string, feedback: string, association: string, daysAgo: number, messages: GuestConversation["messages"], favorite = false): GuestConversation => ({
    id, sessionId: id, goalId, goalTitle, title, summary, piloFeedback: feedback, association, isFavorite: favorite,
    createdAt: localTimestamp(daysAgo, 19, 10), updatedAt: localTimestamp(daysAgo, 19, 42), messages,
  });
  return [
    conversation("guest-chat-python", "guest-skill", demoTitle("guest-skill"), "整理客户调研的下一步", "已完成访谈，准备交付报告。", "先核对结论，再请交付同事复核。", "关联 1 个事项 · 1 份资料", 0, [
      { id: "gcp-u1", role: "user", content: "访谈做完了，交付报告先做哪一步？" },
      { id: "gcp-a1", role: "assistant", content: "先汇总客户最关心的交付状态和异常处理，再把结论与访谈原文对应。" },
    ], true),
    conversation("guest-chat-exam", "guest-exam", demoTitle("guest-exam"), "检查上线交付风险", "客户等待确认验收日期。", "确认内部联调窗口后，向客户回复可用日期。", "关联 1 个事项 · 1 篇纪要", 2, [
      { id: "gce-u1", role: "user", content: "上线工作现在卡在哪里？" },
      { id: "gce-a1", role: "assistant", content: "验收日期还未确认。先核对内部联调窗口，再回复客户。" },
    ]),
  ];
}

export const GUEST_PATTERNS = [
  { id: "guest-pattern-evening", goal_id: null, scope: "user", pattern_type: "preferred_learning_time", pattern_value: { peak_hours: [19, 20] }, confidence: .84, evidence_count: 21, last_confirmed_at: null, evidence: [], explanation: "工作日晚间 19:00–21:00 更容易完成高认知任务" },
  { id: "guest-pattern-duration", goal_id: null, scope: "user", pattern_type: "preferred_session_length", pattern_value: { minutes: 42 }, confidence: .76, evidence_count: 16, last_confirmed_at: null, evidence: [], explanation: "单次专注控制在 35–45 分钟时，完成率和次日恢复最好" },
  { id: "guest-pattern-recovery", goal_id: null, scope: "user", pattern_type: "plan_adherence", pattern_value: {}, confidence: .72, evidence_count: 12, last_confirmed_at: null, evidence: [], explanation: "延期后先恢复一个最小任务，比集中补偿更容易回到节奏" },
] as const;

export function ensureGuestDatasetSeeded() {
  if (typeof window === "undefined") return;
  const currentVersion = Number(window.localStorage.getItem(GUEST_DATASET_VERSION_KEY) ?? 0);
  if (currentVersion === GUEST_DATASET_VERSION) return;

  const seed = <T extends { id: string }>(key: string, value: readonly T[]) => {
    const existing = readScopedJson<{ id?: string }[] | null>(key, null, null, key);
    const examples = new Map(value.map((item) => [item.id, item]));
    const serialized = JSON.stringify(Array.isArray(existing) ? existing.map((item) => item?.id && examples.get(item.id) || item) : value);
    window.localStorage.setItem(scopedStorageKey(key, null), serialized);
    window.localStorage.setItem(key, serialized);
  };
  seed(PRODUCT_KEYS.goals, guestStoredGoals());
  seed(PRODUCT_KEYS.tasks, guestTasks());
  seed(PRODUCT_KEYS.notes, GUEST_NOTES);

  window.localStorage.setItem(GUEST_DATASET_VERSION_KEY, String(GUEST_DATASET_VERSION));
}
