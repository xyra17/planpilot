import {scheduledBriefs} from './integrations.js'
import {registerPlugin,Capacitor} from '@capacitor/core'
import {db,rows,save,commit,uuid} from './sync.js'
import {icon,esc,localDate,offsetDay,dayFrom,projectPaused} from './planning.js'
import {byTime,slot} from './appearance.js'
import {X,GripVertical,Timer,Trash2,RotateCcw,ChevronRight,CalendarClock} from 'lucide'
const notifications=registerPlugin('PlanAlerts')
const alerts=()=>Capacitor.isPluginAvailable('PlanAlerts')&&!db.preview
const live=registerPlugin('SystemTools')
const meta=id=>db.taskPrefs?.[id]||{}
const panelHead=name=>`<button class="close" data-close aria-label="关闭">${icon(X)}</button><h2>${name}</h2>`
const repeat={none:'不重复',daily:'每天',weekday:'工作日',weekly:'每周',interval:'自定义间隔'}
const choice=(list,val)=>Object.entries(list).map(([k,label])=>`<option value="${k}" ${String(val)===k?'selected':''}>${label}</option>`).join('')
export function extras(old){
 const m=meta(old?.id),s=slot(old||{title:''})
 return `<details class="advanced"><summary>时间、重复与子任务 <small>${m.repeat&&m.repeat!=='none'?repeat[m.repeat]:''} ${m.steps?.length?m.steps.length+' 项':''}</small></summary>
 <div class="toolLine"><label for="startAt">开始时间</label><input id="startAt" type="time" name="startAt" value="${s.time||''}"></div>
 <div class="toolLine"><label for="repeat">重复</label><select id="repeat" name="repeat">${choice(repeat,m.repeat||'none')}</select></div>
 <div class="toolLine" id="intervalRow" ${m.repeat!=='interval'?'hidden':''}><label for="every">间隔天数</label><input name="every" id="every" type="number" min="1" max="365" value="${m.every||2}"></div>
 ${alerts()?`<div class="toolLine"><label for="remind">提醒</label><select name="remind" id="remind">${choice({'off':'关闭','0':'准时','5':'提前 5 分钟','15':'提前 15 分钟','60':'提前 1 小时','1440':'提前一天'},m.remind??'off')}</select></div>`:''}
 <p class="toolNote">完成后生成下一次任务。重复规则、提醒和子任务保存在手机。</p>
 <div id="subList"></div><div class="toolLine"><input id="stepText" aria-label="新子任务" maxlength="150" placeholder="添加子任务"><button type="button" id="addStep">添加</button></div>
 </details>`
}
export function bindExtras(panel,old){
 const q=s=>panel.querySelector(s),form=q('form')
 q('#repeat').onchange=()=>{q('#intervalRow').hidden=q('#repeat').value!=='interval'}
 const step=(title,done=false)=>{
   const line=document.createElement('label')
   line.className='toolLine';line.innerHTML=`<input type="checkbox" ${done?'checked':''}><span>${esc(title)}</span><button type="button" aria-label="移除子任务">${icon(X)}</button>`
   line.querySelector('button').onclick=e=>{e.preventDefault();line.remove()}
   q('#subList').append(line)
 }
 for(const s of meta(old?.id).steps||[])step(s.title,s.done)
 q('#addStep').onclick=()=>{const input=q('#stepText');if(input.value.trim()){step(input.value.trim());input.value=''}}
 q('#stepText').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();q('#addStep').click()}}
 const title=form.elements.title,clock=form.elements.startAt
 title.addEventListener('input',()=>{const t=slot({title:title.value});if(t.time)clock.value=t.time})
 clock.oninput=()=>{title.value=(clock.value?clock.value+' ':'')+slot({title:title.value}).title}
 return async (f,item)=>{
   const steps=Array.from(panel.querySelectorAll('#subList label'),l=>({title:l.querySelector('span').textContent,done:l.querySelector('input').checked}))
   if(q('#stepText').value.trim())steps.push({title:q('#stepText').value.trim(),done:false})
   const before=meta(item.id)
   const prefs={...before,steps,repeat:f.get('repeat'),every:Number(f.get('every')||2),remind:f.get('remind')??before.remind??'off'}
   if(prefs.remind!=='off'&&alerts()){
     if(!slot(item).time)throw Error('设置提醒前，请先填写开始时间。')
     if(!item.done&&alarmTime(item,prefs)<=Date.now())throw Error('提醒时间已经过去，请调整时间。')
     await notifications.allow()
   }
   return {taskPrefs:{...db.taskPrefs,[item.id]:prefs}}
 }
}
export function nextDate(task,prefs){
 const date=dayFrom(task.date)
 const n=prefs.repeat==='weekly'?7:prefs.repeat==='interval'?prefs.every:1
 let next=offsetDay(date,n)
 if(prefs.repeat==='weekday')while([0,6].includes(next.getDay()))next=offsetDay(next,1)
 return localDate(next)
}
export async function finishTask(t){
 const m=meta(t.id)
 if(!t.done&&m.steps?.some(s=>!s.done)&&!confirm('还有未完成的子任务，仍要完成此任务吗？'))return false
 const changes=[{item:{...t,done:!t.done}}],patch={}
 if(!t.done&&m.repeat&&m.repeat!=='none'&&!m.generated){
   const id='m-'+uuid()
   const next={...t,id,date:nextDate(t,m),version:'',done:false}
   changes.push({item:next})
   patch.taskPrefs={...db.taskPrefs,[t.id]:{...m,generated:id},[id]:{...m,steps:(m.steps||[]).map(s=>({...s,done:false}))}}
 }
 if(!t.done&&db.focus?.id===t.id)patch.focus=null
 await commit(changes,patch)
 return true
}
export function priorityOrder(day){
 const order=db.orders?.[day]||[],positions=new Map(order.map((id,i)=>[id,i]))
 return (a,b)=>(positions.get(a.id)??Infinity)-(positions.get(b.id)??Infinity)||byTime(a,b)
}
export function conflicts(tasks){
 const ordered=tasks.filter(t=>slot(t).time&&!t.done&&t.minutes>0).sort(byTime)
 const ids=new Set()
 ordered.forEach((a,i)=>{
   for(const b of ordered.slice(i+1)){
     if(slot(b).order>=slot(a).order+a.minutes)break
     ids.add(a.id);ids.add(b.id)
   }
 })
 return ids
}
export function taskBadge(t){
 const m=meta(t.id),parts=[]
 if(m.steps?.length)parts.push(m.steps.filter(s=>s.done).length+'/'+m.steps.length+' 子任务')
 if(m.repeat&&m.repeat!=='none')parts.push(repeat[m.repeat])
 if(m.remind!=null&&m.remind!=='off')parts.push('提醒')
 return parts.length?'<small class="taskBadge">'+parts.join(' · ')+'</small>':''
}
export async function trashTask(item){
 const trash=[{item,at:Date.now(),prefs:meta(item.id)},...(db.trash||[])].slice(0,100)
 await commit([{item,remove:true}],{trash,...(db.focus?.id===item.id?{focus:null}:{})})
}
export function trashBin({modal,toast,autoSync}){
 const trash=db.trash||[]
 const p=modal(panelHead('回收站')+'<p class="hint">保留最近 100 项删除。恢复时若原任务已同步删除，会新建一份。</p>'+ (trash.map(({item,at},i)=>`<button class="toolRow" data-restore="${i}">${icon(RotateCcw)}<span>${esc(item.title)}<small>${new Date(at).toLocaleString()}</small></span>恢复</button>`).join('')||'<p class="toolNotice">回收站为空</p>'))
 p.classList.add('toolSheet')
 p.querySelectorAll('[data-restore]').forEach((b,i)=>b.onclick=async()=>{
   const {item,prefs}=trash[i],pending=db.pending[item.id]
   if(!confirm('恢复「'+item.title+'」？'))return
   if(syncingNow()||pending?.sent||db.problems[item.id])return toast('请先完成同步或处理冲突。')
   const id=pending?.delete?item.id:'m-'+uuid()
   const g=db.items[item.goal]
   const goal=g&&!g.done&&!projectPaused(g,db.goalInfo)?item.goal:''
   try{await commit([{item:{...item,id,version:pending?.delete?item.version:'',goal}}],{trash:trash.filter(x=>x!==trash[i]),taskPrefs:{...db.taskPrefs,[id]:prefs}})
   p.remove();toast('任务已恢复');autoSync()}catch(e){toast(e.message)}
 })
}
import {syncing} from './sync.js'
const syncingNow=()=>syncing
function alarmTime(t,m){return new Date(t.date+'T'+slot(t).time+':00').getTime()-Number(m.remind)*60000}
let last='',alarmTimer
export function refreshAlerts(toast){
 clearTimeout(alarmTimer)
 alarmTimer=setTimeout(async()=>{
   const all=rows().filter(t=>t.kind==='task'&&!t.done)
   const focus=db.focus?.end>Date.now()?db.focus:null
   const events=all.filter(t=>slot(t).time&&meta(t.id).remind!=null&&meta(t.id).remind!=='off').map(t=>({id:t.id,title:t.title,at:alarmTime(t,meta(t.id))})).filter(x=>x.at>Date.now())
   events.push(...scheduledBriefs(all,db.briefs))
   if(focus)events.push({id:'focus',title:'专注结束 · '+focus.title,at:focus.end})
   const payload=JSON.stringify([events,focus])
   if(payload===last)return
   if(Capacitor.isPluginAvailable('SystemTools'))live.focus({focus}).catch(()=>{})
   if(alerts())try{await notifications.replace({events:events.sort((a,b)=>a.at-b.at).slice(0,60)})}catch(e){if(events.length)toast(e.message);return}
   last=payload
   if(events.length>60)toast('已安排最近 60 条提醒')
 },200)
}
export function focusView(task,{modal,toast}){
 const active=db.focus?.end>Date.now()?db.focus:null
 const t=active||task
 if(!t)return
 const p=modal(panelHead('专注')+`<p class="toolNotice">${esc(t.title)}</p><div class="focusTime"></div><div class="toolActions">${active?'<button id="stopFocus">结束专注</button>':'<input id="duration" aria-label="专注分钟" type="number" min="1" max="240" value="'+Math.min(240,task.minutes||25)+'"><span>分钟</span><button class="primary" id="startFocus">开始专注</button>'}</div>`)
 p.classList.add('toolSheet')
 const tick=()=>{if(!p.isConnected)return clearInterval(timer)
 const n=Math.max(0,Math.ceil((t.end-Date.now())/1000));p.querySelector('.focusTime').textContent=n?Math.floor(n/60)+':'+String(n%60).padStart(2,'0'):'专注已结束'}
 const timer=active?setInterval(tick,500):null
 if(active)tick()
 p.querySelector('.toolActions button').onclick=async()=>{
   if(!active){
    const minutes=Number(p.querySelector('#duration').value)
    if(!Number.isInteger(minutes)||minutes<1||minutes>240)return toast('请输入 1 到 240 分钟')
    if(alerts())try{await notifications.allow()}catch{toast('未开启通知，请在应用内查看计时')}
    db.focus={id:t.id,title:t.title,start:Date.now(),end:Date.now()+minutes*60000}
   }else db.focus=null
   await save();p.remove();if(!active)focusView(t,{modal,toast})
 }
}
export function timeline(day,options){
 const {modal,toast,editor}=options
 const list=rows().filter(t=>t.kind==='task'&&t.date===day&&!t.done).sort(priorityOrder(day))
 const clash=conflicts(list)
 const p=modal(panelHead('时间轴')+`<p class="hint">${day} · ${list.length} 项待办${clash.size?' · '+clash.size+' 项时间重叠':''}</p><div id="timeline"></div>
 <div class="toolActions"><button id="bin">${icon(Trash2)} 回收站</button><button id="sortTime">按时间排列</button>${db.focus?.end>Date.now()?'<button id="activeFocus">查看专注</button>':''}</div>`)
 p.classList.add('toolSheet')
 const rail=p.querySelector('#timeline')
 const draw=()=>{rail.innerHTML=list.map((t,i)=>`<div class="toolLine" data-pos="${i}"><button class="handle" aria-label="拖动排序，轻点上移">${icon(GripVertical)}</button><button class="timelineTitle"><small>${slot(t).time||'未定时间'} · ${t.minutes} 分钟${clash.has(t.id)?'<em>时间冲突</em>':''}</small>${esc(slot(t).title)}</button><button class="focusStart" aria-label="专注">${icon(Timer)}</button></div>`).join('')||'<p class="toolNotice">当天没有待办</p>'}
 draw()
 async function order(from,to){
   if(from===to)return
   if(from<0)list.sort(byTime)
   else list.splice(to,0,...list.splice(from,1))
   db.orders={...db.orders,[day]:from<0?[]:list.map(t=>t.id)}
   await save();draw()
 }
 let drag
 rail.onpointerdown=e=>{
   const handle=e.target.closest('.handle')
   if(!handle)return
   const line=handle.parentElement
   drag={line,from:+line.dataset.pos,y:e.clientY,id:e.pointerId}
   rail.setPointerCapture(e.pointerId);line.classList.add('sorting')
 }
 rail.onpointermove=e=>{if(drag)drag.line.style.transform='translateY('+(e.clientY-drag.y)+'px)'}
 const cancel=()=>{drag=null;draw()}
 rail.onpointercancel=cancel
 rail.onpointerup=e=>{
   if(!drag)return
   const {from,line,y}=drag;drag=null;line.style.transform='';line.classList.remove('sorting')
   const idx=[...rail.children].findIndex(l=>l.getBoundingClientRect().bottom>=e.clientY)
   order(from,Math.abs(e.clientY-y)<5?Math.max(0,from-1):idx<0?list.length-1:idx).catch(e=>toast(e.message))
 }
 rail.onclick=e=>{
   const line=e.target.closest('[data-pos]')
   if(!line||e.target.closest('.handle'))return
   const t=list[+line.dataset.pos]
   if(e.target.closest('.focusStart'))focusView(t,options)
   else{p.remove();editor(t)}
 }
 p.querySelector('#sortTime').onclick=()=>order(-1,0)
 p.querySelector('#bin').onclick=()=>{p.remove();trashBin(options)}
 const active=p.querySelector('#activeFocus')
 if(active)active.onclick=()=>focusView(null,options)
}
