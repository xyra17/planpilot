"use client";

import { AlertTriangle, CheckCircle2, Cloud, Cpu, Database, Loader2, PlugZap, Save, ShieldCheck } from "lucide-react";
import { ModelUsage } from "./ModelUsage";
import { useCallback, useEffect, useMemo, useState } from "react";

import { agentControlApi, type ModelProbeResult, type RuntimeModelSettings } from "@/lib/agent-control-api";
import { cn } from "@/lib/utils";

type Provider = RuntimeModelSettings["cloud_provider"];
type FormState = Omit<RuntimeModelSettings, "local_api_key_configured" | "cloud_api_key_configured" | "embedding_api_key_configured" | "updated_at" | "updated_by"> & {
  local_api_key: string;
  cloud_api_key: string;
  embedding_api_key: string;
};

function ollamaBaseUrl() {
  return window.planpilotDesktop ? "http://127.0.0.1:11434/v1" : "http://host.docker.internal:11434/v1";
}

const PROVIDERS: Array<{ id: Provider; label: string; baseUrl: string; routine: string; pro: string }> = [
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", routine: "deepseek-v4-flash", pro: "" },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", routine: "glm-5", pro: "glm-5" },
  { id: "doubao", label: "豆包方舟", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", routine: "doubao-seed-2-0-lite-260215", pro: "doubao-seed-2-0-lite-260215" },
  { id: "custom", label: "自定义", baseUrl: "", routine: "", pro: "" },
];

function toForm(settings: RuntimeModelSettings): FormState {
  return {
    local_enabled: settings.local_enabled,
    local_base_url: settings.local_base_url,
    local_model_name: settings.local_model_name,
    local_max_concurrency: settings.local_max_concurrency,
    cloud_enabled: settings.cloud_enabled,
    cloud_provider: settings.cloud_provider,
    cloud_base_url: settings.cloud_base_url,
    cloud_model_name: settings.cloud_model_name,
    cloud_pro_enabled: settings.cloud_pro_enabled === true,
    cloud_pro_model_name: settings.cloud_pro_model_name,
    cloud_routine_max_concurrency: settings.cloud_routine_max_concurrency,
    cloud_pro_max_concurrency: settings.cloud_pro_max_concurrency,
    embedding_enabled: settings.embedding_enabled,
    embedding_base_url: settings.embedding_base_url,
    embedding_model_name: settings.embedding_model_name,
    embedding_dimensions: settings.embedding_dimensions,
    embedding_max_concurrency: settings.embedding_max_concurrency,
    coach_agent_enabled: settings.coach_agent_enabled,
    local_api_key: "",
    cloud_api_key: "",
    embedding_api_key: "",
  };
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={cn("relative shrink-0 h-7 w-12 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400", checked ? "bg-cyan-600" : "bg-gray-300")}>
      <span className={cn("absolute top-1 h-5 w-5 rounded-full bg-white shadow-sm transition", checked ? "left-6" : "left-1")} />
    </button>
  );
}

function Field({ label, value, onChange, placeholder, type = "text", hint }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string; type?: string; hint?: string }) {
  return (
    <label className="grid gap-1.5 text-xs font-medium text-gray-700">
      <span className="leading-5">{label}{hint && <span className="ml-2 font-normal text-gray-400"> {hint}</span>}</span>
      <input type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none transition placeholder:text-gray-400 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100" />
    </label>
  );
}

function ConcurrencyField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="grid gap-1.5 text-xs font-medium text-gray-700">
      <span>{label}</span>
      <input
        aria-label={label}
        type="number"
        min={1}
        max={32}
        value={value}
        onChange={(event) => onChange(Math.max(1, Math.min(32, Number(event.target.value) || 1)))}
        className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-900 outline-none transition focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100"
      />
    </label>
  );
}

