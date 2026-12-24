import {Capacitor,registerPlugin} from '@capacitor/core'
import {db,save,uuid} from './sync.js'
import {parseWhen} from './dates.js'
import {esc,icon,localDate} from './planning.js'
import {Mic,ImagePlus,Inbox,ChevronRight} from 'lucide'
const native=registerPlugin('PocketCapture')
const available=()=>Capacitor.isPluginAvailable('PocketCapture')&&!db.preview
const key='planpilot.capture'
function draft(k,value){
 if(db.preview)return ''
 try{
   if(value===undefined)return localStorage.getItem(k)||''
   if(value)localStorage.setItem(k,value);else localStorage.removeItem(k)
 }catch{return false}
}
export function editorDraft(panel,task,old,seed){
 const form=panel.querySelector('form')
 const name=key+'.'+(old?.id|| (task?'task':'note'))+'.'+(seed.incoming||seed.goal||'')
 const title=form.elements.title
 const saved=draft(name)
 if(saved&&!seed.title&&!seed.body){
   const restore=document.createElement('button')
   restore.className='draftResume';restore.type='button';restore.textContent='恢复上次未保存的草稿'
   form.prepend(restore)
   restore.onclick=()=>{
     const values=JSON.parse(saved)
     for(const [k,v] of Object.entries(values)){
       const el=form.elements.namedItem(k)
       if(el && (el.tagName!=='SELECT'||Array.from(el.options).some(o=>o.value===v)))el.value=v
     }
     restore.remove()
     form.elements.date?.dispatchEvent(new Event('input'))
   }
 }
 if(task&&!old){
   const hint=document.createElement('button')
   hint.type='button';hint.className='draftResume';hint.hidden=true
   title.after(hint)
   title.addEventListener('input',()=>{
      const t=parseWhen(title.value)
      hint.hidden=!t.date||!t.subject
      hint.textContent='应用识别的时间 · '+(t.date||'')+' '+t.time
      hint.onclick=()=>{
        title.value=t.title;form.elements.date.value=t.date
        form.elements.date.dispatchEvent(new Event('input',{bubbles:true}))
        hint.hidden=true
      }
   })
 }
 const persist=()=>{if(draft(name,JSON.stringify(Object.fromEntries(new FormData(form))))===false)panel.querySelector('.error').textContent='无法自动保存草稿，请检查空间。'}
 form.addEventListener('input',persist)
 form.addEventListener('change',persist)
 return ()=>draft(name,'')
}
export async function receive(){
 if(!available())return
 const {items=[]}=await native.incoming()
 if(!items.length)return
 const list=db.incoming||=[]
 for(const t of items)if(!list.some(x=>x.id===t.id)&&t.text)list.unshift({...t,at:Date.now()})
 await save()
 await native.ack({ids:items.map(i=>i.id)})
 window.dispatchEvent(new CustomEvent('received',{detail:items}))
}
export function openInbox({modal,toast,editor},initial=''){
 const list=db.incoming||=[]
 const panel=modal(`<button class="close" data-close aria-label="关闭">×</button><h2>快速收集</h2><p class="hint">先记下来，稍后再整理。收件箱仅保存在本机。</p>
 <textarea id="captureText" aria-label="快速记录" maxlength="20000" placeholder="例如，明天下午三点核对合同…"></textarea>
 <div class="captureTools">${available()?`<button id="dictate" aria-label="开始录音">${icon(Mic)}</button><button id="ocr" aria-label="识别图片">${icon(ImagePlus)}</button><input id="sourceImage" type="file" accept="image/*" hidden>`:''}<button id="stash">暂存</button><button class="primary" id="sortCapture">整理</button></div>
 <div class="error" role="status"></div><h3>收件箱 · ${list.length}</h3>
 ${list.map((r,i)=>`<button class="toolRow" data-incoming="${i}">${icon(Inbox)}<span>${esc(r.text.slice(0,58))}<small>${new Date(r.at).toLocaleString('zh-CN')}</small></span>${icon(ChevronRight)}</button>`).join('')||'<p class="hint">还没有暂存的内容</p>'}`)
 panel.classList.add('toolSheet')
 const q=s=>panel.querySelector(s),field=q('#captureText'),error=q('.error')
 field.value=[draft(key),initial].filter(Boolean).join('\n')
 field.oninput=()=>{if(draft(key,field.value)===false)error.textContent='无法自动保存草稿。'}
 if(initial)field.oninput()
 async function stash(){
   const text=field.value.trim()
   if(!text){error.textContent='先写点内容。';return}
   const rec={id:uuid(),text,at:Date.now()}
   list.unshift(rec)
   try{await save();draft(key,'');panel.remove();return rec}
   catch(e){list.splice(list.indexOf(rec),1);error.textContent=e.message}
 }
 const show=r=>{
   panel.remove()
   const t=parseWhen(r.text.split('\n')[0])
   const s=modal(`<button class="close" data-close aria-label="关闭">×</button><h2>整理收件箱</h2><p class="toolNotice">${esc(r.text)}</p>
    <button class="toolRow" id="makeTask"><span>转为任务<small>${esc(t.date||localDate())}　${esc(t.time)}</small></span>${icon(ChevronRight)}</button>
    <button class="toolRow" id="makeNote">转为记录</button><button class="toolRow" id="dropCapture">从收件箱移除</button>`)
   s.classList.add('toolSheet')
   const act=task=>{s.remove();editor(null,task,{incoming:r.id,title:(task&&t.subject?t.title:r.text.split('\n')[0]).slice(0,500),date:t.date,body:task?r.text.split('\n').slice(1).join('\n'):r.text})}
   s.querySelector('#makeTask').onclick=()=>act(true)
   s.querySelector('#makeNote').onclick=()=>act(false)
   s.querySelector('#dropCapture').onclick=async()=>{if(confirm('移除这条暂存内容？')){db.incoming=list.filter(x=>x.id!==r.id);await save();s.remove()}}
 }
 q('#stash').onclick=async()=>{if(await stash())toast('已放入收件箱')}
 q('#sortCapture').onclick=async()=>{const rec=await stash();if(rec)show(rec)}
 panel.querySelectorAll('[data-incoming]').forEach((b,i)=>{const item=list[i];b.onclick=()=>show(item)})
 const append=({text})=>{
   if(!panel.isConnected){if(text){list.unshift({id:uuid(),text,at:Date.now()});save().catch(e=>toast(e.message))}return}
   field.value=[field.value,text].filter(Boolean).join('\n')
   field.oninput();error.textContent=''
 }
 if(!available())return
 q('#ocr').onclick=()=>q('#sourceImage').click()
 q('#sourceImage').onchange=async e=>{
   const file=e.target.files[0]
   if(!file)return
   if(file.size>15000000){error.textContent='请选择 15 MB 以内的图片。';return}
   const reader=new FileReader()
   error.textContent='正在本机识别文字…'
   reader.onload=()=>native.image({data:reader.result.split(',')[1]}).then(append).catch(e=>error.textContent=e.message)
   reader.onerror=()=>error.textContent='无法读取图片。'
   reader.readAsDataURL(file);e.target.value=''
 }
 let recording=false
 const stop=()=>{if(recording)native.finish().catch(()=>{})}
 panel.addEventListener('sheetclosing',stop)
 q('#dictate').onclick=async()=>{
   if(recording)return stop()
   recording=true;error.textContent='正在听，点麦克风结束'
   q('#dictate').setAttribute('aria-label','停止录音')
   try{append(await native.listen())}catch(e){error.textContent=e.message}
   finally{recording=false;q('#dictate').setAttribute('aria-label','开始录音')}
 }
}
export function bindHold(options){
 if(!available())return
 const b=document.querySelector('#add')
 if(b.dataset.voice)return
 b.dataset.voice='true'
 let timer,held=false,ignore=false
 b.addEventListener('pointerdown',e=>{
   if(!e.isPrimary||e.button!==0||b.getAttribute('aria-expanded')==='true')return
   ignore=false
   b.setPointerCapture(e.pointerId)
   timer=setTimeout(async()=>{
     held=ignore=true
     b.classList.add('dictating')
     options.toast('正在听，松开结束')
     try{const {text}=await native.listen();openInbox(options,text)}
     catch(e){options.toast(e.message)}
     finally{held=false;b.classList.remove('dictating')}
   },420)
 })
 const release=()=>{clearTimeout(timer);if(held)native.finish().catch(()=>{})}
 for(const event of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(event,release)
 document.addEventListener('visibilitychange',()=>{if(document.hidden)release()})
 b.addEventListener('click',e=>{if(ignore){ignore=false;e.preventDefault();e.stopImmediatePropagation()}},true)
}
