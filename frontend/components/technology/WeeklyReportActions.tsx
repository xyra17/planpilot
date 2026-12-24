"use client";

import { useState } from "react";
import { Copy, Download } from "lucide-react";

export const WEEKLY_REPORT_HEADING = "## 工作周报草稿";

export function WeeklyReportActions({ content, onNotice }: { content: string; onNotice: (notice: string) => void }) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [heading, ...sections] = content.split(/\n\n(?=### )/);
  const title = (section: string) => section.slice(4).split("\n", 1)[0];
  const selected = sections.filter((section) => !excluded.includes(title(section)));
  const report = [heading, ...selected].join("\n\n");

  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(report.replace(/^#{2,3} /gm, "").replace(/\[([^\n]+?)\]\(\/studio\/work\/[^\s)]+\)/g, "$1"));
      onNotice("已复制所选周报内容");
    } catch {
      setError("无法复制，可使用导出 Markdown 保存。");
    }
  }

  function exportMarkdown() {
    const url = URL.createObjectURL(new Blob([report], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    const date = heading.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    link.download = date ? `工作周报-${date}.md` : "工作周报.md";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotice("已导出所选周报内容");
  }

  return (
    <>
      <button type="button" disabled={!selected.length} onClick={() => void copy()}><Copy size={13} /> 复制周报</button>
      <details>
        <summary>更多</summary>
        <fieldset>
          <legend>选择要复制或导出的内容</legend>
          {sections.map((section) => {
            const name = title(section);
            return <label key={name} className="block"><input type="checkbox" checked={!excluded.includes(name)} onChange={(event) => setExcluded((current) => event.target.checked ? current.filter((item) => item !== name) : [...current, name])} /> {name}</label>;
          })}
          <button type="button" disabled={!selected.length} onClick={exportMarkdown}><Download size={13} /> 导出 Markdown</button>
        </fieldset>
      </details>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
