"use client";

import { useState } from "react";
import { api } from "@/lib/api";

type Snapshot = {
  metrics: Record<string, { requests: number; average_latency_ms: number | null }>;
  usage: Record<string, { reported_tokens: number; metered_requests: number; failure_rate: number }>;
};

export function ModelUsage() {
  const [data, setData] = useState<Snapshot>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setLoading(true);
    setError(false);
    try {
      const next = await api.get<Snapshot>("/health/ai");
      if (!next.metrics || !next.usage) throw new Error();
      setData(next);
    } catch { setError(true); }
    finally { setLoading(false); }
  }
  return <details className="mt-4 border-t border-gray-100 text-xs text-gray-600" onToggle={event => {
    if (event.currentTarget.open && !data && !loading) void load();
  }}>
    <summary className="cursor-pointer py-3 text-sm font-medium text-gray-900">模型用量与响应时间</summary>
    <div className="flex items-center justify-between gap-3">
      <p>仅统计当前 API 进程启动后的调用。Token 仅计入模型返回用量的请求。</p>
      <button type="button" className="min-h-10 shrink-0 px-2 font-medium text-cyan-700" disabled={loading} onClick={load}>{loading ? "读取中…" : error ? "重试" : "刷新"}</button>
    </div>
    {error && <p role="alert">暂时无法读取最新统计。</p>}
    {data && Object.entries(data.metrics).map(([route, row]) => {
      const usage = data.usage[route];
      if (!usage || (route === "pro" && !row.requests)) return null;
      return <dl key={route} className="grid grid-cols-2 gap-3 border-b border-gray-100 py-3 tabular-nums sm:grid-cols-5">
        <div className="col-span-2 font-semibold text-gray-900 sm:col-span-1"><dt className="sr-only">调用路径</dt><dd>{route==="local" ? "本机" : route==="flash" ? "云端常规" : "云端高级"}</dd></div>
        <div><dt>调用次数</dt><dd>{row.requests}</dd></div>
        <div><dt>平均耗时</dt><dd>{row.average_latency_ms == null ? "—" : row.average_latency_ms+" ms"}</dd></div>
        <div><dt>失败率</dt><dd>{row.requests ? (usage.failure_rate*100).toFixed(1)+"%" : "—"}</dd></div>
        <div><dt>Token 用量</dt><dd>{usage.metered_requests ? usage.reported_tokens.toLocaleString("zh-CN")+" · "+usage.metered_requests+" 次上报" : "暂无上报"}</dd></div>
      </dl>;
    })}
  </details>;
}
