"use client";

import { BriefcaseBusiness, Download, FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { parseWorkspaceGuidance } from "@/lib/technology/workspaceGuidance";
import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

export function WorkspaceGuidanceSettings() {
  const { active, guidance, profiles, select, add } = useWorkspaceGuidance();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const importer = useRef<HTMLInputElement>(null);

  async function importProfile(file?: File) {
    if (!file) return;
    setError("");
    setMessage("");
    try {
      if (file.size > 150000) throw new Error("岗位配置文件过大");
      const next = parseWorkspaceGuidance(await file.text());
      add(next);
      setMessage(`已应用「${next.name}」`);
    } catch (reason) {
      setError(reason instanceof SyntaxError ? "无法读取岗位配置，请选择 JSON 文件"
        : reason instanceof Error ? reason.message : "导入失败，请重试");
    }
  }

  function exportProfile() {
    const blob = new Blob([JSON.stringify({ version: 1, guidance }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${guidance.name.replace(/[\\/:*?"<>|]/g, "-")}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section id="settings-guidance" className="settings-card settings-task-card guidance-settings-card">
      <header className="settings-section-head">
        <span><BriefcaseBusiness size={17} /></span>
        <div><h2>岗位引导</h2><p>一键更换各模块的示例、记录模板和 AI 提问。配置保存在当前设备，按账号区分。</p></div>
      </header>
      {Object.entries(profiles).map(([id, profile]) => (
        <div className="setting-row setting-row-grid" key={id}>
          <div className="setting-copy"><span>{profile.name}</span><small>{profile.description}</small></div>
          <div className="setting-action">
            <button type="button" disabled={active === id} aria-label={active === id ? `正在使用 ${profile.name}` : `应用 ${profile.name}`}
              onClick={() => { select(id); setError(""); setMessage(`已应用「${profile.name}」`); }}>
              {active === id ? "使用中" : "应用"}
            </button>
          </div>
        </div>
      ))}
      <div className="setting-row setting-row-grid guidance-file-row">
        <div className="setting-copy"><span>自定义岗位配置</span><small>导出当前配置，修改岗位名称与引导内容，再导入即可使用。</small></div>
        <div className="setting-action">
          <input type="file" accept=".json,application/json" hidden ref={importer}
            onChange={(event) => { void importProfile(event.target.files?.[0]); event.target.value = ""; }} />
          <button type="button" onClick={() => importer.current?.click()}><FileUp size={14} />导入配置</button>
          <button type="button" onClick={exportProfile}><Download size={14} />导出配置</button>
        </div>
      </div>
      {message && <p className="guidance-settings-feedback" role="status">{message}</p>}
      {error && <p className="guidance-settings-feedback" role="alert">{error}</p>}
    </section>
  );
}
