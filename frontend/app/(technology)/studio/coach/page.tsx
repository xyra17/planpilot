"use client";

import { TurnMode, ScheduleLimit, depths, details, type TurnChoice } from "@/components/technology/companion/TurnMode";
import { AnswerReview, DocumentEvidence, type Passage } from "@/components/technology/companion/DocumentEvidence";
import { LearningPanel } from "@/components/technology/companion/LearningPanel";
import { InsightPreferences, defaultInsights } from "@/components/technology/companion/InsightPreferences";
import { ReviewSteps, WorkReminder } from "@/components/technology/companion/WorkReview";
import { useMemoryNotices } from "@/components/technology/ChatMemory";

import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";
import { WEEKLY_WORK_REPORT_PROMPT } from "@/lib/technology/workspaceGuidance";

import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BrainCircuit,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Clock3,
  Download,
  FileSearch,
  Folder,
  FolderOpen,
  LayoutGrid,
  Gauge,
  HeartHandshake,
  History,
  Lightbulb,
  LoaderCircle,
  ChevronLeft,
  ChevronRight,
  Layers3,
  MessageCircle,
  MessagesSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
  TextQuote,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { WEEKLY_REPORT_HEADING, WeeklyReportActions } from "@/components/technology/WeeklyReportActions";
import remarkGfm from "remark-gfm";

import { useAuth } from "@/components/technology/AuthProvider";
import {
  ACTIVE_ACTION_STATUSES,
  ActionRunCard,
} from "@/components/technology/companion/ActionRunCard";
import { WelcomePilo } from "@/components/technology/WelcomePilo";
import { PiloAvatar } from "@/components/technology/PiloAvatar";
import { UserAvatar } from "@/components/technology/UserAvatar";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { streamServerEvents } from "@/lib/api";
import {
  type ActivePattern,
  type DecisionContext,
  type DecisionProposal,
  learnerApi,
} from "@/lib/learner-api";
import {
  productApi,
  streamAgentMessage,
  type AgentActionApproval,
  type AgentActionRun,
  type CoachArchiveConversation,
  type ApiGoal,
} from "@/lib/technology/productApi";
import {
  PILO_SURFACE_LABELS,
  parsePiloCoachEntry,
  type PiloCoachEntry,
} from "@/lib/technology/piloCoachRoute";
import {
  clearPiloCoachTransition,
  readPiloCoachTransition,
  type PiloCoachTransition,
} from "@/lib/technology/piloTransition";
import { clearPiloState, signalPiloAgentPhase } from "@/lib/technology/piloState";
import {
  GUEST_PATTERNS,
  GUEST_RESOURCES,
  ensureGuestDatasetSeeded,
  guestApiGoals,
  guestConversations,
} from "@/lib/technology/guestData";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  actionRunId?: string;
  quality?: { checks:string[]; issues:string[] };
  passages?: Passage[];
  reviewSteps?: string[];
  expandSteps?: boolean;
  compact?: boolean;
};

type DemoProposalState = "pending" | "applied" | "dismissed";

type PiloConversation = {
  id: string;
  sessionId: string;
  goalId: string | null;
  goalTitle: string;
  title: string;
  summary: string;
  piloFeedback: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
  association: string;
  isFavorite: boolean;
};

type PiloPreferences = import("@/lib/technology/productApi").CoachPreferencesPayload;

type HistoryDateOption = { value: string; label: string };

function HistoryDateSelect({
  label,
  ariaLabel,
  value,
  options,
  onValueChange,
  theme,
}: {
  label: string;
  ariaLabel: string;
  value: string;
  options: HistoryDateOption[];
  onValueChange: (value: string) => void;
  theme: "light" | "dark";
}) {
  return (
    <div className="companion-history-date-field">
      <span className="companion-history-date-field__label">{label}</span>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger className="companion-history-date-trigger" aria-label={ariaLabel}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={`companion-history-date-menu is-${theme}`} position="popper" sideOffset={6}>
          {options.map((option) => <SelectItem className="companion-history-date-option" value={option.value} key={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

const weeklyReportLinks: Components = {
  a({ href, children, title }) {
    if (href && /^\/studio\/work\/(?:goals\/[^/?#]+|notes)(?:[?#]|$)/.test(href)) {
      return <Link href={href} title={title ?? "打开工作来源"}>{children}</Link>;
    }
    return <a href={href} title={title}>{children}</a>;
  },
};

const PATTERN_LABELS: Record<string, string> = {
  preferred_learning_time: "偏好时段",
  preferred_session_length: "专注时长",
  weekly_learning_frequency: "每周执行频率",
  completion_rate_trend: "完成趋势",
  mastery_velocity: "掌握速度",
  delay_pattern: "延期模式",
  plan_adherence: "计划执行",
  estimation_accuracy: "估时特征",
};

const DEMO_CONVERSATIONS: PiloConversation[] = guestConversations();
// The archive can be rich without opening a historical thread as if it were a
// new conversation. Guest sessions start clean and can restore a demo thread
// deliberately from history.
const DEMO_MESSAGES: ChatMessage[] = [];
const DEMO_GOALS: ApiGoal[] = guestApiGoals();

const DEFAULT_PILO_PREFERENCES: PiloPreferences = {
  learning: "confirm", hiddenPatterns: [], insights: defaultInsights,
  followContext: true, expandSteps: false, scheduleLimit: 3, autonomy: "assist",
  reasoning: "auto", memory: "personal", model: "auto",
  tone: "warm",
  initiative: "balanced",
  detail: "balanced",
  celebrateProgress: true,
  motion: "calm",
};

const conversationToArchive = (conversation: PiloConversation): CoachArchiveConversation => ({
  id: conversation.id,
  session_id: conversation.sessionId,
  goal_id: conversation.goalId,
  goal_title: conversation.goalTitle,
  title: conversation.title,
  summary: conversation.summary,
  pilo_feedback: conversation.piloFeedback,
  messages: conversation.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    created_at: message.createdAt,
  })),
  association: conversation.association,
  is_favorite: conversation.isFavorite,
  created_at: conversation.createdAt,
  updated_at: conversation.updatedAt,
});

/** Keep the transcript chronological: older turns first, newest turn at the bottom. */
const sortChatMessages = (items: ChatMessage[]) => {
  if (items.length < 2) return items;
  return items
    .map((message, index) => ({ message, index, time: message.createdAt ? Date.parse(message.createdAt) : Number.NaN }))
    .sort((left, right) => {
      const leftValid = Number.isFinite(left.time);
      const rightValid = Number.isFinite(right.time);
      if (leftValid && rightValid) return left.time - right.time || left.index - right.index;
      if (leftValid) return -1;
      if (rightValid) return 1;
      return left.index - right.index;
    })
    .map(({ message }) => message);
};

const conversationFromArchive = (conversation: CoachArchiveConversation): PiloConversation => ({
  id: conversation.id,
  sessionId: conversation.session_id,
  goalId: conversation.goal_id,
  goalTitle: conversation.goal_title,
  title: conversation.title,
  summary: conversation.summary,
  piloFeedback: conversation.pilo_feedback,
  messages: sortChatMessages(conversation.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.created_at,
  }))),
  association: conversation.association,
  isFavorite: Boolean(conversation.is_favorite),
  createdAt: conversation.created_at,
  updatedAt: conversation.updated_at,
});

const formatMessageTime = (createdAt?: string) => {
  if (!createdAt) return "";
  const value = new Date(createdAt);
  if (Number.isNaN(value.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(value);
};

const restoreMessageTimes = (conversation: PiloConversation) => {
  const start = new Date(conversation.createdAt).getTime();
  const end = new Date(conversation.updatedAt).getTime();
  const validStart = Number.isNaN(start) ? Date.now() : start;
  const validEnd = Number.isNaN(end) ? validStart : Math.max(validStart, end);
  const messages = sortChatMessages(conversation.messages);
  const interval = messages.length > 1 ? (validEnd - validStart) / (messages.length - 1) : 0;
  return messages.map((message, index) => ({
    ...message,
    createdAt: message.createdAt ?? new Date(validStart + interval * index).toISOString(),
  }));
};

const DEMO_ARCHIVE_VERSION = 4;
const DEMO_ARCHIVE_VERSION_KEY = "planpilot:pilo-demo-archive-version";
const DEMO_PATTERNS: ActivePattern[] = GUEST_PATTERNS.map((pattern) => ({ ...pattern, evidence: [...pattern.evidence] }));
const DEMO_RESOURCES = GUEST_RESOURCES.map((resource) => resource.name);

// Fixed positions keep the sky stable across typing, theme changes and hydration.
const WELCOME_STARS = [
  [9, 27, 10], [17, 43, 6], [26, 19, 13], [34, 31, 7], [43, 12, 6],
  [58, 21, 9], [68, 33, 12], [77, 15, 7], [86, 39, 9], [94, 24, 6],
  [7, 67, 6], [20, 81, 9], [35, 88, 6], [69, 82, 7], [89, 74, 11],
  [14, 19], [22, 32], [29, 23], [11, 48], [37, 18], [41, 27], [54, 15],
  [63, 28], [72, 21], [80, 36], [87, 18], [91, 46], [96, 56], [5, 39],
  [11, 72], [15, 85], [27, 78], [44, 84], [58, 87], [74, 76], [84, 83], [93, 68],
];

function WelcomeSky() {
  return (
    <div className="coach-sky" aria-hidden="true">
      {WELCOME_STARS.map(([x, y, size], i) => (
        <i key={i} className={size ? "is-ray" : undefined} style={{
          left: x + "%", top: y + "%", width: size ?? 2 + i % 2,
          animationDelay: -(i * 1.73) + "s", animationDuration: (4 + i % 5) + "s",
        }} />
      ))}
    </div>
  );
}

const CAPABILITY_DESCRIPTIONS: Record<string, string> = {
  "理清下一步": "结合已有记录，找出现在能做的第一件事。",
  "检查交付风险": "对照截止日期和待办，找出可能延期的事项。",
  "起草周报": "汇总本周进展、困难和下周计划。",
  "复盘进展": "回顾最近一周做完了什么、哪些事有变化。",
  "梳理阻塞": "找出卡住的环节和需要谁来协助。",
  "拆分交付": "把大事项拆成能逐项验收的小目标。",
  "准备客户演示": "设计一场十分钟演示的流程和备用方案。",
  "模拟客户问答": "练习回答客户问题，找出还缺哪些证据。",
  "安排入职学习": "根据产品资料安排一周的学习和练习。",
  "梳理 PoC 验收": "列出验证场景、所需数据和验收标准。",
  "复盘客户演示": "整理客户问题、答复和后续跟进项。",
};

function CapabilityHint({ actions, onPick, busy }: {
  actions: { label: string; prompt: string }[];
  onPick: (prompt: string) => void;
  busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (open || hovered || focused || actions.length < 2) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setIndex(current => (current + 1) % actions.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [actions.length, open, hovered, focused]);

  const current = actions[index % actions.length];
  return (
    <>
      <button type="button" className="companion-input-note coach-capability-hint"
        aria-haspopup="dialog" aria-expanded={open}
        onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onClick={() => { dialog.current?.showModal(); setOpen(true); }}>
        <Sparkles size={14} aria-hidden="true" />
        <span key={current.label}>Pilo 可以帮你{current.label}</span>
        <strong>功能清单<ChevronUp size={13} aria-hidden="true" /></strong>
      </button>
      <dialog className="coach-capabilities" ref={dialog} aria-label="Pilo 功能清单"
        onClose={() => setOpen(false)}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div>
          <header>
            <h2>Pilo 功能清单</h2>
            <button type="button" aria-label="关闭功能清单" onClick={() => dialog.current?.close()}><X size={17} /></button>
          </header>
          <p>选择一项填入输入框，编辑后再发送。</p>
          {actions.map(({ label, prompt }, i) => {
            const Icon = [MessagesSquare, Clock3, RefreshCw, History, FileSearch, Target][i] ?? Sparkles;
            return (
              <button key={prompt} type="button" disabled={busy} onClick={() => {
                dialog.current?.close();
                onPick(prompt);
              }}>
                <Icon size={17} aria-hidden="true" />
                <span><strong>{label}</strong><small>{Object.hasOwn(CAPABILITY_DESCRIPTIONS, label) ? CAPABILITY_DESCRIPTIONS[label] : prompt}</small></span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </dialog>
    </>
  );
}

const COACH_THEME_STORAGE_KEY = "planpilot:coach-theme-v1";

const PILO_TONE_OPTIONS: Array<{ value: PiloPreferences["tone"]; label: string; description: string }> = [
  { value: "natural", label: "自然交流", description: "像同事聊天，少用套话和固定格式" },
  { value: "warm", label: "温暖平和", description: "先回应感受，再一起梳理问题" },
  { value: "direct", label: "直接清晰", description: "先说结论，再给出关键依据" },
  { value: "socratic", label: "提问引导", description: "遇到选择时，先问清你在意的取舍" },
];

const PILO_INITIATIVE_OPTIONS: Array<{ value: PiloPreferences["initiative"]; label: string; description: string }> = [
  { value: "quiet", label: "安静陪伴", description: "只回答问题，减少工作建议提醒" },
  { value: "balanced", label: "适时出现", description: "必要时补充下一步，适时提醒" },
  { value: "proactive", label: "主动跟进", description: "开启工作洞察，可单独设置关注内容和提醒频率" },
];

const confidenceMeta = (value: number) => {
  if (value >= 0.78) return { label: "多次验证", tone: "stable" };
  if (value >= 0.55) return { label: "仍需观察", tone: "forming" };
  return { label: "仅作参考", tone: "observing" };
};

const openingPatternGuidance = (pattern?: ActivePattern) => {
  if (!pattern) return "你不需要先把问题整理好。计划变了、任务卡住了，或者不知道先做什么，都可以直接告诉我。";

  switch (pattern.pattern_type) {
    case "preferred_learning_time":
      return "把最费脑的一小步放进这个时段即可，不必塞满任务。是否调整，由你决定。";
    case "preferred_session_length":
      return "可以先按这个时长完成一项任务，再根据实际用时调整。";
    case "weekly_learning_frequency":
    case "completion_rate_trend":
    case "delay_pattern":
    case "plan_adherence":
      return "先不用急着补齐全部进度。我们可以从最重要的一小步恢复连续性，再由你决定是否调整。";
    case "mastery_velocity":
      return "这反映的是当前理解速度，不是能力结论。可以先针对卡点做一次短复习，再看结果。";
    case "estimation_accuracy":
      return "计划时间和实际投入可能有偏差。可以先校准下一项任务，不必一次改完整周计划。";
    default:
      return "这条行为观察还有待确认。我们可以先看记录，再决定是否调整。";
  }
};

const compactConversationText = (value: string, limit = 34) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
};

const localDateKey = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;

const monthKey = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}`;

const getStartOfCurrentWeek = () => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
};

const conversationTimeLabel = (isoDate: string) => new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format(new Date(isoDate));

const proposalStatusLabel: Record<string, string> = {
  pending: "待确认",
  accepted: "已确认",
  applied: "已应用",
  rejected: "已保留原计划",
  expired: "已过期",
};

function proposalChanges(proposal: DecisionProposal) {
  const changes = proposal.proposed_changes ?? {};
  const rows: string[] = [];
  if (typeof changes.daily_hours === "number") {
    rows.push(`每日投入调整为 ${changes.daily_hours} 小时`);
  }
  if (Array.isArray(changes.task_updates)) {
    rows.push(`${changes.task_updates.length} 项任务重新安排时间`);
  }
  if (Array.isArray(changes.tasks_to_create)) {
    rows.push(`新增 ${changes.tasks_to_create.length} 项任务`);
  }
  if (Array.isArray(changes.tasks_to_skip)) {
    rows.push(`暂缓 ${changes.tasks_to_skip.length} 项低优先级任务`);
  }
  if (!rows.length) rows.push("这是一条策略建议，不会绕过你的确认修改数据");
  return rows;
}

function CoachProposal({
  proposal,
  busy,
  onConfirm,
  onReject,
  onDiscuss,
  onFeedback,
}: {
  proposal: DecisionProposal;
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
  onDiscuss: () => void;
  onFeedback: (outcome: "helpful" | "unhelpful") => void;
}) {
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const confidence = confidenceMeta(proposal.confidence);
  const isNonExecutableInsight = proposal.proposal_type === "learning_nudge";
  const canConfirm = proposal.status === "pending"
    || (!isNonExecutableInsight && proposal.status === "accepted");

  return (
    <motion.article
      layout
      className={`companion-proposal is-${proposal.status}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.32, ease: [0.22, 1, 0.36, 1] }}
    >
      <header>
        <div>
          <span className="companion-proposal-kicker"><Sparkles size={12} /> Pilo 的建议</span>
          <h2>{proposal.title}</h2>
        </div>
        <span className={`companion-status is-${proposal.status}`}>
          <i /> {proposalStatusLabel[proposal.status] ?? proposal.status}
        </span>
      </header>
      <p>{proposal.summary}</p>
      <div className="companion-proposal-meta">
        <span>{confidence.label}</span>
        <span>{proposal.evidence_references.length || 1} 组判断依据</span>
        <span>所有变更需确认</span>
      </div>
      <button
        type="button"
        className="companion-details-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <ChevronDown size={14} /> {expanded ? "收起方案详情" : "查看方案详情"}
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            className="companion-proposal-details"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.22 }}
          >
            <div>
              <small>将会发生</small>
              {proposalChanges(proposal).map((row) => <span key={row}><Check size={13} /> {row}</span>)}
            </div>
            <div>
              <small>为什么</small>
              {(proposal.reasoning.length ? proposal.reasoning : ["依据当前工作安排与执行状态生成"]).slice(0, 3).map((row) => <span key={row}><CircleDot size={12} /> {row}</span>)}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {canConfirm ? (
        <footer>
          <button type="button" className="is-quiet" onClick={onDiscuss} disabled={busy}>先讨论</button>
          {proposal.status === "pending" && <button type="button" className="is-quiet" onClick={onReject} disabled={busy}>暂不调整</button>}
          <button type="button" className="is-primary" onClick={onConfirm} disabled={busy}>
            {busy ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
            {isNonExecutableInsight ? "记下这条提醒" : "生成调整方案"}
          </button>
        </footer>
      ) : proposal.status === "applied" && !proposal.has_feedback ? (
        <footer className="is-feedback">
          <span><CheckCircle2 size={14} /> 已应用。这次调整有帮助吗？</span>
          <div>
            <button type="button" aria-label="这次调整有帮助" onClick={() => onFeedback("helpful")} disabled={busy}><ThumbsUp size={14} /></button>
            <button type="button" aria-label="这次调整没有帮助" onClick={() => onFeedback("unhelpful")} disabled={busy}><ThumbsDown size={14} /></button>
          </div>
        </footer>
      ) : (
        <footer className="is-resolved"><span><ShieldCheck size={14} /> 这项决定已记录</span></footer>
      )}
    </motion.article>
  );
}

function matchesConversation(item: PiloConversation, query: string) {
  if (!query) return true;
  const matches = (value?: string | null) => value?.toLocaleLowerCase("zh-CN").includes(query);
  return [item.title, item.summary, item.piloFeedback, item.goalTitle, item.association].some(matches)
    || item.messages.some(message => matches(message.content));
}

const railPageSize = 30;

function SessionGroup({ favorite, items, searching, renderRow }: {
  favorite: boolean;
  items: PiloConversation[];
  searching: boolean;
  renderRow: (item: PiloConversation) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const [limit, setLimit] = useState(railPageSize);
  const label = favorite ? "收藏" : "最近会话";
  const list = useRef<HTMLDivElement>(null);
  const loadMore = useCallback(() => {
    const el = list.current;
    if (el && el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 64 && limit < items.length) {
      setLimit(limit + railPageSize);
    }
  }, [items.length, limit]);
  useEffect(() => {
    if (!list.current) return;
    const observer = new ResizeObserver(loadMore);
    observer.observe(list.current);
    loadMore();
    return () => observer.disconnect();
  }, [loadMore]);
  return (
    <section className={favorite ? "rail-stars" : "rail-recent"}>
      <h3>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {favorite ? <Star size={15} /> : <History size={15} />}
          {label}<small aria-hidden="true">{items.length}</small><ChevronDown size={14} aria-hidden="true" />
        </button>
      </h3>
      <div className="rail-rows" hidden={!expanded} ref={list} onScroll={loadMore} role="region" aria-label={label}>
        {items.length ? items.slice(0, limit).map(renderRow) : searching ? (
          <p className="coach-no-stars">没有匹配的会话</p>
        ) : favorite ? <p className="coach-no-stars">还没有收藏的会话</p> : (
          <div className="coach-rail-empty">
            <ConversationIllustration />
            <p>还没有最近的对话</p>
            <button type="button" onClick={() => document.getElementById("companion-composer")?.focus()}>去聊聊 <ArrowRight size={14} /></button>
          </div>
        )}
      </div>
    </section>
  );
}

const railSizeKey = "planpilot:coach:rail-width";
const minRail = 196;
const maxRail = 360;
const clampRail = (value: number) => Math.max(minRail, Math.min(maxRail, Math.round(value)));

function useRailWidth() {
  const [width, setWidth] = useState<number>();
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    const stored = Number(localStorage.getItem(railSizeKey));
    if (Number.isFinite(stored) && stored > 0) setWidth(clampRail(stored));
  }, []);
  function save(value: number) {
    setWidth(clampRail(value));
    localStorage.setItem(railSizeKey, String(clampRail(value)));
  }
  const divider = (
    <div className="coach-rail-divider" role="separator" aria-label="调整会话列表宽度" aria-orientation="vertical"
      aria-valuemin={minRail} aria-valuemax={maxRail} aria-valuenow={width ?? 216} tabIndex={0}
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: event.currentTarget.parentElement!.offsetWidth };
      }}
      onPointerMove={(event) => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        setWidth(clampRail(drag.current.width + event.clientX - drag.current.x));
      }}
      onPointerUp={(event) => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        save(drag.current.width + event.clientX - drag.current.x);
        drag.current = null;
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => { setWidth(undefined); localStorage.removeItem(railSizeKey); }}
      onKeyDown={(event) => {
        const current = event.currentTarget.parentElement!.offsetWidth;
        const sizes: Record<string, number> = { ArrowLeft: current - 8, ArrowRight: current + 8, Home: minRail, End: maxRail };
        if (!(event.key in sizes)) return;
        event.preventDefault();
        save(sizes[event.key]);
      }} />
  );
  return { width, divider };
}

