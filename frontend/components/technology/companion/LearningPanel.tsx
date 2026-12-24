"use client";
import { useEffect, useState, type ComponentProps } from "react";
import { BrainCircuit, ChevronDown } from "lucide-react";
import Link from "next/link";
import { api } from "@/lib/api";
import type { CoachPreferencesPayload as Prefs } from "@/lib/technology/productApi";
import { Editor } from "../ChatMemory";
import styles from "./WorkReview.module.css";

type Pattern = ComponentProps<typeof Editor>["preview"] & {
  kind: Prefs["hiddenPatterns"][number]; evidence: string;
};
const modes = {off:"关闭学习", confirm:"确认后记住", auto:"自动学习"};

export function LearningPanel({prefs, goal, sync, expanded, toggle, update}:{
  prefs: Prefs; goal:string; sync:string; expanded:boolean; toggle:()=>void; update:(p:Partial<Prefs>)=>void;
}) {
  const [rows,setRows]=useState<Pattern[]>();
  const [failed,setFailed]=useState(false);
  const [editing,setEditing]=useState("");
  const [revision,reload]=useState(0);
  const blocked = prefs.memory==="session" || (prefs.memory==="project" && !goal);
  const active=expanded && !blocked && prefs.learning!=="off";
  useEffect(()=>{
    let live=true;
    setRows(undefined); setFailed(false); setEditing("");
    if(active && sync!=="saving" && sync!=="failed"){
      api.get<{items:Pattern[]}>("/api/v1/coach/patterns"+(goal?"?goal_id="+encodeURIComponent(goal):""))
        .then(r=>{if(live)setRows(r.items);}).catch(()=>{if(live)setFailed(true);});
    }
    return ()=>{live=false;};
  },[active,goal,sync,revision,prefs.learning,prefs.memory,prefs.hiddenPatterns]);
  return <section className={"companion-settings-section "+(expanded?"is-expanded":"is-collapsed")}>
    <button type="button" className="companion-settings-section__toggle" aria-expanded={expanded} onClick={toggle}>
      <span><BrainCircuit size={16}/><strong>Pilo 对我的了解</strong><small>{modes[prefs.learning]}</small></span><ChevronDown size={16}/>
    </button>
    {expanded && <div className={styles.settings}>
      <div className={styles.levels}>{(Object.keys(modes) as (keyof typeof modes)[]).map(learning=>
        <button key={learning} type="button" aria-pressed={prefs.learning===learning} onClick={()=>update({learning})}>{modes[learning]}</button>)}</div>
      <small>{blocked?"当前记忆范围暂停学习。仅项目模式需先聚焦事项。":prefs.learning==="off"?"暂停新增偏好，已保存的记忆仍按范围使用。":prefs.learning==="auto"?"自动参考近 30 天的稳定规律，随记录更新。聊天偏好仍需确认。":"近 30 天的规律仅作预览，确认保存后才会用于对话。"}</small>
      {active && (failed?<button type="button" onClick={()=>reload(n=>n+1)}>读取失败，重试</button>:!rows?<small>{sync==="failed"?"等待偏好重新同步":"正在核对记录…"}</small>:!rows.length?<small>暂无新规律。只在授权范围内分析已有记录。</small>:rows.map(row=>
        <details className={styles.pattern} key={row.content}>
          <summary>{row.content}</summary>
          <p>{row.evidence}</p>
          {editing===row.content?<Editor preview={row} onDone={saved=>{setEditing("");if(saved)reload(n=>n+1);}}/>:
          <div><button type="button" onClick={()=>setEditing(row.content)}>{row.previous?"核对差异":"修正并保存"}</button>
            <button type="button" onClick={()=>update({hiddenPatterns:[...prefs.hiddenPatterns,row.kind]})}>不再学习此类</button></div>}
        </details>))}
      {prefs.hiddenPatterns.length>0 && <button type="button" onClick={()=>update({hiddenPatterns:[]})}>恢复已停用的规律（{prefs.hiddenPatterns.length}）</button>}
      <Link href="/studio/coach/memory">查看、修正或忘记已保存的偏好 →</Link>
    </div>}
  </section>;
}
