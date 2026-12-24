"use client";

import { ChatMemories } from "@/components/technology/ChatMemory";
import { ArrowRight, Check, ChevronDown, FileSearch, LoaderCircle, Pause, Pencil, RotateCcw, Save, ShieldCheck, Target, Trash2 } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/technology/AuthProvider";
import { buildPiloCoachHref } from "@/lib/technology/piloCoachRoute";
import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/api";
import { type ManagedPattern, type PatternAudit, learnerApi } from "@/lib/learner-api";
import { productApi, type ApiGoal } from "@/lib/technology/productApi";
import { signalPiloContext } from "@/lib/technology/piloContext";

const PATTERN_LABELS: Record<string, string> = {
  preferred_learning_time: "偏好时段", preferred_session_length: "专注时长", weekly_learning_frequency: "每周执行频率",
  completion_rate_trend: "完成趋势", mastery_velocity: "掌握节奏", delay_pattern: "延期与恢复",
  plan_adherence: "计划执行", estimation_accuracy: "时间估算",
};
const EVENT_LABELS: Record<string, string> = {
  TaskCompleted: "任务完成记录", TaskRescheduled: "任务调整记录", CheckinSubmitted: "执行反馈",
  MasteryRecorded: "掌握状态更新", ProposalFeedbackRecorded: "建议效果反馈",
};

function confidenceCopy(value: number) {
  if (value >= 0.78) return "当前证据相对稳定，但仍不是事实，会随新记录和你的纠正更新。";
  if (value >= 0.55) return "当前只有初步信号，系统会降低它对建议的影响。";
  return "当前证据较弱，不应作为强约束使用。";
}
const views = { pending: "待确认", reviewed: "已确认", paused: "已暂停", history: "修改记录" } as const;
type View = keyof typeof views;
function statusOf(pattern: ManagedPattern) {
  if (pattern.status === "paused" || pattern.user_review_status === "paused") return "paused";
  return ["confirmed", "corrected"].includes(pattern.user_review_status ?? "") ? "reviewed" : "pending";
}
function patternImpact(pattern: ManagedPattern) {
  const copies: Record<string, string> = {
    preferred_learning_time: "安排需要集中注意力的任务时，优先参考这段时间。",
    preferred_session_length: "拆分任务时，参考这一专注时长。",
    weekly_learning_frequency: "制定周计划时，参考每周投入的天数。",
    completion_rate_trend: "调整近期计划强度时，参考完成趋势。",
    mastery_velocity: "安排新内容和复习比例时，参考掌握节奏。",
    delay_pattern: "识别延期风险时，更早提供恢复节奏的建议。",
    plan_adherence: "计划偏离后，优先建议恢复连续性。",
    estimation_accuracy: "估算任务时长时，为容易低估的任务预留余量。",
  };
  return copies[pattern.pattern_type] ?? "生成个性化建议时，把它作为一条可以纠正的参考。";
}
function formatDate(value: string | null | undefined) {
  if (!value || Number.isNaN(Date.parse(value))) return "暂无日期";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(new Date(value));
}
function sourceTypes(pattern: ManagedPattern) {
  const labels = Array.from(new Set((pattern.evidence ?? []).map((item) => EVENT_LABELS[item.event_type] ?? "执行记录")));
  return labels.length ? labels.slice(0, 3).join("、") : "汇总后的执行记录";
}
type PatternAction = "confirm" | "correct" | "set_scope" | "pause" | "forget";
type DelayReason = "business_trip" | "illness_or_care" | "temporary_capacity" | "other_external" | "unexplained";
const DELAY_REASON_LABELS: Record<DelayReason, string> = {
  business_trip: "出差或工作安排",
  illness_or_care: "生病或照护安排",
  temporary_capacity: "本周可用时间临时下降",
  other_external: "其他外部中断",
  unexplained: "恢复计入行为模式",
};

