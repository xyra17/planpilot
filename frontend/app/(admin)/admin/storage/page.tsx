"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleCheck, Files, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";

type Preview = { scanned: number; referenced: number; orphaned: number; deleted: number; bytes_reclaimed: number };
type CleanupMode = "immediate" | "scheduled";

export default function AdminStoragePage() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmation, setConfirmation] = useState<CleanupMode | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setPreview(await api.get<Preview>("/api/v1/admin/storage/gc/preview")); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "文件预览加载失败，请稍后重试。"); setPreview(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async () => {
    if (!confirmation || busy) return;
    const mode = confirmation;
    setBusy(true); setMessage(""); setError("");
    try {
      const result = await api.post<Preview>("/api/v1/admin/storage/gc", { mode, ...(mode === "scheduled" ? { run_at: new Date(Date.now() + 60_000).toISOString() } : {}) });
      setMessage(mode === "immediate" ? `已清理 ${result.deleted} 个文件，释放 ${(result.bytes_reclaimed / 1024 / 1024).toFixed(1)} MB 空间。` : "已安排清理，将在 1 分钟后执行。执行时会再次检查文件是否仍可清理。");
      setConfirmation(null);
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "清理未完成，请重试。"); setConfirmation(null); }
    finally { setBusy(false); }
  };
  const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-sm font-medium text-gray-700 transition hover:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40";

  return <div className="mx-auto w-full max-w-7xl px-5 pb-8 sm:px-8"><section className="pp-admin-panel border rounded-3xl p-5">
    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
      <div><div className="flex items-center gap-2"><Files size={18} className="text-[var(--accent)]" /><h2 className="text-base font-semibold text-gray-900">清理未使用的文件</h2></div><p className="mt-2 max-w-2xl text-sm leading-6 text-gray-500">仅列出上传超过 48 小时且已无引用的文件。</p></div>
      <button disabled={busy || loading} onClick={() => void load()} className={button}>{loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}刷新预览</button>
    </div>
    {loading && <p role="status" className="py-10 text-center text-sm text-gray-500">正在检查文件使用情况…</p>}
    {error && <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"><p>{error}</p><button disabled={loading || busy} onClick={() => void load()} className="mt-2 min-h-11 font-semibold underline">重新加载文件预览</button></div>}
    {preview && !loading && <>
      <dl className="pp-admin-metrics my-5 grid gap-3 sm:grid-cols-3">{[["已扫描文件", preview.scanned], ["仍在使用", preview.referenced], ["可清理文件", preview.orphaned]].map(([label, value]) => <div key={label}><dt className="text-sm text-gray-500">{label}</dt><dd className="mt-2 text-2xl font-semibold tabular-nums text-gray-900">{value}<span className="ml-2 text-xs font-normal text-gray-500">个</span></dd></div>)}</dl>
      {preview.orphaned === 0 ? <div className="pp-admin-empty"><CircleCheck size={30} /><h3 className="text-sm font-semibold text-gray-900">当前无需清理</h3><p className="mt-1 text-sm text-gray-500">没有符合清理条件的文件。</p></div> : <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><p className="text-sm text-gray-600">有 {preview.orphaned} 个文件符合清理条件，删除后无法恢复。</p><div className="flex shrink-0 flex-wrap gap-2"><button disabled={busy} onClick={() => setConfirmation("scheduled")} className={button}>1 分钟后清理</button><button disabled={busy} onClick={() => setConfirmation("immediate")} className={`${button} !border-red-200 !text-red-700 hover:!bg-red-50`}><Trash2 size={15} />立即清理</button></div></div>}
    </>}
    {message && <p role="status" className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">{message}</p>}
    <Dialog open={confirmation !== null} onOpenChange={(open) => { if (!open && !busy) setConfirmation(null); }}><DialogContent className="w-[calc(100%-2rem)] rounded-2xl bg-white text-gray-900" onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}>
      <DialogTitle>{confirmation === "scheduled" ? "安排文件清理？" : "确认清理这些文件？"}</DialogTitle>
      <DialogDescription className="leading-6 text-gray-600">预览中有 {preview?.orphaned ?? 0} 个符合条件的文件。{confirmation === "scheduled" ? "将在确认后 1 分钟执行。" : "确认后立即执行。"}执行时会再次检查引用和上传时间，删除后无法恢复。</DialogDescription>
      <DialogFooter className="gap-2"><button disabled={busy} onClick={() => setConfirmation(null)} className={button}>取消</button><button disabled={busy} onClick={() => void run()} className="min-h-11 rounded-xl bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">{busy ? "正在提交…" : confirmation === "scheduled" ? "确认安排清理" : "确认删除文件"}</button></DialogFooter>
    </DialogContent></Dialog>
  </section></div>;
}
