"use client";

import { formatDisplayDate } from "@/lib/technology/displayDate";
import { useWorkspaceGuidance } from "@/lib/technology/useWorkspaceGuidance";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  ArrowUpRight,
  Bell,
  Bot,
  BrainCircuit,
  CalendarCheck2,
  CircleAlert,
  FileText,
  Library,
  Menu,
  Search,
  Settings,
  ShieldCheck,
  Target,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PiloCompanion } from "@/components/technology/PiloCompanion";
import { UserAvatar } from "@/components/technology/UserAvatar";
import { useTheme } from "@/components/technology/ThemeProvider";
import { useAuth } from "@/components/technology/AuthProvider";
import { api } from "@/lib/api";
import { productApi } from "@/lib/technology/productApi";
import {
  PRODUCT_DATA_EVENT,
  PRODUCT_STORAGE_KEYS,
  readProductArray,
} from "@/lib/technology/productData";
import { capturePiloCoachTransition } from "@/lib/technology/piloTransition";
import { GUEST_RESOURCES } from "@/lib/technology/guestData";

const NAV_GROUPS = [
  {
    label: "工作安排",
    items: [
      { label: "今日工作", href: "/studio/work", icon: CalendarCheck2, match: "today" },
      { label: "任务跟进", href: "/studio/work/goals", icon: Target, match: "goals" },
    ],
  },
  {
    label: "资料与记录",
    items: [
      { label: "工作资料", href: "/studio/work/knowledge", icon: Library, match: "knowledge" },
      { label: "工作记录", href: "/studio/work/notes", icon: FileText, match: "notes" },
    ],
  },
  {
    label: "智能协助",
    items: [
      { label: "AI 助手", href: "/studio/coach", icon: Bot, match: "coach" },
    ],
  },
];

const BRAND_MARKS = {
  default: "/brand/planpilot-tech.svg",
  notebook: "/brand/planpilot-notebook.svg",
  dark: "/brand/planpilot-tech.svg",
} as const;

type SearchItem = {
  id: string;
  label: string;
  meta: string;
  href: string;
};

type NotificationItem = {
  id: string;
  date: string;
  summary: string;
  is_read: boolean;
  generated_at: string;
};

type AiHealth = {
  cloud_routine_configured?: boolean;
  local_reachable?: boolean;
  embedding_configured?: boolean;
  embedding_reachable?: boolean;
  embedding_model_available?: boolean;
  embedding_configured_model?: string;
  local_configured_model?: string;
};

const DEFAULT_SEARCH_ITEMS: SearchItem[] = [
  { id: "task-guest-skill", label: "完成调研报告初稿", meta: "今日任务 · 客户调研报告", href: "/studio/work" },
  { id: "goal-guest-skill", label: "客户调研报告", meta: "任务跟进 · 进度 63%", href: "/studio/work/goals" },
  { id: "note-guest-design", label: "审批流程试用记录", meta: "工作记录 · 内部流程优化", href: "/studio/work/notes" },
];

