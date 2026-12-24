"use client";

import { BellDot, Check, ChevronDown, Moon } from "lucide-react";
import type { CoachPreferencesPayload, InsightSettings } from "@/lib/technology/productApi";
import styles from "./WorkReview.module.css";

export const defaultInsights: InsightSettings = {
  delivery:true, load:true, missing:true, reply:true, delay:false, priority:true,
  frequency:"balanced", quiet:true, start:"22:00", end:"08:00",
};
const topics = [["delivery","交付风险"],["load","工作负荷"],["missing","遗漏任务"],
  ["reply","等待回复"],["delay","反复延期"],["priority","优先事项"]] as const;
const levels = [["critical","仅重大风险"],["balanced","适时提醒"],["active","积极跟进"]] as const;

export function InsightPreferences({prefs, update, expanded, toggle}:{
  prefs:CoachPreferencesPayload; update:(value:Partial<CoachPreferencesPayload>)=>void; expanded:boolean; toggle:()=>void;
}) {
  const cfg = {...defaultInsights,...prefs.insights};
  const enabled = prefs.initiative === "proactive";
  const change = (patch:Partial<InsightSettings>)=>update({insights:{...cfg,...patch}});
  const note = prefs.autonomy==="answer" ? "仅回答模式下暂停洞察。" : prefs.memory==="session" ? "仅当前会话模式下暂停洞察。" :
    prefs.memory==="project" ? "仅在 AI 助手选定事项后展示，桌面气泡暂停。" : "桌面气泡同时遵循本机的暂停和免打扰设置。";
  return <section className={`companion-settings-section ${expanded?"is-expanded":"is-collapsed"}`}>
    <button type="button" className="companion-settings-section__toggle" aria-expanded={expanded} aria-controls="insights-options" onClick={toggle}>
      <span><BellDot size={16}/><strong>工作洞察</strong><small>{enabled ? levels.find(([key])=>key===cfg.frequency)?.[1] : "已关闭"}</small></span><ChevronDown size={16}/>
    </button>
    {expanded && <div id="insights-options" className={styles.settings}>
      <div className="companion-setting-switches">
        <button type="button" role="switch" aria-checked={enabled} onClick={()=>update({initiative:enabled?"balanced":"proactive"})}>
          <span><strong>主动洞察</strong><small>与「陪伴主动性」的主动跟进同步</small></span><i className={enabled?"is-on":""}><b/></i>
        </button>
      </div>
      {enabled && <>
        <strong>关注内容</strong>
        <div className={styles.topics}>{topics.map(([key,label])=><button key={key} type="button" aria-pressed={cfg[key]} onClick={()=>change({[key]:!cfg[key]})}>
          <i>{cfg[key] && <Check size={12}/>}</i>{label}</button>)}</div>
        <strong>提醒频率</strong>
        <div className={styles.levels}>{levels.map(([key,label])=><button key={key} type="button" aria-pressed={cfg.frequency===key} onClick={()=>change({frequency:key})}>{label}</button>)}</div>
        <small>{cfg.frequency==="critical"?"只保留紧急问题，桌面每天最多 1 次。":cfg.frequency==="balanced"?"桌面每天最多 1 次，全部洞察可在新对话查看。":"桌面每天最多 3 次，至少间隔 2 小时。"}</small>
        <div className="companion-setting-switches">
          <button type="button" role="switch" aria-checked={cfg.quiet} onClick={()=>change({quiet:!cfg.quiet})}>
            <span><strong>洞察免打扰</strong></span><i className={cfg.quiet?"is-on":""}><b/></i>
          </button>
        </div>
        {cfg.quiet && <div className={styles.hours}><Moon size={15}/><input type="time" aria-label="免打扰开始" value={cfg.start} onChange={e=>e.target.value && change({start:e.target.value})}/><span>至</span><input type="time" aria-label="免打扰结束" value={cfg.end} onChange={e=>e.target.value && change({end:e.target.value})}/></div>}
        <small>{cfg.quiet && cfg.start===cfg.end ? "起止时间相同，不限制时段。" : ""}{note}</small>
      </>}
    </div>}
  </section>;
}
