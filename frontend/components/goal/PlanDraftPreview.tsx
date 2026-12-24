"use client";

import { BookOpen, Check, ChevronDown, ChevronRight, ClipboardList, Clock3, Lock, Loader2, RotateCcw, Unlock, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";

export type PlanSourceRef = {
  source_key: string;
  item_id: string;
  item_title: string;
  content_version: number;
  chunk_id?: string | null;
  locator: string;
  snippet: string;
};

export type PlanExecutionGuide = {
  why_now?: string;
  steps: Array<string | { mode: string; instruction: string; estimated_mins: number; ai_prompt?: string | null }>;
  deliverable?: string;
  done_criteria?: string[];
  prerequisites?: string[];
  source_refs?: PlanSourceRef[];
  contract_version?: number;
  id?: string;
  phase_id?: string;
  learning_day?: number;
  objective?: string;
  boundaries?: { must_master: string[]; understand: string[]; may_skip: string[] };
  project_task?: { brief: string; deliverable: string };
  assessment?: { must_answer: string[]; follow_ups: string[]; practical: string[] };
  pass_criteria?: string[];
  remediation?: string[];
  resources?: Array<{ source_key: string; item_id?: string | null; item_title: string; locator: string; source_type: string; content_version?: number | null; chunk_id?: string | null; snippet: string }>;
  locked?: boolean;
};

export type MacroPlanDraft = {
  plan_id: string;
  status: "draft" | "active" | "cancelled" | "undone";
  goal_intent_version: number;
  draft_revision?: number;
  contract_version?: number;
  strategy?: { objective: string; approach: string; capacity_minutes: number; buffer_minutes: number; assumptions: string[] };
  diagnosis?: { understanding: string; capacity: { available_learning_days: number; daily_minutes: number; total_minutes: number; buffer_minutes: number }; conflicts: string[]; recommended_strategy: string };
  generation?: { kind: "model" | "fallback"; fallback_used: boolean; latency_ms: number };
  change_summary?: { preserved: string[]; modified: string[]; deleted: string[]; time_change_minutes: number; goal_impact: string } | null;
  phases: Array<{
    name: string;
    focus: string;
    days: number;
    start_date: string;
    end_date: string;
    tasks: Array<{
      title: string;
      objective: string;
      estimated_mins: number;
      type: string;
      scheduled_date: string;
      execution_guide: PlanExecutionGuide;
      id?: string;
      boundaries?: PlanExecutionGuide["boundaries"];
      project_task?: PlanExecutionGuide["project_task"];
      assessment?: PlanExecutionGuide["assessment"];
      remediation?: string[];
      resources?: PlanExecutionGuide["resources"];
      locked?: boolean;
    }>;
  }>;
  total_tasks: number;
  start_date: string;
  estimated_completion_date: string;
  source_summary: {
    mode: string;
    items_read: number;
    excerpts_read: number;
    excerpts_cited: number;
  };
  replacement_summary: {
    current_plan_id?: string | null;
    pending_tasks_to_replace: number;
    completed_tasks_preserved: boolean;
  };
};

function shortDate(value: string) {
  if (!value) return "待安排";
  const date = new Date(`${value}T00:00:00`);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export default function PlanDraftPreview({
  draft,
  goalTitle,
  busy,
  error,
  onConfirm,
  onCancel,
  onEdit,
}: {
  draft: MacroPlanDraft;
  goalTitle: string;
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
  onEdit?: (action: "too_slow" | "add_project" | "reduce_video" | "keep_front_change_back" | "skip_mastered" | "free_text", instruction: string, lockedIds: string[]) => void;
}) {
  const [expandedTasks, setExpandedTasks] = useState<Set<string>>(new Set(["0-0"]));
  const [lockedIds, setLockedIds] = useState<Set<string>>(new Set(
    draft.phases.flatMap((phase) => phase.tasks).filter((task) => task.locked || task.execution_guide?.locked).map((task) => task.id || task.execution_guide?.id || "").filter(Boolean),
  ));
  const [editInstruction, setEditInstruction] = useState("");
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    window.requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [busy, onCancel]);

  const canLock = draft.contract_version === 2 && Boolean(onEdit);
  const replaceCount = draft.replacement_summary?.pending_tasks_to_replace ?? 0;
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="goal-plan-draft-backdrop" onMouseDown={busy ? undefined : onCancel}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="goal-plan-draft-title"
        className="work-dialog goal-plan-draft-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="work-dialog-header">
          <span className="work-dialog-mark" aria-hidden="true"><ClipboardList size={21} /></span>
          <div className="work-dialog-heading">
            <h2 id="goal-plan-draft-title">确认「{goalTitle}」的行动计划</h2>
            <p>先检查为什么做、怎么做和如何验收。只有采用后，任务才会进入每日安排。</p>
          </div>
          <button type="button" className="work-dialog-icon-button work-dialog-close" aria-label="放弃计划草案" disabled={busy} onClick={onCancel}><X size={18} /></button>
        </header>

        <div className="work-dialog-scroll">
          <div className="goal-plan-draft-facts">
            <span><Clock3 size={15} /><strong>{draft.total_tasks}</strong> 个行动 · {shortDate(draft.start_date)}—{shortDate(draft.estimated_completion_date)}</span>
            <span><BookOpen size={15} />已阅读 {draft.source_summary?.items_read ?? 0} 份资料、引用 {draft.source_summary?.excerpts_cited ?? 0} 个片段</span>
            <span><RotateCcw size={15} />采用后替换 {replaceCount} 个未完成旧任务；完成记录保留</span>
          </div>

          {draft.contract_version === 2 && (
            <div className="goal-plan-draft-v2-tools">
              <div>
                <strong>近期安排</strong>
                <span>{draft.generation?.fallback_used ? "当前草稿由本地规则生成" : ""}</span>
              </div>
              {onEdit && (
                <>
                  <input value={editInstruction} onChange={(event) => setEditInstruction(event.target.value)} placeholder="填写交付要求、依赖或希望调整的安排" />
                  <div>
                    <button type="button" disabled={busy} onClick={() => onEdit("too_slow", editInstruction, [...lockedIds])}>放慢节奏</button>
                    <button type="button" disabled={busy} onClick={() => onEdit("add_project", editInstruction, [...lockedIds])}>增加实操</button>
                    <button type="button" disabled={busy || !editInstruction.trim()} onClick={() => onEdit("free_text", editInstruction, [...lockedIds])}>应用自定义修改</button>
                  </div>
                </>
              )}
              {draft.change_summary && <p>保留 {draft.change_summary.preserved.length} · 修改 {draft.change_summary.modified.length} · 删除 {draft.change_summary.deleted.length} · 时长变化 {draft.change_summary.time_change_minutes} 分钟。{draft.change_summary.goal_impact}</p>}
            </div>
          )}

          <div className="goal-plan-draft-phases">
            {draft.phases.map((phase, phaseIndex) => (
              <section className="goal-plan-draft-phase" key={`${phase.name}-${phaseIndex}`}>
                <header>
                  <span>{phaseIndex + 1}</span>
                  <div><h3>{phase.name}</h3><p>{phase.focus}</p></div>
                  <small>{shortDate(phase.start_date)}—{shortDate(phase.end_date)}</small>
                </header>
                <div>
                  {phase.tasks.map((task, taskIndex) => {
                    const key = `${phaseIndex}-${taskIndex}`;
                    const expanded = expandedTasks.has(key);
                    const guide = task.execution_guide;
                    const unitId = task.id || guide?.id || key;
                    const locked = lockedIds.has(unitId);
                    return (
                      <article className="goal-plan-draft-task" key={key}>
                        <div className="goal-plan-draft-task-row">
                        <button
                          type="button"
                          className="goal-plan-draft-task-trigger"
                          aria-expanded={expanded}
                          onClick={() => setExpandedTasks((current) => {
                            const next = new Set(current);
                            if (next.has(key)) next.delete(key); else next.add(key);
                            return next;
                          })}
                        >
                          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          <span><strong>{task.title}</strong><small>{task.objective}</small></span>
                          <em>{shortDate(task.scheduled_date)} · {task.estimated_mins} 分钟</em>
                        </button>
                        {canLock && (
                          <button type="button" className="goal-plan-unit-lock" aria-label={locked ? "解锁行动" : "锁定行动"}
                            aria-pressed={locked} disabled={busy} onClick={() => setLockedIds((current) => {
                              const next = new Set(current);
                              if (next.has(unitId)) next.delete(unitId); else next.add(unitId);
                              return next;
                            })}>{locked ? <Lock size={13} /> : <Unlock size={13} />}</button>
                        )}
                        </div>
                        {expanded && (
                          <div className="goal-plan-draft-task-detail">
                            <dl>
                              {guide.why_now && <div><dt>为什么现在做</dt><dd>{guide.why_now}</dd></div>}
                              {guide.boundaries && <div><dt>工作范围</dt><dd>必须覆盖：{guide.boundaries.must_master.join("；")}<br />简要确认：{guide.boundaries.understand.join("；") || "无"}<br />本次跳过：{guide.boundaries.may_skip.join("；") || "无"}</dd></div>}
                              <div><dt>怎么执行</dt><dd><ol>{guide.steps.map((step, stepIndex) => typeof step === "string" ? <li key={`${step}-${stepIndex}`}>{step}</li> : <li key={`${step.mode}-${stepIndex}`}><b>{step.mode}</b> · {step.instruction}（{step.estimated_mins} 分钟）{step.ai_prompt && <small>可问 AI：{step.ai_prompt}</small>}</li>)}</ol></dd></div>
                              <div><dt>本次产出</dt><dd>{guide.deliverable || guide.project_task?.deliverable}</dd></div>
                              {guide.project_task && <div><dt>项目任务</dt><dd>{guide.project_task.brief}</dd></div>}
                              {guide.assessment && <div><dt>验收检查</dt><dd>必查：{guide.assessment.must_answer.join("；")}<br />追问：{guide.assessment.follow_ups.join("；") || "无"}<br />实操：{guide.assessment.practical.join("；")}</dd></div>}
                              <div><dt>完成标准</dt><dd><ul>{(guide.done_criteria || guide.pass_criteria || []).map((criterion) => <li key={criterion}><Check size={13} />{criterion}</li>)}</ul></dd></div>
                              {(guide.remediation?.length ?? 0) > 0 && <div><dt>未通过补救</dt><dd>{guide.remediation?.join("；")}</dd></div>}
                            </dl>
                            {((guide.source_refs || guide.resources || []).length > 0) && (
                              <div className="goal-plan-draft-sources">
                                <strong>依据资料</strong>
                                {(guide.source_refs || guide.resources || []).map((source) => <span key={source.source_key} title={source.snippet}>{source.locator}</span>)}
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>

          {error && <p className="goal-plan-draft-error" role="alert">{error}</p>}
        </div>
        <footer className="work-dialog-actions">
          <button type="button" disabled={busy} onClick={onCancel}>放弃草案</button>
          <button type="button" className="work-dialog-primary" disabled={busy} onClick={onConfirm}>
            {busy ? <><Loader2 size={15} className="animate-spin" />正在写入并回读…</> : <><Check size={15} />采用并写入任务</>}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
