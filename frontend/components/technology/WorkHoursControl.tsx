"use client";

import { ClockTimeInput } from "@/components/technology/ClockTimeInput";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronDown, ChevronRight, Clock3, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DatePicker } from "@/components/technology/DatePicker";
import { api } from "@/lib/api";
import {
  getWeekDatesForIsoDate,
  parseTimeToMinute,
} from "@/lib/technology/dayScheduler";
import styles from "./WorkHoursControl.module.css";

const ENDPOINT = "/api/v1/work-hours";
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

type WorkHours = {
  work_date: string;
  start_time: string;
  end_time: string;
  ends_next_day: boolean;
  duration_minutes: number;
};

type WeekResult =
  | { start: string; entries: WorkHours[] }
  | { start: string; error: string };

function formatMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder} 分钟`;
  return remainder ? `${hours} 小时 ${remainder} 分钟` : `${hours} 小时`;
}

function shortDate(date: string) {
  const [, month, day] = date.split("-");
  return `${Number(month)}月${Number(day)}日`;
}

function WorkHoursForm({
  date,
  record,
  busy,
  setBusy,
  onChange,
}: {
  date: string;
  record?: WorkHours;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onChange: (record: WorkHours | null) => void;
}) {
  const [start, setStart] = useState(record?.start_time ?? "");
  const [end, setEnd] = useState(record?.end_time ?? "");
  const [overnight, setOvernight] = useState(record?.ends_next_day ?? false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);

  const startMinute = parseTimeToMinute(start);
  const endMinute = parseTimeToMinute(end);
  const elapsed = startMinute !== undefined && endMinute !== undefined
    ? endMinute - startMinute + (overnight ? 1440 : 0)
    : 0;
  const invalidFormat = (start.length === 5 && startMinute === undefined)
    || (end.length === 5 && endMinute === undefined);
  const invalidOrder = startMinute !== undefined && endMinute !== undefined && elapsed <= 0;
  const timeError = invalidFormat
    ? "请输入 24 小时制时间，例如 09:05 或 18:32。"
    : invalidOrder ? "下班时间须晚于上班时间。跨午夜时请勾选次日下班。" : "";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || elapsed <= 0) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const saved = await api.put<WorkHours>(`${ENDPOINT}/${date}`, {
        start_time: start.trim().padStart(5, "0"),
        end_time: end.trim().padStart(5, "0"),
        ends_next_day: overnight,
      });
      onChange(saved);
      setStart(saved.start_time);
      setEnd(saved.end_time);
      setMessage("已保存");
    } catch (error) {
      setError(error instanceof Error ? error.message : "保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      setMessage("");
      setError("");
      await api.del(`${ENDPOINT}/${date}`);
      onChange(null);
      setStart("");
      setEnd("");
      setOvernight(false);
      setConfirmingRemoval(false);
      setMessage("已删除");
    } catch (error) {
      setError(error instanceof Error ? error.message : "删除失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className={styles.form}>
      <fieldset disabled={busy} onChange={() => { setMessage(""); setError(""); }}>
        <div className={styles.times}>
          <label>
            上班时间
            <ClockTimeInput placeholder="09:05" required value={start} onValueChange={setStart} />
          </label>
          <label>
            下班时间
            <ClockTimeInput placeholder="18:32" required value={end} onValueChange={setEnd} />
          </label>
        </div>
        <label className={styles.overnight}>
          <input type="checkbox" checked={overnight} onChange={(event) => setOvernight(event.target.checked)} />
          次日下班
        </label>
        <div className={styles.preview}>
          <span><Clock3 size={17} aria-hidden="true" />上下班间隔</span>
          <output aria-label="上下班间隔">{elapsed > 0 ? formatMinutes(elapsed) : "—"}</output>
        </div>
        <p className={styles.hint}>按打卡时间差计算，包含午休等休息时间。</p>
        <div className={styles.actions}>
          <button className={styles.primary} type="submit" disabled={elapsed <= 0}>
            {busy ? "处理中…" : "保存记录"}
          </button>
          {record && !confirmingRemoval && <button className={styles.remove} type="button" onClick={() => setConfirmingRemoval(true)}>
            删除记录
          </button>}
          {message && <span role="status">{message}</span>}
        </div>
      </fieldset>
      {confirmingRemoval && (
        <div className={styles.confirm}>
          <p>删除这一天的打卡记录？</p>
          <button type="button" disabled={busy} onClick={() => setConfirmingRemoval(false)}>取消</button>
          <button className={styles.remove} type="button" disabled={busy} onClick={() => void remove()}>确认删除</button>
        </div>
      )}
      {(error || timeError) && <p className={styles.error} role="alert">{error || timeError}</p>}
    </form>
  );
}

export function WorkHoursControl({
  today,
  status,
  triggerClassName,
  children,
}: {
  today: string;
  status: "authenticated" | "unauthenticated" | "loading";
  triggerClassName: string;
  children: (summary: { value: string; detail: string }) => ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const date = open ? selectedDate ?? today : today;
  const [result, setResult] = useState<WeekResult | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const days = useMemo(() => getWeekDatesForIsoDate(date), [date]);
  const weekStart = days[0];
  const weekEnd = days[6];

  useEffect(() => {
    if (status !== "authenticated") return;
    let ignore = false;
    api.get<WorkHours[]>(`${ENDPOINT}?date_from=${weekStart}&date_to=${weekEnd}`)
      .then((entries) => {
        if (!ignore) setResult({ start: weekStart, entries });
      })
      .catch((error: unknown) => {
        if (!ignore) setResult({
          start: weekStart,
          error: error instanceof Error ? error.message : "暂时无法读取记录",
        });
      });
    return () => { ignore = true; };
  }, [status, weekStart, weekEnd, retry]);

  const week = result?.start === weekStart ? result : null;
  const entries = week && "entries" in week ? week.entries : null;
  const byDate = new Map(entries?.map((entry) => [entry.work_date, entry]));
  const total = entries?.reduce((sum, entry) => sum + entry.duration_minutes, 0) ?? 0;
  const todayRecord = byDate.get(today);
  const minutes = todayRecord?.duration_minutes;
  const summary = {
    value: minutes === undefined ? "—" : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`,
    detail: status === "unauthenticated" ? "登录录入"
      : status === "loading" || !week ? "正在读取"
      : "error" in week ? "查看打卡"
      : todayRecord ? "今日已录入" : "录入打卡",
  };
  const triggerLabel = status === "unauthenticated" ? "上下班时长，登录录入"
    : todayRecord ? `上下班时长，今日 ${formatMinutes(todayRecord.duration_minutes)}，查看打卡`
      : "上下班时长，录入打卡";

  function chooseDate(value: string) {
    if (value < weekStart || value > weekEnd) setResult(null);
    setSelectedDate(value);
  }

  function updateEntry(record: WorkHours | null) {
    setResult((current) => {
      if (!current || current.start !== weekStart || !("entries" in current)) return current;
      const next = current.entries.filter((entry) => entry.work_date !== date);
      if (record) next.push(record);
      return { start: weekStart, entries: next };
    });
  }

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => {
      if (busy) return;
      if (!nextOpen) setSelectedDate(null);
      setOpen(nextOpen);
    }}>
      {status === "unauthenticated" ? (
        <Link className={triggerClassName} href="/login?next=%2Fstudio%2Fwork%23work-hours" aria-label={triggerLabel}>
          {children(summary)}
        </Link>
      ) : (
        <Dialog.Trigger asChild>
          <button ref={triggerRef} className={triggerClassName} type="button" disabled={status === "loading"} aria-label={triggerLabel}>
            {children(summary)}
          </button>
        </Dialog.Trigger>
      )}

      {open && status === "authenticated" && (
        <Dialog.Portal container={triggerRef.current?.closest<HTMLElement>(".app-shell")}>
          <Dialog.Overlay className={styles.backdrop} />
          <Dialog.Content className={styles.dialog} aria-describedby={undefined}>
            <div className={styles.dialogHeading}>
              <Dialog.Title>上下班时长</Dialog.Title>
              <Dialog.Close asChild>
                <button className={styles.close} type="button" aria-label="关闭" disabled={busy}><X size={18} /></button>
              </Dialog.Close>
            </div>
            <div className={styles.dateField}>
              <span>上班日期</span>
              <DatePicker inline label="上班日期" value={date} today={today} max={today} disabled={busy} clearable={false} onChange={chooseDate} />
            </div>
            {entries ? (
              <WorkHoursForm key={date} date={date} record={byDate.get(date)} busy={busy}
                setBusy={setBusy} onChange={updateEntry} />
            ) : week && "error" in week ? (
              <div className={styles.notice}>
                <p className={styles.error} role="alert">{week.error}</p>
                <button className={styles.primary} type="button" onClick={() => {
                  setResult(null);
                  setRetry((previous) => previous + 1);
                }}>重新加载</button>
              </div>
            ) : <p role="status" className={styles.hint}>正在读取上下班记录…</p>}

            <details className={styles.week}>
              <summary className={styles.weekHeading}>
                <strong>一周记录</strong>
                <span className={styles.range}>{shortDate(weekStart)} – {shortDate(weekEnd)}</span>
                {entries && entries.length > 0 && <span className={styles.total}>{formatMinutes(total)}</span>}
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              {entries && <ul className={styles.days} aria-label="一周记录">
                {days.map((day, index) => {
                  const entry = byDate.get(day);
                  return (
                    <li key={day}>
                      <button type="button" className={styles.day}
                        aria-pressed={date === day} disabled={busy || day > today} onClick={() => chooseDate(day)}>
                        <span className={styles.dayLabel}><strong>{WEEKDAYS[index]}</strong><time dateTime={day}>{shortDate(day)}</time></span>
                        <span className={styles.dayDetails}>
                          {entry ? `${entry.start_time} – ${entry.ends_next_day ? "次日 " : ""}${entry.end_time}` : day > today ? "—" : "未录入"}
                        </span>
                        <span className={styles.dayDuration}>{entry && formatMinutes(entry.duration_minutes)}</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>}
            </details>
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