function ObservationCard({ pattern, goals, busy, initiallyOpen, onAction, onDelayAttribution }: {
  pattern: ManagedPattern; goals: ApiGoal[]; busy: boolean; initiallyOpen: boolean;
  onAction: (pattern: ManagedPattern, action: PatternAction, values?: { summary?: string; scope?: "user" | "goal"; goal_id?: string | null }) => Promise<boolean>;
  onDelayAttribution: (pattern: ManagedPattern, evidenceId: string, reasonCode: DelayReason, note?: string) => Promise<boolean>;
}) {
  const reduceMotion = useReducedMotion();
  const [evidenceOpen, setEvidenceOpen] = useState(initiallyOpen);
  const [editing, setEditing] = useState(false);
  const [attributingEvidenceId, setAttributingEvidenceId] = useState<string | null>(null);
  const [attributionReason, setAttributionReason] = useState<DelayReason>("business_trip");
  const [attributionNote, setAttributionNote] = useState("");
  const [draft, setDraft] = useState(pattern.explanation);
  const evidenceId = `observation-evidence-${pattern.id}`;
  const supporting = pattern.evidence_summary?.supporting_count ?? pattern.evidence_count;
  const opposing = pattern.evidence_summary?.opposing_count ?? 0;
  const excluded = pattern.evidence_summary?.excluded_count ?? 0;
  const windowLabel = pattern.evidence_summary?.observation_window_days ? `近 ${pattern.evidence_summary.observation_window_days} 天` : `${formatDate(pattern.evidence_summary?.first_observed_at ?? pattern.first_observed_at)}起`;
  const reviewed = statusOf(pattern) === "reviewed";
  const scope = pattern.goal_id ? goals.find(goal => goal.id === pattern.goal_id)?.title ?? "指定任务类别" : pattern.scope === "user" ? "全部任务" : "未关联类别";
  const coachHref = buildPiloCoachHref({
    intent: "correct-learning-profile", surface: "review", goalId: pattern.goal_id ?? undefined,
    prompt: `请和我核对这条观察：“${pattern.explanation}”。适用范围：${scope}。已有 ${supporting} 条支持记录、${opposing} 条反向记录。请先问我是否符合实际，不要自行更改偏好。`,
    returnTo: `/studio/coach/memory?pattern=${encodeURIComponent(pattern.id)}`,
  });
  useEffect(() => { if (initiallyOpen) setEvidenceOpen(true); }, [initiallyOpen]);
  return <article id={`pattern-${pattern.id}`} className={`personalization-observation ${initiallyOpen ? "is-targeted" : ""}`}>
    <header className="preference-meta">
      <small>{PATTERN_LABELS[pattern.pattern_type] ?? "工作习惯"}</small>
      <span><Target size={13} />{scope}</span>
      <span>{pattern.evidence_count} 条记录</span>
    </header>
    <h3>{pattern.explanation}</h3>
    <p className="preference-impact">{patternImpact(pattern)}</p>
    {reviewed && (pattern.status !== "active" || pattern.confidence < 0.5) && <p className="preference-impact">已确认，当前证据不足，暂不用于建议。</p>}
    {editing && <label className="personalization-correction"><span>修正偏好</span>
      <textarea aria-label="修正暂定表述" value={draft} onChange={event => setDraft(event.target.value)} maxLength={300} />
      <small>输入 2–300 个字。保存后按你的表述确认。</small>
    </label>}
    <div className="personalization-observation-actions">
      {editing ? <>
        <button className="pref-primary" type="button" disabled={busy || draft.trim().length < 2} onClick={() => void onAction(pattern, "correct", { summary: draft.trim() }).then(saved => { if (saved) setEditing(false); })}><Save size={15} />保存修正</button>
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>取消</button>
      </> : <>
        {!reviewed && <button className="pref-primary" type="button" disabled={busy} onClick={() => void onAction(pattern, "confirm")}><Check size={15} />确认准确</button>}
        <button type="button" disabled={busy} onClick={() => { setDraft(pattern.explanation); setEditing(true); }}><Pencil size={15} />修正</button>
        <button type="button" aria-expanded={evidenceOpen} aria-controls={evidenceId} onClick={() => setEvidenceOpen(value => !value)}><FileSearch size={15} />{evidenceOpen ? "收起依据" : "查看依据"}<ChevronDown size={14} /></button>
        <button type="button" disabled={busy} onClick={() => void onAction(pattern, "pause")}><Pause size={15} />暂停</button>
      </>}
    </div>
    {evidenceOpen && <>
      <dl className="personalization-observation-facts">
        <div><dt>来源类型</dt><dd>{sourceTypes(pattern)}</dd></div>
        <div><dt>观察时间</dt><dd>{windowLabel}</dd></div>
        <div><dt>记录分布</dt><dd>支持 {supporting} 条 · 反向 {opposing} 条{excluded ? ` · 已排除 ${excluded} 条` : ""}</dd></div>
      </dl>
      <Link className="pref-discuss" href={coachHref}>与 AI 核对这条观察 <ArrowRight size={14} /></Link>
    </>}
    <AnimatePresence initial={false}>{evidenceOpen && <motion.section id={evidenceId} className="personalization-evidence" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: reduceMotion ? 0 : 0.2 }}><div><strong>判断说明</strong><p>{confidenceCopy(pattern.confidence)} 这里的强度表示证据是否足够稳定，不是对你动机的概率判断。</p>{pattern.pattern_type === "delay_pattern" && <p>系统保留延期事实；标记为外部中断的记录不会计入“重复延期”模式。</p>}</div><div><strong>支持与反向证据</strong>{pattern.evidence?.length ? <ul>{pattern.evidence.slice(0, 6).map((item, index) => { const itemId = item.evidence_id ?? `${item.event_id}-${index}`; const isAttributing = attributingEvidenceId === itemId; return <li key={itemId} className={item.direction === "excluded" ? "is-excluded" : ""}><span>{item.task_title || EVENT_LABELS[item.event_type] || item.event_type}{item.days_overdue ? ` · 逾期 ${item.days_overdue} 天` : ""}</span><small>{formatDate(item.occurred_at)} · {item.direction === "excluded" ? `已排除：${DELAY_REASON_LABELS[(item.reason_code as DelayReason) || "other_external"]}` : item.direction === "opposing" ? "反向证据" : "支持证据"}</small>{item.correctable && item.evidence_id && <div className="personalization-evidence-action">{item.direction === "excluded" ? <button type="button" disabled={busy} onClick={() => { setAttributingEvidenceId(item.evidence_id!); setAttributionReason("unexplained"); setAttributionNote(""); }}>恢复计入</button> : <button type="button" disabled={busy} onClick={() => { setAttributingEvidenceId(item.evidence_id!); setAttributionReason("business_trip"); setAttributionNote(""); }}>标记外部中断</button>}{isAttributing && <div className="personalization-attribution-editor"><label><span>这次延期的归因</span><select value={attributionReason} onChange={(event) => setAttributionReason(event.target.value as DelayReason)}><option value="business_trip">出差或工作安排</option><option value="illness_or_care">生病或照护安排</option><option value="temporary_capacity">本周可用时间临时下降</option><option value="other_external">其他外部中断</option><option value="unexplained">恢复计入行为模式</option></select></label><textarea aria-label="归因补充说明" value={attributionNote} onChange={(event) => setAttributionNote(event.target.value)} maxLength={500} placeholder="可选：补充当周可用时间或恢复情况" /><button type="button" disabled={busy} onClick={() => void onDelayAttribution(pattern, item.evidence_id!, attributionReason, attributionNote).then((saved) => { if (saved) setAttributingEvidenceId(null); })}>保存归因</button></div>}</div>}</li>; })}</ul> : <p>目前只有聚合摘要，没有可展示的单条记录。</p>}</div></motion.section>}</AnimatePresence>
    {!editing && <details className="pref-options">
      <summary>适用范围与删除<ChevronDown size={14} /></summary>
      <div className="personalization-observation-controls">
        <label><span>适用范围</span>
          <select value={pattern.goal_id ?? (pattern.scope === "user" ? "" : "unassigned")} disabled={busy} onChange={event => {
            const id = event.target.value;
            void onAction(pattern, "set_scope", { scope: id ? "goal" : "user", goal_id: id || null });
          }}>
            {!pattern.goal_id && pattern.scope !== "user" && <option disabled value="unassigned">未关联类别</option>}
            <option value="">全部任务</option>
            {pattern.goal_id && !goals.some(goal => goal.id === pattern.goal_id) && <option value={pattern.goal_id}>{scope}</option>}
            {goals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={() => void onAction(pattern, "forget")}><Trash2 size={15} />永久遗忘</button>
      </div>
    </details>}
  </article>;
}

