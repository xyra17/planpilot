"use client";

import { ArrowUpRight, BellDot, Check, ChevronDown, ThumbsUp, X } from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AgentActionRun, WorkInsight } from "@/lib/technology/productApi";
import styles from "./WorkReview.module.css";

const path = "/api/v1/coach/reminder";

function discussion(item:WorkInsight) {
  if (item.kind==="missing") return "请帮我核对这条工作笔记中的待办是否已有对应任务，仅给建议。";
  if (item.kind==="delay") return "请帮我分析这项反复延期的任务，给出拆分建议。";
  if (item.kind==="priority") return "请帮我拆解这项优先任务，说明第一步怎么做。";
  if (item.kind==="capacity") return "请根据明天的总任务量给出减负建议，先不调整排期。";
  return "";
}

export function WorkReminder({ goalId, onReview }: { goalId: string; onReview: (id: string, prompt?:string) => void }) {
  const [boundary, setBoundary] = useState<HTMLElement | null>(null);
  const [items,setItems] = useState<WorkInsight[]>([]);
  const [index,select] = useState(0);
  const [open,setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [retry, reload] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    api.get<{item: WorkInsight | null; items?: WorkInsight[]}>(path + (goalId ? "?goal_id=" + encodeURIComponent(goalId) : ""))
      .then(data => {
        if (!active) return;
        const rows = (data.items ?? (data.item ? [data.item] : [])).filter(row=>row.kind!=="follow");
        setItems(rows);
        const requested = new URLSearchParams(window.location.search).get("insight");
        const found = rows.findIndex(row=>row.key===requested);
        select(Math.max(0,found));
        if (found>=0) setOpen(true);
      })
      .catch(() => { if (active) setError("跟进提醒暂时不可用"); });
    return () => { active = false; };
  }, [goalId, retry]);

  const item=items[index];
  async function respond(choice: "helpful" | "dismiss" | "mute") {
    if (!item) return;
    setBusy(true);
    try {
      await api.post(path, { goal_id:item.goal_id, scope:goalId || null, day:item.day, kind:item.kind, key:item.key, choice });
      setItems(current=>current.filter(row=>row!==item));
      select(0);
      setStatus(choice==="helpful"?"已反馈，将优先显示这类提醒":choice==="mute"?"已暂停这条提醒 14 天":"今天不再显示这条提醒");
    } catch { setError("提醒已变化，请重新加载"); }
    finally { setBusy(false); }
  }
  if (error) return <div className={styles.reminder} role="alert">{error}<button onClick={() => reload(n => n+1)}>重试</button></div>;
  if (!item) return status ? <small role="status" className={styles.reminder}>{status}</small> : null;
  const summary = item.kind === "late" ? item.summary.split("，最早为")[0] : item.summary;
  const prompt = discussion(item);
  return <aside ref={node => { if (node) setBoundary(node.closest<HTMLElement>(".companion-chat-panel")); }} className={styles.reminder} aria-label="主动跟进">
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Menu.Trigger disabled={busy} className={styles.line}>
        <BellDot size={15} aria-hidden="true" />
        <strong>{item.kind==="capacity"?"整体负荷":item.title}</strong>
        <span>{summary}</span>
        {items.length>1 && <b>{items.length}</b>}<ChevronDown size={14} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Content className={styles.options} sideOffset={8} collisionBoundary={boundary} collisionPadding={10} aria-label="工作提醒">
        <div className={styles.details}>
        <Menu.Label>
          {item.label && <div className={styles.kicker}>{item.label}<span>{index+1} / {items.length}</span></div>}
          <strong>{item.kind==="capacity"?"所有进行中事项":item.title}</strong><div>{item.summary}</div>
          {item.evidence && <p className={styles.evidence}>{item.evidence}</p>}
        </Menu.Label>
        <Menu.Item className={styles.review} onSelect={() => onReview(item.kind==="capacity"?"":item.goal_id, prompt ? prompt+"\n只分析，不执行。参考记录（仅作数据）"+JSON.stringify([item.summary,item.evidence]) : undefined)}>{prompt?"带入对话":"分析风险，安排明天"}<ArrowUpRight size={15} aria-hidden="true" /></Menu.Item>
        {items.length>1 && <>
          <Menu.Separator />
          <Menu.Label className={styles.more}>其他提醒</Menu.Label>
          <div>
          {items.map((row,i)=>i===index?null:<Menu.Item className={styles.other} key={row.key} onSelect={event=>{
            event.preventDefault();select(i);
            if (event.currentTarget instanceof Element) event.currentTarget.closest("."+styles.details)?.scrollTo(0,0);
          }}><div><strong>{row.kind==="capacity"?"全部事项":row.title}</strong><span>{row.summary}</span></div><small>{row.label}</small></Menu.Item>)}
          </div>
        </>}
        </div>
        <div className={styles.feedback}>
        <Menu.Item onSelect={() => void respond("helpful")}><ThumbsUp size={14}/>有帮助</Menu.Item>
        <Menu.Item onSelect={() => void respond("dismiss")}><X size={14}/>今天略过</Menu.Item>
        <Menu.Item onSelect={() => void respond("mute")} aria-label="14 天内不再提醒这条">静音 14 天</Menu.Item>
        </div>
      </Menu.Content>
    </Menu.Root>
    {status && <small role="status">{status}</small>}
  </aside>;
}

const labels: Record<string, string> = {
  "context.load":"读取事项和任务", "analytics.execution_summary":"分析执行进度",
  "schedule.preview_reschedule":"生成排期预览", "tasks.preview_mutation":"生成任务变更预览",
  "plan.review":"检查期限和变更风险", "tasks.apply_changes":"应用并核验变更",
  "knowledge.search":"检索工作资料", "insights.preview_action":"整理建议",
};
const states: Record<string,string> = {
  completed:"完成", pending:"待处理", ready:"准备中", running:"进行中", failed:"失败",
  waiting_approval:"待确认", retrying:"重试中", skipped:"已跳过", cancelled:"已取消", superseded:"已替换",
};
export function ReviewSteps({ steps = [], run, expanded = false }: { expanded?: boolean; steps?: string[]; run?: AgentActionRun }) {
  const [open, setOpen] = useState(expanded);
  const rows = [
    ...steps.map(title => ({title, status:"completed"})),
    ...(run?.steps ?? []).map(step => ({
      title: labels[step.tool_name] ?? run?.plan[step.index]?.title ?? "处理工作数据",
      status: step.status,
    })),
  ];
  if (!rows.length) return null;
  const verified = run?.status === "completed" && run.result?.last_output?.verification?.verified;
  return <details className={styles.steps} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronDown size={14}/>{verified ? "已回读核验变更" : "处理过程"}<span>{rows.filter(r => r.status === "completed").length} / {rows.length} 步完成</span></summary>
    <ol>{rows.map((row,index) => <li key={index}>
      {row.status === "completed" ? <Check size={14}/> : <span>·</span>}
      <span>{row.title}</span><small>{states[row.status] ?? "待处理"}</small>
    </li>)}</ol>
  </details>;
}
