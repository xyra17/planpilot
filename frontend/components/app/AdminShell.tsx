"use client";

import { ArrowLeft, Blocks, Database, Menu, ScrollText, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import { AppBrand } from "./AppBrand";
import { AppProviders } from "./AppProviders";
import { AuthBoundary } from "./AuthBoundary";

const ADMIN_NAV = [
  {
    href: "/admin/gateway",
    label: "模型与连接",
    title: "模型与连接",
    description: "配置对话和知识检索模型，检查连接与调用状态。",
    icon: Blocks,
  },
  {
    href: "/admin/traces",
    label: "调用记录",
    title: "调用记录",
    description: "查看模型响应时间和失败原因，不显示原始提问。",
    icon: ScrollText,
  },
  {
    href: "/admin/storage",
    label: "文件存储",
    title: "文件存储",
    description: "检查本机文件的使用情况，确认后再清理。",
    icon: Database,
  },
];

export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => setMobileOpen(false), [pathname]);
  const currentPage = ADMIN_NAV.find(item => item.href === pathname) ?? ADMIN_NAV[0];
  const CurrentPageIcon = currentPage.icon;

  const navigation = (
    <>
      <div className="pp-admin-brand"><AppBrand href="/admin/gateway" /><button className="pp-icon-button pp-mobile-only" aria-label="关闭管理后台导航" onClick={() => setMobileOpen(false)}><X size={18} /></button></div>
      <div className="pp-admin-badge"><ShieldCheck size={14} />管理后台</div>
      <nav className="pp-admin-nav" aria-label="管理后台导航">
        {ADMIN_NAV.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={currentPage.href === href ? "page" : undefined}
            className={cn(currentPage.href === href && "is-active")}
          >
            <Icon size={17} /><span>{label}</span>
          </Link>
        ))}
      </nav>
      <div className="pp-admin-sidebar-bottom"><Link href="/studio/work"><ArrowLeft size={16} />返回工作台</Link></div>
    </>
  );

  return (
    <AppProviders>
      <AuthBoundary requireAdmin>
        <div className="pp-admin-shell">
          <aside className="pp-admin-sidebar">{navigation}</aside>
          {mobileOpen && <div className="pp-mobile-scrim" onClick={() => setMobileOpen(false)} />}
          {mobileOpen && <aside className="pp-admin-mobile-drawer is-open">{navigation}</aside>}
          <div className="pp-admin-column">
            <header className="pp-admin-topbar pp-admin-mobile-topbar">
              <button
                className="pp-icon-button pp-mobile-only"
                aria-label="打开管理后台导航"
                onClick={() => setMobileOpen(true)}
              >
                <Menu size={19} />
              </button>
              <span className="pp-admin-mobile-current"><CurrentPageIcon size={17} /><strong>{currentPage.label}</strong></span>
            </header>
            <main className="pp-admin-main">
              <header
                key={currentPage.href}
                className="pp-admin-page-heading"
                data-page={currentPage.href.split("/").pop()}
              >
                <div className="pp-admin-page-identity">
                  <span className="pp-admin-page-icon" aria-hidden="true"><CurrentPageIcon size={21} /></span>
                  <div>
                    <h1>{currentPage.title}</h1>
                    <p>{currentPage.description}</p>
                  </div>
                </div>
                <div id="pp-admin-heading-actions" className="pp-admin-heading-actions" aria-label="页面操作" />
              </header>
              {children}
            </main>
          </div>
        </div>
      </AuthBoundary>
    </AppProviders>
  );
}
