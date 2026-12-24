"use client";

import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

import {
  BadgeCheck,
  BarChart3,
  BookOpen,
  CalendarCheck2,
  CalendarDays,
  CalendarClock,
  Check,
  ChevronDown,
  Code2,
  GraduationCap,
  Flag,
  Leaf,
  Loader2,
  MessageCircle,
  Minus,
  ListChecks,
  Plus,
  Target,
  TextCursorInput,
  TimerReset,
  X,
} from "lucide-react";
import { DatePicker } from "@/components/technology/DatePicker";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";

import { useConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { GoalStatus, GoalType } from "@/lib/stores/goalStore";

export type WorkSchedule = "weekday" | "weekend" | "all";
export type GoalLevel = "beginner" | "intermediate" | "advanced";

const GOAL_TYPES = [
  { value: "exam", label: "备考", description: "考试、考研、公务员", icon: GraduationCap },
  { value: "certification", label: "认证", description: "CPA、CFA、PMP 等", icon: BadgeCheck },
  { value: "skill", label: "技能", description: "编程、设计、工具", icon: Code2 },
  { value: "reading", label: "阅读", description: "书籍、论文、主题", icon: BookOpen },
  { value: "language", label: "语言学习", description: "英语、日语等", icon: MessageCircle },
  { value: "habit", label: "习惯养成", description: "运动、冥想、写作", icon: Leaf },
] as const satisfies ReadonlyArray<{
  value: GoalType;
  label: string;
  description: string;
  icon: typeof Target;
}>;

const LEVELS: ReadonlyArray<{ value: GoalLevel; label: string }> = [
  { value: "beginner", label: "入门" },
  { value: "intermediate", label: "进阶" },
  { value: "advanced", label: "高阶" },
];

const SCHEDULES: ReadonlyArray<{ value: WorkSchedule; label: string }> = [
  { value: "weekday", label: "仅工作日" },
  { value: "weekend", label: "仅周末" },
  { value: "all", label: "每天" },
];

const STATUS_OPTIONS: ReadonlyArray<{ value: GoalStatus; label: string }> = [
  { value: "active", label: "进行中" },
  { value: "paused", label: "暂停" },
  { value: "completed", label: "已完成" },
  { value: "abandoned", label: "已放弃" },
];

const GOAL_NAME_PLACEHOLDERS: Record<Exclude<GoalType, "work">, string> = {
  exam: "例如：完成研究生入学考试数学复习",
  certification: "例如：通过 PMP 认证考试",
  skill: "例如：掌握 Python 数据分析",
  reading: "例如：读完并整理《设计心理学》",
  language: "例如：达到日语 N2 水平",
  habit: "例如：连续 30 天保持晨间写作",
};

type GoalFormSurfaceProps = {
  mode: "create" | "edit";
  type: GoalType;
  title: string;
  deadline: string;
  followUpDate: string;
  dailyHours: number;
  workSchedule: WorkSchedule;
  currentLevel: GoalLevel;
  baseline?: string;
  successCriteria?: string;
  mustCover?: string;
  maySkip?: string;
  constraintsText?: string;
  status?: GoalStatus;
  isSubmitting: boolean;
  authPending?: boolean;
  error?: string | null;
  cancelHref: string;
  presentation?: "page" | "dialog";
  onCancel?: () => void;
  onTypeChange?: (value: GoalType) => void;
  onTitleChange: (value: string) => void;
  onDeadlineChange: (value: string) => void;
  onFollowUpDateChange: (value: string) => void;
  onDailyHoursChange?: (value: number) => void;
  onWorkScheduleChange?: (value: WorkSchedule) => void;
  onCurrentLevelChange?: (value: GoalLevel) => void;
  onBaselineChange?: (value: string) => void;
  onSuccessCriteriaChange?: (value: string) => void;
  onMustCoverChange?: (value: string) => void;
  onMaySkipChange?: (value: string) => void;
  onConstraintsTextChange?: (value: string) => void;
  onStatusChange?: (value: GoalStatus) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
};

export function GoalFormSurface({
  mode,
  type,
  title,
  deadline,
  followUpDate,
  dailyHours,
  workSchedule,
  currentLevel,
  baseline = "",
  successCriteria = "",
  mustCover = "",
  maySkip = "",
  constraintsText = "",
  status,
  isSubmitting,
  authPending = false,
  error,
  cancelHref,
  presentation = "page",
  onCancel,
  onTypeChange,
  onTitleChange,
  onDeadlineChange,
  onFollowUpDateChange,
  onDailyHoursChange,
  onWorkScheduleChange,
  onCurrentLevelChange,
  onBaselineChange,
  onSuccessCriteriaChange,
  onMustCoverChange,
  onMaySkipChange,
  onConstraintsTextChange,
  onStatusChange,
  onSubmit,
}: GoalFormSurfaceProps) {
  const { guidance } = useWorkspaceGuidance();
  const { confirmAction } = useConfirmDialog();
  const selectedType = GOAL_TYPES.find((item) => item.value === type) ?? GOAL_TYPES[2];
  const isWork = type === "work";
  const usesCurrentLevel = !isWork && type !== "reading" && type !== "habit";
  const isEdit = mode === "edit";
  const isDialog = presentation === "dialog";
  const compactWorkDialog = isWork && isDialog;
  const quickCreate = compactWorkDialog && !isEdit;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const selectedTypeIndex = Math.max(0, GOAL_TYPES.findIndex((item) => item.value === type));
  const dialogRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const initialValueRef = useRef(JSON.stringify({ type, title, deadline, followUpDate, dailyHours, workSchedule, currentLevel, status, baseline, successCriteria, mustCover, maySkip, constraintsText }));
  const isDirty = initialValueRef.current !== JSON.stringify({ type, title, deadline, followUpDate, dailyHours, workSchedule, currentLevel, status, baseline, successCriteria, mustCover, maySkip, constraintsText });
  const isDirtyRef = useRef(isDirty);
  const submittingRef = useRef(isSubmitting);
  const popstateConfirmingRef = useRef(false);
  const allowNextPopstateRef = useRef(false);
  isDirtyRef.current = isDirty;
  submittingRef.current = isSubmitting;

  const confirmDiscard = useCallback(() => confirmAction({
    kicker: "修改未保存",
    title: "放弃当前事项修改？",
    description: "离开后，本次尚未保存的事项名称、日期和安排将无法恢复。",
    cancelLabel: "继续编辑",
    confirmLabel: "放弃修改",
    tone: "warning",
  }), [confirmAction]);

  const requestCancel = useCallback(async () => {
    if (submittingRef.current) return;
    if (isDirtyRef.current && !(await confirmDiscard())) return;
    onCancel?.();
  }, [confirmDiscard, onCancel]);

  useEffect(() => {
    if (!isDialog || !onCancel) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        requestCancel();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    const frame = window.requestAnimationFrame(() => {
      const target = quickCreate ? dialogRef.current?.querySelector("input") : dialogRef.current;
      target?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus({ preventScroll: true });
    };
  }, [isDialog, onCancel, quickCreate, requestCancel]);

  useEffect(() => {
    if (!isDirty) return;
    const handlePopState = () => {
      if (allowNextPopstateRef.current) {
        allowNextPopstateRef.current = false;
        return;
      }
      if (popstateConfirmingRef.current) return;

      // popstate fires after history has moved. Restore the form first, then
      // use the product dialog to decide whether to repeat the navigation.
      popstateConfirmingRef.current = true;
      window.history.forward();
      void confirmDiscard().then((discard) => {
        if (discard) {
          allowNextPopstateRef.current = true;
          window.history.back();
        }
      }).finally(() => {
        popstateConfirmingRef.current = false;
      });
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [confirmDiscard, isDirty]);

  const statusField = isEdit && status && onStatusChange && (
    <fieldset className="tech-goal-create-section tech-goal-status-section">
      <legend><ListChecks size={17} />跟进状态</legend>
      <div className="tech-goal-status-control">
        {STATUS_OPTIONS.map((item) => (
          <button key={item.value} type="button" className={status === item.value ? "is-selected" : ""} aria-pressed={status === item.value} onClick={() => onStatusChange(item.value)}>{item.label}</button>
        ))}
      </div>
    </fieldset>
  );
  const closeButton = isDialog && onCancel && (
    <button type="button" className="tech-goal-form-dialog-close" aria-label="关闭事项表单" onClick={requestCancel}>
      <X size={17} />
    </button>
  );

  return (
    <div
      className={`tech-goal-create-page tech-goal-form-page ${isEdit ? "is-editing" : "is-creating"} ${isDialog ? "is-dialog" : ""}${compactWorkDialog ? " is-compact-work-dialog" : ""}`}
      onMouseDown={isDialog ? requestCancel : undefined}
    >
      <main
        className="tech-goal-create-main"
        ref={dialogRef}
        tabIndex={isDialog ? -1 : undefined}
        role={isDialog ? "dialog" : undefined}
        aria-modal={isDialog || undefined}
        aria-label={isDialog ? (isEdit ? "编辑跟进事项" : "新建跟进事项") : undefined}
        onMouseDown={isDialog ? (event) => event.stopPropagation() : undefined}
      >
        {!compactWorkDialog && closeButton}
        <header className="tech-goal-create-header">
          <span className="tech-goal-create-heading-mark" aria-hidden="true">{compactWorkDialog ? <ListChecks size={22} /> : <Target size={22} />}</span>
          <div className="tech-goal-create-heading-copy">
            <h1>{isEdit ? "编辑跟进事项" : "新建跟进事项"}</h1>
            <p>{isEdit ? "更新事项状态、关键日期和交付要求" : compactWorkDialog ? "填写事项名称即可创建" : "先记下要跟进的事，其他信息可以稍后补充"}</p>
          </div>
          {compactWorkDialog && closeButton}
        </header>

        <form className={isWork ? "tech-work-item-form" : undefined} onSubmit={onSubmit}>
          {!isWork && <section className="tech-goal-form-step" aria-labelledby="goal-form-step-one">
            <header className="tech-goal-form-step-heading">
              <span aria-hidden="true">1</span>
              <div><h2 id="goal-form-step-one">目标类型</h2><p>{selectedType.description}</p></div>
            </header>

            <fieldset className="tech-goal-create-section" aria-label="目标类型选项">
              <div
                className="tech-goal-type-grid"
                style={{ "--goal-type-index": selectedTypeIndex } as CSSProperties}
                role="group"
                aria-label="目标类型"
              >
                <span className="tech-goal-type-selection" aria-hidden="true" />
                {GOAL_TYPES.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      className={`tech-goal-type-option ${type === item.value ? "is-selected" : ""}`}
                      data-goal-type={item.value}
                      aria-pressed={type === item.value}
                      aria-label={item.label}
                      title={item.description}
                      onClick={() => onTypeChange?.(item.value)}
                    >
                      <Icon size={17} />
                      <strong>{item.label}</strong>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </section>}

          <section className="tech-goal-form-step tech-goal-name-step" aria-labelledby="goal-form-step-two">
            <header className="tech-goal-form-step-heading">
              {!compactWorkDialog && <span aria-hidden="true">{isWork ? 1 : 2}</span>}
              <div><h2 id="goal-form-step-two">事项名称</h2>{!isWork && <p>写清需要跟进的结果</p>}</div>
            </header>

            <label className="tech-goal-field tech-goal-name-field">
              <span className="visually-hidden"><TextCursorInput size={17} />事项名称</span>
              <input
                value={title}
                onChange={(event) => onTitleChange(event.target.value)}
                placeholder={type === "work" ? guidance.followUp.name : GOAL_NAME_PLACEHOLDERS[type]}
                required
              />
            </label>
          </section>

          {quickCreate && (
            <div className="tech-goal-form-step tech-goal-contract-step">
              <button type="button" className="tech-work-details-toggle" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen((open) => !open)}>
                <span>补充日期与进展</span><small>{deadline || followUpDate || baseline.trim() || successCriteria.trim() || constraintsText.trim() ? "已填写" : "选填"}</small>
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          <div id={quickCreate ? detailsId : undefined} className={quickCreate ? "work-create-details" : "contents"} hidden={quickCreate && !detailsOpen}>
          {isWork && (
            <section className="tech-goal-form-step tech-work-item-dates" aria-labelledby="goal-form-work-dates">
              <header className={quickCreate ? "sr-only" : "tech-goal-form-step-heading"}>
                {!compactWorkDialog && <span aria-hidden="true">2</span>}
                <div><h2 id="goal-form-work-dates">关键日期</h2><p>选填</p></div>
              </header>
              <div className="tech-goal-plan-grid has-work-dates">
                <div className="tech-goal-field tech-goal-date-field">
                  <span><CalendarCheck2 size={17} />截止日期</span>
                  <DatePicker restrictPast value={deadline} onChange={onDeadlineChange} />
                </div>
                <div className="tech-goal-field tech-goal-date-field">
                  <span><CalendarClock size={17} />下次跟进日</span>
                  <DatePicker restrictPast label="下次跟进日" value={followUpDate} onChange={onFollowUpDateChange} />
                </div>
              </div>
            </section>
          )}

          {compactWorkDialog && statusField && <div className="tech-work-item-status">{statusField}</div>}

          {onBaselineChange && onSuccessCriteriaChange && onConstraintsTextChange && (isWork || (onMustCoverChange && onMaySkipChange)) && (
            <section className="tech-goal-form-step tech-goal-contract-step" aria-labelledby="goal-form-contract">
              {quickCreate ? (
                <h2 id="goal-form-contract" className="sr-only">进展与交付</h2>
              ) : compactWorkDialog ? (
                <h2 id="goal-form-contract">
                  <button
                    type="button"
                    className="tech-work-details-toggle"
                    aria-expanded={detailsOpen}
                    aria-controls={detailsId}
                    onClick={() => setDetailsOpen((open) => !open)}
                  >
                    <span>进展与交付</span>
                    <small>{isEdit && [baseline, successCriteria, constraintsText].some((value) => value.trim()) ? "已填写" : "选填"}</small>
                    <ChevronDown size={16} aria-hidden="true" />
                  </button>
                </h2>
              ) : (
                <header className="tech-goal-form-step-heading">
                  <span aria-hidden="true">3</span>
                  <div><h2 id="goal-form-contract">{isWork ? "进展与交付" : "目标定义"}</h2><p>{isWork ? "选填" : "填写当前基础和完成标准"}</p></div>
                </header>
              )}
              <div className="tech-goal-contract-grid" id={compactWorkDialog && !quickCreate ? detailsId : undefined} hidden={compactWorkDialog && !quickCreate && !detailsOpen}>
                <label className="tech-goal-field">
                  <span>{compactWorkDialog && <BarChart3 size={16} aria-hidden="true" />}{isWork ? "当前进展" : "当前基础"}</span>
                  <textarea value={baseline} onChange={(event) => onBaselineChange(event.target.value)} placeholder={isWork ? guidance.followUp.progress : "例如：学过基础语法，但还不能独立完成项目"} rows={2} />
                </label>
                <label className="tech-goal-field">
                  <span>{compactWorkDialog && <BadgeCheck size={16} aria-hidden="true" />}{isWork ? "验收标准" : "成功标准"} <small>每行一条</small></span>
                  <textarea value={successCriteria} onChange={(event) => onSuccessCriteriaChange(event.target.value)} placeholder={isWork ? guidance.followUp.acceptance : "例如：能独立完成一个可运行项目\n能解释关键设计选择"} rows={2} />
                </label>
                {!isWork && <><label className="tech-goal-field">
                  <span>必须覆盖 <small>每行一条</small></span>
                  <textarea value={mustCover} onChange={(event) => onMustCoverChange?.(event.target.value)} placeholder="不能遗漏的章节、能力或题型" rows={2} />
                </label>
                <label className="tech-goal-field">
                  <span>可以跳过 <small>每行一条</small></span>
                  <textarea value={maySkip} onChange={(event) => onMaySkipChange?.(event.target.value)} placeholder="已经掌握或当前不需要的内容" rows={2} />
                </label></>}
                <label className="tech-goal-field tech-goal-contract-wide">
                  <span>{compactWorkDialog && <Flag size={16} aria-hidden="true" />}{isWork ? "当前阻塞" : "其他约束"}</span>
                  <textarea value={constraintsText} onChange={(event) => onConstraintsTextChange(event.target.value)} placeholder={isWork ? guidance.followUp.blocker : "例如：周三不安排重任务，优先使用官方资料"} rows={2} />
                </label>
              </div>
            </section>
          )}

          </div>

          {!isWork && <section className="tech-goal-form-step" aria-labelledby="goal-form-step-three">
            <header className="tech-goal-form-step-heading">
              <span aria-hidden="true">{onBaselineChange ? 4 : 3}</span>
              <div><h2 id="goal-form-step-three">时间安排</h2><p>设定截止日期和每天可投入的时间</p></div>
            </header>

            {statusField}

            <div className={`tech-goal-plan-grid ${usesCurrentLevel ? "has-current-level" : ""}`}>
              <fieldset className="tech-goal-create-section tech-goal-segment-section">
                <legend><CalendarDays size={17} />可排期日</legend>
                <div className="tech-goal-segmented-control">
                  {SCHEDULES.map((item) => (
                    <button key={item.value} type="button" className={workSchedule === item.value ? "is-selected" : ""} aria-pressed={workSchedule === item.value} onClick={() => onWorkScheduleChange?.(item.value)}>{item.label}</button>
                  ))}
                </div>
              </fieldset>

              {usesCurrentLevel && (
                <fieldset className="tech-goal-create-section tech-goal-segment-section">
                  <legend><BarChart3 size={17} />当前水平</legend>
                  <div className="tech-goal-segmented-control">
                    {LEVELS.map((item) => (
                      <button key={item.value} type="button" className={currentLevel === item.value ? "is-selected" : ""} aria-pressed={currentLevel === item.value} onClick={() => onCurrentLevelChange?.(item.value)}>{item.label}</button>
                    ))}
                  </div>
                </fieldset>
              )}

              <div className="tech-goal-field tech-goal-date-field">
                <span><CalendarCheck2 size={17} />截止日期</span>
                <DatePicker restrictPast value={deadline} onChange={onDeadlineChange} />
              </div>
              <div className="tech-goal-field tech-goal-duration-field">
                <span><TimerReset size={17} />每日投入</span>
                <div className="tech-goal-duration-stepper" role="group" aria-label="每日投入时长">
                  <button type="button" aria-label="减少每日投入" onClick={() => onDailyHoursChange?.(Math.max(.5, dailyHours - .5))} disabled={dailyHours <= .5}><Minus size={17} /></button>
                  <label><input type="number" min="0.5" max="8" step="0.5" value={dailyHours} onChange={(event) => onDailyHoursChange?.(Math.min(8, Math.max(.5, Number(event.target.value) || .5)))} aria-label="每日投入小时数" /><span>小时/天</span></label>
                  <button type="button" aria-label="增加每日投入" onClick={() => onDailyHoursChange?.(Math.min(8, dailyHours + .5))} disabled={dailyHours >= 8}><Plus size={17} /></button>
                </div>
              </div>
            </div>
          </section>}

          {isWork && !compactWorkDialog && statusField && <div className="tech-work-item-status">{statusField}</div>}

          {error && <p className="tech-goal-form-error" role="alert">{error}</p>}

          <footer className="tech-goal-create-actions">
            {onCancel
              ? <button type="button" onClick={requestCancel} className="tech-goal-secondary-action">取消</button>
              : <Link href={cancelHref} className="tech-goal-secondary-action">取消</Link>}
            <button type="submit" className="tech-goal-primary-action" disabled={authPending || isSubmitting || !title.trim() || (!isWork && !deadline)}>
              {authPending
                ? <><Loader2 size={17} className="is-spinning" />正在确认身份…</>
                : isSubmitting
                ? <><Loader2 size={17} className="is-spinning" />{isEdit ? "保存中…" : "创建中…"}</>
                : <><Check size={17} />{isEdit ? "保存修改" : "创建事项"}</>}
            </button>
          </footer>
        </form>
      </main>
    </div>
  );
}