export function ProductShell({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const { theme } = useTheme();
  const [brandImageFailed, setBrandImageFailed] = useState(false);
  const { user, status: authStatus } = useAuth();
  const { guidance } = useWorkspaceGuidance();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [showSidebarGreeting, setShowSidebarGreeting] = useState(false);
  const [query, setQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState<SearchItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [aiNotice, setAiNotice] = useState<"hidden" | "generation" | "embedding" | "embedding-unreachable" | "embedding-missing" | "local-unreachable">("hidden");
  const searchRequestRef = useRef(0);
  const notificationRequestRef = useRef(0);
  const scrollbarTimersRef = useRef<Map<HTMLElement, number>>(new Map());
  const pageScrollbarTimerRef = useRef<number | null>(null);
  const searchReturnFocus = useRef<HTMLElement | null>(null);
  const inSettings = pathname.startsWith("/studio/settings");
  const searchItems = searchIndex.filter((item) =>
    `${item.label}${item.meta}`.toLowerCase().includes(query.toLowerCase()),
  );
  const [sidebarClock, setSidebarClock] = useState<Date | null>(null);
  useEffect(() => {
    const refresh = () => setSidebarClock(new Date());
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const sidebarDate = useMemo(() => sidebarClock ? new Intl.DateTimeFormat("zh-CN", {
    month: "long", day: "numeric", weekday: "long",
  }).format(sidebarClock) : "", [sidebarClock]);
  const sidebarGreeting = useMemo(() => {
    if (!sidebarClock) return "";
    const hour = sidebarClock.getHours();
    if (hour < 6) return "夜深了";
    if (hour < 12) return "早上好";
    if (hour < 18) return "下午好";
    return "晚上好";
  }, [sidebarClock]);

  useEffect(() => {
    setBrandImageFailed(false);
  }, [theme]);

  useEffect(() => {
    if (authStatus !== "authenticated" || window.sessionStorage.getItem("planpilot:hide-ai-setup") === "1") {
      setAiNotice("hidden");
      return;
    }
    let active = true;
    let timer: number | undefined;
    const check = async (attempt = 0) => {
      try {
        const health = await api.get<AiHealth>("/health/ai");
        if (!active) return;
        if (window.sessionStorage.getItem("planpilot:hide-ai-setup") === "1") return;
        const generationUnavailable = health.cloud_routine_configured === false && health.local_reachable === false;
        const notice = generationUnavailable
          ? (health.local_configured_model ? "local-unreachable" : "generation")
          : health.embedding_configured === false ? "embedding"
          : health.embedding_configured !== true ? "hidden"
          : health.embedding_reachable === false ? "embedding-unreachable"
          : health.embedding_model_available === false ? "embedding-missing" : "hidden";
        const retry = notice.endsWith("-unreachable") || notice === "embedding-missing";
        if (!retry || attempt >= 2) setAiNotice(notice);
        if (retry) timer = window.setTimeout(() => void check(attempt + 1), attempt < 2 ? 1200 : 10000);
      } catch {
        if (active && window.sessionStorage.getItem("planpilot:hide-ai-setup") !== "1")
          timer = window.setTimeout(() => void check(attempt + 1), attempt < 2 ? 1200 : 30000);
      }
    };
    void check();
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [authStatus]);

  useEffect(() => {
    const interval = window.setInterval(
      () => setShowSidebarGreeting((current) => !current),
      9_000,
    );
    return () => window.clearInterval(interval);
  }, []);

  const refreshSearchItems = useCallback(async () => {
    const requestId = searchRequestRef.current + 1;
    searchRequestRef.current = requestId;
    setSearchIndex([]);
    if (authStatus === "authenticated" && !user?.id) return;
    if (authStatus === "authenticated") {
      try {
        const [tasks, goals, notes, resources] = await Promise.all([
          productApi.listTasks(),
          productApi.listGoals(),
          productApi.listNotes(),
          productApi.listKnowledgeFiles(),
        ]);
        if (requestId !== searchRequestRef.current) return;
        setSearchIndex([
          ...tasks.map((task) => ({ id: `task-${task.id}`, label: task.title, meta: `任务 · ${task.goalTitle}${task.done ? " · 已完成" : ""}`, href: "/studio/work" })),
          ...goals.map((goal) => ({ id: `goal-${goal.id}`, label: goal.title, meta: `目标 · ${goal.status}`, href: "/studio/work/goals" })),
          ...notes.map((note) => ({ id: `note-${note.id}`, label: note.title, meta: `笔记 · ${note.goalTitle || "未关联"}`, href: "/studio/work/notes" })),
          ...resources.map((resource) => ({ id: `resource-${resource.id}`, label: resource.name, meta: `资料 · ${resource.status === "ready" ? "AI 已索引" : "处理中"}`, href: "/studio/work/knowledge" })),
        ]);
      } catch {
        if (requestId === searchRequestRef.current) setSearchIndex([]);
      }
      return;
    }
    if (authStatus === "loading") return;
    const tasks = readProductArray<{
      id: number;
      title: string;
      goal: string;
      done: boolean;
    }>(PRODUCT_STORAGE_KEYS.tasks, []);
    const goals = readProductArray<{
      id: number;
      name: string;
      progress: number;
      status: string;
    }>(PRODUCT_STORAGE_KEYS.goals, []);
    const notes = readProductArray<{
      id: number;
      title: string;
      date: string;
      goal: string;
    }>(PRODUCT_STORAGE_KEYS.notes, []);

    const dynamicItems: SearchItem[] = [
      ...tasks.map((task) => ({
        id: `task-${task.id}`,
        label: task.title,
        meta: `今日任务 · ${task.goal}${task.done ? " · 已完成" : ""}`,
        href: "/studio/work",
      })),
      ...goals.map((goal) => ({
        id: `goal-${goal.id}`,
        label: goal.name,
        meta: `目标 · ${goal.status} · 进度 ${goal.progress}%`,
        href: "/studio/work/goals",
      })),
      ...notes.map((note) => ({
        id: `note-${note.id}`,
        label: note.title,
        meta: `笔记 · ${note.goal} · ${formatDisplayDate(note.date)}`,
        href: "/studio/work/notes",
      })),
    ];

    setSearchIndex([
      ...(dynamicItems.length ? dynamicItems : DEFAULT_SEARCH_ITEMS),
      ...GUEST_RESOURCES.map((resource) => ({
        id: `resource-${resource.id}`,
        label: resource.name,
        meta: `资料 · ${resource.library}`,
        href: "/studio/work/knowledge",
      })),
    ]);
  }, [authStatus, user?.id]);

  function closeSearch() {
    setSearchOpen(false);
    window.requestAnimationFrame(() => searchReturnFocus.current?.focus());
  }

  function keepSearchFocus(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled])',
      ),
    ).filter((element) => !element.hasAttribute("hidden"));
    if (!focusable.length) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  useEffect(() => {
    function openSearch() {
      searchReturnFocus.current = document.activeElement as HTMLElement | null;
      void refreshSearchItems();
      setSearchOpen(true);
      setNotificationsOpen(false);
    }

    window.addEventListener("planpilot:open-search", openSearch);
    return () => window.removeEventListener("planpilot:open-search", openSearch);
  }, [refreshSearchItems]);

  useEffect(() => {
    void refreshSearchItems();
    const refresh = () => { void refreshSearchItems(); };
    window.addEventListener(PRODUCT_DATA_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(PRODUCT_DATA_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [refreshSearchItems]);

  useEffect(() => {
    const requestId = notificationRequestRef.current + 1;
    notificationRequestRef.current = requestId;
    setNotifications([]);
    if (authStatus !== "authenticated") {
      return;
    }
    void api.get<{ items: NotificationItem[] }>("/api/v1/notifications")
      .then((payload) => {
        if (requestId === notificationRequestRef.current) setNotifications(payload.items);
      })
      .catch(() => {
        if (requestId === notificationRequestRef.current) setNotifications([]);
      });
  }, [authStatus, user?.id]);

  useEffect(() => {
    function handleKeyboard(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchReturnFocus.current = document.activeElement as HTMLElement | null;
        refreshSearchItems();
        setSearchOpen(true);
        setNotificationsOpen(false);
        return;
      }

      if (event.key !== "Escape") return;

      if (searchOpen) {
        event.preventDefault();
        closeSearch();
        return;
      }

      setNotificationsOpen(false);
      setMobileOpen(false);
    }

    window.addEventListener("keydown", handleKeyboard);
    return () => window.removeEventListener("keydown", handleKeyboard);
  }, [refreshSearchItems, searchOpen]);

  const revealActiveScrollbar = useCallback((element: HTMLElement) => {
    const currentTimer = scrollbarTimersRef.current.get(element);
    if (currentTimer) window.clearTimeout(currentTimer);
    element.classList.add("is-scrolling");
    const nextTimer = window.setTimeout(() => {
      element.classList.remove("is-scrolling");
      scrollbarTimersRef.current.delete(element);
    }, 720);
    scrollbarTimersRef.current.set(element, nextTimer);
  }, []);

  useEffect(() => {
    const scrollbarTimers = scrollbarTimersRef.current;

    function revealPageScrollbar() {
      document.documentElement.classList.add("is-scrolling");
      if (pageScrollbarTimerRef.current) window.clearTimeout(pageScrollbarTimerRef.current);
      pageScrollbarTimerRef.current = window.setTimeout(() => {
        document.documentElement.classList.remove("is-scrolling");
        pageScrollbarTimerRef.current = null;
      }, 720);
    }

    window.addEventListener("scroll", revealPageScrollbar, { passive: true });
    return () => {
      window.removeEventListener("scroll", revealPageScrollbar);
      if (pageScrollbarTimerRef.current) window.clearTimeout(pageScrollbarTimerRef.current);
      document.documentElement.classList.remove("is-scrolling");
      scrollbarTimers.forEach((timer, element) => {
        window.clearTimeout(timer);
        element.classList.remove("is-scrolling");
      });
      scrollbarTimers.clear();
    };
  }, []);

  return (
    <div
      className={`app-shell shell-theme-${theme}`}
      onScrollCapture={(event) => {
        if (event.target instanceof HTMLElement) revealActiveScrollbar(event.target);
      }}
      onPointerMove={(event) => {
        const weekPage = event.target instanceof Element
          ? event.target.closest<HTMLElement>('.dashboard-page[data-workspace-view="week"]')
          : null;
        if (weekPage && event.pointerType === "mouse") {
          const distanceFromEdge = weekPage.getBoundingClientRect().right - event.clientX;
          if (distanceFromEdge >= 0 && distanceFromEdge <= 16 && weekPage.scrollHeight > weekPage.clientHeight) {
            revealActiveScrollbar(weekPage);
          }
        }
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        event.currentTarget.style.setProperty("--page-glow-x", `${event.clientX}px`);
        event.currentTarget.style.setProperty("--page-glow-y", `${event.clientY}px`);
        event.currentTarget.dataset.pointerGlow = "active";
      }}
      onPointerLeave={(event) => {
        delete event.currentTarget.dataset.pointerGlow;
      }}
    >
      <div className="shell-atmosphere" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="page-pointer-glow" aria-hidden="true" />
      <aside className={`sidebar ${mobileOpen ? "is-open" : ""}`}>
        <div className="sidebar-head">
          <div className="sidebar-brand-row">
            <Link className="app-brand" href="/studio/work">
              <span className="brand-symbol" aria-hidden="true">
                {brandImageFailed ? (
                  <BrainCircuit className="brand-mark brand-mark-fallback" size={26} strokeWidth={1.8} />
                ) : (
                  <Image
                    className="brand-mark"
                    src={BRAND_MARKS[theme]}
                    alt=""
                    width={32}
                    height={32}
                    priority
                    unoptimized
                    onError={() => setBrandImageFailed(true)}
                  />
                )}
              </span>
              <span>PlanPilot</span>
            </Link>
            <span
              className="sidebar-rotating-status"
              aria-label={`${sidebarDate}；${sidebarGreeting}，${user?.username ?? "访客"}。`}
              title={showSidebarGreeting ? `${sidebarGreeting}，${user?.username ?? "访客"}。` : sidebarDate}
            >
              <span key={showSidebarGreeting ? "greeting" : "date"}>
                {showSidebarGreeting
                  ? <>{sidebarGreeting}，<em className="sidebar-username">{user?.username ?? "访客"}</em>。</>
                  : sidebarDate}
              </span>
            </span>
            <button
              type="button"
              aria-label="通知"
              className={`notification-button sidebar-notification ${notifications.some((item) => !item.is_read) ? "has-unread" : ""}`}
              aria-expanded={notificationsOpen}
              onClick={() => {
                setNotificationsOpen((current) => {
                  const next = !current;
                  if (next && authStatus === "authenticated" && notifications.some((item) => !item.is_read)) {
                    void api.patch("/api/v1/notifications/mark-read", {}).then(() => {
                      setNotifications((items) => items.map((item) => ({ ...item, is_read: true })));
                    }).catch(() => undefined);
                  }
                  return next;
                });
                setSearchOpen(false);
              }}
            >
              <Bell size={16} />
            </button>
          </div>
          <button
            type="button"
            className="mobile-close"
            aria-label="关闭导航"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        {notificationsOpen && (
          <div className="notification-popover sidebar-notification-popover">
            <header>
              <div>
                <strong>通知</strong>
                <span>{notifications.filter((item) => !item.is_read).length} 条未读</span>
              </div>
              <button
                type="button"
                onClick={() => setNotificationsOpen(false)}
                aria-label="关闭通知"
              >
                <X size={14} />
              </button>
            </header>
            {notifications.length ? notifications.slice(0, 6).map((item) => (
              <Link href="/studio/work" key={item.id} onClick={() => setNotificationsOpen(false)}>
                <span className="notice-icon"><Bot size={15} /></span>
                <div>
                  <strong>工作简报</strong>
                  <small>{item.summary || "今日工作简报已生成"}</small>
                  <time>{formatDisplayDate(item.date)}</time>
                </div>
              </Link>
            )) : (
              <div className="notification-empty"><Bell size={17} /><span>{authStatus === "authenticated" ? "暂时没有新通知" : "登录后查看工作简报"}</span></div>
            )}
          </div>
        )}

        <nav className="sidebar-nav" aria-label="产品导航">
          {NAV_GROUPS.map((group) => (
            <section className="sidebar-nav-group" key={group.label}>
              <p>{group.label}</p>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active =
                  item.match === "today"
                    ? pathname === "/studio/work"
                    : item.match === "goals"
                      ? pathname.startsWith("/studio/work/goals")
                      : item.match === "knowledge"
                        ? pathname.startsWith("/studio/work/knowledge")
                        : item.match === "notes"
                          ? pathname.startsWith("/studio/work/notes")
                        : pathname === "/studio/coach" || pathname.startsWith("/studio/coach/proposals");
                return (
                  <Link
                    key={item.label}
                    href={item.href}
                    className={active ? "is-active" : ""}
                    onClick={(event) => {
                      setMobileOpen(false);
                      if (
                        item.match !== "coach"
                        || pathname.startsWith("/studio/coach")
                        || event.metaKey
                        || event.ctrlKey
                        || event.shiftKey
                        || event.altKey
                        || event.button !== 0
                      ) return;
                      capturePiloCoachTransition();
                    }}
                  >
                    <Icon size={17} />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </section>
          ))}
        </nav>

        <div className="sidebar-foot">
          {user?.is_admin && (
            <Link href="/admin/gateway" className="admin-product-entry sidebar-admin-entry">
              <span><ShieldCheck size={14} /></span>
              <span>
                <strong>进入管理后台</strong>
                <small>产品证据与系统运营</small>
              </span>
              <ArrowUpRight size={13} />
            </Link>
          )}
          <div className="sidebar-account-card">
            <div className="sidebar-console-status" aria-hidden="true">
              <i />
              <span>{theme === "notebook" ? "JOURNAL" : "WORKSPACE"}</span>
              <b>READY</b>
            </div>
            <div className="sidebar-account-row">
              <UserAvatar className="sidebar-account-avatar" avatarUrl={user?.avatar_url} username={user?.username ?? "访客"} size={32} />
              <div>
                <strong>{user?.username ?? "访客"}</strong>
                {user?.is_admin && <small>管理员</small>}
              </div>
              <Link
                href="/studio/settings"
                className={`profile-settings sidebar-account-settings ${inSettings ? "is-active" : ""}`}
                aria-label="设置"
              >
                <Settings size={15} />
              </Link>
            </div>
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="关闭导航"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="app-main">
        <button
          type="button"
          className="mobile-menu shell-mobile-menu"
          aria-label="打开导航"
          onClick={() => setMobileOpen(true)}
        >
          <Menu size={19} />
        </button>
        {aiNotice !== "hidden" && createPortal(
          <aside className="pp-data-sync-notice ai-setup-notice" role="status" aria-live="polite" aria-label="AI 配置提示">
            <span className="pp-data-sync-notice-icon" aria-hidden="true"><CircleAlert size={18} /></span>
            <span className="pp-data-sync-notice-copy">
              <strong>{aiNotice === "local-unreachable" ? "本地对话服务暂不可用" : aiNotice === "embedding-missing" ? "未找到指定的向量模型" : aiNotice === "generation" ? "AI 尚未配置" : aiNotice === "embedding-unreachable" ? "Embedding 服务暂不可用" : "语义检索尚未配置"}</strong>
              <small>{aiNotice === "local-unreachable" ? "请检查本地模型服务是否已启动。恢复后提示会自动消失。" : aiNotice === "embedding-missing" ? "服务已连接，请核对已安装的模型和配置中的模型名称。" : aiNotice === "generation" ? "事项、任务和工作记录仍可使用。配置模型后可生成安排建议和执行计划。" : aiNotice === "embedding-unreachable" ? "已读取到 Embedding 配置，但服务暂时没有响应。恢复后提示会自动消失。" : "AI 对话可以使用；配置 Embedding 后可启用知识库语义检索。"}</small>
              {user?.is_admin ? (
                <Link href={aiNotice.startsWith("embedding") ? "/admin/gateway#embedding-model-settings" : "/admin/gateway#model-runtime-settings"}>查看配置方式</Link>
              ) : (
                <small>请联系管理员在管理后台配置模型。</small>
              )}
            </span>
            <button
              type="button"
              aria-label="暂时关闭 AI 配置提示"
              onClick={() => {
                window.sessionStorage.setItem("planpilot:hide-ai-setup", "1");
                setAiNotice("hidden");
              }}
            >
              <X size={14} aria-hidden="true" />关闭
            </button>
          </aside>,
          document.body,
        )}
        <main
          className="page-content"
          onPointerMove={pathname === "/studio/work" ? (event) => {
            if (event.pointerType !== "mouse" || !window.matchMedia("(min-width: 981px) and (prefers-reduced-motion: no-preference)").matches) return;
            if (!document.documentElement.hasAttribute("data-planpilot-workspace-titlebar")) return;

            const frame = event.currentTarget;
            const bounds = frame.getBoundingClientRect();
            const x = event.clientX - bounds.left;
            const y = event.clientY - bounds.top;
            const distance = Math.min(x, y, bounds.width - x, bounds.height - y);

            if (distance >= 64) {
              frame.style.removeProperty("--frame-spot-opacity");
              return;
            }

            frame.style.setProperty("--frame-spot-x", `${x}px`);
            frame.style.setProperty("--frame-spot-y", `${y}px`);
            frame.style.setProperty("--frame-spot-opacity", String(Math.min(1, (64 - distance) / 44)));
          } : undefined}
          onPointerLeave={(event) => event.currentTarget.style.removeProperty("--frame-spot-opacity")}
        >
          {children}
        </main>
      </div>

      {searchOpen && (
        <div
          className="dialog-backdrop"
          role="presentation"
          onMouseDown={closeSearch}
        >
          <section
            className="global-search"
            role="dialog"
            aria-modal="true"
            aria-label="全局搜索"
            onKeyDown={keepSearchFocus}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <Search size={18} />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={guidance.search}
              />
              <button type="button" onClick={closeSearch}>
                ESC
              </button>
            </header>
            <div className="search-results">
              <small>{query ? "搜索结果" : "最近访问"}</small>
              {searchItems.length ? (
                searchItems.map((item) => (
                  <Link
                    key={item.id}
                    href={item.href}
                    onClick={closeSearch}
                  >
                    <span><Search size={14} /></span>
                    <div>
                      <strong>{item.label}</strong>
                      <small>{item.meta}</small>
                    </div>
                    <span>打开</span>
                  </Link>
                ))
              ) : (
                <div className="search-empty">
                  没有找到“{query}”，换个关键词试试。
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      <PiloCompanion />
    </div>
  );
}
