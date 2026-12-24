// Recovery snapshots live outside the pending-write state. Never archive credentials.
const DAY=86400000
let opening
function database(){
 if(!opening)opening=new Promise((resolve,reject)=>{
  const req=indexedDB.open('planpilot-recovery',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('copies',{keyPath:'at'})
  req.onerror=()=>reject(Error('无法读取备份'))
  req.onsuccess=()=>resolve(req.result)
 })
 return opening
}
export async function snapshots(workspace){
 const disk=await database()
 return new Promise((resolve,reject)=>{
  const req=disk.transaction('copies').objectStore('copies').getAll()
  req.onsuccess=()=>resolve(req.result.filter(x=>(x.workspace||'')===(workspace||'')).reverse())
  req.onerror=()=>reject(Error('读取备份失败'))
 })
}
export async function snapshot(state,reason='手动备份'){
 if(state.preview)throw Error('离线体验不保存备份。')
 const items=Object.values(state.items).filter(i=>!state.pending[i.id]?.delete)
 const copy={at:Date.now(),workspace:state.workspace||'',reason,items,prefs:state.taskPrefs||{},incoming:state.incoming||[],orders:state.orders||{}}
 const list=await snapshots(state.workspace)
 if(reason==='自动备份'&&list[0]&&copy.at-list[0].at<DAY)return
 copy.at=Math.max(copy.at,(list[0]?.at||0)+1)
 const disk=await database()
 await new Promise((resolve,reject)=>{
   const tx=disk.transaction('copies','readwrite'),store=tx.objectStore('copies')
   store.put(copy)
   for(const old of list.slice(11))store.delete(old.at)
   tx.oncomplete=resolve
   tx.onabort=()=>reject(Error('备份失败，请检查本机空间。'))
 })
 return copy
}
export function history(db,origin,changes){
 const events=changes.map(({item,remove=false})=>({at:Date.now(),origin,id:item.id,title:item.title,kind:item.kind,action:remove?'删除':!db.items[item.id]?'新增':db.items[item.id].done!==item.done&&item.done?'完成':'更新'}))
 return [...events,...(db.history||[])].slice(0,200)
}
