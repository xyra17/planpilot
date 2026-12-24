import type { ApiGoal } from "@/lib/technology/productApi";

export type WorkWait = { person: string; request: string; date: string };

export function workWait(contract: ApiGoal["contract"]): WorkWait | null {
  const value = contract?.constraints?.waiting;
  if (!value || typeof value !== "object") return null;
  const { person, request, date } = value as Partial<WorkWait>;
  return typeof person === "string" && typeof request === "string" && typeof date === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { person, request, date } : null;
}

export function workFollowUpDate(contract: ApiGoal["contract"]) {
  const value = contract?.constraints?.follow_up_date;
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

export function workBlocker(contract: ApiGoal["contract"]) {
  const notes = contract?.constraints?.notes;
  return typeof notes === "string" ? notes.trim() : "";
}

// Display only. Keep the category available for new tasks and respect manual states.
export function followUpStatus(
  status: ApiGoal["status"],
  total: number | null,
  completed: number | null,
  contract: ApiGoal["contract"],
) {
  if (status !== "active" || !total || completed !== total) return status;
  if (workBlocker(contract) || workWait(contract) || workFollowUpDate(contract)) return status;
  return "completed";
}

export function daysUntilWorkDeadline(deadline: string | undefined, today: string) {
  if (!deadline) return null;
  const days = (Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(days) ? days : null;
}

export function isWorkDeadlineNear(days: number | null) {
  return days !== null && days >= 0 && days <= 7;
}

export function needsWorkAttention(
  days: number | null,
  blocker: string,
  scheduleDeltaDays?: number | null,
  followUpDue = false,
  taskOverdue = false,
) {
  return followUpDue || taskOverdue || Boolean(blocker) || (days !== null && days < 0) || (scheduleDeltaDays ?? 0) < 0;
}

export function todayWorkReminder(today: string, deadline?: string, followUpDate?: string, waiting?: WorkWait | null) {
  const due = deadline === today;
  const reply = waiting?.date === today ? waiting : null;
  const followUp = followUpDate === today || Boolean(reply);
  if (!due && !followUp) return null;
  return { due, followUp, reply };
}
