"use client";

import { ArrowLeft, BookOpen, ChevronRight, ExternalLink, FileText, Folder, FolderOpen, LoaderCircle, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ImaFile, ImaItem, ImaPage, ImaRequest } from "@/types/planpilot-desktop";

type ImaOperation =
  | { action: "libraries"; query: string; cursor?: string }
  | { action: "entries"; libraryId: string; folderId?: string; cursor?: string }
  | { action: "read"; mediaId: string; title: string; mediaType: number };
type BrowseLocation = { library: ImaItem | null; folders: ImaItem[] };

const ROOT: BrowseLocation = { library: null, folders: [] };
const IMPORTABLE = new Set([0, 1, 3, 4, 5, 7, 11, 13]);

export function ImaImportDialog({ onClose, onFiles }: { onClose: () => void; onFiles: (files: File[]) => void }) {
  const [clientId, setClientId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [location, setLocation] = useState(ROOT);
  const [page, setPage] = useState<ImaPage | null>(null);
  const [selected, setSelected] = useState<ImaItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = useRef(false);
  const path = location.library ? [location.library, ...location.folders] : [];

  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  async function request<T extends ImaPage | ImaFile>(operation: ImaOperation) {
    if (!window.planpilotDesktop?.readIma) throw new Error("请在新版 PlanPilot 桌面应用中连接 ima");
    const input: ImaRequest = { clientId: clientId.trim(), apiKey: apiKey.trim(), ...operation };
    const result = await window.planpilotDesktop.readIma(input);
    if ("error" in result) throw new Error(result.error);
    return result.data as T;
  }

  async function browse(next: BrowseLocation, more = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    const cursor = more ? page?.cursor : undefined;
    try {
      const result = await request<ImaPage>(next.library
        ? { action: "entries", libraryId: next.library.id, folderId: next.folders.at(-1)?.id, cursor }
        : { action: "libraries", query: more ? submittedQuery : query, cursor });
      if (!open.current) return;
      setPage({ ...result, items: more ? [...(page?.items ?? []), ...result.items] : result.items });
      setLocation(next);
      if (!next.library && !more) setSubmittedQuery(query);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取 ima，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function queueFiles() {
    if (busy || !selected.length) return;
    setBusy(true);
    setError("");
    const files = [];
    try {
      for (const item of selected) {
        const data = await request<ImaFile>({ action: "read", mediaId: item.id, title: item.title, mediaType: item.type });
        if (!open.current) return;
        files.push(new File([data.bytes], data.name));
      }
      onFiles(files);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取所选原文");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <section className="app-dialog knowledge-import-dialog knowledge-url-dialog knowledge-ima-dialog"
        role="dialog" aria-modal="true" aria-labelledby="ima-import-title" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <span className="knowledge-import-header-icon"><BookOpen size={20} /></span>
          <div><h2 id="ima-import-title">从 ima 导入</h2><p>选择原文加入上传队列，再确认归档位置。</p></div>
          <button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>
        {!page ? (
          <form id="ima-credentials" className="knowledge-import-source-card" onSubmit={(event) => { event.preventDefault(); void browse(ROOT); }}>
            <div className="knowledge-url-fields">
              <a className="knowledge-ima-authorization" href="https://ima.qq.com/agent-interface" target="_blank" rel="noreferrer">
                打开 ima 官方授权页 <ExternalLink size={13} aria-hidden="true" />
              </a>
              <label>Client ID<input autoFocus required disabled={busy} autoComplete="off" maxLength={512} value={clientId} onChange={(event) => setClientId(event.target.value)} /></label>
              <label>API Key<input required disabled={busy} type="password" autoComplete="off" maxLength={512} value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>
            </div>
          </form>
        ) : (
          <section className="knowledge-ima-browser" aria-label="ima 知识库浏览" aria-busy={busy}>
            <div className="knowledge-ima-location">
              {location.library && <button type="button" aria-label="上一级" disabled={busy} onClick={() => void browse(location.folders.length
                ? { ...location, folders: location.folders.slice(0, -1) } : ROOT)}><ArrowLeft size={15} aria-hidden="true" /></button>}
              <nav className="knowledge-ima-path" aria-label="当前目录">
                {path.length ? <ol>
                  {path.map((item, index) => (
                    <li key={item.id} aria-current={index === path.length - 1 ? "location" : undefined}>
                      {index !== 0 && <ChevronRight size={13} aria-hidden="true" />}
                      <span>{item.title}</span>
                    </li>
                  ))}
                </ol> : <strong>ima 知识库</strong>}
              </nav>
            </div>
            {!location.library && (
              <form className="knowledge-ima-search" onSubmit={(event) => { event.preventDefault(); void browse(ROOT); }}>
                <label>
                  <Search size={15} aria-hidden="true" />
                  <input aria-label="按名称查找知识库" placeholder="输入知识库名称" value={query} maxLength={150}
                    onChange={(event) => setQuery(event.target.value)} />
                </label>
                <button type="submit" disabled={busy}>查找知识库</button>
              </form>
            )}
            {page.items.length > 0 ? <ul className="knowledge-ima-items">
              {page.items.map((item) => (
                <li key={item.id}>
                  {item.type === 99
                    ? <button type="button" disabled={busy} onClick={() => void browse(location.library
                      ? { ...location, folders: [...location.folders, item] } : { library: item, folders: [] })}>
                      <span className="knowledge-ima-item-icon">{location.library ? <Folder size={16} aria-hidden="true" /> : <BookOpen size={16} aria-hidden="true" />}</span>
                      <span>{item.title}</span>
                      <ChevronRight className="knowledge-ima-item-chevron" size={15} aria-hidden="true" />
                    </button>
                    : <label>
                      <span className="knowledge-ima-item-icon"><FileText size={16} aria-hidden="true" /></span>
                      <span>{item.title}{!IMPORTABLE.has(item.type) && <small>可在 ima 中查看</small>}</span>
                      <input type="checkbox" disabled={busy || !IMPORTABLE.has(item.type) || (selected.length >= 5 && !selected.some((entry) => entry.id === item.id))}
                        checked={selected.some((entry) => entry.id === item.id)}
                        onChange={(event) => setSelected((items) => event.target.checked ? [...items, item] : items.filter((entry) => entry.id !== item.id))} />
                    </label>}
                </li>
              ))}
            </ul> : <div className="knowledge-ima-empty" role="status">
              <span className="knowledge-ima-empty-icon" aria-hidden="true">{location.library ? <FolderOpen size={23} strokeWidth={1.6} /> : <Search size={22} strokeWidth={1.6} />}</span>
              <strong>{location.library ? "此目录暂无资料" : "未找到知识库"}</strong>
              <span>{location.library ? "返回上一级，浏览其他目录。" : "换个名称再试一次。"}</span>
            </div>}
            {page.cursor && <button type="button" className="knowledge-ima-secondary-action" disabled={busy} onClick={() => void browse(location, true)}>加载更多</button>}
          </section>
        )}
        {error && <p role="alert" className="knowledge-ima-error">{error}</p>}
        {page ? (
          <footer className="knowledge-import-footer">
            <span>{selected.length ? `已选 ${selected.length} 份资料` : "可选笔记、PDF 和常用办公文档"}</span>
            <div>
              <button type="button" onClick={onClose}>取消</button>
              <button type="button" className="is-primary" disabled={!selected.length || busy} onClick={() => void queueFiles()}>
                {busy && <LoaderCircle size={14} className="is-spinning" />}加入上传队列
              </button>
            </div>
          </footer>
        ) : (
          <footer className="knowledge-import-footer">
            <span>凭证仅用于本次导入。</span>
            <div><button type="submit" form="ima-credentials" className="is-primary" disabled={busy}>{busy ? "正在连接…" : "连接并查看知识库"}</button></div>
          </footer>
        )}
      </section>
    </div>
  );
}