function ConversationIllustration() {
  return (
    <svg className="conversation-illustration" aria-hidden="true" viewBox="0 0 120 90" fill="none">
      <circle cx="60" cy="44" r="40" fill="currentColor" opacity=".055" />
      <circle cx="60" cy="44" r="39.5" stroke="currentColor" strokeDasharray="2 5" opacity=".32" />
      <g stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="M61 38h25q8 0 8 8v13q0 8-8 8h-1v8l-11-8H61q-8 0-8-8V46q0-8 8-8Z" fill="currentColor" fillOpacity=".14" opacity=".74" />
        <path d="M35 19h31q9 0 9 9v17q0 9-9 9H48L35 64V54q-9 0-9-9V28q0-9 9-9Z" fill="var(--coach-bar)" />
        <path d="M35 19h31q9 0 9 9v17q0 9-9 9H48L35 64V54q-9 0-9-9V28q0-9 9-9Z" fill="currentColor" fillOpacity=".13" />
        <path d="M89 12v10m-5-5h10M15 50v6m-3-3h6" />
      </g>
      {[41, 51, 61].map(cx => <circle key={cx} cx={cx} cy="37" r="2.4" fill="currentColor" />)}
    </svg>
  );
}

export default function CoachPage() {
  const { status: authStatus, user } = useAuth();
  const { guidance } = useWorkspaceGuidance();
  const quickPrompts = [
    ...guidance.coach.primary.map((action, index) => ({
      ...action, icon: index === 0 ? MessagesSquare : Clock3, kind: index === 0 ? "discuss" : "rhythm",
    })),
    { label: "起草周报", prompt: WEEKLY_WORK_REPORT_PROMPT, icon: RefreshCw, kind: "review" },
  ];
  const reduceMotion = useReducedMotion();
  const [goals, setGoals] = useState<ApiGoal[]>([]);
  const [goalId, setGoalId] = useState("");
  const [resources, setResources] = useState<string[]>([]);
  const [context, setContext] = useState<DecisionContext | null>(null);
  const [proposals, setProposals] = useState<DecisionProposal[]>([]);
  const memoryNotices = useMemoryNotices();
  const [messages, setMessages] = useState<ChatMessage[]>(DEMO_MESSAGES);
  const [actionRuns, setActionRuns] = useState<Record<string, AgentActionRun>>({});
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [abilitiesOpen, setAbilitiesOpen] = useState(false);
  const [goalMenuOpen, setGoalMenuOpen] = useState(false);
  const [coachTheme, setCoachTheme] = useState<"light" | "dark">("dark");
  const [lampPulling, setLampPulling] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [openingObservationExpanded, setOpeningObservationExpanded] = useState(true);
  const [contextSections, setContextSections] = useState({ patterns: true, retention: true, memories: false, resources: false });
  const [settingsSections, setSettingsSections] = useState({ tone: true, initiative: false, learning: false, insights: false, autonomy: false, detail: false, behavior: false, reasoning: false, memory: false, model: false });
  const [conversations, setConversations] = useState<PiloConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState("");
  const rail = useRailWidth();
  const [railQuery, setRailQuery] = useState("");
  const railSearch = useRef<HTMLInputElement>(null);
  const [railPreference, setRailPreference] = useState<boolean | null>(null);
  const [byDate, setByDate] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyGoalFilter, setHistoryGoalFilter] = useState("all");
  const [historyGoalMenuOpen, setHistoryGoalMenuOpen] = useState(false);
  const [historyFavoritesOnly, setHistoryFavoritesOnly] = useState(false);
  const [historyWeekDate, setHistoryWeekDate] = useState("");
  const [historyWeekExpanded, setHistoryWeekExpanded] = useState(true);
  const [historyArchiveExpanded, setHistoryArchiveExpanded] = useState(false);
  const [historyArchiveYear, setHistoryArchiveYear] = useState("");
  const [historyArchiveMonth, setHistoryArchiveMonth] = useState("");
  const [historyArchiveDay, setHistoryArchiveDay] = useState("");
  const [pendingDeleteConversationId, setPendingDeleteConversationId] = useState("");
  const [syncState, setSyncState] = useState<"local" | "saving" | "saved" | "failed" | "unavailable" | "loading">("loading");
  const [available, setAvailable] = useState<{local: boolean; cloud: boolean} | null>(null);
  const [modelError, setModelError] = useState(false);
  const [archiveRetry, setArchiveRetry] = useState(0);
  const [modelRetry, setModelRetry] = useState(0);
  const preferenceRevision = useRef(0);
  const syncQueue = useRef(Promise.resolve());
  useEffect(() => {
    if (!settingsOpen || authStatus !== "authenticated") return;
    let active = true;
    setModelError(false);
    setAvailable(null);
    void productApi.getCoachModels().then(value => { if (active) setAvailable(value); })
      .catch(() => { if (active) setModelError(true); });
    return () => { active = false; };
  }, [settingsOpen, authStatus, modelRetry]);
  const [focus, setFocus] = useState<{turn:string; title:string; rows:string[]; selected:number | null; notes:number; task?:string} | null>(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const [turnChoice, setTurnChoice] = useState<TurnChoice>({});
  const [piloPreferences, setPiloPreferences] = useState<PiloPreferences>(DEFAULT_PILO_PREFERENCES);
  const [demoProposalState, setDemoProposalState] = useState<DemoProposalState>("pending");
  const [demoProposalVisible, setDemoProposalVisible] = useState(false);
  const [notice, setNotice] = useState("");
  const [coachTransition, setCoachTransition] = useState<PiloCoachTransition | null>(null);
  const [coachTransitionOffset, setCoachTransitionOffset] = useState({ x: 0, y: 0 });
  const [coachTransitionReady, setCoachTransitionReady] = useState(false);
  const [coachTransitionSettled, setCoachTransitionSettled] = useState(false);
  const [coachEntry, setCoachEntry] = useState<PiloCoachEntry | null>(null);
  const pendingSave = useRef<(() => void) | null>(null);
  const sessionIdRef = useRef(typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `session-${Date.now()}`);
  const abortRef = useRef<AbortController | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const historyScrollRef = useRef<HTMLDivElement | null>(null);
  const historyScrollTimerRef = useRef<number | undefined>(undefined);
  const restoringConversationRef = useRef(false);
  const shouldFollowConversationRef = useRef(true);
  const previousMessageCountRef = useRef(0);
  const headerPiloRef = useRef<HTMLSpanElement | null>(null);
  const goalPickerRef = useRef<HTMLDivElement | null>(null);
  const goalPickerButtonRef = useRef<HTMLButtonElement | null>(null);
  const lampTimerRef = useRef<number | undefined>(undefined);
  const coachArchiveReadyRef = useRef(false);
  const contextRequestRef = useRef(0);
  const actionEventCursorsRef = useRef<Record<string, number>>({});
  const coachArchiveImportRef = useRef<HTMLInputElement | null>(null);
  const initialCoachTransitionRef = useRef<PiloCoachTransition | null | undefined>(undefined);

  const activeGoal = goalId ? goals.find((goal) => goal.id === goalId) ?? null : null;
  const selectedGoal = goals.find((goal) => goal.id === goalId) ?? null;
  const selectedGoalLabel = selectedGoal?.title ?? "不限目标";
  const linkedEntryGoals = (coachEntry?.goalIds ?? [])
    .map((linkedGoalId) => goals.find((goal) => goal.id === linkedGoalId))
    .filter((goal): goal is ApiGoal => Boolean(goal));
  const showOpeningObservation = coachEntry?.entryMode === "observation";
  const conversationStorageKey = `planpilot:pilo-conversations:${user?.id ?? "guest"}`;
  const preferencesStorageKey = `planpilot:pilo-preferences:${user?.id ?? "guest"}`;
  const patterns = authStatus === "unauthenticated" ? DEMO_PATTERNS : context?.active_patterns ?? [];
  const primaryPattern = patterns[0];
  const primaryPatternConfidence = primaryPattern ? confidenceMeta(primaryPattern.confidence) : null;
  const primaryEvidenceCount = primaryPattern?.evidence_count ?? 0;
  const primaryGap = context?.knowledge_gaps[0];
  const dataQuality = context?.data_quality.level ?? (authStatus === "unauthenticated" ? "high" : "low");
  const qualityLabel = authStatus === "loading"
    ? "正在加载工作上下文"
    : dataQuality === "high" ? "已经比较了解你的节奏" : dataQuality === "medium" ? "正在了解你的节奏" : "刚开始了解你";
  const [evidenceMessage, setEvidenceMessage] = useState("");
  const referenced = memoryNotices.evidence(evidenceMessage);
  const displayUsername = user?.username?.trim() || "访客";
  const hasPendingProposal = authStatus === "authenticated"
    ? proposals.some((proposal) => proposal.status === "pending" || proposal.status === "accepted")
    : demoProposalState === "pending";
  const routedObservation = coachEntry?.entryMode === "observation" ? coachEntry : null;
  const openingObservationTitle = routedObservation?.observationTitle ?? primaryPattern?.explanation ?? "今天想从哪里开始？";
  const openingObservationGuidance = routedObservation?.reason ?? openingPatternGuidance(primaryPattern);
  const orderedMessages = useMemo(() => sortChatMessages(messages), [messages]);

  const scrollConversation = useCallback((edge: "start" | "end", behavior: ScrollBehavior = "auto") => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const feed = feedRef.current;
        if (!feed) return;
        feed.scrollTo({
          top: edge === "end" ? feed.scrollHeight : 0,
          behavior,
        });
      });
    });
  }, []);

  const handleFeedScroll = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const distanceFromBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
    shouldFollowConversationRef.current = distanceFromBottom < 72;
  }, []);

  const handleHistoryScroll = useCallback(() => {
    const scrollRegion = historyScrollRef.current;
    if (!scrollRegion) return;
    if (historyScrollTimerRef.current) window.clearTimeout(historyScrollTimerRef.current);
    scrollRegion.classList.add("is-scrolling");
    historyScrollTimerRef.current = window.setTimeout(() => {
      scrollRegion.classList.remove("is-scrolling");
      historyScrollTimerRef.current = undefined;
    }, 720);
  }, []);

  useEffect(() => () => {
    if (historyScrollTimerRef.current) window.clearTimeout(historyScrollTimerRef.current);
  }, []);

  const scrollFeedElementIntoView = useCallback((elementId: string, behavior: ScrollBehavior = "smooth") => {
    window.requestAnimationFrame(() => {
      const feed = feedRef.current;
      const element = document.getElementById(elementId);
      if (!feed || !element) return;
      const feedBounds = feed.getBoundingClientRect();
      const elementBounds = element.getBoundingClientRect();
      const targetTop = feed.scrollTop + elementBounds.top - feedBounds.top - Math.max(18, (feed.clientHeight - elementBounds.height) / 2);
      feed.scrollTo({ top: Math.max(0, targetTop), behavior });
    });
  }, []);

  const toggleContextSection = useCallback((section: keyof typeof contextSections) => {
    setContextSections((current) => ({ ...current, [section]: !current[section] }));
  }, []);

  const toggleSettingsSection = useCallback((section: keyof typeof settingsSections) => {
    setSettingsSections((current) => ({
      tone: false, initiative: false, learning: false, insights: false, autonomy: false, detail: false, behavior: false, reasoning: false, memory: false, model: false,
      [section]: !current[section],
    }));
  }, []);
  const historyGoalOptions = useMemo(() => Array.from(new Set(conversations.map((conversation) => conversation.goalTitle))), [conversations]);
  const filteredConversations = useMemo(() => {
    const query = historyQuery.trim().toLocaleLowerCase("zh-CN");
    return conversations
      .filter((conversation) => historyGoalFilter === "all" || conversation.goalTitle === historyGoalFilter)
      .filter((conversation) => !historyFavoritesOnly || conversation.isFavorite)
      .filter((conversation) => matchesConversation(conversation, query))
      .sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
  }, [conversations, historyFavoritesOnly, historyGoalFilter, historyQuery]);
  const historyIsFiltering = Boolean(historyQuery.trim()) || historyGoalFilter !== "all" || historyFavoritesOnly;
  const historyWeekDays = useMemo(() => {
    const start = getStartOfCurrentWeek();
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      const key = localDateKey(date);
      const count = filteredConversations.filter((conversation) => localDateKey(new Date(conversation.updatedAt)) === key).length;
      return { date, key, count, weekday: ["一", "二", "三", "四", "五", "六", "日"][index] };
    });
  }, [filteredConversations]);
  const weekStartTime = historyWeekDays[0]?.date.getTime() ?? getStartOfCurrentWeek().getTime();
  const weekEndTime = weekStartTime + 7 * 86_400_000;
  const allWeekConversations = useMemo(() => filteredConversations.filter((conversation) => {
    const updatedAt = new Date(conversation.updatedAt);
    return updatedAt.getTime() >= weekStartTime && updatedAt.getTime() < weekEndTime;
  }), [filteredConversations, weekEndTime, weekStartTime]);
  const weekConversations = useMemo(() => allWeekConversations.filter((conversation) => !historyWeekDate || localDateKey(new Date(conversation.updatedAt)) === historyWeekDate), [allWeekConversations, historyWeekDate]);
  const archiveConversations = useMemo(() => filteredConversations.filter((conversation) => new Date(conversation.updatedAt).getTime() < weekStartTime), [filteredConversations, weekStartTime]);
  const archiveYears = useMemo(() => Array.from(new Set(archiveConversations.map((conversation) => String(new Date(conversation.updatedAt).getFullYear())))).sort((left, right) => Number(right) - Number(left)), [archiveConversations]);
  const selectedArchiveYear = archiveYears.includes(historyArchiveYear) ? historyArchiveYear : (archiveYears[0] ?? "");
  const archiveMonths = useMemo(() => Array.from(new Set(archiveConversations
    .filter((conversation) => String(new Date(conversation.updatedAt).getFullYear()) === selectedArchiveYear)
    .map((conversation) => String(new Date(conversation.updatedAt).getMonth() + 1).padStart(2, "0")))).sort((left, right) => Number(right) - Number(left)), [archiveConversations, selectedArchiveYear]);
  const selectedArchiveMonth = archiveMonths.includes(historyArchiveMonth) ? historyArchiveMonth : (archiveMonths[0] ?? "");
  const archiveDays = useMemo(() => Array.from(new Set(archiveConversations
    .filter((conversation) => monthKey(new Date(conversation.updatedAt)) === `${selectedArchiveYear}-${selectedArchiveMonth}`)
    .map((conversation) => String(new Date(conversation.updatedAt).getDate()).padStart(2, "0")))).sort((left, right) => Number(right) - Number(left)), [archiveConversations, selectedArchiveMonth, selectedArchiveYear]);
  const selectedArchiveDay = archiveDays.includes(historyArchiveDay) ? historyArchiveDay : "";
  const selectedArchiveConversations = useMemo(() => archiveConversations.filter((conversation) => {
    const updatedAt = new Date(conversation.updatedAt);
    return monthKey(updatedAt) === `${selectedArchiveYear}-${selectedArchiveMonth}`
      && (!selectedArchiveDay || String(updatedAt.getDate()).padStart(2, "0") === selectedArchiveDay);
  }), [archiveConversations, selectedArchiveDay, selectedArchiveMonth, selectedArchiveYear]);
  const weekIsExpanded = historyWeekExpanded || historyIsFiltering;
  const archiveIsExpanded = historyArchiveExpanded || historyIsFiltering;
  useEffect(() => {
    const storedTheme = window.localStorage.getItem(COACH_THEME_STORAGE_KEY);
    setCoachTheme(storedTheme === "light" ? "light" : "dark");
    return () => {
      if (lampTimerRef.current !== undefined) window.clearTimeout(lampTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (initialCoachTransitionRef.current === undefined) {
      initialCoachTransitionRef.current = readPiloCoachTransition();
      clearPiloCoachTransition();
    }
    const transition = initialCoachTransitionRef.current;
    const destination = headerPiloRef.current?.getBoundingClientRect();
    let settleTimer: number | undefined;
    let finishTimer: number | undefined;
    if (!reduceMotion && transition && destination) {
      setCoachTransition(transition);
      setCoachTransitionOffset({
        x: transition.startX - (destination.left + destination.width / 2),
        y: transition.startY - (destination.top + destination.height / 2),
      });
      setCoachTransitionSettled(false);
      settleTimer = window.setTimeout(() => setCoachTransitionSettled(true), 700);
      finishTimer = window.setTimeout(() => {
        setCoachTransition(null);
        setCoachTransitionSettled(false);
      }, 980);
    } else {
      setCoachTransition(null);
      setCoachTransitionSettled(false);
    }
    setCoachTransitionReady(true);
    return () => {
      if (settleTimer !== undefined) window.clearTimeout(settleTimer);
      if (finishTimer !== undefined) window.clearTimeout(finishTimer);
    };
  }, [reduceMotion]);

  const loadContext = useCallback(async () => {
    if (authStatus !== "authenticated") return;
    if (!user?.id) return;
    const requestId = contextRequestRef.current + 1;
    contextRequestRef.current = requestId;
    setLoading(true);
    setError("");
    try {
      const scope = goalId || null;
      const [nextContext, nextProposals] = await Promise.all([
        learnerApi.getDecisionContext(scope),
        learnerApi.listProposals(scope),
      ]);
      if (requestId !== contextRequestRef.current) return;
      setContext(nextContext);
      setProposals(nextProposals);
    } catch (reason) {
      if (requestId === contextRequestRef.current) setError(reason instanceof Error ? reason.message : "工作上下文加载失败");
    } finally {
      if (requestId === contextRequestRef.current) setLoading(false);
    }
  }, [authStatus, goalId, user?.id]);

  useEffect(() => {
    if (authStatus === "loading") return;
    setContext(null);
    setProposals([]);
    setGoals([]);
    setGoalId("");
    setResources([]);
    setMessages([]);
    if (authStatus === "unauthenticated") {
      ensureGuestDatasetSeeded();
      setGoals(DEMO_GOALS);
      setGoalId((current) => current && DEMO_GOALS.some((goal) => goal.id === current) ? current : "");
      setMessages(DEMO_MESSAGES);
      setResources(DEMO_RESOURCES);
      return;
    }
    let cancelled = false;
    setMessages([]);
    setLoading(true);
    void Promise.all([productApi.listGoals(), productApi.listKnowledgeFiles()])
      .then(([nextGoals, nextResources]) => {
        if (cancelled) return;
        const activeGoals = nextGoals.filter((goal) => goal.status === "active");
        setGoals(activeGoals);
        setGoalId((current) => current && activeGoals.some((goal) => goal.id === current) ? current : "");
        setResources(nextResources.map((item) => item.name).slice(0, 6));
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "AI 助手连接失败");
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [authStatus, user?.id]);

  useEffect(() => {
    if (authStatus === "loading") return;
    coachArchiveReadyRef.current = false;
    const initialRevision = ++preferenceRevision.current;
    setSyncState(authStatus === "authenticated" ? "loading" : "local");
    setTurnChoice({});
    setPiloPreferences(DEFAULT_PILO_PREFERENCES);
    try {
      const savedConversations = window.localStorage.getItem(conversationStorageKey);
      const parsedConversations = savedConversations ? JSON.parse(savedConversations) as PiloConversation[] : null;
      let nextConversations = Array.isArray(parsedConversations) && parsedConversations.length
        ? parsedConversations.map((conversation) => ({ ...conversation, isFavorite: Boolean(conversation.isFavorite) }))
        : authStatus === "unauthenticated" ? DEMO_CONVERSATIONS : [];
      if (authStatus === "unauthenticated") {
        const currentDemoConversations = new Map(DEMO_CONVERSATIONS.map((conversation) => [conversation.id, conversation]));
        nextConversations = nextConversations.map((conversation) => {
          const currentDemo = currentDemoConversations.get(conversation.id);
          return currentDemo ? { ...currentDemo, isFavorite: conversation.isFavorite } : conversation;
        });
      }
      if (authStatus === "unauthenticated" && Number(window.localStorage.getItem(DEMO_ARCHIVE_VERSION_KEY) ?? 0) < DEMO_ARCHIVE_VERSION) {
        const merged = new Map(DEMO_CONVERSATIONS.map((conversation) => [conversation.id, conversation]));
        nextConversations.forEach((conversation) => merged.set(conversation.id, conversation));
        nextConversations = Array.from(merged.values()).sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
        window.localStorage.setItem(DEMO_ARCHIVE_VERSION_KEY, String(DEMO_ARCHIVE_VERSION));
      }
      setConversations(nextConversations);

      const savedPreferences = window.localStorage.getItem(preferencesStorageKey);
      if (savedPreferences) {
        setPiloPreferences({ ...DEFAULT_PILO_PREFERENCES, ...JSON.parse(savedPreferences) as Partial<PiloPreferences> });
      }
    } catch {
      setConversations(authStatus === "unauthenticated" ? DEMO_CONVERSATIONS : []);
      setTurnChoice({});
      setPiloPreferences(DEFAULT_PILO_PREFERENCES);
    }
    if (authStatus !== "authenticated") {
      coachArchiveReadyRef.current = true;
      return;
    }
    let cancelled = false;
    void productApi.getCoachArchive()
      .then(async (archive) => {
        if (cancelled) return;
        const localRaw = window.localStorage.getItem(conversationStorageKey);
        const localItems = localRaw ? JSON.parse(localRaw) as PiloConversation[] : [];
        const remoteItems = archive.conversations.map(conversationFromArchive);
        const merged = new Map<string, PiloConversation>();
        [...remoteItems, ...(Array.isArray(localItems) ? localItems : [])]
          .sort((left, right) => new Date(left.updatedAt).getTime() - new Date(right.updatedAt).getTime())
          .forEach((conversation) => merged.set(conversation.id, conversation));
        const nextConversations = Array.from(merged.values()).sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
        setConversations(nextConversations);
        if (initialRevision === preferenceRevision.current) {
          if (window.localStorage.getItem(preferencesStorageKey + ":pending")) {
            setSyncState("failed");
          } else if (archive.preferences) {
            const loaded = { ...DEFAULT_PILO_PREFERENCES, ...archive.preferences };
            setPiloPreferences(loaded);
            window.localStorage.setItem(preferencesStorageKey, JSON.stringify(loaded));
            setSyncState("saved");
          } else setSyncState("local");
        }
        const missingRemoteIds = new Set(archive.conversations.map((item) => item.id));
        await Promise.all(nextConversations.filter((item) => !missingRemoteIds.has(item.id)).map((item) => productApi.saveCoachConversation(conversationToArchive(item))));
      })
      .catch(() => { if (!cancelled && initialRevision === preferenceRevision.current) setSyncState("unavailable"); })
      .finally(() => { coachArchiveReadyRef.current = true; });
    return () => { cancelled = true; };
  }, [authStatus, conversationStorageKey, preferencesStorageKey, archiveRetry]);

  useEffect(() => {
    if (authStatus === "loading") return;
    window.localStorage.setItem(conversationStorageKey, JSON.stringify(conversations));
    if (authStatus !== "authenticated" || !coachArchiveReadyRef.current) return;
    const timer = window.setTimeout(() => {
      void Promise.all(conversations.map((conversation) => productApi.saveCoachConversation(conversationToArchive(conversation))))
        .catch(() => setNotice("会话已保存在本机缓存，账户同步将在连接恢复后重试"));
    }, 320);
    return () => window.clearTimeout(timer);
  }, [authStatus, conversationStorageKey, conversations]);

  function updatePreferences(patch: Partial<PiloPreferences>) {
    const next = { ...piloPreferences, ...patch };
    const revision = ++preferenceRevision.current;
    setPiloPreferences(next);
    if (patch.motion || patch.initiative) {
      window.dispatchEvent(new CustomEvent("planpilot:coach-behavior", {
        detail: { userId: user?.id, motion: patch.motion, initiative: patch.initiative },
      }));
    }
    try {
      window.localStorage.setItem(preferencesStorageKey, JSON.stringify(next));
      if (authStatus === "authenticated") window.localStorage.setItem(preferencesStorageKey + ":pending", "1");
    } catch { setSyncState("failed"); }
    if (authStatus !== "authenticated") return;
    setSyncState("saving");
    syncQueue.current = syncQueue.current.then(async () => {
      if (revision !== preferenceRevision.current) return;
      await productApi.saveCoachPreferences(next);
      if (revision !== preferenceRevision.current) return;
      window.localStorage.removeItem(preferencesStorageKey + ":pending");
      setSyncState("saved");
    }).catch(() => { if (revision === preferenceRevision.current) setSyncState("failed"); });
  }

  useEffect(() => {
    if (!orderedMessages.length || authStatus === "loading") return;
    if (restoringConversationRef.current) {
      restoringConversationRef.current = false;
      return;
    }
    const sessionId = sessionIdRef.current;
    const save = () => {
      pendingSave.current = null;
      const conversationId = activeConversationId || sessionId;
      const firstUserMessage = orderedMessages.find((message) => message.role === "user" && message.content.trim());
      if (!firstUserMessage) return;
      const latestUserMessage = [...orderedMessages].reverse().find((message) => message.role === "user" && message.content.trim());
      const latestPiloMessage = [...orderedMessages].reverse().find((message) => message.role === "assistant" && message.content.trim());
      const timestamp = new Date().toISOString();
      setConversations((current) => {
        const existing = current.find((conversation) => conversation.id === conversationId);
        const goalTitle = activeGoal?.title ?? "跨目标对话";
        const nextConversation: PiloConversation = {
          id: conversationId,
          sessionId,
          goalId: goalId || null,
          goalTitle,
          title: existing?.title ?? compactConversationText(firstUserMessage.content, 22),
          summary: compactConversationText(latestUserMessage?.content ?? firstUserMessage.content, 58),
          piloFeedback: compactConversationText(latestPiloMessage?.content ?? "Pilo 正在整理回应", 68),
          messages: orderedMessages,
          createdAt: existing?.createdAt ?? timestamp,
          updatedAt: timestamp,
          association: `${goalId ? "关联当前目标" : "跨目标"} · ${orderedMessages.length} 条消息`,
          isFavorite: existing?.isFavorite ?? false,
        };
        return [nextConversation, ...current.filter((conversation) => conversation.id !== conversationId)];
      });
      setActiveConversationId(conversationId);
    };
    pendingSave.current = save;
    const timer = window.setTimeout(save, streaming ? 420 : 120);
    return () => {
      window.clearTimeout(timer);
      pendingSave.current = null;
    };
  }, [activeConversationId, activeGoal?.title, authStatus, goalId, orderedMessages, streaming]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  useEffect(() => {
    if (authStatus !== "authenticated") return;
    let disposed = false;
    void productApi.listActionRuns(20).then(async (runs) => {
      const recoverable = runs.filter((run) => [
        "queued",
        "executing",
        "waiting_approval",
        "waiting_input",
        "retrying",
        "replanning",
        "paused",
        "failed",
      ].includes(run.status));
      const details = await Promise.allSettled(recoverable.map((run) => productApi.getActionRun(run.id)));
      if (disposed) return;
      setActionRuns((current) => {
        const next = { ...current };
        details.forEach((result) => {
          if (result.status === "fulfilled") next[result.value.id] = result.value;
        });
        return next;
      });
    }).catch(() => {
      // Conversation remains available even if durable run recovery is temporarily offline.
    });
    return () => {
      disposed = true;
    };
  }, [authStatus]);

  const activeActionRunSignature = Object.values(actionRuns)
    .filter((run) => ACTIVE_ACTION_STATUSES.has(run.status))
    .map((run) => `${run.id}:${run.status}`)
    .sort()
    .join("|");
  const linkedActionRunIds = new Set(messages.flatMap((message) => message.actionRunId ? [message.actionRunId] : []));
  const recoveredActionRuns = Object.values(actionRuns)
    .filter((run) => !linkedActionRunIds.has(run.id) && (!run.trace?.session_id || run.trace.session_id === sessionIdRef.current))
    .sort((left, right) => String(right.updated_at ?? right.created_at ?? "").localeCompare(String(left.updated_at ?? left.created_at ?? "")));

  useEffect(() => {
    const runIds = activeActionRunSignature.split("|").filter(Boolean).map((item) => item.split(":", 1)[0]);
    if (!runIds.length) return;
    const controllers = runIds.map(() => new AbortController());
    const refreshRun = async (runId: string) => {
      const run = await productApi.getActionRun(runId);
      setActionRuns((current) => ({ ...current, [run.id]: run }));
    };
    runIds.forEach((runId, index) => {
      const controller = controllers[index];
      void refreshRun(runId).catch(() => undefined);
      void (async () => {
        let retryDelay = 500;
        while (!controller.signal.aborted) {
          try {
            await streamServerEvents(
              `/api/v2/agent/runs/${encodeURIComponent(runId)}/events/stream`,
              {
                signal: controller.signal,
                lastEventId: actionEventCursorsRef.current[runId],
                onEvent: (event) => {
                  const cursor = Number(event.id);
                  if (Number.isSafeInteger(cursor) && cursor >= 0) {
                    actionEventCursorsRef.current[runId] = cursor;
                  }
                  void refreshRun(runId).catch(() => undefined);
                },
              },
            );
            retryDelay = 500;
          } catch (reason) {
            if (controller.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
            if (retryDelay >= 2_000) setNotice("行动状态连接正在恢复，进度不会丢失");
          }
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, retryDelay);
            controller.signal.addEventListener("abort", () => {
              window.clearTimeout(timer);
              resolve();
            }, { once: true });
          });
          retryDelay = Math.min(retryDelay * 2, 5_000);
        }
      })();
    });
    return () => {
      controllers.forEach((controller) => controller.abort());
    };
  }, [activeActionRunSignature]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const entry = parsePiloCoachEntry(params);
    setCoachEntry(entry);
    if (entry?.prompt) setDraft(entry.prompt);
    if (entry?.goalId) setGoalId(entry.goalId);
    else if (entry?.goalIds?.length === 1) setGoalId(entry.goalIds[0]);
    else if (entry?.surface) setGoalId("");
    if (params.get("pattern")) setContextOpen(true);
    if (window.location.hash === "#proposal") {
      scrollFeedElementIntoView("companion-proposals", reduceMotion ? "auto" : "smooth");
    }
  }, [reduceMotion, scrollFeedElementIntoView]);

  useEffect(() => {
    const routedGoalId = coachEntry?.goalId ?? (coachEntry?.goalIds?.length === 1 ? coachEntry.goalIds[0] : undefined);
    if (!routedGoalId || !goals.some((goal) => goal.id === routedGoalId)) return;
    setGoalId(routedGoalId);
  }, [coachEntry?.goalId, coachEntry?.goalIds, goals]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      shouldFollowConversationRef.current = true;
      scrollConversation("start");
    });
    return () => window.cancelAnimationFrame(frame);
  }, [authStatus, scrollConversation]);

  useEffect(() => {
    if (!messages.length) return;
    if (!shouldFollowConversationRef.current && !restoringConversationRef.current) return;
    scrollConversation("end", streaming || reduceMotion ? "auto" : "smooth");
  }, [messages, reduceMotion, scrollConversation, streaming]);

  useEffect(() => {
    if (previousMessageCountRef.current === 0 && messages.length > 0) {
      setOpeningObservationExpanded(false);
    }
    previousMessageCountRef.current = messages.length;
  }, [messages.length]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!historyOpen && !contextOpen && !settingsOpen) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => {
      document.querySelector<HTMLElement>(".companion-sidepanel > header button")?.focus();
    }, reduceMotion ? 0 : 180);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHistoryOpen(false);
      setContextOpen(false);
      setSettingsOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", closeOnEscape);
      window.requestAnimationFrame(() => trigger?.focus());
    };
  }, [contextOpen, historyOpen, reduceMotion, settingsOpen]);

  useEffect(() => {
    if (!abilitiesOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAbilitiesOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [abilitiesOpen]);

  useEffect(() => {
    if (!goalMenuOpen) return;
    const focusTimer = window.setTimeout(() => {
      goalPickerRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus();
    }, reduceMotion ? 0 : 120);
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!goalPickerRef.current?.contains(event.target as Node)) setGoalMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setGoalMenuOpen(false);
      goalPickerButtonRef.current?.focus();
    };
    window.addEventListener("pointerdown", closeOnPointerDown);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("pointerdown", closeOnPointerDown);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [goalMenuOpen, reduceMotion]);

  useEffect(() => {
    setFocus(null);
    setFocusOpen(false);
  }, [goalId, piloPreferences.followContext, piloPreferences.memory, user?.id]);

  function startNewConversation() {
    setGoalId("");
    setFocusOpen(false);
    setFocus(null);
    pendingSave.current?.();
    abortRef.current?.abort();
    sessionIdRef.current = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `session-${Date.now()}`;
    setMessages([]);
    setDraft(""); setTurnChoice({});
    setActiveConversationId("");
    setHistoryOpen(false);
    setContextOpen(false);
    setSettingsOpen(false);
    setOpeningObservationExpanded(true);
    shouldFollowConversationRef.current = true;
    scrollConversation("start", reduceMotion ? "auto" : "smooth");
  }

  function openConversation(conversation: PiloConversation) {
    if (conversation.id === activeConversationId) {
      setHistoryOpen(false);
      return;
    }
    pendingSave.current?.();
    restoringConversationRef.current = true;
    abortRef.current?.abort();
    setFocus(null);
    sessionIdRef.current = conversation.sessionId;
    setActiveConversationId(conversation.id);
    setMessages(restoreMessageTimes(conversation));
    setGoalId(conversation.goalId && goals.some((goal) => goal.id === conversation.goalId) ? conversation.goalId : "");
    setHistoryOpen(false);
    setDraft(""); setTurnChoice({});
    setOpeningObservationExpanded(false);
    shouldFollowConversationRef.current = true;
    scrollConversation("end", reduceMotion ? "auto" : "smooth");
  }

  function toggleConversationFavorite(conversationId: string) {
    setConversations((current) => current.map((conversation) => conversation.id === conversationId
      ? { ...conversation, isFavorite: !conversation.isFavorite }
      : conversation));
  }

  async function deleteArchivedConversation(conversationId: string) {
    const deleted = conversations.find((conversation) => conversation.id === conversationId);
    if (!deleted) return;
    setPendingDeleteConversationId("");
    setConversations((current) => current.filter((conversation) => conversation.id !== conversationId));
    if (activeConversationId === conversationId) {
      abortRef.current?.abort();
      sessionIdRef.current = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `session-${Date.now()}`;
      setActiveConversationId("");
      setMessages([]);
      setFocus(null);
      setDraft(""); setTurnChoice({});
    }
    try {
      if (authStatus === "authenticated") await productApi.deleteCoachConversation(conversationId);
      setNotice("会话已删除");
    } catch {
      setConversations((current) => [...current, deleted].sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()));
      setNotice("删除失败，会话已恢复");
    }
  }

  function exportCoachArchive() {
    const archive = {
      version: 2,
      exportedAt: new Date().toISOString(),
      conversations: conversations.map(conversationToArchive),
      preferences: piloPreferences,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(archive, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `PlanPilot-Pilo-会话存档-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setNotice(`已导出 ${conversations.length} 次会话，可保存到你选择的文件夹`);
  }

  async function importCoachArchive(file: File) {
    try {
      const raw = JSON.parse(await file.text()) as { conversations?: CoachArchiveConversation[]; preferences?: Partial<PiloPreferences> };
      if (!Array.isArray(raw.conversations)) throw new Error("存档中没有有效会话");
      const imported = raw.conversations.map(conversationFromArchive);
      const merged = new Map(conversations.map((conversation) => [conversation.id, conversation]));
      imported.forEach((conversation) => {
        const existing = merged.get(conversation.id);
        if (!existing || new Date(conversation.updatedAt) > new Date(existing.updatedAt)) merged.set(conversation.id, conversation);
      });
      const next = Array.from(merged.values()).sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
      setConversations(next);
      if (raw.preferences) updatePreferences({ ...DEFAULT_PILO_PREFERENCES, ...raw.preferences, learning: piloPreferences.learning, hiddenPatterns: piloPreferences.hiddenPatterns, model: piloPreferences.model });
      if (authStatus === "authenticated") await productApi.importCoachArchive(raw.conversations);
      setNotice(`已导入 ${imported.length} 次会话${authStatus === "authenticated" ? "并同步到账户" : "；登录后可同步到账户"}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "会话存档导入失败");
    } finally {
      if (coachArchiveImportRef.current) coachArchiveImportRef.current.value = "";
    }
  }



  function toggleCoachTheme() {
    setLampPulling(true);
    setCoachTheme((current) => {
      const next = current === "light" ? "dark" : "light";
      window.localStorage.setItem(COACH_THEME_STORAGE_KEY, next);
      return next;
    });
    if (lampTimerRef.current !== undefined) window.clearTimeout(lampTimerRef.current);
    lampTimerRef.current = window.setTimeout(() => setLampPulling(false), reduceMotion ? 0 : 420);
  }

  async function sendMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = draft.trim();
    if (!value || streaming) return;
    const effective = { ...piloPreferences, ...turnChoice };
    const sentSession = sessionIdRef.current;
    setFocus(null);
    setFocusOpen(false);
    const isWeeklyWorkReport = value === WEEKLY_WORK_REPORT_PROMPT;
    const userId = `user-${Date.now()}`;
    const assistantId = `assistant-${Date.now()}`;
    const sentAt = new Date().toISOString();
    shouldFollowConversationRef.current = true;
    setMessages((current) => [...current, { id: userId, role: "user", content: value, createdAt: sentAt }]);
    setDraft(""); setTurnChoice({});

    if (authStatus !== "authenticated") {
      setMessages((current) => [...current, {
        id: assistantId,
        role: "assistant",
        content: "你还没有登录，请先[登录后继续](/login?next=%2Fstudio%2Fcoach)。登录后，Pilo 会结合你的事项和工作记录，给出更贴合你的建议。",
        createdAt: new Date().toISOString(),
      }]);
      return;
    }

    setStreaming(true);
    setError("");
    const loadingMessage = isWeeklyWorkReport ? "正在核对本周工作记录" : "正在读取本轮工作上下文";
    setStreamStatus(loadingMessage);
    const piloStreamSource = "agent:coach-stream";
    signalPiloAgentPhase("thinking", { source: piloStreamSource, reason: loadingMessage });
    setMessages((current) => [...current, { id: assistantId, role: "assistant", content: "", compact: effective.detail === "brief", expandSteps: effective.expandSteps, createdAt: new Date().toISOString() }]);
    abortRef.current = new AbortController();
    let generating = false;
    let finished = false;
    try {
      const previousId = messages.at(-1)?.actionRunId;
      const previous = previousId ? actionRuns[previousId] : undefined;
      const pending = previous?.status === "waiting_approval" && effective.followContext
        ? previous.approvals.find(item => item.status === "pending") : undefined;
      await streamAgentMessage({
        preview_run_id: pending ? previousId : undefined,
        preview_hash: pending?.change_hash,
        message: value,
        goal_id: goalId || undefined,
        session_id: sessionIdRef.current,
        report_kind: isWeeklyWorkReport ? "weekly_work" : undefined,
        review_turn: focus?.turn ?? "",
        pilo_preferences: effective,
      }, ({ event: streamEvent, data }) => {
        if (sentSession !== sessionIdRef.current) return;
        memoryNotices.receive(assistantId, streamEvent, data);
        if (streamEvent === "review_focus" && typeof data.title === "string" && typeof data.turn === "string" && Array.isArray(data.rows)) {
          setFocus({title:data.title, turn:data.turn, rows:data.rows.filter((s): s is string => typeof s === "string"),
            selected:typeof data.selected === "number" ? data.selected : null, notes:Number(data.notes) || 0,
            task:typeof data.task === "string" ? data.task : undefined});
        }
        if (streamEvent === "review_replaced" && typeof data.id === "string") {
          const id = data.id;
          setActionRuns(current => current[id] ? { ...current, [id]: { ...current[id], status:"rejected", approvals:[] } } : current);
        }
        if (streamEvent === "turn_options") {
          setMessages(current => current.map(item => item.id === assistantId
            ? { ...item, compact: data.detail === "brief", expandSteps: data.expandSteps === true } : item));
        }
        if (streamEvent === "answer_review" && Array.isArray(data.checks) && Array.isArray(data.issues)) {
          const quality = {checks:data.checks.map(String), issues:data.issues.map(String)};
          setMessages(current => current.map(item => item.id === assistantId ? {...item, quality} : item));
        }
        if (streamEvent === "sources" && Array.isArray(data.sources)) {
          const passages = data.sources.filter((s): s is Passage => !!s && typeof s.snippet === "string" && typeof s.title === "string" && typeof s.id === "string");
          setMessages(current => current.map(item => item.id === assistantId ? {...item, passages} : item));
        }
        if (streamEvent === "work_review" && Array.isArray(data.steps)) {
          const reviewSteps = data.steps.filter((step): step is string => typeof step === "string");
          setMessages(current => current.map(item => item.id === assistantId ? { ...item, reviewSteps } : item));
        }
        if (streamEvent === "complex_plan" && Array.isArray(data.steps)) {
          const labels = data.steps
            .map((step: { objective?: unknown; read_only?: unknown }, index: number) => {
              const objective = typeof step.objective === "string" ? step.objective : `子任务 ${index + 1}`;
              return `${index + 1}. ${objective}${step.read_only === false ? " · 需确认" : ""}`;
            })
            .join("\n");
          setStreamStatus(data.requires_confirmation === true ? "已拆解复合请求，正在生成确认方案" : "已拆解复合请求，正在执行分析");
          setMessages(current => current.map(item => item.id === assistantId
            ? { ...item, content: item.content || `我把这次请求拆成了：\n${labels}` }
            : item));
        }
        if (streamEvent === "action_start") {
          setStreamStatus("正在建立可跟踪的行动任务");
          signalPiloAgentPhase("tool", { source: piloStreamSource, tool: "action-agent" });
        }
        if (streamEvent === "action_run" && typeof data.id === "string") {
          const run = data as unknown as AgentActionRun;
          setActionRuns((current) => ({ ...current, [run.id]: run }));
          setMessages((current) => current.map((message) => message.id === assistantId
            ? {
                ...message,
                content: message.content || (run.investigation ? "我会先核对相关记录，整理调查依据。" : "我会先生成变更预览，确认前不会修改工作数据。"),
                actionRunId: run.id,
              }
            : message.actionRunId === run.id ? { ...message, actionRunId: undefined } : message));
          signalPiloAgentPhase("waiting", { source: piloStreamSource });
        }
        if (streamEvent === "context_start") {
          setStreamStatus(isWeeklyWorkReport ? loadingMessage : "正在读取你的事项与工作记录");
        }
        if (streamEvent === "context_ready") {
          setStreamStatus("已经理解本轮上下文，正在组织回答");
        }
        if (streamEvent === "token" && typeof data.text === "string") {
          setStreamStatus("正在组织回答");
          if (!generating) {
            generating = true;
            signalPiloAgentPhase("generating", { source: piloStreamSource });
          }
          setMessages((current) => current.map((message) => message.id === assistantId
            ? { ...message, content: message.content + data.text }
            : message));
        }
        if (streamEvent === "tool_start") {
          const tool = typeof data.tool === "string" ? data.tool : "相关信息";
          setStreamStatus("正在检索相关信息");
          signalPiloAgentPhase(tool.includes("search") ? "retrieving" : "tool", { source: piloStreamSource, tool });
        }
        if (streamEvent === "tool_end" || streamEvent === "verification_start" || streamEvent === "structured") {
          signalPiloAgentPhase("verifying", { source: piloStreamSource });
        }
        if (streamEvent === "confirmation_required") signalPiloAgentPhase("waiting", { source: piloStreamSource });
        if (streamEvent === "recovery" || streamEvent === "retry") signalPiloAgentPhase("recovering", { source: piloStreamSource });
        if (streamEvent === "done") {
          signalPiloAgentPhase("done", { source: piloStreamSource });
          finished = true;
        }
        if (streamEvent === "error") {
          const message = typeof data.message === "string" ? data.message : "AI 助手响应失败";
          signalPiloAgentPhase("failed", { source: piloStreamSource, reason: message });
          finished = true;
          throw new Error(message);
        }
      }, abortRef.current.signal);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "AI 助手响应失败";
      if (!/aborted/i.test(message)) {
        if (!finished) signalPiloAgentPhase("failed", { source: piloStreamSource, reason: message });
        finished = true;
        setError(message);
        setMessages((current) => current.map((item) => item.id === assistantId && !item.content
          ? { ...item, content: "暂时无法完成这次回答。你可以稍后重试，已有对话不会丢失。" }
          : item));
      }
    } finally {
      if (!finished) clearPiloState(piloStreamSource, "agent");
      setStreaming(false);
      setStreamStatus("");
    }
  }

  async function updateActionRun(
    runId: string,
    action: () => Promise<AgentActionRun>,
    failureMessage: string,
  ) {
    setBusyId(`action:${runId}`);
    setError("");
    try {
      const next = await action();
      setActionRuns((current) => ({ ...current, [next.id]: next }));
      if (next.status === "completed" || next.status === "rolled_back") await loadContext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : failureMessage);
    } finally {
      setBusyId("");
    }
  }

  function approveActionRun(run: AgentActionRun, approval: AgentActionApproval, highRiskConfirmed: boolean) {
    void updateActionRun(
      run.id,
      () => productApi.approveActionRun(run.id, approval, highRiskConfirmed),
      "行动方案执行失败",
    );
  }

  function rejectActionRun(run: AgentActionRun, approval: AgentActionApproval) {
    void updateActionRun(run.id, () => productApi.rejectActionRun(run.id, approval.id), "无法保留原计划");
  }

  async function generateProposal() {
    if (authStatus !== "authenticated") {
      scrollFeedElementIntoView("demo-proposal", reduceMotion ? "auto" : "smooth");
      return;
    }
    setBusyId("generate");
    setError("");
    try {
      await learnerApi.generateProposal(goalId || null);
      await loadContext();
      setNotice("已生成一条可审阅建议");
      scrollFeedElementIntoView("companion-proposals", reduceMotion ? "auto" : "smooth");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "建议生成失败");
    } finally {
      setBusyId("");
    }
  }

  function scrollToCurrentProposal() {
    const proposalId = authStatus === "authenticated" ? "companion-proposals" : "demo-proposal";
    scrollFeedElementIntoView(proposalId, reduceMotion ? "auto" : "smooth");
  }

  function revealCurrentProposal() {
    if (authStatus !== "authenticated") {
      setDemoProposalVisible(true);
      window.setTimeout(scrollToCurrentProposal, reduceMotion ? 0 : 180);
      return;
    }
    scrollToCurrentProposal();
  }

  async function confirmProposal(proposal: DecisionProposal) {
    setBusyId(proposal.id);
    setError("");
    try {
      if (proposal.proposal_type === "learning_nudge") {
        await learnerApi.acceptProposal(proposal.id);
        await loadContext();
        setNotice("已记录这条提醒，你可以继续使用当前计划");
        return;
      }
      const run = await learnerApi.createProposalActionRun(proposal.id);
      setActionRuns((current) => ({ ...current, [run.id]: run }));
      setMessages((current) => [...current, {
        id: `insight-action-${run.id}`,
        role: "assistant",
        content: `我已把“${proposal.title}”转换成可跟踪的行动方案。接下来会先展示具体变更，确认前不会修改数据。`,
        actionRunId: run.id,
        createdAt: new Date().toISOString(),
      }]);
      await loadContext();
      setNotice("已生成行动方案，完成风险审查后会请你确认");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "行动方案生成失败");
    } finally {
      setBusyId("");
    }
  }

  async function rejectProposal(proposal: DecisionProposal) {
    setBusyId(proposal.id);
    try {
      await learnerApi.rejectProposal(proposal.id, "当前阶段不适合这项调整");
      await loadContext();
      setNotice("已保留原计划，这次选择会成为后续判断依据");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "建议状态更新失败");
    } finally {
      setBusyId("");
    }
  }

  async function feedbackProposal(proposal: DecisionProposal, outcome: "helpful" | "unhelpful") {
    setBusyId(proposal.id);
    try {
      await learnerApi.recordFeedback(proposal.id, outcome);
      await loadContext();
      setNotice("反馈已记录，AI 助手会据此修正判断");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "反馈提交失败");
    } finally {
      setBusyId("");
    }
  }

  const renderHistoryRows = (items: PiloConversation[]) => (
    <div className="companion-thread-list">
      {items.map((conversation, index) => (
        <motion.article
          className={`companion-thread-item ${conversation.id === activeConversationId ? "is-active" : ""} ${pendingDeleteConversationId === conversation.id ? "is-confirming-delete" : ""}`}
          key={conversation.id}
          initial={{ opacity: 0, x: reduceMotion ? 0 : 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: reduceMotion ? 0 : Math.min(index * 0.04, 0.16), duration: reduceMotion ? 0 : 0.2 }}
        >
          <button type="button" className="companion-thread-open" onClick={() => openConversation(conversation)}>
            <span className="companion-thread-goal"><em><Target size={11} /> {conversation.goalTitle}</em><time><Clock3 size={11} /> {conversationTimeLabel(conversation.updatedAt)}</time></span>
            <span className="companion-thread-heading"><strong>{conversation.title}</strong><span><MessagesSquare size={11} /> {conversation.messages.length} 条消息</span></span>
            <p>{compactConversationText(conversation.summary, 46)}</p>
            <span className="companion-thread-feedback"><span className="companion-thread-pilo-face"><PiloAvatar mood="listening" size={64} instant /></span><span><small>Pilo 最近回应</small><b>{compactConversationText(conversation.piloFeedback, 44)}</b></span></span>
            <span className="companion-thread-association"><span>{conversation.association.split(" · ").map((item, itemIndex) => <i className={item.includes("待确认") ? "is-pending" : ""} key={item}>{itemIndex > 0 && <b>·</b>}{item}</i>)}</span></span>
          </button>
          <span className="companion-thread-row-actions">
            <button type="button" className={conversation.isFavorite ? "is-favorite" : ""} aria-pressed={conversation.isFavorite} aria-label={`${conversation.isFavorite ? "取消收藏" : "收藏"}会话：${conversation.title}`} onClick={() => toggleConversationFavorite(conversation.id)}><Star size={13} /></button>
            {pendingDeleteConversationId === conversation.id
              ? <><button type="button" className="is-confirm-delete" onClick={() => void deleteArchivedConversation(conversation.id)}>确认删除</button><button type="button" aria-label={`取消删除会话：${conversation.title}`} onClick={() => setPendingDeleteConversationId("")}><X size={13} /></button></>
              : <button type="button" className="is-delete" aria-label={`删除会话：${conversation.title}`} onClick={() => setPendingDeleteConversationId(conversation.id)}><Trash2 size={13} /></button>}
          </span>
        </motion.article>
      ))}
    </div>
  );

  const railFilter = railQuery.trim().toLocaleLowerCase("zh-CN");
  const recentSessions = useMemo(() => conversations.filter(item => matchesConversation(item, railFilter)).sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  ), [conversations, railFilter]);
  const inputNote = (
    <CapabilityHint actions={[...quickPrompts, ...guidance.coach.more]} busy={streaming} onPick={prompt => {
      setDraft(text => text.trim() ? text + "\n" + prompt : prompt);
      document.getElementById("companion-composer")?.focus();
    }} />
  );
  const welcoming = !messages.length && !proposals.length && !demoProposalVisible && !streaming && !coachEntry?.surface;
  const railCollapsed = railPreference ?? !conversations.length;
  const currentTitle = conversations.find((item) => item.id === activeConversationId)?.title;
  const renderSessions = (items: PiloConversation[], manage = false) => (
    <div className="coach-sessions">
      {[true, false].map((favorite) => {
        const group = items.filter((item) => Boolean(item.isFavorite) === favorite);
        const renderRow = (item: PiloConversation) => (
          <div className="coach-session" key={item.id}>
            <button type="button" className="coach-session-open" title={item.title}
              aria-current={item.id === activeConversationId ? "true" : undefined}
              onClick={() => openConversation(item)}>
              {!manage && <MessageCircle size={15} aria-hidden="true" />}
              <span>{item.title}</span>
              {manage && <small>{item.goalTitle || "不限目标"} · {conversationTimeLabel(item.updatedAt)}</small>}
            </button>
            <button type="button" className="coach-session-star" aria-pressed={item.isFavorite}
              aria-label={`${favorite ? "取消收藏" : "收藏"}会话：${item.title}`} onClick={() => toggleConversationFavorite(item.id)}>
              <Star size={14} fill={favorite ? "currentColor" : "none"} />
            </button>
            {manage && (pendingDeleteConversationId === item.id ? <>
              <button type="button" className="coach-confirm" onClick={() => void deleteArchivedConversation(item.id)}>确认删除</button>
              <button type="button" aria-label="取消删除" onClick={() => setPendingDeleteConversationId("")}><X size={15} /></button>
            </> : <button type="button" aria-label={`删除会话：${item.title}`} onClick={() => setPendingDeleteConversationId(item.id)}><Trash2 size={14} /></button>)}
          </div>
        );
        if (!manage) return (
          <SessionGroup key={String(favorite) + railFilter} favorite={favorite} items={group}
            searching={Boolean(railFilter)} renderRow={renderRow} />
        );
        if (!group.length) return null;
        return (
          <section key={String(favorite)}>
            <h3>{favorite ? <Star size={15} /> : <History size={15} />}{favorite ? "收藏" : "最近会话"}<small aria-hidden="true">{group.length}</small></h3>
            {group.map(renderRow)}
          </section>
        );
      })}
    </div>
  );

  const pageTransition = { duration: reduceMotion ? 0 : .18, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <motion.div
      className={`partner-workspace companion-workspace is-${coachTheme}`}
      initial={false}
      animate={{ opacity: 1 }}
    >
      <header className="companion-commandbar">
        <div className="companion-brand">
          <span
            ref={headerPiloRef}
            className={`companion-brand-avatar-shell is-destination ${coachTransition ? "is-transition-active" : ""} ${coachTransitionSettled ? "is-settling" : ""}`}
            aria-label={coachTransition ? "Pilo 正在进入AI 助手页面" : "Pilo 在AI 助手页陪伴"}
          >
            {coachTransitionReady && (
              <span
                className="companion-brand-avatar-motion"
                style={coachTransition ? {
                  "--pilo-arrival-x": `${coachTransitionOffset.x}px`,
                  "--pilo-arrival-y": `${coachTransitionOffset.y}px`,
                } as React.CSSProperties : undefined}
              >
                <PiloAvatar
                  mood={coachTransition
                    ? (coachTransitionOffset.x > 0 ? "walking-left" : "walking-right")
                    : streaming ? "working" : "listening"}
                  size={52}
                  priority
                  illuminated={coachTransitionSettled}
                />
              </span>
            )}
          </span>
          <div className="companion-brand-copy">
            <strong><span className="companion-brand-title-desktop">Pilo · AI 助手</span><span className="companion-brand-title-mobile">Pilo</span></strong>
            {streaming && <p role="status">正在回复…</p>}
          </div>
          <button
            type="button"
            className={`companion-lamp-pull companion-command-tooltip is-${coachTheme} ${lampPulling ? "is-pulling" : ""}`}
            aria-label={coachTheme === "light" ? "拉灯切换到深色模式" : "拉灯切换到明亮模式"}
            aria-pressed={coachTheme === "dark"}
            data-tooltip={coachTheme === "light" ? "切换夜间陪伴模式" : "切换明亮陪伴模式"}
            title={coachTheme === "light" ? "拉一下，关灯" : "拉一下，开灯"}
            onClick={toggleCoachTheme}
          >
            <span className="companion-lamp-pull__shade"><Lightbulb size={18} /></span>
            <span className="companion-lamp-pull__cord" aria-hidden="true"><i /></span>
          </button>
        </div>
        <div className="companion-command-actions">
          <div className={`companion-goal-picker ${goalMenuOpen ? "is-open" : ""}`} ref={goalPickerRef}>
            <button
              type="button"
              className="companion-goal-trigger companion-toolbar-action"
              ref={goalPickerButtonRef}
              aria-label={`本轮聚焦：${selectedGoalLabel}。选择本轮对话优先关注的目标`}
              aria-haspopup="listbox"
              aria-expanded={goalMenuOpen}
              aria-controls="companion-goal-options"
              disabled={streaming}
              onClick={() => setGoalMenuOpen((current) => !current)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown") return;
                event.preventDefault();
                setGoalMenuOpen(true);
              }}
            >
              <span className="companion-goal-icon" aria-hidden="true">{goalId ? <FolderOpen size={18} strokeWidth={1.7} /> : <LayoutGrid size={17} strokeWidth={1.8} />}</span>
              <span className="companion-goal-copy">
                <small>本轮聚焦</small>
                <strong>{selectedGoalLabel}</strong>
              </span>
              <ChevronDown className="companion-goal-chevron" size={16} aria-hidden="true" />
            </button>
            <AnimatePresence>
              {goalMenuOpen && (
                <motion.div
                  id="companion-goal-options"
                  className="companion-goal-menu"
                  role="listbox"
                  aria-label="选择本轮聚焦目标"
                  initial={{ opacity: 0, y: reduceMotion ? 0 : -6, scale: reduceMotion ? 1 : .98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: reduceMotion ? 0 : -4, scale: reduceMotion ? 1 : .985 }}
                  transition={{ duration: reduceMotion ? 0 : .18, ease: [0.22, 1, 0.36, 1] }}
                  onKeyDown={(event) => {
                    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
                    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
                    const nextIndex = event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? options.length - 1
                        : event.key === "ArrowDown"
                          ? (currentIndex + 1 + options.length) % options.length
                          : (currentIndex - 1 + options.length) % options.length;
                    options[nextIndex]?.focus();
                  }}
                >
                  <span className="companion-goal-menu-label">选择本轮聚焦目标</span>
                  <button
                    type="button"
                    role="option"
                    aria-selected={!goalId}
                    className={!goalId ? "is-selected" : ""}
                    onClick={() => {
                      setGoalId("");
                      setGoalMenuOpen(false);
                      window.requestAnimationFrame(() => goalPickerButtonRef.current?.focus());
                    }}
                  >
                    <span className="companion-goal-option-mark" aria-hidden="true"><LayoutGrid size={16} strokeWidth={1.8} /></span>
                    <span><strong>不限目标</strong></span>
                    {!goalId && <Check size={15} aria-hidden="true" />}
                  </button>
                  {goals.map((goal) => {
                    const selected = goal.id === goalId;
                    return (
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={selected ? "is-selected" : ""}
                        key={goal.id}
                        onClick={() => {
                          setGoalId(goal.id);
                          setGoalMenuOpen(false);
                          window.requestAnimationFrame(() => goalPickerButtonRef.current?.focus());
                        }}
                      >
                        <span className="companion-goal-option-mark" aria-hidden="true">{selected ? <FolderOpen size={17} strokeWidth={1.7} /> : <Folder size={17} strokeWidth={1.7} />}</span>
                        <span><strong>{goal.title}</strong></span>
                        {selected && <Check size={15} aria-hidden="true" />}
                      </button>
                    );
                  })}
                  <p className="companion-goal-menu-note">仅影响本轮回答，不会修改偏好或计划。</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <button
            type="button"
            className="companion-settings-link companion-toolbar-action companion-command-tooltip"
            aria-label="打开 Pilo 设置"
            aria-expanded={settingsOpen}
            data-tooltip="设置 Pilo 的陪伴方式"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={19} />
            <span>Pilo 设置</span>
          </button>
          <button
            type="button"
            className="companion-icon-button companion-history-link companion-toolbar-action companion-command-tooltip"
            aria-label="查看历史会话"
            aria-expanded={historyOpen}
            data-tooltip="查看历史会话"
            onClick={() => setHistoryOpen(true)}
          >
            <History size={19} />
            <span>会话管理</span>
          </button>
        </div>
      </header>

      <main className={`companion-canvas${railCollapsed ? " rail-collapsed" : ""}`} style={{ "--rail-width": rail.width ? `${rail.width}px` : undefined } as React.CSSProperties}>
        <aside className="coach-rail" aria-label="会话列表">
          <div className="coach-rail-top">
            <div className="rail-search">
              <Search size={15} aria-hidden="true" />
              <input ref={railSearch} aria-label="搜索侧栏会话" placeholder="搜索会话" value={railQuery}
                onChange={event => setRailQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) setRailQuery("");
                }} />
              {railQuery && <button type="button" aria-label="清空侧栏搜索" onClick={() => {
                setRailQuery("");
                railSearch.current?.focus();
              }}><X size={13} /></button>}
            </div>
            <button type="button" className="coach-find" onClick={() => setHistoryOpen(true)} aria-label="搜索和管理会话">
              <Search size={16} /><span className="coach-find-mobile">{currentTitle || "全部会话"}</span>
            </button>
            <button type="button" className="coach-fold" aria-expanded={!railCollapsed}
              aria-label={railCollapsed ? "展开会话列表" : "收起会话列表"} title={railCollapsed ? "展开会话列表" : "收起会话列表"}
              onClick={() => setRailPreference(!railCollapsed)}>
              {railCollapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
            </button>
          </div>
          {renderSessions(recentSessions)}
          {!railCollapsed && rail.divider}
        </aside>
        <section className={`companion-chat-panel ${welcoming ? "is-welcome" : ""} ${messages.length === 0 && proposals.length === 0 && !demoProposalVisible && !streaming ? "is-opening-only" : "has-conversation"}`}>
          {welcoming && <WelcomeSky />}
          {welcoming && (
            <div className="coach-welcome">
              <div className="coach-welcome-art">
                <WelcomePilo listening={composerFocused && !!draft} lively={piloPreferences.motion === "lively"} />
                <Sparkles size={18} aria-hidden="true" /><Sparkles size={13} aria-hidden="true" />
              </div>
              <div className="coach-welcome-headline">
                <h1>今天，从哪里开始？</h1>
                {authStatus === "authenticated" && syncState === "saved" && piloPreferences.autonomy !== "answer" && piloPreferences.initiative === "proactive"
                  && piloPreferences.memory !== "session" && (piloPreferences.memory !== "project" || goalId) && (
                  <WorkReminder key={user?.id + ":" + goalId} goalId={goalId} onReview={(id, prompt) => {
                    setGoalId(id);
                    const suggestion = prompt || "请检查这个事项的交付风险，结合工作记录，安排一下明天的工作。";
                    setDraft(current => current.trim() ? current + "\n" + suggestion : suggestion);
                    document.getElementById("companion-composer")?.focus();
                  }} />
                )}
              </div>
            </div>
          )}
          <div className="companion-feed" aria-live="polite" ref={feedRef} onScroll={handleFeedScroll}>
            {!welcoming && <div className="companion-day-separator"><span>{currentTitle || "当前对话"}</span></div>}
            {(coachEntry?.surface || showOpeningObservation || demoProposalVisible) && <motion.article
              className="companion-intro-message is-chat-opening"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...pageTransition, delay: reduceMotion ? 0 : 0.08 }}
            >
              <div className="companion-intro-copy">
                {loading && <header><small>正在读取工作近况…</small></header>}
                {coachEntry?.surface && coachEntry.actionLabel && (
                  <section className="companion-entry-context" aria-label="这次对话的页面来源">
                    <div className="companion-entry-context__main">
                      <span className="companion-entry-context__source">
                        来自：{PILO_SURFACE_LABELS[coachEntry.surface]}
                      </span>
                      <strong>{coachEntry.objectTitle || coachEntry.actionLabel}</strong>
                      {coachEntry.objectTitle && <small>准备一起处理：{coachEntry.actionLabel}</small>}
                      {coachEntry.goalScope === "unlinked" && (
                        <small className="companion-entry-context__scope">未关联事项 · 可讨论任何工作内容</small>
                      )}
                      {coachEntry.goalScope === "linked" && (coachEntry.goalIds?.length ?? 0) === 1 && (
                        <small className="companion-entry-context__scope">
                          关联目标：{linkedEntryGoals[0]?.title ?? "当前目标"} · 已作为本轮聚焦
                        </small>
                      )}
                      {(coachEntry.goalIds?.length ?? 0) > 1 && (
                        <small className="companion-entry-context__scope">
                          关联 {coachEntry.goalIds?.length} 个目标 · 本轮保持不限目标，可在顶部选择
                        </small>
                      )}
                    </div>
                    {coachEntry.reason && <p><Sparkles size={13} />{coachEntry.reason}</p>}
                    {coachEntry.returnTo && (
                      <Link href={coachEntry.returnTo} className="companion-entry-context__return">
                        <ArrowLeft size={14} /> 返回{PILO_SURFACE_LABELS[coachEntry.surface]}
                      </Link>
                    )}
                  </section>
                )}
                {showOpeningObservation && <motion.section
                  className={`companion-insight-card is-opening-card ${messages.length > 0 && !openingObservationExpanded ? "is-collapsed" : ""}`}
                  aria-label="Pilo 的行为观察"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.34, delay: reduceMotion ? 0 : 0.16, ease: [0.22, 1, 0.36, 1] }}
                >
                  <header className="companion-opening-card-header">
                    <span><Sparkles size={14} /> Pilo 的观察</span>
                    <div className="companion-opening-card-actions">
                      <button
                        type="button"
                        aria-label={primaryPattern ? `查看依据，包含 ${primaryEvidenceCount} 条近期记录` : "查看依据"}
                        aria-expanded={contextOpen}
                        onClick={() => { setEvidenceMessage(""); setContextOpen(true); }}
                      >
                        <FileSearch size={13} />
                        查看依据
                      </button>
                      {messages.length > 0 && (
                        <button
                          type="button"
                          className="companion-observation-toggle"
                          aria-expanded={openingObservationExpanded}
                          aria-label={openingObservationExpanded ? "收起 Pilo 的观察" : "展开 Pilo 的观察"}
                          onClick={() => setOpeningObservationExpanded((current) => !current)}
                        >
                          {openingObservationExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          <span>{openingObservationExpanded ? "收起" : "展开"}</span>
                        </button>
                      )}
                    </div>
                  </header>
                  <div className="companion-opening-summary">
                    <h1>{openingObservationTitle}</h1>
                    <p>{openingObservationGuidance}</p>
                  </div>
                  <div className="companion-insight-meta">
                    <span><Activity size={13} /> {routedObservation ? "相关性：与本轮入口直接相关" : primaryPattern ? `判断状态：${primaryPatternConfidence?.label}` : "我会从你的反馈中逐步了解"}</span>
                    <span><ShieldCheck size={13} /> 不会自动修改计划</span>
                  </div>
                  <footer>
                    {hasPendingProposal ? (
                      <button type="button" className="is-primary" onClick={revealCurrentProposal}>
                        <ArrowRight size={14} /> 查看调整建议
                      </button>
                    ) : (
                      <button type="button" className="is-primary" onClick={() => void generateProposal()} disabled={busyId === "generate" || (authStatus === "authenticated" && !patterns.length)}>
                        {busyId === "generate" ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} 看看下一步
                      </button>
                    )}
                  </footer>
                </motion.section>}

                {authStatus !== "authenticated" && demoProposalVisible && (
                  <motion.article
                    layout
                    className={`companion-proposal is-${demoProposalState}`}
                    id="demo-proposal"
                    initial={{ opacity: 0, y: reduceMotion ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: reduceMotion ? 0 : 0.32, delay: reduceMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <header><div><span className="companion-proposal-kicker"><Sparkles size={12} /> Pilo 的行动建议</span><h2>给周五留一点呼吸空间</h2></div><span className={`companion-status is-${demoProposalState}`}><i /> {demoProposalState === "pending" ? "等你决定" : demoProposalState === "applied" ? "已经安排好" : "保留原计划"}</span></header>
                    <p>保留核心练习，把恢复空间留到周末。预计释放 95 分钟，也更容易维持连续性。</p>
                    <div className="companion-proposal-meta"><span>先试一周</span><span>不会自动修改</span></div>
                    <footer>
                      {demoProposalState === "pending" ? <><button type="button" className="is-quiet" onClick={() => setDemoProposalState("dismissed")}>这次先不用</button><button type="button" className="is-primary" onClick={() => { setDemoProposalState("applied"); setNotice("好，我帮你把周五的空间留出来了"); }}><Check size={14} /> 好，就这样安排</button></> : <><span><CheckCircle2 size={14} /> Pilo 记住了你的选择</span><button type="button" className="is-quiet" onClick={() => setDemoProposalState("pending")}><RotateCcw size={13} /> 再想想</button></>}
                    </footer>
                  </motion.article>
                )}
              </div>
            </motion.article>}

            <AnimatePresence initial={false}>
              {orderedMessages.map((message) => (
                <motion.article
                  layout
                  className={`companion-message is-${message.role}`}
                  key={message.id}
                  initial={{ opacity: 0, y: reduceMotion ? 0 : 10, scale: reduceMotion ? 1 : 0.985 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.24 }}
                >
                  <span
                    className={`companion-message-speaker is-${message.role}`}
                  >
                    {message.role === "assistant" ? (
                      <span className="companion-message-avatar is-pilo" aria-hidden="true">
                        <PiloAvatar mood="listening" size={64} instant />
                      </span>
                    ) : (
                      <UserAvatar className="companion-message-avatar is-user" avatarUrl={user?.avatar_url} username={displayUsername} size={34} alt={`${displayUsername}的头像`} />
                    )}
                  </span>
                  <div className="companion-message-bubble">
                    {(message.role === "user" && formatMessageTime(message.createdAt)) || (message.role === "assistant" && message.content && !message.actionRunId && authStatus === "authenticated") ? (
                      <header className="companion-message-header">
                        {message.role === "user" && formatMessageTime(message.createdAt) && <time dateTime={message.createdAt}>{formatMessageTime(message.createdAt)}</time>}
                        {message.role === "assistant" && message.content && !message.actionRunId && authStatus === "authenticated" && (message.content.startsWith(WEEKLY_REPORT_HEADING)
                          ? <WeeklyReportActions content={message.content} onNotice={setNotice} />
                          : <button type="button" onClick={() => { setEvidenceMessage(message.id); setContextOpen(true); }}><FileSearch size={13} /> 查看依据</button>)}
                      </header>
                    ) : null}
                    {message.content ? <div className="companion-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={message.role === "assistant" && message.content.startsWith(WEEKLY_REPORT_HEADING) ? weeklyReportLinks : undefined}>{message.content}</ReactMarkdown></div> : (
                      <div className="companion-thinking"><i /><i /><i /><span>{streamStatus || "我在想…"}</span></div>
                    )}
                    {memoryNotices.render(message.id)}
                    {message.quality && <AnswerReview {...message.quality}/>}
                    {!!message.passages?.length && <DocumentEvidence passages={message.passages}/>}
                    {!!message.reviewSteps?.length && !message.actionRunId && <ReviewSteps steps={message.reviewSteps} expanded={message.expandSteps} />}
                    {message.actionRunId && actionRuns[message.actionRunId] && (
                      <ActionRunCard
                        expanded={message.expandSteps}
                        compact={message.compact}
                        run={actionRuns[message.actionRunId]}
                        busy={busyId === `action:${message.actionRunId}`}
                        onApprove={(approval, highRiskConfirmed) => approveActionRun(actionRuns[message.actionRunId!], approval, highRiskConfirmed)}
                        onReject={(approval) => rejectActionRun(actionRuns[message.actionRunId!], approval)}
                        onCancel={() => void updateActionRun(message.actionRunId!, () => productApi.cancelActionRun(message.actionRunId!), "取消行动失败")}
                        onRetry={() => void updateActionRun(message.actionRunId!, () => productApi.retryActionRun(message.actionRunId!), "重试行动失败")}
                        onUndo={() => void updateActionRun(message.actionRunId!, () => productApi.undoActionRun(message.actionRunId!), "撤销修改失败")}
                        onSubmitInput={(answer) => void updateActionRun(message.actionRunId!, () => productApi.submitActionRunInput(message.actionRunId!, answer), "提交补充信息失败")}
                      />
                    )}
                  </div>
                </motion.article>
              ))}
            </AnimatePresence>

            {!!recoveredActionRuns.length && (
              <section className="companion-recovered-actions" aria-label="待处理行动">
                <header><div><small>可恢复的行动</small><h2>继续上次未完成的处理</h2></div><span>{recoveredActionRuns.length}</span></header>
                {recoveredActionRuns.slice(0, 3).map((run) => (
                  <ActionRunCard
                    key={run.id}
                    run={run}
                    busy={busyId === `action:${run.id}`}
                    onApprove={(approval, highRiskConfirmed) => approveActionRun(run, approval, highRiskConfirmed)}
                    onReject={(approval) => rejectActionRun(run, approval)}
                    onCancel={() => void updateActionRun(run.id, () => productApi.cancelActionRun(run.id), "取消行动失败")}
                    onRetry={() => void updateActionRun(run.id, () => productApi.retryActionRun(run.id), "重试行动失败")}
                    onUndo={() => void updateActionRun(run.id, () => productApi.undoActionRun(run.id), "撤销修改失败")}
                    onSubmitInput={(answer) => void updateActionRun(run.id, () => productApi.submitActionRunInput(run.id, answer), "提交补充信息失败")}
                  />
                ))}
              </section>
            )}

            {!!proposals.length && (
              <section className="companion-proposal-stack companion-proposal-in-chat" id="companion-proposals">
                <header><div><small>Pilo 带来了一份方案</small><h2>你可以慢慢看，再决定</h2></div><span>{proposals.length}</span></header>
                {proposals.map((proposal) => (
                  <CoachProposal
                    key={proposal.id}
                    proposal={proposal}
                    busy={busyId === proposal.id}
                    onConfirm={() => void confirmProposal(proposal)}
                    onReject={() => void rejectProposal(proposal)}
                    onDiscuss={() => { setDraft(`我想先讨论“${proposal.title}”，请详细解释依据和取舍。`); document.getElementById("companion-composer")?.focus(); }}
                    onFeedback={(outcome) => void feedbackProposal(proposal, outcome)}
                  />
                ))}
              </section>
            )}
            <div className="companion-feed-end" aria-hidden="true" />
          </div>

          <div className="companion-input-dock">
            <motion.div className="companion-prompt-chips" initial={{ opacity: 0 }} animate={{ opacity: 1, y: 0 }}>
              <span className="companion-prompt-label">试试这样问</span>
              {quickPrompts.map(({ label, prompt, icon: PromptIcon, kind }, index) => (
                <motion.button
                  type="button"
                  key={prompt}
                  tabIndex={0}
                  data-prompt-kind={kind}
                  disabled={streaming}
                  onClick={() => { setDraft(prompt); document.getElementById("companion-composer")?.focus(); }}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: reduceMotion ? 0 : 0.05 + index * 0.05 }}
                  whileHover={reduceMotion || streaming ? undefined : { y: -2 }}
                  whileTap={reduceMotion || streaming ? undefined : { scale: 0.98 }}
                >
                  <PromptIcon size={14} /> <span>{label}</span>
                </motion.button>
              ))}
              <div
                className="companion-more-capabilities"
                onBlurCapture={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAbilitiesOpen(false);
                }}
              >
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={abilitiesOpen}
                  disabled={streaming}
                  onClick={() => setAbilitiesOpen((current) => !current)}
                >
                  <Plus size={13} /> <span>试试其他</span><ChevronDown size={13} />
                </button>
                <AnimatePresence>
                  {abilitiesOpen && (
                    <motion.div
                      className="companion-more-capabilities__menu"
                      role="menu"
                      initial={{ opacity: 0, y: reduceMotion ? 0 : 6, scale: reduceMotion ? 1 : .98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: reduceMotion ? 0 : 4, scale: reduceMotion ? 1 : .985 }}
                      transition={{ duration: reduceMotion ? 0 : .16 }}
                    >
                      {[{label:"多日排期",prompt:"请从明天起三天安排逾期任务，按依赖和事项预算分配，先给我预览。"},{label:"对照资料",prompt:"请对照我的资料，比较「填写主题」的共同点和差异，标明来源和待核实之处。"},...guidance.coach.more].map(({ label, prompt }) => (
                        <button
                          type="button"
                          role="menuitem"
                          key={prompt}
                          onClick={() => {
                            setDraft(prompt);
                            setAbilitiesOpen(false);
                            document.getElementById("companion-composer")?.focus();
                          }}
                        >
                          <span>{label}</span><ArrowRight size={13} />
                        </button>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>
            {focus && piloPreferences.followContext && <div className="pilo-follow">
              <div>
                <button type="button" aria-expanded={focusOpen} onClick={() => setFocusOpen(v => !v)}>
                  <Layers3 size={14}/><span>当前上下文</span><strong>{focus.task || focus.title}</strong>
                  <ChevronDown size={14}/>
                </button>
                <button type="button" aria-label="移除本次风险上下文" onClick={() => setFocus(null)}><X size={14}/></button>
              </div>
              {focusOpen && <section aria-label="当前风险清单">
                <small>{focus.title} · {focus.rows.length} 项风险{focus.notes ? ` · 已查 ${focus.notes} 条笔记` : ""}</small>
                {focus.rows.map((row,i) => <button type="button" key={i} aria-pressed={focus.selected === i}
                  onClick={() => { setDraft(current => current ? current + ` 第${i+1}项` : `先处理第${i+1}项`); setFocusOpen(false); document.getElementById("companion-composer")?.focus(); }}>
                  <span>{i+1}.</span>{row}
                </button>)}
              </section>}
            </div>}
            <form
              className="companion-composer"
              onSubmit={sendMessage}
              onFocusCapture={() => setComposerFocused(true)}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setComposerFocused(false);
              }}
            >
              <label className="sr-only" htmlFor="companion-composer">给 Pilo 发送消息</label>
              <textarea
                id="companion-composer"
                value={draft}
                onChange={event => {
                  const field = event.currentTarget;
                  const value = field.value;
                  setDraft(value);
                  // Keep the last line of text in view when a paste ends in blank lines.
                  // Preserve the entire clipboard value and leave IME / manual line breaks alone.
                  const input = event.nativeEvent as InputEvent;
                  if (input.isComposing || field.selectionStart !== value.length ||
                      (input.inputType !== "insertFromPaste" && value.length - draft.length < 2)) return;
                  const end = value.trimEnd().length;
                  if (!end || value.length - end < 2) return;
                  const trailingLines = value.slice(end).split("\n").length - 1;
                  if (trailingLines < 2) return;
                  requestAnimationFrame(() => {
                    if (document.activeElement !== field || field.value !== value ||
                        field.selectionStart !== value.length || field.selectionEnd !== value.length) return;
                    const lineHeight = parseFloat(getComputedStyle(field).lineHeight);
                    field.setSelectionRange(end, end);
                    field.scrollTop = field.scrollHeight - field.clientHeight - trailingLines * lineHeight;
                  });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={guidance.coach.example}
                rows={1}
                disabled={streaming}
              />
              <TurnMode theme={coachTheme} defaults={piloPreferences} choice={turnChoice} change={setTurnChoice}
                disabled={streaming} settings={() => {
                  setSettingsSections(current => ({ ...current, tone: false, reasoning: true, detail: false, autonomy: false }));
                  setSettingsOpen(true);
                }} />
              <div className="companion-composer-side">
                <span>{draft.length ? `${draft.length} 字` : "Enter 发送"}</span>
                <motion.button type="submit" tabIndex={0} aria-label={streaming ? "Pilo 正在回复" : "发送给 Pilo"} disabled={!draft.trim() || streaming} whileTap={reduceMotion ? undefined : { scale: 0.9 }}>
                  {streaming ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={18} />}
                </motion.button>
              </div>
            </form>
            {!welcoming && inputNote}
          </div>
          {welcoming && inputNote}
        </section>
      </main>

      <AnimatePresence>
        {(historyOpen || contextOpen || settingsOpen) && (
          <motion.button
            type="button"
            className="companion-backdrop"
            aria-label={historyOpen ? "关闭历史会话" : settingsOpen ? "关闭 Pilo 设置" : "关闭分析来源"}
            onClick={() => { setHistoryOpen(false); setContextOpen(false); setSettingsOpen(false); }}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {historyOpen && (
          <motion.aside
            className={`companion-sidepanel is-history is-${coachTheme}`}
            role="dialog"
            aria-modal="true"
            aria-label="对话记录"
            initial={{ opacity: 0, x: reduceMotion ? 0 : 36 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduceMotion ? 0 : 24 }}
            transition={pageTransition}
          >
            <header className="companion-history-header">
              <div><h2>会话管理</h2>{conversations.length > 0 && <p>{conversations.length} 次对话 · {conversations.reduce((sum, conversation) => sum + conversation.messages.length, 0)} 条消息</p>}</div>
              <div className="companion-history-header__actions">
                {conversations.length > 0 && <button type="button" className="companion-history-new companion-command-tooltip" data-tooltip="开启独立对话，保留长期记忆" onClick={startNewConversation} aria-label="开始新对话"><Plus size={16} /><span>新对话</span></button>}
                <button type="button" onClick={() => setHistoryOpen(false)} aria-label="关闭历史会话"><X size={17} /></button>
              </div>
            </header>

            <div ref={historyScrollRef} className="companion-sidepanel__scroll companion-history-scroll" onScroll={handleHistoryScroll}>
            {conversations.length > 0 && <div className="companion-history-tools">
              <label className="companion-history-search">
                <Search size={15} />
                <span className="sr-only">搜索历史会话</span>
                <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="搜索会话" />
                {historyQuery && <button type="button" onClick={() => setHistoryQuery("")} aria-label="清除历史会话搜索"><X size={13} /></button>}
              </label>
              <div className={`companion-history-filter ${historyGoalMenuOpen ? "is-open" : ""}`} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHistoryGoalMenuOpen(false); }}>
                <Target size={13} />
                <button type="button" aria-label="按目标筛选历史会话" aria-haspopup="listbox" aria-expanded={historyGoalMenuOpen} onClick={() => setHistoryGoalMenuOpen((current) => !current)}>{historyGoalFilter === "all" ? "全部目标" : historyGoalFilter}</button>
                <ChevronDown size={13} aria-hidden="true" />
                {historyGoalMenuOpen && <div className="companion-history-filter__menu" role="listbox" aria-label="历史会话目标">
                  {["all", ...historyGoalOptions].map((goalTitle) => {
                    const selected = historyGoalFilter === goalTitle;
                    return <button type="button" role="option" aria-selected={selected} key={goalTitle} onClick={() => { setHistoryGoalFilter(goalTitle); setHistoryGoalMenuOpen(false); }}><span>{goalTitle === "all" ? "全部目标" : goalTitle}</span>{selected && <Check size={13} />}</button>;
                  })}
                </div>}
              </div>
              <button type="button" className={`companion-history-favorites ${historyFavoritesOnly ? "is-active" : ""}`} aria-pressed={historyFavoritesOnly} aria-label="仅看收藏会话" onClick={() => setHistoryFavoritesOnly((current) => !current)}><Star size={13} /><span>收藏</span></button>
            </div>}

            {conversations.length > 0 && <div className="coach-list-mode">
              <span>{historyIsFiltering ? `找到 ${filteredConversations.length} 个会话` : "全部会话"}</span>
              <button type="button" aria-pressed={byDate} onClick={() => setByDate(!byDate)}>
                {byDate ? <MessagesSquare size={14} /> : <CalendarDays size={14} />}{byDate ? "返回列表" : "按日期查看"}
              </button>
            </div>}
            {!byDate && filteredConversations.length > 0 && renderSessions(filteredConversations, true)}
            {byDate && filteredConversations.length > 0 && <div className="companion-history-groups">
              <section className={`companion-history-group companion-history-period is-week ${weekIsExpanded ? "is-expanded" : "is-collapsed"}`}>
                  <button type="button" className="companion-history-period-toggle" aria-expanded={weekIsExpanded} aria-label={`${weekIsExpanded ? "收起" : "展开"}本周历史会话`} onClick={() => setHistoryWeekExpanded((current) => !current)}>
                    <span><CalendarDays size={15} /><strong>本周</strong><small>{weekConversations.length} 次会话</small></span>
                    <span className="companion-history-period-toggle__state">{weekIsExpanded ? "收起" : "展开"}<ChevronDown size={14} aria-hidden="true" /></span>
                  </button>
                  <AnimatePresence initial={false}>
                    {weekIsExpanded && (
                      <motion.div className="companion-history-period__content" initial={{ opacity: 0, y: reduceMotion ? 0 : -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: reduceMotion ? 0 : -4 }} transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}>
                        <div className="companion-history-weekdays" aria-label="按本周日期筛选历史会话">
                          {historyWeekDays.map((day) => {
                            const selected = historyWeekDate === day.key;
                            const today = day.key === localDateKey(new Date());
                            return <button type="button" className={`${selected ? "is-selected" : ""} ${today ? "is-today" : ""}`} aria-pressed={selected} aria-current={today ? "date" : undefined} aria-label={`${day.date.getMonth() + 1}月${day.date.getDate()}日，周${day.weekday}${today ? "，今天" : ""}，${day.count} 次会话`} key={day.key} onClick={() => setHistoryWeekDate((current) => current === day.key ? "" : day.key)}><small>周{day.weekday}</small><strong>{day.date.getDate()}</strong><i aria-hidden="true" className={day.count ? "has-records" : ""} /></button>;
                          })}
                        </div>
                        {weekConversations.length > 0
                          ? renderHistoryRows(weekConversations)
                          : <div className="companion-history-period-empty">{historyWeekDate ? "这一天还没有会话" : "本周还没有会话"}</div>}
                      </motion.div>
                    )}
                  </AnimatePresence>
              </section>

              <section className={`companion-history-group companion-history-archive ${archiveIsExpanded ? "is-expanded" : "is-collapsed"}`}>
                  <button type="button" className="companion-history-archive-toggle" aria-expanded={archiveIsExpanded} aria-label={`${archiveIsExpanded ? "收起" : "展开"}更早的历史会话`} onClick={() => setHistoryArchiveExpanded((current) => !current)}>
                    <span><History size={15} /><strong>更早</strong><small>{archiveConversations.length} 次记录</small></span>
                    <span className="companion-history-archive-toggle__state">{archiveIsExpanded ? "收起" : "展开"}<ChevronDown size={14} aria-hidden="true" /></span>
                  </button>
                  <AnimatePresence initial={false}>
                    {archiveIsExpanded && (
                      <motion.div className="companion-history-archive__content" initial={{ opacity: 0, y: reduceMotion ? 0 : -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: reduceMotion ? 0 : -4 }} transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}>
                        {archiveConversations.length > 0 ? (
                          <>
                            <div className="companion-history-date-picker" aria-label="选择更早会话的日期">
                              <HistoryDateSelect theme={coachTheme} label="年份" ariaLabel="选择历史会话年份" value={selectedArchiveYear} options={archiveYears.map((year) => ({ value: year, label: `${year} 年` }))} onValueChange={(value) => { setHistoryArchiveYear(value); setHistoryArchiveMonth(""); setHistoryArchiveDay(""); }} />
                              <HistoryDateSelect theme={coachTheme} label="月份" ariaLabel="选择历史会话月份" value={selectedArchiveMonth} options={archiveMonths.map((month) => ({ value: month, label: `${Number(month)} 月` }))} onValueChange={(value) => { setHistoryArchiveMonth(value); setHistoryArchiveDay(""); }} />
                              <HistoryDateSelect theme={coachTheme} label="日期" ariaLabel="选择历史会话日期" value={selectedArchiveDay || "all"} options={[{ value: "all", label: "全部日期" }, ...archiveDays.map((day) => ({ value: day, label: `${Number(day)} 日` }))]} onValueChange={(value) => setHistoryArchiveDay(value === "all" ? "" : value)} />
                            </div>
                            {selectedArchiveConversations.length > 0
                              ? renderHistoryRows(selectedArchiveConversations)
                              : <div className="companion-history-period-empty">这个日期还没有会话</div>}
                          </>
                        ) : <div className="companion-history-period-empty">还没有本周以前的会话</div>}
                      </motion.div>
                    )}
                  </AnimatePresence>
              </section>
            </div>}
            {!filteredConversations.length && (
              <div className="companion-history-empty">
                {conversations.length ? <>
                  <Search size={22} /><strong>没有匹配的会话</strong>
                  <button type="button" onClick={() => { setHistoryQuery(""); setHistoryGoalFilter("all"); setHistoryFavoritesOnly(false); }}>清除筛选</button>
                </> : <>
                  <ConversationIllustration />
                  <strong>还没有会话</strong>
                  <p>发送消息后，可以在这里查找和继续对话。</p>
                  <button type="button" className="history-start" aria-label="开始新对话" onClick={() => {
                    setHistoryOpen(false);
                    document.getElementById("companion-composer")?.focus();
                  }}><Plus size={16} />新对话</button>
                </>}
              </div>
            )}
            </div>
            <footer className="history-storage">
              <div className="companion-history-archive-tools" role="group" aria-label="会话存档">
                <button type="button" onClick={exportCoachArchive}><Download size={13} /> 导出存档</button>
                <button type="button" onClick={() => coachArchiveImportRef.current?.click()}><Upload size={13} /> 导入存档</button>
                <input ref={coachArchiveImportRef} type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importCoachArchive(file); }} />
              </div>
              <p><ShieldCheck size={14} />{authStatus === "authenticated" ? "会话随账号同步，可跨设备查看" : "访客会话暂存于本机，登录后可同步"}</p>
            </footer>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {settingsOpen && (
          <motion.aside
            className={`companion-sidepanel is-settings is-${coachTheme}`}
            role="dialog"
            aria-modal="true"
            aria-label="Pilo 设置"
            initial={{ opacity: 0, x: reduceMotion ? 0 : 36 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduceMotion ? 0 : 24 }}
            transition={pageTransition}
          >
            <header><div><h2>Pilo 设置</h2><p>AI 助手与 QuickDesk 共用对话偏好</p></div><button type="button" onClick={() => setSettingsOpen(false)} aria-label="关闭 Pilo 设置"><X size={17} /></button></header>

            <div className="companion-sidepanel__scroll companion-settings-scroll">
            {([
              { key: "tone", label: "对话语气", Icon: HeartHandshake, options: PILO_TONE_OPTIONS, group: "回复方式" },
              { key: "detail", label: "回复信息量", Icon: TextQuote, options: details },
              { key: "reasoning", label: "思考深度", Icon: Lightbulb, options: depths },
              { key: "autonomy", label: "行动自主性", Icon: Layers3, options: [
                { value: "answer", label: "仅回答", description: "只回答所问，不主动建议或发起操作" },
                { value: "suggest", label: "主动建议", description: "给出可选方案，不生成待执行操作" },
                { value: "assist", label: "协助执行", description: "先预览变更，等你确认后再执行" },
              ] },
              { key: "model", label: "对话模型", Icon: Activity, group: "模型与记忆", options: [
                { value: "auto", label: "自动选择", description: "普通问答用本机，复杂分析优先用已配置的云端" },
                ...(["local", "cloud"] as const).map(key => ({
                  value: key, label: key === "local" ? "仅本地" : "仅云端",
                  disabled: !available?.[key],
                  description: authStatus !== "authenticated" ? "登录后查看可用配置" : modelError ? "暂时无法检查配置" : !available ? "正在检查配置…" : !available[key] ? "尚未配置，请在模型管理中启用" : key === "local" ? "普通对话仅由本地模型生成" : "将对话及所选上下文发送给已配置的云端模型",
                })),
              ] },
              { key: "memory", label: "记忆范围", Icon: BrainCircuit, options: [
                { value: "session", label: "仅当前会话", description: "仅用本次聊天，按需查询工作数据" },
                { value: "project", label: "关联工作事项", description: "只参考所选事项及其已确认的偏好" },
                { value: "personal", label: "长期个性化", description: "确认后跨会话参考，遵循隐私设置" },
              ] },
              { key: "initiative", label: "陪伴主动性", Icon: Gauge, group: "陪伴与依据", options: PILO_INITIATIVE_OPTIONS },
            ] as const).map(({ key, label, Icon, options, ...meta }) => (
              <div key={key} className="pilo-pref-row">
                {"group" in meta && <h3>{meta.group}</h3>}
                <section className={`companion-settings-section ${settingsSections[key] ? "is-expanded" : "is-collapsed"}`}>
                  <button type="button" className="companion-settings-section__toggle" aria-expanded={settingsSections[key]} aria-controls={`pilo-setting-${key}`} onClick={() => toggleSettingsSection(key)}>
                    <span><Icon size={16} /><strong>{label}</strong><small>{(options as ReadonlyArray<{ value: string; label: string }>).find(option => option.value === piloPreferences[key])?.label}</small></span><ChevronDown size={16} />
                  </button>
                  {settingsSections[key] && <>
                    <div id={`pilo-setting-${key}`} className={`${key === "detail" ? "companion-detail-options" : "companion-setting-options"} companion-settings-section__content`} role="radiogroup" aria-label={`选择${label}`}>
                      {options.map(option => {
                        const selected = piloPreferences[key] === option.value;
                        return <button type="button" role="radio" key={option.value} aria-checked={selected} disabled={"disabled" in option && option.disabled} className={selected ? "is-active" : ""} onClick={() => updatePreferences({ [key]: option.value })}>
                          {"description" in option ? <><span><strong>{option.label}</strong><small>{option.description}</small></span><Check size={14} /></> : option.label}
                        </button>;
                      })}
                    </div>
                    {key === "memory" && <div className="companion-setting-switches">
                      <button type="button" role="switch" aria-checked={piloPreferences.followContext} onClick={() => updatePreferences({followContext: !piloPreferences.followContext})}>
                        <span><strong>接续风险清单</strong><small>同一会话里，可说「先处理第二项」或「改到今天」</small></span><i className={piloPreferences.followContext ? "is-on" : ""}><b /></i>
                      </button>
                    </div>}
                    {key === "detail" && <div className="companion-setting-switches">
                      <p className="pilo-pref-note">极简只看结论，完整会补充依据和取舍。分析深度可以单独设置。</p>
                      <button type="button" role="switch" aria-checked={piloPreferences.expandSteps} onClick={() => updatePreferences({expandSteps: !piloPreferences.expandSteps})}>
                        <span><strong>默认展开处理过程</strong><small>显示工作检查步骤与核验结果</small></span><i className={piloPreferences.expandSteps ? "is-on" : ""}><b /></i>
                      </button>
                    </div>}
                    {key === "autonomy" && piloPreferences.autonomy !== "answer" && <ScheduleLimit prefs={piloPreferences} update={updatePreferences} />}
                    {key === "model" && <p className="pilo-pref-note">适用于普通对话与打卡。周报、检索和工具各自使用原有配置。{modelError && <button type="button" onClick={() => setModelRetry(value => value + 1)}>重新检查</button>}</p>}
                    {key === "initiative" && <p className="pilo-pref-note">选择主动跟进后，可在下方「工作洞察」调整提醒。</p>}
                  </>}
                </section>
              </div>
            ))}
            <LearningPanel prefs={piloPreferences} goal={goalId} update={updatePreferences} expanded={settingsSections.learning} toggle={() => toggleSettingsSection("learning")} sync={syncState} />
            <InsightPreferences prefs={piloPreferences} update={updatePreferences} expanded={settingsSections.insights} toggle={() => toggleSettingsSection("insights")} />
            <section className={`companion-settings-section is-switches ${settingsSections.behavior ? "is-expanded" : "is-collapsed"}`}>
              <button type="button" className="companion-settings-section__toggle" aria-expanded={settingsSections.behavior} aria-controls="pilo-setting-behavior" onClick={() => toggleSettingsSection("behavior")}><span><Sparkles size={15} /><strong>反馈与动作</strong><small>{piloPreferences.motion === "lively" ? "活泼" : "克制"}</small></span><ChevronDown size={16} /></button>
              {settingsSections.behavior && <div id="pilo-setting-behavior" className="companion-settings-section__content companion-setting-switches">
              <button type="button" role="switch" aria-checked={piloPreferences.celebrateProgress} onClick={() => updatePreferences({ celebrateProgress: !piloPreferences.celebrateProgress })}>
                <span><strong>回应工作进展</strong><small>完成任务或形成连续性时，允许 Pilo 主动肯定</small></span><i className={piloPreferences.celebrateProgress ? "is-on" : ""}><b /></i>
              </button>
              <button type="button" role="switch" aria-checked={piloPreferences.motion === "lively"} onClick={() => updatePreferences({ motion: piloPreferences.motion === "lively" ? "calm" : "lively" })}>
                <span><strong>活泼一点的动作</strong><small>让 Pilo 使用更明显的招手、飞行和庆祝动效</small></span><i className={piloPreferences.motion === "lively" ? "is-on" : ""}><b /></i>
              </button>
              </div>}
            </section>
            <button className="companion-settings-section__toggle" type="button" onClick={() => { setSettingsOpen(false); setEvidenceMessage(""); setContextOpen(true); }}>
              <span><FileSearch size={15} /><strong>查看依据</strong></span><ArrowRight size={16} />
            </button>
            <Link className="companion-memory-management-link companion-settings-section__toggle" href="/studio/coach/memory" onClick={() => setSettingsOpen(false)}>
              <span><BrainCircuit size={16} /><strong>个性化偏好与观察</strong></span>
              <ArrowRight size={15} />
            </Link>
            </div>

            <p className="companion-settings-saved" role="status">
              {syncState === "saved" && <CheckCircle2 size={14} />}
              {{ local: "本机偏好 · 下一条回复生效", saving: "正在同步偏好…", saved: "已同步到账户 · 下一条回复生效", failed: "偏好未同步", unavailable: "暂时无法读取账户偏好", loading: "正在读取偏好…" }[syncState]}
              {syncState === "unavailable" && <button type="button" onClick={() => setArchiveRetry(value => value + 1)}>重新读取</button>}
              {syncState === "failed" && <button type="button" onClick={() => updatePreferences({})}>重新同步</button>}
            </p>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {contextOpen && (
          <motion.aside
            className={`companion-sidepanel is-context is-${coachTheme}`}
            role="dialog"
            aria-modal="true"
            aria-label="依据来源"
            initial={{ opacity: 0, x: reduceMotion ? 0 : 36 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduceMotion ? 0 : 24 }}
            transition={pageTransition}
          >
            <header className="companion-context-header"><div><h2>依据来源</h2><p>对话偏好与可用的工作记录</p></div><span>结合 {primaryEvidenceCount} 条近期记录</span><button type="button" onClick={() => setContextOpen(false)} aria-label="关闭依据来源"><X size={17} /></button></header>
            <div className="companion-sidepanel__scroll companion-context-scroll">
            <section className="companion-context-scope"><small>工作记录范围</small><strong>{activeGoal?.title ?? "全部事项"}</strong><span><i /> {activeGoal ? `结合长期规律，聚焦 ${activeGoal.title}` : `${qualityLabel} · 综合跨目标规律`}</span></section>
            <section className={`companion-context-section ${contextSections.patterns ? "is-expanded" : "is-collapsed"}`}>
              <button type="button" className="companion-context-section__toggle" aria-expanded={contextSections.patterns} aria-controls="context-patterns" onClick={() => toggleContextSection("patterns")}><span><Activity size={14} /><strong>你的行为观察</strong><small>{patterns.length} 条</small></span><ChevronDown size={15} /></button>
              {contextSections.patterns && <div id="context-patterns" className="companion-pattern-list">
                {patterns.slice(0, 4).map((pattern) => {
                  const confidence = confidenceMeta(pattern.confidence);
                  return <Link href={`/studio/coach/memory?pattern=${encodeURIComponent(pattern.id)}`} key={pattern.id}><span><Activity size={14} /></span><div><small>{PATTERN_LABELS[pattern.pattern_type] ?? "行为观察"} · {confidence.label}</small><strong>{pattern.explanation}</strong><p>{pattern.evidence_count} 条行为证据 · 查看判断依据</p></div><ArrowRight size={14} /></Link>;
                })}
                {!patterns.length && <div className="companion-context-empty">继续完成任务和反馈建议后，这里会形成可追溯的长期判断。</div>}
              </div>}
            </section>
            {primaryGap && <section className={`companion-context-section ${contextSections.retention ? "is-expanded" : "is-collapsed"}`}><button type="button" className="companion-context-section__toggle" aria-expanded={contextSections.retention} aria-controls="context-retention" onClick={() => toggleContextSection("retention")}><span><RefreshCw size={14} /><strong>知识保持</strong><small className="is-attention">待关注</small></span><ChevronDown size={15} /></button>{contextSections.retention && <div id="context-retention" className="companion-gap-card"><FileSearch size={16} /><div><strong>{primaryGap.name}</strong><p>{Math.round(primaryGap.retention * 100)}% 的知识保持信号，建议安排一次短复习。</p></div></div>}</section>}
            <section className={`companion-context-section ${contextSections.memories ? "is-expanded" : "is-collapsed"}`}>
              <button type="button" className="companion-context-section__toggle" aria-expanded={contextSections.memories} aria-controls="context-memories" onClick={() => toggleContextSection("memories")}>
                <span><BrainCircuit size={14} /><strong>{evidenceMessage ? "这条回复参考的对话偏好" : "对话记忆"}</strong>{evidenceMessage && <small>{referenced.length} 条</small>}</span><ChevronDown size={15} />
              </button>
              {contextSections.memories && <div id="context-memories" className="companion-memory-list">
                {referenced.map(item => <Link href="/studio/coach/memory" key={item.content}><BrainCircuit size={13} /><span>{item.reason} · {item.content}</span><ArrowRight size={13} /></Link>)}
                {!referenced.length && <Link href="/studio/coach/memory"><span>{evidenceMessage ? "没有可显示的引用记录 · " : ""}管理对话记忆</span><ArrowRight size={13} /></Link>}
              </div>}
            </section>
            <section className={`companion-context-section ${contextSections.resources ? "is-expanded" : "is-collapsed"}`}><button type="button" className="companion-context-section__toggle" aria-expanded={contextSections.resources} aria-controls="context-resources" onClick={() => toggleContextSection("resources")}><span><FileSearch size={14} /><strong>本轮可用资料</strong><small>{resources.length} 项</small></span><ChevronDown size={15} /></button>{contextSections.resources && <div id="context-resources" className="companion-resource-list">{resources.slice(0, 4).map((resource) => <Link href={`/studio/work/knowledge?query=${encodeURIComponent(resource)}`} key={resource}><FileSearch size={13} /><span>{resource}</span><ArrowRight size={13} /></Link>)}{!resources.length && <p>当前还没有可检索资料</p>}</div>}</section>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {error && (
        <DataSyncNotice
          title={/登录/.test(error) ? "AI 助手需要登录" : /加载|连接/.test(error) ? "AI 助手同步失败" : "AI 助手操作未完成"}
          message={error}
          retryLabel="重新加载"
          onRetry={() => { setError(""); void loadContext(); }}
        />
      )}
      <AnimatePresence>
        {notice && (
          <motion.div className="companion-toast is-success" role="status" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
            <CheckCircle2 size={15} /><span>{notice}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