export default function MemoryPage() {
  const { status: authStatus, user } = useAuth();
  const { confirmAction } = useConfirmDialog();
  const { showToast } = useToast();
  const [goals, setGoals] = useState<ApiGoal[]>([]); const [goalId, setGoalId] = useState("");
  const [patterns, setPatterns] = useState<ManagedPattern[]>([]);
  const [audits, setAudits] = useState<PatternAudit[]>([]);
  const [view, setView] = useState<View | null>(null);
  const [targetPattern, setTargetPattern] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [personalizationOff, setPersonalizationOff] = useState(false);
  const [savingPatternId, setSavingPatternId] = useState("");
  const latest = useRef(0);
  const groups = useMemo(() => ({
    pending: patterns.filter(item => statusOf(item) === "pending"),
    reviewed: patterns.filter(item => statusOf(item) === "reviewed"),
    paused: patterns.filter(item => statusOf(item) === "paused"),
    history: audits,
  }), [patterns, audits]);
  const target = patterns.find(item => item.id === targetPattern);
  const current = view ?? (target ? statusOf(target) : groups.pending.length ? "pending" : groups.reviewed.length ? "reviewed" : groups.paused.length ? "paused" : "pending");

  const load = useCallback(async () => {
    const request = ++latest.current;
    if (authStatus !== "authenticated") return;
    setLoading(true); setError(""); setPersonalizationOff(false);
    try {
      const [managed, history] = await Promise.all([learnerApi.listManagedPatterns(goalId || null), learnerApi.listPatternAudits()]);
      if (latest.current !== request) return;
      setPatterns(managed);
      setAudits(history);
    } catch (reason) {
      if (latest.current !== request) return;
      if (reason instanceof ApiError && reason.status === 403 && /个性化/.test(reason.message)) setPersonalizationOff(true);
      else setError(reason instanceof Error ? reason.message : "个性化偏好加载失败");
    } finally { if (latest.current === request) setLoading(false); }
  }, [authStatus, goalId, user?.id]);
  useEffect(() => { if (authStatus !== "authenticated") return; let active = true; void productApi.listGoals().then((rows) => { if (active) setGoals(rows.filter((goal) => goal.status === "active")); }).catch(() => undefined); return () => { active = false; }; }, [authStatus]);
  useEffect(() => { void load(); return () => { latest.current++; }; }, [load]);
  useEffect(() => { setTargetPattern(new URLSearchParams(window.location.search).get("pattern") ?? ""); }, []);
  useEffect(() => {
    if (target && !view) document.getElementById(`pattern-${target.id}`)?.scrollIntoView({ block: "nearest" });
  }, [target, view]);
  useEffect(() => { signalPiloContext({ kind: "scope", surface: "review", itemCount: patterns.length, objectId: goalId || "all-personalization-observations", objectTitle: goalId ? goals.find((goal) => goal.id === goalId)?.title ?? "当前目标的行为观察" : "个性化偏好与观察" }); }, [goalId, goals, patterns.length]);

  const handlePatternAction = useCallback(async (pattern: ManagedPattern, action: PatternAction, values: { summary?: string; scope?: "user" | "goal"; goal_id?: string | null } = {}) => {
    const options = {
      confirm: { title: "确认这条观察准确？", description: "确认后，AI 可在适用范围内参考这条偏好。你可以随时修正或暂停。", confirmLabel: "确认准确", tone: "primary" as const },
      correct: { title: "保存修正后的观察？", description: "你的表述会替代系统的暂定表述，并留下修改记录。", confirmLabel: "保存修正", tone: "warning" as const },
      set_scope: { title: "调整这条观察的范围？", description: "调整范围不会自动确认这条观察。", confirmLabel: "调整范围", tone: "warning" as const },
      pause: { title: "暂停使用这条观察？", description: "暂停后不会继续影响建议，你可以随时恢复。", confirmLabel: "暂停", tone: "warning" as const },
      forget: { title: "永久遗忘这条观察？", description: "这会删除观察及其证据且无法恢复；修改记录只保留不含观察正文的安全记录。", confirmLabel: "永久遗忘", tone: "danger" as const },
    }[action];
    if (!await confirmAction(options)) return false; setSavingPatternId(pattern.id);
    try { await learnerApi.applyPatternAction(pattern.id, { action, ...values }); await load(); showToast(action === "forget" ? "这条观察已永久遗忘" : "个性化偏好已更新", "success"); return true; }
    catch (reason) { showToast(reason instanceof Error ? reason.message : "观察更新失败", "error"); return false; } finally { setSavingPatternId(""); }
  }, [confirmAction, load, showToast]);
  const handleDelayAttribution = useCallback(async (pattern: ManagedPattern, evidenceId: string, reasonCode: DelayReason, note = "") => {
    const external = reasonCode !== "unexplained";
    if (!await confirmAction({ title: external ? "把这次延期标记为外部中断？" : "恢复把这次延期计入行为模式？", description: external ? "延期事实仍会保留，但这次记录不会参与重复延期模式统计。系统不会判断你的动机，只按你的归因重算。" : "系统会保留原始延期事实，并将这次记录重新计入行为模式统计。", confirmLabel: external ? "标记外部中断" : "恢复计入", tone: "warning" })) return false;
    setSavingPatternId(pattern.id);
    try { await learnerApi.recordDelayAttribution(pattern.id, evidenceId, { reason_code: reasonCode, note }); await load(); showToast(external ? "这次延期已按外部中断重算" : "这次延期已恢复计入模式", "success"); return true; }
    catch (reason) { showToast(reason instanceof Error ? reason.message : "延期归因保存失败", "error"); return false; } finally { setSavingPatternId(""); }
  }, [confirmAction, load, showToast]);
  const restorePattern = useCallback(async (pattern: ManagedPattern) => { if (!await confirmAction({ title: "恢复这条观察？", description: "恢复到暂停前的状态，尚未确认的观察仍需确认。", confirmLabel: "恢复", tone: "primary" })) return; setSavingPatternId(pattern.id); try { await learnerApi.applyPatternAction(pattern.id, { action: "restore" }); await load(); showToast("观察已恢复", "success"); } catch (reason) { showToast(reason instanceof Error ? reason.message : "恢复失败", "error"); } finally { setSavingPatternId(""); } }, [confirmAction, load, showToast]);
  const undoAudit = useCallback(async (audit: PatternAudit) => { if (!await confirmAction({ title: "撤销这次修改？", description: "系统会恢复操作前的状态，并新增一条撤销记录。永久遗忘不可撤销。", confirmLabel: "确认撤销", tone: "warning" })) return; try { await learnerApi.undoPatternAudit(audit.id); await load(); showToast("修改已撤销", "success"); } catch (reason) { showToast(reason instanceof Error ? reason.message : "撤销失败", "error"); } }, [confirmAction, load, showToast]);

  if (authStatus !== "authenticated") return <div className="memory-page personalization-page"><header className="workspace-pagebar personalization-pagebar"><div className="workspace-page-title"><small>PERSONALIZATION</small><h1>个性化偏好与观察</h1><span>登录后查看和纠正系统形成的行为观察</span></div></header><section className="personalization-guest"><ShieldCheck size={22} /><div><h2>登录后管理你的个性化选择</h2><p>这里不会向访客展示示例画像。登录后，你可以查看观察依据、修正、暂停或永久遗忘系统生成的内容。</p></div>{authStatus === "loading" ? <LoaderCircle className="spin" size={20} /> : <Link href="/login?next=%2Fstudio%2Fcoach%2Fmemory">登录继续<ArrowRight size={15} /></Link>}</section></div>;

  return <div className="memory-page personalization-page">
    <header className="workspace-pagebar personalization-pagebar">
      <div className="workspace-page-title"><small>PERSONALIZATION</small><h1>个性化偏好与观察</h1>
        <p>AI 只参考你已确认或修正的偏好。</p>
      </div>
      {!personalizationOff && <div className="personalization-scope"><Target size={16} />
        <Select disabled={Boolean(savingPatternId) || current === "history"} value={current === "history" ? "all" : goalId || "all"} onValueChange={value => {
          setGoalId(value === "all" ? "" : value); setTargetPattern(""); setView(null); setPatterns([]);
        }}>
          <SelectTrigger aria-label="选择个性化观察范围"><SelectValue /></SelectTrigger>
          <SelectContent position="popper"><SelectItem value="all">全部任务类别</SelectItem>{goals.map(goal => <SelectItem value={goal.id} key={goal.id}>{goal.title}</SelectItem>)}</SelectContent>
        </Select>
      </div>}
    </header>
    <ChatMemories key={user?.id} goalId={goalId} goals={goals} />
    {loading && <DataSyncNotice loading title="正在同步个性化偏好与观察" />}{error && <DataSyncNotice title="个性化偏好与观察同步失败" message={error} retryLabel="重新加载" onRetry={() => void load()} />}
    {personalizationOff && <section className="personalization-off-state"><ShieldCheck size={22} /><div><h2>个性化建议已关闭</h2><p>系统不会读取或生成新的行为观察。你可以在设置中重新开启，或继续管理完整数据导出与隐私选择。</p></div><Link href="/studio/settings#settings-privacy">前往 AI 与隐私设置<ArrowRight size={15} /></Link></section>}
    {!personalizationOff && !error && <main className="personalization-content">
      <nav className="pref-views" aria-label="偏好状态">
        {(Object.keys(views) as View[]).map(key => <button type="button" key={key} aria-pressed={current === key}
          onClick={() => { setView(key); setTargetPattern(""); }}>{views[key]}<span>{groups[key].length}</span></button>)}
      </nav>
      {current === "history" ? <section className="pref-log personalization-advanced">
        <h2>所有类别的最近修改</h2>
        {audits.map(audit => {
          const labels = { confirm: "确认准确", correct: "修正表述", correct_evidence: "修正延期归因", set_scope: "调整范围", pause: "暂停", restore: "恢复", forget: "永久遗忘", undo: "撤销修改" };
          const item = patterns.find(row => row.id === audit.pattern_id);
          return <article key={audit.id}><div><strong>{labels[audit.action]}{item ? ` · ${item.explanation}` : ""}</strong>
            <small>{formatDate(audit.created_at)}{audit.undone_at ? " · 已撤销" : ""}{audit.reason ? ` · ${audit.reason}` : ""}</small></div>
            {audit.reversible && !audit.undone_at && <button type="button" onClick={() => void undoAudit(audit)}><RotateCcw size={14} />撤销</button>}
          </article>;
        })}
      </section> : <div className="personalization-list">
        {groups[current].map(pattern => current === "paused" ?
          <article className="personalization-observation" key={pattern.id} id={`pattern-${pattern.id}`}>
            <header className="preference-meta"><small>{PATTERN_LABELS[pattern.pattern_type] ?? "工作习惯"}</small><span>已暂停 · 不用于建议</span></header>
            <h3>{pattern.explanation}</h3>
            <div className="personalization-observation-actions">
              <button disabled={!!savingPatternId} type="button" onClick={() => void restorePattern(pattern)}><RotateCcw size={15} />恢复</button>
              <button disabled={!!savingPatternId} type="button" className="is-danger" onClick={() => void handlePatternAction(pattern, "forget")}><Trash2 size={15} />永久遗忘</button>
            </div>
          </article> :
          <ObservationCard key={pattern.id} pattern={pattern} goals={goals} busy={!!savingPatternId} initiallyOpen={targetPattern === pattern.id} onAction={handlePatternAction} onDelayAttribution={handleDelayAttribution} />)}
      </div>}
      {!loading && !groups[current].length && <div className="pref-empty"><ShieldCheck size={24} />
        <strong>{{pending:"没有待确认的观察", reviewed:"还没有确认过偏好", paused:"没有已暂停的偏好", history:"暂无修改记录"}[current]}</strong>
        <p>{current === "pending" ? "有新的工作习惯需要核对时，会出现在这里。" : "你可以切换上方分组，查看其他偏好。"}</p>
      </div>}
      <div className="pref-links"><Link href="/studio/coach">返回 AI 助手</Link><Link href="/studio/settings#settings-privacy">AI 与隐私设置<ArrowRight size={14} /></Link></div>
    </main>}
  </div>;
}
