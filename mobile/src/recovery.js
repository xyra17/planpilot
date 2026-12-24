import {snapshots,snapshot} from './archive.js'
import {db,rows,save,syncing,commit,uuid,remoteURL,probe,refreshBackground} from './sync.js'
import {icon,esc} from './planning.js'
import {History,Archive,ChevronRight,Globe,X,RotateCcw} from 'lucide'
import {Capacitor} from '@capacitor/core'
const stamp=at=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
export function dataLink(){
 return db.preview?'':`<button id="recovery" class="toolRow">${icon(History)}<span>同步详情与备份</span>${icon(ChevronRight)}</button>`
}
export function diff(local,remote){
 if(!remote)return ''
 const labels={title:'标题',body:'内容',date:'日期',priority:'优先级',minutes:'用时',done:'完成状态',goal:'所属项目'}
 return '<small>差异 · '+Object.keys(labels).filter(k=>(local[k]??'')!==(remote[k]??'')).map(k=>labels[k]).join('、')+'</small>'
}
function equivalent(a,b){
 return a&&['title','body','date','goal','minutes','done','priority','kind'].every(k=>(a[k]??'')===(b[k]??''))
}
async function restore(copy){
 if(syncing)throw Error('正在同步，请稍后恢复。')
 if((db.workspace||'')!==copy.workspace)throw Error('备份来自其他工作空间。')
 const current=Object.fromEntries(rows().map(t=>[t.id,t]))
 const changes=[],ids=new Map(),prefs={...db.taskPrefs}
 for(const t of copy.items){
   if(!equivalent(current[t.id],t))ids.set(t.id,'m-'+uuid())
 }
 for(const t of copy.items){
    if(!ids.has(t.id))continue
    const id=ids.get(t.id)
    const item={...t,id,version:'',goal:ids.get(t.goal)||t.goal||'',rich:false}
    if(t.kind==='goal')item.done=false
    if(item.goal===db.inbox||(!ids.has(t.goal)&&!current[t.goal]))item.goal=''
    if(!item.done&&current[item.goal]?.done)item.goal=''
    item.title=(t.title||'未命名') .slice(0,490)+' · 恢复'
    changes.push({item})
    if(copy.prefs[t.id])prefs[id]={...copy.prefs[t.id],generated:null,remind:'off'}
 }
 const incoming=[...(db.incoming||[])]
 for(const rec of copy.incoming)if(!incoming.some(r=>r.id===rec.id))incoming.push(rec)
 if(!changes.length&&incoming.length===(db.incoming||[]).length)throw Error('当前内容与备份一致，没有需要恢复的条目。')
 if(!confirm('从 '+stamp(copy.at)+' 恢复 '+changes.length+' 个项目、任务或记录副本和 '+(incoming.length-(db.incoming||[]).length)+' 条暂存？现有内容保留，副本将加入同步队列。'))return false
 await snapshot(db,'恢复前')
 await commit(changes,{taskPrefs:prefs,incoming})
 return true
}
export async function recovery({modal,toast,autoSync}){
 const pending=Object.values(db.pending),count=Object.keys(db.problems).length
 const p=modal(`<button class="close" data-close aria-label="关闭">${icon(X)}</button><h2>同步详情与备份</h2>
 <p class="toolNotice">${db.last?'上次同步 '+stamp(db.last):'尚未同步'}　·　${pending.length} 条待同步　·　${count} 条异常</p>
 ${db.error?'<p class="error">'+esc(db.error)+'</p>':''}
 ${pending.length?`<details class="advanced"><summary>查看待同步内容</summary>${pending.map(r=>`<p class="toolNote">${r.delete?'删除':'保存'} · ${esc(r.item.title)}${db.problems[r.item.id]?'（待处理）':''}</p>`).join('')}</details>`:''}
 ${db.link?`<details class="advanced"><summary>异地连接与后台刷新</summary>
 <p class="toolNote">可使用自己电脑的私有 HTTPS 代理（如 Tailscale Serve）。只在配对后使用，首次保存会验证工作台。清空地址可恢复局域网连接。</p>
 <input id="remote" type="url" autocomplete="off" aria-label="私有 HTTPS 地址" placeholder="https://你的电脑.私有网络.ts.net" value="${esc(db.link.remote)}">
 ${Capacitor.isPluginAvailable('BackgroundPull')?`<label class="toolLine"><span>允许 iOS 后台拉取<small>系统决定执行时间，下次打开合并更新。</small></span><input id="background" type="checkbox" ${db.background?'checked':''}></label>`:''}
 <button class="toolRow" id="applyRemote">${icon(Globe)}验证并保存连接</button>
 <p class="toolNote">${db.backgroundAt?'上次后台更新 '+stamp(db.backgroundAt):''}</p></details>`:''}
 <button class="toolRow" id="backup">${icon(Archive)}<span>立即备份<small>本机保留最近 12 份，包含工作内容和收件箱，不含连接密钥。</small></span>${icon(ChevronRight)}</button>
 <div class="error" id="recoveryError" role="alert"></div>
 <div id="copies"></div><h3>操作历史</h3>
 ${(db.history||[]).map(e=>`<div class="toolLine"><span>${esc(e.title)}<small>${stamp(e.at)} · ${esc(e.origin)} · ${e.action}</small></span></div>`).join('')||'<p class="hint">暂无修改记录</p>'}`)
 p.classList.add('toolSheet')
 const q=s=>p.querySelector(s),fail=e=>q('#recoveryError').textContent=e.message
 const draw=async()=>{
   const list=await snapshots(db.workspace)
   q('#copies').innerHTML=list.map((c,i)=>`<button class="toolRow" data-snapshot="${i}">${icon(RotateCcw)}<span>${stamp(c.at)}<small>${c.reason} · ${c.items.length} 项内容 · ${c.incoming.length} 条暂存</small></span>恢复副本</button>`).join('')
   p.querySelectorAll('[data-snapshot]').forEach((b,i)=>b.onclick=async()=>{
     b.disabled=true
     try{if(await restore(list[i])){p.remove();toast('已恢复为副本');autoSync()}}catch(e){fail(e)}finally{b.disabled=false}
   })
 }
 q('#backup').onclick=async()=>{
  q('#backup').disabled=true
  try{await snapshot(db);await draw();toast('已备份到本机')}catch(e){fail(e)}finally{q('#backup').disabled=false}
 }
 if(q('#applyRemote'))q('#applyRemote').onclick=async()=>{
   const b=q('#applyRemote'),link=db.link
   b.disabled=true;q('#recoveryError').textContent=''
   try{
     if(syncing)throw Error('正在同步，请稍后再试。')
     const address=q('#remote').value.trim()
     const remote=address?remoteURL(address):''
     if(remote)await probe(remote)
     if(!p.isConnected||db.link!==link)return
     const old=db.background,oldRemote=link.remote
     link.remote=remote;db.background=!!q('#background')?.checked
     try{await refreshBackground();await save()}catch(e){link.remote=oldRemote;db.background=old;await refreshBackground().catch(()=>{});throw e}
     p.remove();toast('连接设置已保存');autoSync()
   }catch(e){fail(e)}finally{b.disabled=false}
 }
 draw().catch(fail)
}
