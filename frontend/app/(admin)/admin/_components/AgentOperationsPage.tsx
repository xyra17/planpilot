"use client";

import { formatDisplayDate } from "@/lib/technology/displayDate";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, AlertTriangle, CheckCircle2, Clock3, History, RefreshCw, X } from "lucide-react";
import { agentControlApi, type AgentInvocation, type AgentTrace, type RuntimeOverview, type GatewayCircuit } from "@/lib/agent-control-api";
import { api } from "@/lib/api";
import { DataSyncNotice } from "@/components/ui/DataSyncNotice";
import { useAuthStore } from "@/lib/stores/authStore";
import { cn } from "@/lib/utils";

const dateTime = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(value));

const MODEL_ROLE_LABEL = {
  interactive: { name: "对话模型", description: "日常问答与交流", tone: "border-indigo-100 bg-indigo-50/55 text-indigo-700" },
  structured: { name: "任务模型", description: "生成计划和行动建议", tone: "border-cyan-100 bg-cyan-50/55 text-cyan-700" },
  critical: { name: "安全判断模型", description: "处理高风险判断", tone: "border-amber-100 bg-amber-50/55 text-amber-700" },
  embedding: { name: "知识检索模型", description: "查找笔记和资料", tone: "border-emerald-100 bg-emerald-50/55 text-emerald-700" },
} as const;

const ROUTE_LABEL: Record<string, string> = {
  local: "本地 Qwen",
  cloud: "云端日常模型",
  "cloud-pro": "云端高质量模型",
  flash: "云端日常模型",
  pro: "云端高质量模型",
  "embedding-local": "本地向量检索",
  "keyword-search": "关键词包含匹配",
  unavailable: "未启用",
};

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex min-h-28 flex-col items-center justify-center rounded-2xl border border-dashed border-gray-200 bg-gray-50/50 px-4 text-center">
      <Clock3 size={20} className="mb-2 text-gray-500" />
      <p className="text-sm leading-6 text-gray-500">{text}</p>
    </div>
  );
}

