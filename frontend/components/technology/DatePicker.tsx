"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePickerPopover } from "./usePickerPopover";
import styles from "./DatePicker.module.css";

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

function toIsoDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function DatePicker({
  value, onChange, label = "截止日期", today = toIsoDate(new Date()),
  restrictPast = false, max, disabled = false, clearable = true, inline = false, floating = false,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  today?: string;
  restrictPast?: boolean;
  max?: string;
  disabled?: boolean;
  clearable?: boolean;
  inline?: boolean;
  floating?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [viewDate, setViewDate] = useState(() => new Date(`${value || today}T00:00:00`));
  const displayId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const calendarRef = useRef<HTMLElement>(null);
  const displayDate = value ? new Intl.DateTimeFormat("zh-CN", {
    year: inline || value.slice(0, 4) !== today.slice(0, 4) ? "numeric" : undefined,
    month: "long",
    day: "numeric",
  }).format(new Date(`${value}T00:00:00`)) : "选择日期";

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  usePickerPopover(open && floating, rootRef, calendarRef);

  useEffect(() => {
    if (value) setViewDate(new Date(`${value}T00:00:00`));
  }, [value]);

  const calendarDays = useMemo(() => {
    const first = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1);
    const mondayOffset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - mondayOffset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return date;
    });
  }, [viewDate]);

  function closePicker() {
    setOpen(false);
    rootRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }

  return (
    <div ref={rootRef} className={`tech-goal-date-picker ${inline ? styles.inline : ""}`} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
      }
    }}>
      <button
        type="button"
        className={`tech-goal-date-trigger ${value ? "has-value" : ""}`}
        disabled={disabled}
        aria-label={label}
        aria-describedby={value ? displayId : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span id={displayId}>{displayDate}</span>
        <CalendarDays size={17} aria-hidden="true" />
      </button>
      {open && (
        <section ref={calendarRef} className={`tech-goal-calendar-popover ${floating ? styles.floating : ""}`} role="dialog" aria-label={`选择${label}`}>
          <header>
            <div><strong>{viewDate.getFullYear()} 年 {viewDate.getMonth() + 1} 月</strong><small>选择{label}</small></div>
            <div>
              <button type="button" aria-label="上个月" onClick={() => setViewDate((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1))}><ChevronLeft size={16} /></button>
              <button type="button" aria-label="下个月" onClick={() => setViewDate((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1))}><ChevronRight size={16} /></button>
            </div>
          </header>
          <div className="tech-goal-calendar-weekdays">{WEEKDAY_LABELS.map((day) => <span key={day}>{day}</span>)}</div>
          <div className="tech-goal-calendar-days">
            {calendarDays.map((date) => {
              const iso = toIsoDate(date);
              const outside = date.getMonth() !== viewDate.getMonth();
              const outOfRange = (restrictPast && iso < today) || Boolean(max && iso > max);
              return (
                <button
                  key={iso}
                  type="button"
                  disabled={outOfRange}
                  className={`${outside ? "is-outside" : ""} ${iso === value ? "is-selected" : ""} ${iso === today ? "is-today" : ""}`}
                  aria-label={new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(date)}
                  aria-pressed={iso === value}
                  onClick={() => { onChange(iso); closePicker(); }}
                >{date.getDate()}</button>
              );
            })}
          </div>
          <footer>
            <button type="button" onClick={() => setViewDate(new Date(`${today}T00:00:00`))}>回到本月</button>
            {clearable && value && <button type="button" onClick={() => { onChange(""); closePicker(); }}>清除日期</button>}
          </footer>
        </section>
      )}
    </div>
  );
}
