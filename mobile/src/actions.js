import {db,rows,commit,uuid,syncing} from './sync.js'
import {esc,localDate,projectPaused,overdue} from './planning.js'
import {parseWhen,number} from './dates.js'
import {byTime} from './appearance.js'

function eligible(t){
  const g=db.items[t.goal]
  return !t.goal||t.goal===db.inbox||g&&!g.done&&!projectPaused(g,db.goalInfo)&&!db.pending[g.id]?.delete
}
function tasks(text,day,goal){
 const lines=text.replace(/^(?:请|帮我|请帮我)?(?:创建|新建|添加|新增|记下)(?:一[项个条])?(?:以下)?(?:任务|待办|提醒)?[：:\s]*/,'').split(/[\n；;]+/).map(s=>s.replace(/^\s*(?:[-*•]|\d+[、.])\s*(?:\[[ x]\])?\s*/,'').trim()).filter(Boolean)
 if(lines.length>30)throw Error('一次最多预览 30 项，请分批处理。')
 return lines.map(line=>{
 const p=parseWhen(line)
 if(!p.subject||p.title.length>500)throw Error('请检查任务标题，每项需要 1 至 500 字。')
 return {after:{id:'m-'+uuid(),kind:'task',title:p.title,body:'',date:p.date||day,goal,done:false,minutes:30,priority:'medium',version:''}}
 })
}
const unchanged=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function planned(question,session,options,force){
 const {goalID='',date}=options
 const today=localDate()
 if(force)return tasks(question,date||today,goalID)
 if(/^(撤销|取消)(刚才|上次|上一批|上一步|刚刚)?(的)?(修改|操作|调整|安排|创建|任务)?[。！]?$/.test(question)){
   if(!db.lastPlan)throw Error('没有可撤销的 Pilo 修改。')
   return db.lastPlan.entries.map(e=>({before:e.after,after:e.before,undo:true}))
 }
 if(/^(不要|别|不必|怎么|如何)|[?？]$/.test(question))return
 const when=parseWhen(question)
 const index=question.match(/第([一二两三四五六七八九十\d]+)[个项条]/)
 if(index&&when.date&&/改|挪|调|移|推迟/.test(question)){
   const i=number(index[1])-1
   const entries=session.plan||db.lastPlan?.entries
   if(!entries?.[i])throw Error('找不到对应的方案条目，请重新指定任务。')
   const fresh=session.plan?entries:entries.map(e=>({before:e.after,after:e.after}))
   return fresh.map((e,j)=>i!==j?e:{...e,after:{...e.after,date:when.date,...(when.time?{title:when.time+' '+e.after.title.replace(/^\d{1,2}:\d\d\s+/,'')}:{})}}).filter(e=>!unchanged(e.after,e.before))
 }
 if(when.date&&/(?:改到|推迟到|移到|挪到|改至|调整到|顺延到|延到)/.test(question)){
   const list=rows().filter(t=>t.kind==='task'&&!t.done&&(!goalID||t.goal===goalID)&&eligible(t)).sort(byTime)
   const target=parseWhen(question.split(/改到|推迟到|移到|挪到|改至|调整到|顺延到|延到/).pop())
   if(!target.date)throw Error('请说明要改到哪一天。')
   const named=list.filter(t=>question.includes(t.title.replace(/^\d{1,2}:\d\d\s+/,'')))
   const selected=named.length?named:/逾期/.test(question)?list.filter(overdue):/今天|今日|这天|全部待办/.test(question)?list.filter(t=>t.date===(/今天|今日/.test(question)?today:date)):[]
   if(!selected.length)throw Error('未找到对应的待办，请写出任务名或指定今天的待办。')
   if(selected.length>30)throw Error('找到超过 30 项待办，请指定具体项目或任务。')
   return selected.map(before=>({before,after:{...before,date:target.date,...(target.time?{title:target.time+' '+before.title.replace(/^\d{1,2}:\d\d\s+/,'')}:{})}}))
 }
 if(/^(?:请|帮我|请帮我)?(?:添加|新建|创建|新增|记下)(?:一[项个条])?(?:任务|待办|提醒|以下)|提醒我/.test(question))return tasks(question,date||today,goalID)
}
export function actionIntent(text,session,options,after,force=false){
 const {modal,toast,autoSync}=options
 const entries=planned(text,session,options,force)
 if(!entries)return false
 if(!entries.length)throw Error('没有需要调整的任务。')
 const undo=entries[0].undo
 const ticket=db.lastPlan?.id
 const panel=modal(`<button class="close" data-close aria-label="关闭">×</button><h2>${undo?'撤销上次操作':'确认任务安排'}</h2>
 <p class="hint">${undo?'请核对将恢复或移除的任务。':'先核对日期和标题，确认后写入手机。可返回对话继续调整。'}</p>
 <form>${entries.map(({before,after},i)=>`<div class="planEntry"><label class="toolLine"><input type="checkbox" name="use${i}" checked ${undo?'disabled':''}><span><strong>${i+1} · ${!after?'移除':before?'改期':'新建'}　${esc((before||after).title)}</strong><small>${before?esc(before.date):esc(db.items[after.goal]?.title||'默认收件箱')}${before&&after?' → '+esc(after.date):''}</small></span></label>${after&&!undo?`<div class="toolLine"><input aria-label="任务标题" type="text" name="title${i}" maxlength="500" value="${esc(after.title)}"><input aria-label="任务日期" type="date" name="date${i}" value="${esc(after.date)}"></div>`:''}</div>`).join('')}
 <div class="error" role="alert"></div><div class="toolActions"><button data-close type="button">返回</button><button class="primary" id="confirmPlan">${undo?'确认撤销':'确认保存'}</button></div></form>`,async f=>{
 try{
   if(syncing)throw Error('正在同步，请稍后确认。')
   if(undo&&db.lastPlan?.id!==ticket)throw Error('方案已更新，请重新预览。')
   const selected=entries.flatMap(({before,after},i)=>{
     if(!undo&&!f.has('use'+i))return []
     const next=undo?after:{...after,title:String(f.get('title'+i)).trim(),date:f.get('date'+i)}
     if(next&&(!next.title||!next.date||!eligible(next)))throw Error('请检查标题、日期及所属项目。')
     if(before&&(!unchanged(db.items[before.id],before)||db.pending[before.id]?.delete||db.problems[before.id]))throw Error('任务已被修改，请重新生成方案。')
     if(!before&&db.items[next.id])throw Error('这项任务已经保存。')
     return [{before,after:next}]
   })
   if(!selected.length)throw Error('请至少选择一项。')
   await commit(selected.map(e=>({item:e.after||e.before,remove:!e.after})),{lastPlan:undo?null:{id:uuid(),entries:selected}})
   session.plan=null
   panel.remove()
   after((undo?'已在手机撤销 ':'已在手机保存 ')+selected.length+' 项任务。'+(undo?'':'输入「撤销」可以恢复。'))
   toast(undo?'已撤销':'已保存到手机')
   autoSync()
 }catch(e){panel.querySelector('.error').textContent=e.message}
 })
 panel.classList.add('toolSheet')
 if(!undo)session.plan=entries
 return true
}