function GatewayDetailsModal({
  circuit,
  onClose,
}: {
  circuit: GatewayCircuit;
  onClose: () => void;
}) {
  const stateLabel = circuit.state === "closed" ? "健康" : circuit.state === "half_open" ? "恢复检查中" : "已熔断";
  const stateTone = circuit.state === "closed" ? "emerald" : circuit.state === "half_open" ? "amber" : "red";
  const retryAt = circuit.retry_after ? new Date(circuit.retry_after * 1000) : null;
  const retryLabel = retryAt && !Number.isNaN(retryAt.getTime())
    ? formatDisplayDate(retryAt.toISOString(), { timeZone: "Asia/Shanghai" })
    : "当前没有冷却计时";

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="gateway-details-title" className="w-full max-w-2xl overflow-hidden rounded-3xl border border-cyan-100 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 bg-gradient-to-r from-cyan-50/80 to-white px-6 py-5">
          <div>
            <div className="text-xs font-semibold uppercase tracking-[.16em] text-cyan-600">ROUTE HEALTH</div>
            <h2 id="gateway-details-title" className="mt-1 break-all text-xl font-semibold text-gray-900">{circuit.route}</h2>
            <p className="mt-1 text-xs text-gray-500">模型网关会在调用前保护这条路由，避免连续失败扩散到所有 Agent 请求。</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭网关详情" className="rounded-xl p-2 text-gray-500 transition hover:bg-white hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          <div className={cn("flex items-center gap-3 rounded-2xl border px-4 py-3", stateTone === "emerald" ? "border-emerald-100 bg-emerald-50/70" : stateTone === "amber" ? "border-amber-100 bg-amber-50/70" : "border-red-100 bg-red-50/70")}>
            <span className={cn("flex h-9 w-9 items-center justify-center rounded-xl", stateTone === "emerald" ? "bg-emerald-100 text-emerald-700" : stateTone === "amber" ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700")}>
              {circuit.state === "closed" ? <CheckCircle2 size={18} /> : circuit.state === "half_open" ? <Activity size={18} /> : <AlertTriangle size={18} />}
            </span>
            <div>
              <div className="text-sm font-semibold text-gray-900">当前状态：{stateLabel}</div>
              <p className="mt-0.5 text-xs text-gray-500">{circuit.state === "closed" ? "请求可以正常通过，网关正在持续记录健康状态。" : circuit.state === "half_open" ? "网关只放行一个探测请求，成功后会恢复健康。" : "请求暂时被拦截，等待冷却结束后再进行探测。"}</p>
            </div>
          </div>

          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-4">
              <dt className="text-[11px] font-medium text-gray-500">状态来源</dt>
              <dd className="mt-2 text-sm font-semibold text-gray-900">{circuit.storage === "redis" ? "Redis 共享状态" : "本地应急状态"}</dd>
              <p className="mt-1 text-[11px] leading-5 text-gray-500">{circuit.storage === "redis" ? "多 Worker 读取同一份熔断状态，避免重复探测。" : "Redis 暂不可用，当前由本机临时维护状态。"}</p>
            </div>
            <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-4">
              <dt className="text-[11px] font-medium text-gray-500">连续失败</dt>
              <dd className="mt-2 text-sm font-semibold text-gray-900">{circuit.consecutive_failures} 次</dd>
              <p className="mt-1 text-[11px] leading-5 text-gray-500">达到阈值后会自动暂停请求，防止模型服务雪崩。</p>
            </div>
            <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-4 sm:col-span-2">
              <dt className="text-[11px] font-medium text-gray-500">下次探测时间</dt>
              <dd className="mt-2 text-sm font-semibold text-gray-900">{retryLabel}</dd>
              <p className="mt-1 text-[11px] leading-5 text-gray-500">冷却结束后网关会自动进行一次受控探测，不需要手动刷新或重启服务。</p>
            </div>
          </dl>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-gray-100 bg-gray-50/70 px-6 py-4">
          <p className="text-[11px] text-gray-500">状态由 Agent 调用实时写入，详情页只读。</p>
          <button type="button" onClick={onClose} className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-semibold text-gray-600 transition hover:border-gray-300 hover:text-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">关闭</button>
        </div>
      </div>
    </div>
  );
}

function TraceDetailsModal({
  trace,
  onClose,
}: {
  trace: AgentTrace;
  onClose: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="trace-details-title"
        data-testid="agent-trace-panel"
        className="flex max-h-[min(760px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-indigo-100 bg-white shadow-2xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-gray-100 bg-gradient-to-r from-indigo-50/80 to-white px-6 py-5">
          <div>
            <div className="text-xs font-semibold uppercase tracking-[.16em] text-indigo-500">TRACE DETAILS</div>
            <h2 id="trace-details-title" className="mt-1 text-xl font-semibold text-gray-900">调用审计详情</h2>
            <p className="mt-1 break-all text-xs text-gray-500">
              {trace.trace_id} · {trace.username ?? "未知账户"}
              {trace.goal_title ? ` · ${trace.goal_title}` : ""} · 脱敏执行时间线
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭调用审计详情"
            className="rounded-xl p-2 text-gray-500 transition hover:bg-white hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
          >
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto px-6 py-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-indigo-100 bg-indigo-50/45 p-3">
              <div className="text-xs text-indigo-700">总耗时</div>
              <div className="mt-1 text-sm font-semibold text-gray-900">{trace.total_latency_ms} ms</div>
            </div>
            <div className="rounded-2xl border border-cyan-100 bg-cyan-50/45 p-3">
              <div className="text-xs text-cyan-700">Token 使用</div>
              <div className="mt-1 text-sm font-semibold text-gray-900">{trace.total_tokens ?? "暂无记录"}</div>
            </div>
          </div>

          {trace.spans.length === 0 ? (
            <div className="mt-4"><EmptyState text="这条调用还没有可展示的执行步骤。" /></div>
          ) : (
            <div className="mt-4 space-y-2">
              {trace.spans.map((span) => (
                <div key={span.span_id} className={cn("flex items-center gap-3 rounded-2xl border p-3", span.status === "ok" ? "border-emerald-100 bg-emerald-50/35" : "border-red-100 bg-red-50/45")}>
                  <span className={cn("h-2.5 w-2.5 rounded-full", span.status === "ok" ? "bg-emerald-500" : "bg-red-500")} />
                  <div className="flex-1">
                    <div className="text-xs font-semibold text-gray-700">
                      {span.name === "coach_agent_run" ? "Agent 运行" : span.name === "retrieve_decision_context" ? "读取决策上下文" : span.name === "model_call" ? "模型调用" : span.name === "tool_call" ? "工具调用" : span.name === "user_action" ? "用户操作" : "生成 Proposal"}
                    </div>
                    <div className="mt-0.5 text-xs text-gray-500">{span.error_category ?? span.span_kind}</div>
                  </div>
                  <span className="text-[11px] text-gray-500">{span.latency_ms} ms</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 justify-end border-t border-gray-100 bg-gray-50/70 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-semibold text-gray-600 transition hover:border-gray-300 hover:text-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function AdminHeadingActions({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setTarget(document.getElementById("pp-admin-heading-actions"));
  }, []);

  return target ? createPortal(children, target) : null;
}

type AdminOperationsView = "gateway" | "traces";

export default function AgentOperationsPage({ view }: { view: AdminOperationsView }) {
  const user = useAuthStore((state) => state.user);
  const [modelRoles, setModelRoles] = useState<RuntimeOverview["model_roles"] | null>(null);
  const [invocations, setInvocations] = useState<AgentInvocation[]>([]);
  const [traceQuery, setTraceQuery] = useState("");
  const [traceOutcome, setTraceOutcome] = useState<"all" | "success" | "failed">("all");
  const [traceLimit, setTraceLimit] = useState(20);
  const [gatewayCircuits, setGatewayCircuits] = useState<GatewayCircuit[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<AgentTrace | null>(null);
  const [selectedGateway, setSelectedGateway] = useState<GatewayCircuit | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedView, setLoadedView] = useState<AdminOperationsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCanReload, setErrorCanReload] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCanReload(false);
    try {
      if (view === "gateway") {
        const [circuits, roles] = await Promise.allSettled([
          agentControlApi.getGatewayCircuits(), api.get<{ roles: RuntimeOverview["model_roles"] }>("/health/ai"),
        ]);
        setGatewayCircuits(circuits.status === "fulfilled" ? circuits.value : []);
        setModelRoles(roles.status === "fulfilled" && roles.value.roles && Object.keys(roles.value.roles).length ? roles.value.roles : null);
        if (circuits.status === "rejected" || roles.status === "rejected") {
          throw new Error("部分模型状态读取失败，请重试。");
        }
      } else {
        setInvocations(await agentControlApi.getAdminInvocations(100));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "运行数据加载失败");
      setErrorCanReload(true);
    } finally {
      setLoadedView(view);
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const inspectTrace = async (traceId: string) => {
    setBusy(`trace:${traceId}`);
    setError(null);
    setErrorCanReload(false);
    try {
      setSelectedTrace(await agentControlApi.getTrace(traceId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "调用审计读取失败");
    } finally {
      setBusy(null);
    }
  };

  if (loading && loadedView !== view) {
    return (
      <div className="flex min-h-56 items-center justify-center text-sm text-gray-500">
        <RefreshCw size={17} className="mr-2 animate-spin" />正在读取当前页面数据…
      </div>
    );
  }

  const traceSuccessCount = invocations.filter((invocation) => invocation.success).length;
  const traceFailureCount = invocations.length - traceSuccessCount;
  const filteredInvocations = invocations.filter((item) => {
    const matchesStatus = traceOutcome === "all" || (traceOutcome === "success" ? item.success : !item.success);
    const text = `${item.username ?? ""} ${item.goal_title ?? ""} ${item.model_name ?? ""} ${item.trace_id}`.toLowerCase();
    return matchesStatus && text.includes(traceQuery.trim().toLowerCase());
  });
  const traceAverageLatency = invocations.length > 0
    ? Math.round(invocations.reduce((total, invocation) => total + invocation.latency_ms, 0) / invocations.length)
    : "—";

  return (
    <div className="mx-auto w-full max-w-7xl px-5 pb-8 sm:px-8" data-admin-view={view}>
      <AdminHeadingActions>
        <div className="pp-admin-heading-action-group">
          <button
            onClick={() => void load()}
            disabled={loading}
            className="rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn("mr-1.5 inline", loading && "animate-spin")} />{view === "gateway" ? "刷新连接状态" : "刷新记录"}
          </button>
        </div>
      </AdminHeadingActions>

      {error && (
        <DataSyncNotice
          title={errorCanReload ? "运行数据加载失败" : "读取调用详情失败"}
          message={error}
          retryLabel="重新加载"
          onRetry={errorCanReload ? () => void load() : undefined}
        />
      )}

      {view === "gateway" && user?.is_admin && (
        <section className="pp-admin-panel pp-admin-panel-cyan rounded-3xl border border-gray-100 bg-white p-5 shadow-[var(--shadow-xs)]">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div>
              <div className="flex items-center gap-2">
                <Activity size={18} className="text-cyan-600" />
                <h2 className="text-base font-semibold text-gray-900">模型连接状态</h2>
              </div>
              <p className="mt-1 max-w-2xl text-xs leading-5 text-gray-500">查看各条模型连接是否可用。连续失败时系统会暂时停用该连接，并自动尝试恢复。</p>
            </div>
          </div>
          {gatewayCircuits.length === 0 ? (
            <div className="mt-3"><EmptyState text="尚无模型连接记录。发生调用后，这里会显示连接状态。" /></div>
          ) : (
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {gatewayCircuits.map((circuit) => (
                <button type="button" key={circuit.route} onClick={() => setSelectedGateway(circuit)} className="group rounded-2xl border border-cyan-100 bg-white/80 p-4 text-left transition hover:-translate-y-0.5 hover:border-cyan-300 hover:bg-cyan-50/35 hover:shadow-[0_10px_24px_rgba(14,116,144,.1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate text-sm font-semibold text-gray-900">{ROUTE_LABEL[circuit.route] ?? circuit.route}</span>
                    <span className={cn("shrink-0 rounded-full px-2 py-1 text-xs font-semibold", circuit.state === "closed" ? "bg-emerald-100 text-emerald-700" : circuit.state === "half_open" ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700")}>{circuit.state === "closed" ? "健康" : circuit.state === "half_open" ? "恢复检查中" : "暂时不可用"}</span>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div><div className="text-xs text-gray-500">连续失败</div><div className="mt-1 text-sm font-semibold text-gray-800">{circuit.consecutive_failures} 次</div></div>
                    <div><div className="text-xs text-gray-500">状态来源</div><div className="mt-1 text-sm font-semibold text-gray-800">{circuit.storage === "redis" ? "Redis" : "本地应急"}</div></div>
                  </div>
                  <div className="mt-4 text-[11px] font-semibold text-cyan-700 opacity-80 transition group-hover:opacity-100">查看路由详情 <span aria-hidden="true">→</span></div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {view === "traces" && (
        <section className="pp-admin-panel pp-admin-panel-cyan rounded-3xl border border-gray-100 bg-white p-5 shadow-[var(--shadow-xs)]">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div>
              <div className="flex items-center gap-2">
                <History size={18} className="text-cyan-600" />
                <h2 className="text-base font-semibold text-gray-900">调用概况</h2>
              </div>
              <p className="mt-1 max-w-2xl text-xs leading-5 text-gray-500">最近 100 条记录中，未完成 {traceFailureCount} 条。</p>
            </div>
            <span className="shrink-0 rounded-full bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-700">仅显示脱敏记录</span>
          </div>
          <div className="pp-admin-metrics mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-cyan-100 bg-cyan-50/55 p-4"><div className="text-[11px] font-medium text-cyan-700">已采集调用</div><div className="mt-2 text-2xl font-semibold text-gray-900">{invocations.length}</div><p className="mt-1 text-[11px] text-gray-500">最近 100 条系统记录</p></div>
            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/55 p-4"><div className="text-[11px] font-medium text-emerald-700">成功调用</div><div className="mt-2 text-2xl font-semibold text-gray-900">{traceSuccessCount}</div><p className="mt-1 text-[11px] text-gray-500">正常完成的生成</p></div>
            <div className={cn("rounded-2xl border p-4", traceFailureCount > 0 ? "border-amber-100 bg-amber-50/60" : "border-gray-200 bg-gray-50/70")}><div className={cn("text-[11px] font-medium", traceFailureCount > 0 ? "text-amber-700" : "text-gray-500")}>平均延迟</div><div className="mt-2 text-2xl font-semibold text-gray-900">{traceAverageLatency} {invocations.length > 0 && <span className="text-sm font-medium">ms</span>}</div><p className="mt-1 text-[11px] text-gray-500">失败调用 {traceFailureCount} 条</p></div>
          </div>
        </section>
      )}

      {view === "gateway" && modelRoles && (
        <details className="pp-admin-panel pp-admin-panel-indigo mt-5 rounded-3xl border border-gray-100 bg-white shadow-[var(--shadow-xs)]" data-testid="runtime-model-roles">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5">
            <div>
              <h2 className="text-lg font-semibold tracking-[-0.01em] text-gray-900">模型分工与备用方案</h2>
              <p className="mt-1.5 max-w-4xl text-sm leading-6 text-gray-500">查看当前模型、备用模型和并发上限。</p>
            </div>
            <span className="text-xs font-medium text-gray-500">展开查看</span>
          </summary>
          <div className="grid items-start gap-4 px-5 pb-5 lg:grid-cols-2">
            {(Object.keys(MODEL_ROLE_LABEL) as Array<keyof typeof MODEL_ROLE_LABEL>).map((roleKey) => {
              const meta = MODEL_ROLE_LABEL[roleKey];
              const role = modelRoles[roleKey];
              if (!role) return null;
              const primaryName = role.primary_model || "未配置模型";
              const fallbackName = role.fallback
                ? `${ROUTE_LABEL[role.fallback] ?? role.fallback}${role.fallback_model ? ` · ${role.fallback_model}` : ""}`
                : roleKey === "critical" ? "无静默降级" : "未配置回退";
              const concurrencyLabel = role.max_concurrency > 0
                ? `并发上限 ${role.max_concurrency}`
                : role.primary === "keyword-search" ? "无需模型并发" : "未启用";
              return (
                <article key={roleKey} className={cn("rounded-2xl border px-5 py-4", meta.tone)} data-testid={`model-role-${roleKey}`}>
                  <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                    <div className="min-w-0">
                      <h3 className="text-lg font-bold leading-6 tracking-[-0.015em] text-gray-950">{meta.name}</h3>
                      <p className="mt-1 text-sm leading-5 text-gray-600">{meta.description}</p>
                    </div>
                    <span title="PlanPilot 对该角色同时放行的请求上限，可在模型运行配置中调整" className="shrink-0 rounded-full border border-current/10 bg-white/85 px-3 py-1.5 text-xs font-semibold text-gray-600">{concurrencyLabel}</span>
                  </div>
                  <p className="mt-3 text-sm leading-6 text-gray-600">{role.purpose}</p>
                  <dl className="mt-4 grid gap-3 border-t border-current/10 pt-4 text-sm sm:grid-cols-2">
                    <div className="min-w-0"><dt className="text-xs font-medium text-gray-500">主路由</dt><dd className="mt-1 break-all font-semibold leading-5 text-gray-800">{ROUTE_LABEL[role.primary] ?? role.primary} · {primaryName}</dd></div>
                    <div className="min-w-0"><dt className="text-xs font-medium text-gray-500">失败回退</dt><dd className="mt-1 break-all font-medium leading-5 text-gray-700">{fallbackName}</dd></div>
                  </dl>
                  <p className="mt-4 border-t border-current/10 pt-3 text-xs leading-5 text-gray-600"><span className="font-semibold text-gray-700">路由规则：</span>{role.fallback_policy}</p>
                </article>
              );
            })}
          </div>
        </details>
      )}

        {view === "traces" && <section className="pp-admin-panel pp-admin-panel-indigo mt-5 rounded-3xl border border-gray-100 bg-white p-5 shadow-[var(--shadow-xs)]">
          <div className="mb-4 flex items-center gap-2">
            <History size={17} className="text-[var(--accent)]" />
            <div>
              <h2 className="text-base font-semibold text-gray-900">调用记录</h2>
              <p className="text-xs text-gray-500">按时间查看运行结果，点击记录了解处理过程。</p>
            </div>
          </div>
          <div className="pp-trace-filter mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="flex-1"><span className="sr-only">搜索调用记录</span><input type="search" value={traceQuery} onChange={(event) => { setTraceQuery(event.target.value); setTraceLimit(20); }} placeholder="搜索账户、事项、模型或记录编号" className="h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-[var(--accent)]" /></label>
            <div className="flex gap-1" role="group" aria-label="调用状态">{([['all', '全部'], ['success', '成功'], ['failed', '未完成']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={traceOutcome === value} onClick={() => { setTraceOutcome(value); setTraceLimit(20); }} className={cn("min-h-11 rounded-xl px-3 text-sm font-medium", traceOutcome === value ? "bg-gray-900 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>{label}</button>)}</div>
          </div>
          <p className="mb-3 text-xs text-gray-500">当前显示 {Math.min(traceLimit, filteredInvocations.length)} / {filteredInvocations.length} 条匹配记录 · 已加载 {invocations.length} 条</p>
          {invocations.length === 0 ? (
            <div className="pp-admin-empty">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-cyan-100 text-cyan-700"><History size={19} /></span>
              <h3 className="mt-3 text-sm font-semibold text-gray-900">暂时没有系统调用记录</h3>
              <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-gray-500">使用 AI 助手后，可在这里查看调用耗时和处理过程。</p>
            </div>
          ) : filteredInvocations.length === 0 ? <EmptyState text="没有匹配的调用记录。试试其他关键词，或切换为全部状态。" /> : (
            <div className="space-y-2">
              {filteredInvocations.slice(0, traceLimit).map((invocation) => (
                <button type="button" onClick={() => void inspectTrace(invocation.trace_id)} disabled={busy?.startsWith("trace:")} key={invocation.id} aria-label={`查看 ${invocation.username ?? "未知账户"} 的调用详情`} className="group flex w-full items-center gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/40 px-4 py-3 text-left transition hover:-translate-y-0.5 hover:border-indigo-200 hover:bg-indigo-50/70 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300 disabled:cursor-wait disabled:opacity-60">
                  <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", invocation.success ? "bg-emerald-500" : "bg-amber-400")} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-gray-700">
                      {!invocation.success ? "调用未完成" : invocation.fallback ? "已使用备用方案" : "模型生成完成"}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-gray-500">
                      {invocation.username ?? "未知账户"}
                      {invocation.goal_title ? ` · ${invocation.goal_title}` : ""}
                      {invocation.variant_id ? " · 实验变体" : ""}
                    </div>
                  </div>
                  <div className="text-right text-xs text-gray-500">
                    <div>{invocation.latency_ms} ms</div>
                    <div>{dateTime(invocation.created_at, user?.timezone ?? "Asia/Shanghai")}</div>
                  </div>
                  <span className="hidden text-[11px] font-semibold text-indigo-600 opacity-70 transition group-hover:opacity-100 sm:block">{busy === `trace:${invocation.trace_id}` ? "读取中…" : "查看详情 →"}</span>
                </button>
              ))}
              {filteredInvocations.length > traceLimit && <button type="button" onClick={() => setTraceLimit((current) => current + 20)} className="min-h-11 w-full rounded-xl border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50">查看更多记录</button>}
            </div>
          )}
        </section>}
      {user?.is_admin && selectedGateway && (
        <GatewayDetailsModal
          circuit={selectedGateway}
          onClose={() => setSelectedGateway(null)}
        />
      )}

      {view === "traces" && selectedTrace && (
        <TraceDetailsModal
          trace={selectedTrace}
          onClose={() => setSelectedTrace(null)}
        />
      )}
    </div>
  );
}