export function ModelRuntimeSettings({ onSaved }: { onSaved?: () => void }) {
  const [saved, setSaved] = useState<RuntimeModelSettings | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | "probe" | null>("load");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [probes, setProbes] = useState<ModelProbeResult[]>([]);
  const settingsReady = Boolean(form && saved);

  const loadSettings = useCallback(async () => {
    setBusy("load"); setMessage(null);
    await agentControlApi.getRuntimeModelSettings()
      .then((settings) => { setSaved(settings); setForm(toForm(settings)); })
      .catch((error) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "模型配置加载失败" }))
      .finally(() => setBusy(null));
  }, []);
  useEffect(() => { void loadSettings(); }, [loadSettings]);

  useEffect(() => {
    if (!settingsReady) return;
    const revealSection = () => {
      const id = window.location.hash.slice(1);
      if (id !== "embedding-model-settings" && id !== "model-runtime-settings") return;
      const section = document.getElementById(id);
      section?.scrollIntoView({ block: "start" });
      section?.focus({ preventScroll: true });
    };
    revealSection();
    window.addEventListener("hashchange", revealSection);
    return () => window.removeEventListener("hashchange", revealSection);
  }, [settingsReady]);

  const changed = useMemo(() => Boolean(saved && form && JSON.stringify(toForm(saved)) !== JSON.stringify({ ...form, local_api_key: "", cloud_api_key: "", embedding_api_key: "" })) || Boolean(form?.local_api_key || form?.cloud_api_key || form?.embedding_api_key), [form, saved]);
  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => current ? { ...current, [key]: value } : current);

  const selectModelSource = (source: "local" | "api") => {
    setForm((current) => current ? {
      ...current,
      local_enabled: source === "local" || current.local_enabled,
      cloud_enabled: source === "api",
      ...(source === "local" && !current.local_base_url && {
        local_base_url: ollamaBaseUrl(),
        local_model_name: current.local_model_name || "qwen3:14b",
      }),
    } : current);
  };

  const useOllamaPreset = () => {
    setForm((current) => current ? {
      ...current,
      local_enabled: true,
      local_base_url: ollamaBaseUrl(),
      local_model_name: /^https?:\/\/(?:127\.0\.0\.1|localhost|host\.docker\.internal|\[::1\]):11434\/v1\/?$/i.test(current.local_base_url)
        && current.local_model_name.trim() ? current.local_model_name.trim() : "qwen3:14b",
      local_api_key: "",
      cloud_enabled: false,
      embedding_enabled: true,
      embedding_base_url: ollamaBaseUrl(),
      embedding_model_name: "qwen3-embedding:0.6b",
      embedding_api_key: "",
    } : current);
  };

  const chooseProvider = (provider: Provider) => {
    const preset = PROVIDERS.find((item) => item.id === provider)!;
    setForm((current) => current ? {
      ...current,
      cloud_provider: provider,
      cloud_base_url: preset.baseUrl || current.cloud_base_url,
      cloud_model_name: preset.routine || current.cloud_model_name,
      cloud_pro_enabled: provider === current.cloud_provider && current.cloud_pro_enabled,
      cloud_pro_model_name: preset.pro,
    } : current);
  };

  const save = async () => {
    if (!form) return;
    setBusy("save"); setMessage(null);
    try {
      const next = await agentControlApi.updateRuntimeModelSettings({ ...form, clear_local_api_key: false, clear_cloud_api_key: false, clear_embedding_api_key: false });
      setSaved(next); setForm(toForm(next)); setProbes([]); onSaved?.(); setMessage({ tone: "success", text: "模型配置已加密保存，新的 API 与 Worker 调用会立即使用。" });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "保存失败" });
    } finally { setBusy(null); }
  };

  const probe = async () => {
    setBusy("probe"); setMessage(null);
    try {
      const result = await agentControlApi.probeRuntimeModels();
      setProbes(result);
      setMessage({ tone: result.every((item) => !item.configured || item.reachable) ? "success" : "error", text: "连接检查完成。" });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "连接检查失败" });
    } finally { setBusy(null); }
  };

  if (busy === "load") return <section className="pp-admin-panel rounded-3xl border border-gray-100 bg-white p-6"><div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={17} className="animate-spin" />正在加载模型运行配置…</div></section>;

  if (!form || !saved) return <section className="pp-admin-panel rounded-3xl p-6"><h2 className="text-base font-semibold text-gray-900">模型配置暂时无法加载</h2><p role="alert" className="mt-2 text-sm text-gray-600">{message?.text || "请稍后重试。"}</p><button type="button" onClick={() => void loadSettings()} className="mt-4 min-h-11 rounded-xl border border-gray-200 px-4 text-sm font-medium">重新加载模型配置</button></section>;

  return (
    <section id="model-runtime-settings" tabIndex={-1} aria-label="模型运行配置" className="pp-admin-panel pp-admin-panel-cyan scroll-mt-6 rounded-3xl border border-gray-100 bg-white p-5 shadow-[var(--shadow-xs)]">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div><div className="flex items-center gap-2"><ShieldCheck size={18} className="text-cyan-600" /><h2 className="text-base font-semibold text-gray-900">模型运行配置</h2></div><p className="mt-1 max-w-3xl text-xs leading-5 text-gray-500">保存后对新请求生效，已保存的密钥不会显示。</p></div>
        <span className="shrink-0 rounded-full bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-700">{changed ? "有未保存的更改" : "全局配置"}</span>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="选择生成模型来源">
            <button type="button" aria-pressed={form.local_enabled && !form.cloud_enabled} disabled={Boolean(busy)}
              onClick={() => selectModelSource("local")} className={cn("inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-sm font-semibold", form.local_enabled && !form.cloud_enabled ? "border-cyan-600 bg-cyan-50 text-cyan-800" : "border-gray-200 text-gray-700")}>
              <Cpu size={16} aria-hidden="true" />仅本机
            </button>
            <button type="button" aria-pressed={form.cloud_enabled} disabled={Boolean(busy)}
              onClick={() => selectModelSource("api")} className={cn("inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-sm font-semibold", form.cloud_enabled ? "border-cyan-600 bg-cyan-50 text-cyan-800" : "border-gray-200 text-gray-700")}>
              <Cloud size={16} aria-hidden="true" />使用 API
            </button>
          </div>
          <p className="mt-2 text-xs text-gray-500">{form.cloud_enabled ? "云端模型已启用，知识检索可单独配置。" : form.local_enabled ? "对话和计划使用本机模型，知识检索可单独配置。" : "请选择生成模型来源。"}</p>
        </div>
        <button type="button" disabled={Boolean(busy)} onClick={useOllamaPreset} className="min-h-10 rounded-xl border border-gray-200 px-3 text-sm font-semibold text-gray-700 hover:border-cyan-300">
          使用本机 Ollama 配置
        </button>
      </div>



      <div className="pp-model-groups mt-4 grid gap-4">
        <div className="rounded-2xl border border-gray-200 p-4">
          <div className="flex items-center justify-between gap-4"><div className="flex items-center gap-2"><Cpu size={17} className="text-violet-600" /><div><h3 className="text-sm font-semibold text-gray-900">本机生成模型</h3><p className="text-xs text-gray-500">{form.cloud_enabled ? "普通问答在本机处理，复杂问答在云端不可用时可回退到本机。" : "用于对话、计划、工作记录待办提取和周报起草。"}</p></div></div><Toggle checked={form.local_enabled} onChange={(value) => update("local_enabled", value)} label="启用本机 Qwen" /></div>
          <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1fr_10rem]"><Field label="OpenAI-compatible Base URL" value={form.local_base_url} onChange={(value) => update("local_base_url", value)} /><Field label="模型名" value={form.local_model_name} onChange={(value) => update("local_model_name", value)} /><ConcurrencyField label="对话并发上限" value={form.local_max_concurrency} onChange={(value) => update("local_max_concurrency", value)} /></div>
        </div>

        <div className="rounded-2xl border border-gray-200 p-4">
          <div className="flex items-center justify-between gap-4"><div className="flex items-center gap-2"><Cloud size={17} className="text-cyan-600" /><div><h3 className="text-sm font-semibold text-gray-900">云端生成模型</h3><p className="text-xs text-gray-500">用于复杂问答、计划生成和评分。</p></div></div><Toggle checked={form.cloud_enabled} onChange={(value) => update("cloud_enabled", value)} label="启用云端模型" /></div>
          {form.cloud_enabled && <>
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="云端模型供应商">{PROVIDERS.map((provider) => <button key={provider.id} type="button" onClick={() => chooseProvider(provider.id)} className={cn("rounded-full border px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", form.cloud_provider === provider.id ? "border-cyan-600 bg-cyan-600 text-white" : "border-gray-200 bg-white text-gray-600 hover:border-cyan-300 hover:text-cyan-700")}>{provider.label}</button>)}</div>
          {form.cloud_provider === "deepseek" && (
            <div className="mt-4 flex items-center justify-between gap-4 border-y border-gray-100 py-3" data-testid="deepseek-pro-setting">
              <div>
                <h4 className="text-sm font-semibold text-gray-900">允许使用 DeepSeek Pro</h4>
                <p className="mt-1 text-xs leading-5 text-gray-500">
                  {form.cloud_pro_enabled
                    ? "复杂问答、规划和评分优先使用 Pro，普通云端问答仍用 Flash。"
                    : "所有 DeepSeek 请求都使用 Flash。"}
                </p>
              </div>
              <Toggle label="允许使用 DeepSeek Pro" checked={form.cloud_pro_enabled} onChange={value => update("cloud_pro_enabled", value)} />
            </div>
          )}
          <div className="mt-4 grid gap-3 lg:grid-cols-2"><Field label="Base URL" value={form.cloud_base_url} onChange={(value) => update("cloud_base_url", value)} placeholder="https://…" /><Field label="API Key" type="password" value={form.cloud_api_key} onChange={(value) => update("cloud_api_key", value)} placeholder={saved.cloud_api_key_configured ? "已保存；留空保持不变" : "输入 API Key"} hint="密钥只写入后端加密文件，不会回显。" />{form.cloud_provider === "deepseek" ? <div className="text-xs text-gray-500">日常模型<p className="mt-2 text-sm font-medium text-gray-900">deepseek-v4-flash</p></div> : <><Field label="日常/结构化模型名" value={form.cloud_model_name} onChange={(value) => update("cloud_model_name", value)} /><Field label="高质量模型名" value={form.cloud_pro_model_name} onChange={(value) => update("cloud_pro_model_name", value)} /></>}<ConcurrencyField label="任务模型并发上限" value={form.cloud_routine_max_concurrency} onChange={(value) => update("cloud_routine_max_concurrency", value)} />{(form.cloud_provider !== "deepseek" || form.cloud_pro_enabled) && <ConcurrencyField label={form.cloud_provider === "deepseek" ? "Pro 并发上限" : "安全判断并发上限"} value={form.cloud_pro_max_concurrency} onChange={(value) => update("cloud_pro_max_concurrency", value)} />}</div>
          </>}
        </div>

        <div id="embedding-model-settings" tabIndex={-1} aria-label="知识库 Embedding 配置" className="scroll-mt-6 rounded-2xl border border-gray-200 p-4">
          <div className="flex items-center justify-between gap-4"><div className="flex items-center gap-2"><Database size={17} className="text-emerald-600" /><div><h3 className="text-sm font-semibold text-gray-900">知识库 Embedding</h3><p className="text-xs text-gray-500">将资料转换为可检索的向量，帮助查找相关内容。需使用 1024 维模型。</p></div></div><Toggle checked={form.embedding_enabled} onChange={(value) => update("embedding_enabled", value)} label="启用知识库 Embedding" /></div>
          <div className="mt-4 grid gap-3 lg:grid-cols-2"><Field label="Embedding Base URL" value={form.embedding_base_url} onChange={(value) => update("embedding_base_url", value)} /><Field label="Embedding 模型名" value={form.embedding_model_name} onChange={(value) => update("embedding_model_name", value)} /><Field label="API Key（本地服务可留空）" type="password" value={form.embedding_api_key} onChange={(value) => update("embedding_api_key", value)} placeholder={saved.embedding_api_key_configured ? "已保存；留空保持不变" : "local"} /><ConcurrencyField label="知识检索并发上限" value={form.embedding_max_concurrency} onChange={(value) => update("embedding_max_concurrency", value)} /></div>
        </div>
      </div>

      <details className="mt-4 border-b border-gray-100 pb-4 text-sm text-gray-600"><summary className="cursor-pointer font-medium text-gray-700">如何设置并发上限？</summary><p className="mt-2 leading-6">并发上限表示 PlanPilot 同时发送的请求数。本地模型可从较小的值开始；云端模型需结合账号限流和费用设置。保存后对新请求生效。</p></details>
      <ModelUsage />
      {probes.length > 0 && <div className="mt-4 grid gap-2 sm:grid-cols-3">{probes.map((item) => <div key={item.target} className={cn("rounded-xl border px-3 py-2 text-xs", item.reachable && item.model_match ? "border-emerald-200 bg-emerald-50 text-emerald-700" : item.configured ? "border-amber-200 bg-amber-50 text-amber-700" : "border-gray-200 bg-gray-50 text-gray-500")}><div className="flex items-center gap-1.5 font-semibold">{item.reachable && item.model_match ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}{item.target === "local" ? "本机模型" : item.target === "cloud" ? "云端模型" : item.target === "pro" ? "DeepSeek Pro" : "Embedding"}</div><p className="mt-1 truncate">{item.detail}{item.reachable && !item.model_match ? "，模型名未在列表中" : ""}</p></div>)}</div>}
      {message && <div role="status" className={cn("mt-4 rounded-xl px-3 py-2 text-xs", message.tone === "success" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700")}>{message.text}</div>}
      <div className="mt-5 flex flex-wrap justify-end gap-2"><button type="button" onClick={probe} disabled={Boolean(busy)} className="inline-flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-sm font-semibold text-gray-700 transition hover:border-cyan-300 hover:text-cyan-700 disabled:opacity-50">{busy === "probe" ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}检查已保存连接</button><button type="button" onClick={save} disabled={Boolean(busy) || !changed} className="inline-flex h-10 items-center gap-2 rounded-xl bg-gray-950 px-4 text-sm font-semibold text-white transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:opacity-40">{busy === "save" ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}保存并切换</button></div>
    </section>
  );
}
