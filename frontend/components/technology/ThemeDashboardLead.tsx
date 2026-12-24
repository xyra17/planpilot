"use client";

import Link from "next/link";
import type { CSSProperties, PointerEvent } from "react";
import {
  AppWindow,
  ArrowRight,
  Clock3,
  type LucideIcon,
  Search,
} from "lucide-react";
import { useAuth } from "@/components/technology/AuthProvider";
import { WorkHoursControl } from "@/components/technology/WorkHoursControl";
import { useTheme } from "@/components/technology/ThemeProvider";

type MetricDisplay = {
  label: string;
  value: string;
  unit?: string;
  detail: string;
  icon: LucideIcon;
};

type DashboardLeadMetric = MetricDisplay & { href: string };

export type DashboardLeadData = {
  metrics: DashboardLeadMetric[];
  focus: {
    title: string;
    description: string;
    href: string;
    actionLabel: string;
  };
};

function moveTechLight(event: PointerEvent<HTMLElement>) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  const x = ((event.clientX - bounds.left) / bounds.width) * 100;
  const y = ((event.clientY - bounds.top) / bounds.height) * 100;
  event.currentTarget.style.setProperty("--tech-x", `${x}%`);
  event.currentTarget.style.setProperty("--tech-y", `${y}%`);
}

function resetTechLight(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty("--tech-x");
  event.currentTarget.style.removeProperty("--tech-y");
}

function metricText(value: string, unit?: string) {
  return unit ? `${value} ${unit}` : value;
}

function SearchTasksButton() {
  return (
    <button
      type="button"
      className="theme-lead-icon"
      aria-label="搜索任务"
      title="搜索任务"
      onClick={() => window.dispatchEvent(new Event("planpilot:open-search"))}
    >
      <Search size={19} />
    </button>
  );
}

function QuickWorkbenchButton() {
  function openPopup() {
    const popup = window.open("/quick-workbench", "planpilot-quick-workbench", "popup,width=320,height=320");
    popup?.focus();
    if (!popup) window.location.assign("/quick-workbench");
  }

  return (
    <button
      type="button"
      className="theme-lead-quick-workbench"
      onClick={() => {
        const openNative = window.planpilotDesktop?.openQuickWorkbench;
        if (openNative) void openNative().catch(openPopup);
        else openPopup();
      }}
    >
      <AppWindow size={15} />
      <span>QuickDesk</span>
    </button>
  );
}

function TechMetricContent({ label, value, unit, detail, icon: Icon }: MetricDisplay) {
  return (
    <>
      <span className="tech-metric-icon"><Icon size={15} aria-hidden="true" /></span>
      <span className="tech-metric-copy">
        <span className="tech-metric-heading">
          <strong>{value}</strong>
          <b className="tech-metric-unit">{unit}</b>
          <span>{label}</span>
        </span>
        <small>{detail}</small>
      </span>
      <ArrowRight className="tech-metric-arrow" size={17} strokeWidth={2.35} aria-hidden="true" />
    </>
  );
}

function WorkHoursCard({ today, notebook = false, index }: { today: string; notebook?: boolean; index: number }) {
  const { status, user } = useAuth();
  const label = "上下班时长";
  return (
    <article id="work-hours" style={notebook ? { "--note-index": index } as CSSProperties : undefined}>
      <WorkHoursControl key={user?.id ?? status} today={today} status={status}
        triggerClassName={notebook ? "notebook-hours-link" : "tech-metric-link tech-hours-link"}>
        {({ value, detail }) => notebook ? (
          <>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{detail}</small>
          </>
        ) : <TechMetricContent label={label} value={value} detail={detail} icon={Clock3} />}
      </WorkHoursControl>
    </article>
  );
}

type DashboardLeadProps = { data: DashboardLeadData; today: string };

function TechLead({ data, today }: DashboardLeadProps) {
  const { focus } = data;
  return (
    <section
      className="theme-lead theme-lead-tech"
      aria-label="工作概览"
      onPointerMove={moveTechLight}
      onPointerLeave={resetTechLight}
    >
      <div className="tech-scan" aria-hidden="true" />
      <div className="theme-lead-copy">
        <SearchTasksButton />
        <div className="theme-lead-message">
          <h2>{focus.title}</h2>
          <div className="theme-lead-insight-line">
            <p>{focus.description}</p>
            <Link aria-label={focus.actionLabel} href={focus.href}>{focus.actionLabel} <ArrowRight size={14} /></Link>
          </div>
        </div>
        <div className="theme-lead-actions">
          <QuickWorkbenchButton />
        </div>
      </div>
      <div className="tech-telemetry">
        {data.metrics.map(({ href, ...metric }) => (
          <article key={metric.label}>
            <Link className="tech-metric-link" href={href}>
              <TechMetricContent {...metric} />
            </Link>
          </article>
        ))}
        <WorkHoursCard today={today} index={data.metrics.length} />
      </div>
    </section>
  );
}

function NotebookLead({ data, today }: DashboardLeadProps) {
  const { focus } = data;
  return (
    <section className="theme-lead theme-lead-notebook" aria-label="工作概览">
      <div className="notebook-tape" aria-hidden="true" />
      <div className="notebook-note">
        <div className="theme-lead-copy">
          <SearchTasksButton />
          <div className="theme-lead-message">
            <h2>{focus.title}</h2>
            <div className="theme-lead-insight-line">
              <p>{focus.description}</p>
              <Link aria-label={focus.actionLabel} href={focus.href}>{focus.actionLabel} <ArrowRight size={14} /></Link>
            </div>
          </div>
          <div className="theme-lead-actions"><QuickWorkbenchButton /></div>
        </div>
      </div>
      <div className="notebook-stamps">
        {data.metrics.map(({ label, value, unit, detail }, index) => (
          <article key={label} style={{ "--note-index": index } as CSSProperties}>
            <span>{label}</span>
            <strong>{metricText(value, unit)}</strong>
            <small>{detail}</small>
          </article>
        ))}
        <WorkHoursCard today={today} notebook index={data.metrics.length} />
      </div>
    </section>
  );
}

export function ThemeDashboardLead(props: DashboardLeadProps) {
  const { theme } = useTheme();

  if (theme === "notebook") return <NotebookLead {...props} />;
  return <TechLead {...props} />;
}
