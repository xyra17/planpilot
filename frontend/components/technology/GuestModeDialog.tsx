"use client";

import { Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";

export function GuestModeDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="dialog-backdrop knowledge-demo-intro-backdrop knowledge-reference-page" onMouseDown={onClose}>
      <section
        ref={dialogRef}
        className="app-dialog knowledge-demo-intro"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guest-mode-title"
        aria-describedby="guest-mode-description"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="knowledge-demo-intro-close" aria-label="关闭" onClick={onClose}><X size={19} /></button>
        <div className="knowledge-demo-intro-heading">
          <span className="knowledge-demo-intro-icon"><Sparkles size={21} /></span>
          <div>
            <h2 id="guest-mode-title">访客体验</h2>
            <p>先看看一个完整的个人工作台</p>
          </div>
        </div>
        <div className="knowledge-guest-gate-message" id="guest-mode-description">
          <strong>页面展示的是一组体验数据</strong>
          <span className="knowledge-guest-gate-copy">
            <span>跟进事项、任务、工作记录、资料与 AI 助手互相关联；</span>
            <span>登录后将使用你自己的真实数据。</span>
          </span>
        </div>
        <footer>
          <button type="button" className="knowledge-guest-gate-dismiss" onClick={onClose}>继续体验</button>
          <div>
            <Link href="/register" className="knowledge-guest-gate-register">注册</Link>
            <Link href="/login" className="knowledge-guest-gate-login">登录</Link>
          </div>
        </footer>
      </section>
    </div>
  );
}
