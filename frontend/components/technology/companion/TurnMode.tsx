"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Layers3, Settings2, Sparkles, Zap } from "lucide-react";
import type { CoachPreferencesPayload as Preferences } from "@/lib/technology/productApi";
import styles from "./TurnMode.module.css";

export const depths = [
  { value: "fast", label: "快速回答", description: "优先回答当前问题，减少额外检索", Icon: Zap },
  { value: "auto", label: "智能判断", description: "根据问题复杂度选择分析深度", Icon: Sparkles },
  { value: "deep", label: "深入推演", description: "多查相关记录，比较可行方案", Icon: Layers3 },
] as const;

export const details = [
  { value: "brief", label: "极简" },
  { value: "balanced", label: "标准" },
  { value: "deep", label: "完整" },
] as const;

export type TurnChoice = Partial<Pick<Preferences, "reasoning" | "detail">>;

export function TurnMode({ defaults, choice, change, settings, theme, disabled }: {
  defaults: Preferences; choice: TurnChoice; change: (value: TurnChoice) => void;
  settings: () => void; theme: "dark" | "light"; disabled: boolean;
}) {
  const current = { ...defaults, ...choice };
  const active = depths.find(d => d.value === current.reasoning) ?? depths[1];
  const amount = details.find(d => d.value === current.detail)?.label;
  const custom = current.reasoning !== defaults.reasoning || current.detail !== defaults.detail;
  return <Menu.Root modal={false}>
    <Menu.Trigger type="button" className={styles.trigger} disabled={disabled} data-custom={custom}
      aria-label={`本轮模式，${active.label}，${amount}`}>
      <active.Icon size={15} /><span>{active.label.slice(0,2)}{custom && " · " + amount}</span><ChevronDown size={13} />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className={styles.menu} data-tone={theme} side="top" align="start" sideOffset={12} collisionPadding={12}>
        <Menu.Label className={styles.head}>本轮模式<small>发送后恢复默认</small></Menu.Label>
        <Menu.RadioGroup value={current.reasoning} aria-label="本轮思考深度">
          {depths.map(({ value, label, Icon, description }) =>
            <Menu.RadioItem key={value} value={value} className={styles.row}
              onSelect={event => { event.preventDefault(); change({ ...choice, reasoning: value }); }}>
              <Icon size={17}/><span>{label}<small>{description}</small></span><Menu.ItemIndicator><Check size={15}/></Menu.ItemIndicator>
            </Menu.RadioItem>)}
        </Menu.RadioGroup>
        <Menu.Label className={styles.label}>回复信息量</Menu.Label>
        <Menu.RadioGroup value={current.detail} aria-label="本轮回复信息量" className={styles.options}>
          {details.map(({value,label}) => <Menu.RadioItem key={value} value={value}
            onSelect={() => change({ ...choice, detail: value })}>{label}</Menu.RadioItem>)}
        </Menu.RadioGroup>
        <div className={styles.footer}>
          <Menu.Item onSelect={settings}><Settings2 size={14}/>设置长期偏好</Menu.Item>
          {custom && <Menu.Item onSelect={() => change({})}>恢复默认</Menu.Item>}
        </div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}

export function ScheduleLimit({ prefs, update }: { prefs: Preferences; update: (patch: Partial<Preferences>) => void }) {
  return <div className={styles.limit}>
    <strong>明日排期上限</strong>
    <div className={styles.options} role="group" aria-label="明日排期上限">
      {([1,3,5,10,0] as const).map(n => <button type="button" key={n} aria-pressed={prefs.scheduleLimit === n}
        onClick={() => update({scheduleLimit:n})}>{n ? n + " 项" : "全部"}</button>)}
    </div>
    <small>仅限风险检查中符合工时和截止日期的逾期任务。</small>
  </div>;
}
