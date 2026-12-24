import {registerPlugin,Capacitor} from '@capacitor/core'
import {db,rows,save} from './sync.js'
import {localDate,dayFrom,offsetDay,icon} from './planning.js'
import {slot,byTime} from './appearance.js'
import {parseWhen} from './dates.js'
import {Smartphone,ChevronRight,X} from 'lucide'
const native=registerPlugin('SystemTools')
const alerts=registerPlugin('PlanAlerts')
const supported=()=>!db.preview&&Capacitor.isPluginAvailable('SystemTools')
function conflicts(tasks){
 const timed=tasks.filter(t=>slot(t).time&&!t.done&&t.minutes>0).sort(byTime),ids=new Set()
 timed.forEach((a,i)=>timed.slice(i+1).some(b=>{
   if(slot(b).order>=slot(a).order+a.minutes)return true
   ids.add(a.id);ids.add(b.id);return false
 }))
 return ids
}
let last='',gate,publishTimer
export function deviceLink(){
 return supported()?`<button class="toolRow" id="deviceSettings">${icon(Smartphone)}<span>iPhone 与提醒</span>${icon(ChevronRight)}</button>`:''
}
async function publish(){
 if(!supported()||!gate?.widget||gate.locked)return
 const today=localDate(),items=rows().filter(x=>x.kind==='task'&&x.date===today)
 const pending=items.filter(x=>!x.done).sort(byTime)
 const payload=JSON.stringify({day:+dayFrom(today),total:items.length,done:items.length-pending.length,garden:db.theme==='rose',tasks:pending.slice(0,25).map(t=>({title:t.title.slice(0,80),end:slot(t).time?+new Date(today+'T'+slot(t).time+':00')+60000*t.minutes:0}))})
 if(payload===last)return
 await native.snapshot({payload});last=payload
}
export function setupDevice({toast,receive,editor}){
 if(!supported())return
 const changed=()=>{
  clearTimeout(publishTimer)
  publishTimer=setTimeout(()=>publish().catch(e=>toast(e.message)),120)
 }
 native.settings().then(s=>{gate=s;changed()}).catch(e=>toast(e.message))
 window.addEventListener('stored',changed)
 window.addEventListener('viewrendered',changed)
 native.addListener('incoming',receive).catch(()=>{})
 window.addEventListener('received',e=>{
   const task=e.detail.find(r=>r.id.startsWith('task-'))
   if(!task||document.querySelector('.sheet'))return toast('分享内容已放入快速收集')
   const p=parseWhen(task.text)
   editor(null,true,{incoming:task.id,title:p.subject?p.title:task.text,date:p.date})
 })
}
const nudges={morning:'早上 8 点 · 今日安排',meeting:'日程前 30 分钟 · 提前准备',evening:'晚上 7 点 · 收尾提醒',weekly:'周五 5 点 · 本周回顾'}
export function scheduledBriefs(all,prefs,now=new Date()){
 if(!prefs)return []
 const events=[]
 const today=localDate(now)
 for(let i=0;i<7;i++){
   const d=offsetDay(dayFrom(today),i),date=localDate(d)
   const list=all.filter(t=>t.date===date).sort(byTime)
   let used=0
   function add(key,time,title){
     if(!prefs[key]||time<=now||used>=Number(prefs.limit||3)||localDate(time)!==date)return
     const h=time.getHours(),a=Number(prefs.from),b=Number(prefs.to)
     if(a<b?h>=a&&h<b:h>=a||h<b&&a!==b){if(a!==b)return}
     events.push({id:'brief-'+key+date,at:+time,title:'Pilo · '+title});used++
   }
   const at=h=>new Date(d.getFullYear(),d.getMonth(),d.getDate(),h)
   if(list.length){
     const n=conflicts(list).size
     add('morning',at(8),'今天有 '+list.length+' 项待办'+(n?'，其中 '+n+' 项时间重叠。':'。'))
     const timed=list.find(t=>slot(t).time&&new Date(date+'T'+slot(t).time+':00').getTime()>+now+1800000)
     if(timed)add('meeting',new Date(+new Date(date+'T'+slot(timed).time+':00')-1800000),'半小时后有安排，可以提前准备。')
   }
   if(d.getDay()===5)add('weekly',at(17),'打开记录，整理一份本周回顾。')
   if(list.length)add('evening',at(19),'看看今天的进度，安排剩余任务。')
 }
 return events
}
export async function openDevice({modal,toast}){
 try{gate=await native.settings()}catch(e){return toast(e.message)}
 const prefs=db.briefs||{from:22,to:8,limit:3}
 const toggle=(key,label,value)=>`<label class="toolLine"><span>${label}</span><input type="checkbox" name="${key}" ${value?'checked':''}></label>`
 const panel=modal(`<button class="close" data-close aria-label="关闭">${icon(X)}</button><h2>iPhone 与提醒</h2>
 <form>${toggle('locked','应用锁 · 面容 ID 或设备密码',gate.locked)}
 ${toggle('widget','允许小组件显示任务',gate.widget)}
 <p class="toolNote">应用锁开启后，暂停分享日程给小组件。通知预览由 iOS 管理。</p>
 <h3>主动提醒</h3>
 ${Object.entries(nudges).map(([k,l])=>toggle(k,l,prefs[k])).join('')}
 <div class="toolLine"><span>免打扰时段</span><input aria-label="开始小时" name="from" type="number" min="0" max="23" required value="${prefs.from}"> 至 <input aria-label="结束小时" name="to" type="number" min="0" max="23" required value="${prefs.to}"> 点</div>
 <div class="toolLine"><label for="briefLimit">每日最多</label><input id="briefLimit" type="number" name="limit" min="1" max="4" required value="${prefs.limit}"> 次</div>
 <p class="toolNote">按手机上的任务安排未来 7 天，打开应用时刷新。不影响单项任务提醒。长按桌面添加 PlanPilot 小组件，在快捷指令中选择「快速记录」或「创建任务」，也可绑定操作按钮。</p>
 <div class="error" role="alert"></div><div class="toolActions"><button class="primary">保存</button></div></form>`,async f=>{
  const values={from:+f.get('from'),to:+f.get('to'),limit:+f.get('limit')}
  for(const k of Object.keys(nudges))values[k]=f.has(k)
  try{
    if(Object.keys(nudges).some(k=>values[k]))await alerts.allow()
    const change={widget:f.has('widget')}
    if(f.has('locked')!==gate.locked)change.locked=f.has('locked')
    gate=await native.update(change)
    last=''
    db.briefs=values;await save();await publish()
    await native.focus({focus:db.focus||null})
    panel.remove();toast('iPhone 设置已保存')
  }catch(e){panel.querySelector('.error').textContent=e.message}
 })
 panel.classList.add('toolSheet','systemPanel')
}
