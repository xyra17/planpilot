import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { history } from './archive.js'
const enc = new TextEncoder(),
  dec = new TextDecoder()
const bytes = (n) => crypto.getRandomValues(new Uint8Array(n))
export const uuid = () =>
  Array.from(bytes(16), (b) => b.toString(16).padStart(2, '0')).join('')
function base64(arr) {
  let s = ''
  for (let n = 0; n < arr.length; n += 8192)
    s += String.fromCharCode(...arr.subarray(n, n + 8192))
  return btoa(s)
}
export function valid(host) {
  const parts = host.split('.').map(Number)
  return (
    parts.length === 4 &&
    parts.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) &&
    parts.join('.') === host &&
    (parts[0] === 10 ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (!Capacitor.isNativePlatform() && host === '127.0.0.1'))
  )
}
function hostsFrom(value) {
  return [...new Set(String(value ?? '').split(/[,,，\s]+/).map((host) => host.trim()).filter(Boolean))]
}
async function send({ host, remote, key, id }, body) {
  if (!valid(host) && !remote?.startsWith('https://')) throw Error('请输入电脑显示的局域网地址或私有 HTTPS 地址')
  const nonce = uuid(),
    iv = bytes(12)
  const aes = await crypto.subtle.importKey(
    'raw',
    await crypto.subtle.digest('SHA-256', enc.encode('planpilot-v1:' + key)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode('request:' + id) },
    aes,
    enc.encode(JSON.stringify({ ...body, nonce, time: Date.now() / 1000 })),
  )
  const packet = new Uint8Array(12 + encrypted.byteLength)
  packet.set(iv)
  packet.set(new Uint8Array(encrypted), 12)
    const url = linkURL({host,remote}) + '/exchange',
    data = { id, box: base64(packet) },
    headers = { 'Content-Type': 'application/json' }
  let result
  try {
    if (Capacitor.isNativePlatform()) {
      const reply = await CapacitorHttp.post({
        url,
        data,
        headers,
        connectTimeout: 4500,
        readTimeout: body.type === 'pilo' ? 60000 : 20000,
        disableRedirects: true,
      })
      if (reply.status !== 200) throw Error()
      result =
        typeof reply.data === 'string' ? JSON.parse(reply.data) : reply.data
    } else {
      const controller = new AbortController(),
        timer = setTimeout(
          () => controller.abort(),
          body.type === 'pilo' ? 60000 : 15000,
        )
      try {
        const reply = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(data),
          signal: controller.signal,
          redirect: 'error',
          credentials: 'omit',
        })
        if (!reply.ok) throw Error()
        result = await reply.json()
      } finally {
        clearTimeout(timer)
      }
    }
    const box = Uint8Array.from(atob(result.box), (c) => c.charCodeAt(0))
    return JSON.parse(
      dec.decode(
        await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: box.slice(0, 12),
            additionalData: enc.encode('response:' + nonce),
          },
          aes,
          box.slice(12),
        ),
      ),
    )
  } catch (error) {
    const reason = error?.name === 'AbortError' ? '连接超时' : '电脑未响应'
    throw Error(id === 'pair' ? `无法连接电脑（${reason}）。请确认两端在同一 Wi‑Fi，并允许 PlanPilot 访问本地网络` : `暂时连不上电脑（${reason}）`)
  }
}

export let db = {
  items: {},
  pending: {},
  problems: {},
  link: null,
  last: 0,
  theme: 'auto',
  chat: [],
  schemaVersion: 2,
}
const objectStateKeys = ['items', 'pending', 'problems', 'taskPrefs', 'goalInfo', 'orders']
function normaliseState(saved = {}) {
  db = { ...db, ...saved }
  for (const key of objectStateKeys)
    if (!db[key] || typeof db[key] !== 'object' || Array.isArray(db[key])) db[key] = {}
  if (!Array.isArray(db.history)) db.history = []
  if (!Array.isArray(db.incoming)) db.incoming = []
  if (!Array.isArray(db.chat)) db.chat = []
  if (db.link !== null && typeof db.link !== 'object') db.link = null
  if (typeof db.last !== 'number') db.last = 0
  db.schemaVersion = 2
  return db
}
let disk,
  active = false
export const count = () => Object.keys(db.pending).length
export const rows = () =>
  Object.values(db.items).filter((i) => !db.pending[i.id]?.delete)
let changeQueued = false
export const changed = () => {
  if (changeQueued) return
  changeQueued = true
  queueMicrotask(() => {
    changeQueued = false
    window.dispatchEvent(new Event('stored'))
  })
}
export function save({ notify = true } = {}) {
  return new Promise((resolve, reject) => {
    const tx = disk.transaction('data', 'readwrite')
    tx.objectStore('data').put(db, 'state')
    tx.oncomplete = () => {
      if (notify) changed()
      resolve()
    }
    tx.onabort = () => reject(Error('本机存储失败，请检查剩余空间'))
  })
}
export async function init() {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('planpilot-pocket', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('data')
    req.onerror = () => reject(Error('无法访问本机数据'))
    req.onsuccess = () => {
      disk = req.result
      const read = disk.transaction('data').objectStore('data').get('state')
      read.onsuccess = async () => {
        const migrate = !read.result || read.result.schemaVersion !== 2 ||
          objectStateKeys.some((key) => !read.result || !(key in read.result))
        if (read.result) normaliseState(read.result)
        if (migrate) {
          try { await save({ notify: false }) } catch {}
        }
        resolve()
      }
      read.onerror = () => reject(Error('读取失败'))
    }
  })
}
function queue(item, remove) {
  if (db.problems[item.id] && !db.problems[item.id].error)
    throw Error('请先处理这条同步冲突')
  const problem = db.problems[item.id]
  if (problem) delete db.problems[item.id]
  const previous = db.pending[item.id]
  // A timeout may happen after the desktop has committed a write. Replay
  // that exact operation first, then rebase any subsequent local edits.
  const sent = previous?.sent
    ? previous.sent === true
      ? { op: previous.op, item: previous.item, delete: previous.delete }
      : previous.sent
    : null
  if (remove && !item.version && !sent) {
    if (item.kind === 'goal' && rows().some((i) => i.goal === item.id))
      throw Error('项目下还有内容，请先移出')
    delete db.items[item.id]
    delete db.pending[item.id]
  } else {
    db.items[item.id] = item
    db.pending[item.id] = { op: uuid(), item, delete: remove, sent }
  }
}

let writing=false
export async function commit(changes,patch={}){
  if(writing)throw Error('正在保存，请稍后重试')
  const before={items:db.items,pending:db.pending,problems:db.problems}
  for(const key of Object.keys(patch))before[key]=db[key]
  writing=true
  try{
    db.items={...db.items};db.pending={...db.pending};db.problems={...db.problems}
    for(const {item,remove=false} of changes)queue(item,remove)
    Object.assign(db,patch)
    db.history=history(db,'手机',changes)
    await save()
    try {
      const { snapshot } = await import('./archive.js')
      await snapshot(db,'自动备份')
    } catch {}
  }catch(e){Object.assign(db,before);throw e}
  finally{writing=false}
}
export const edit=(item,remove=false)=>commit([{item,remove}])

export function remoteURL(value){
  const url=new URL(value)
  if(url.protocol!=='https:') throw Error('异地连接必须使用 HTTPS。')
  url.pathname=url.pathname.replace(/\/$/,'')
  return url.toString().replace(/\/$/,'')
}
export async function probe(base){
  const response=await fetch(base+'/status',{method:'GET',redirect:'error',credentials:'omit',headers:{accept:'application/json'}})
  if(!response.ok) throw Error('无法验证私有连接，请检查地址和电脑服务。')
  const status=await response.json()
  if(status.enabled===false) throw Error('电脑端同步服务未启动。')
  return status
}
export async function refreshBackground(){
  const plugin=Capacitor.isPluginAvailable('BackgroundPull')?Capacitor.Plugins?.BackgroundPull:null
  if(!plugin)return
  if(db.background)await plugin.schedule({minutes:30})
  else await plugin.cancel()
}
function linkURL({host,remote}){return remote?.startsWith('https://')?remote.replace(/\/$/,''):'http://'+host+':38476'}
export async function pair(host, code) {
  if (db.link || active) throw Error('请先断开已有设备')
  const key = code.trim().toLowerCase().replace(/[ -]/g, '')
  if (!/^[a-f0-9]{32}$/.test(key)) throw Error('请填写完整的 32 位配对码')
  const candidates = hostsFrom(host)
  if (!candidates.length || candidates.some((candidate) => !valid(candidate)))
    throw Error('请输入电脑显示的局域网地址')
  let linked
  let lastError
  for (const candidate of candidates) {
    try {
      linked = await send(
        { host: candidate, key, id: 'pair' },
        {
          type: 'pair',
          platform: Capacitor.getPlatform(),
          workspace: db.workspace,
        },
      )
      linked.host = candidate
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!linked) throw lastError || Error('配对失败，请检查网络和配对码')
  if (
    linked.error === 'wrong_workspace' ||
    (db.workspace && linked.workspace !== db.workspace)
  )
    throw Error('这台电脑与原工作空间不同。请连接原电脑，手机内容已保留。')
  if (!linked.id || !linked.key || !linked.workspace)
    throw Error('请使用支持工作空间校验的桌面版本')
  db.workspace = linked.workspace
  db.frozen = false
  db.error = ''
  db.link = { ...linked, host: linked.host }
  await save()
}
export async function disconnect() {
  if (active) throw Error('同步中，请稍后重试')
  db.workspace = db.link?.workspace || db.workspace
  db.link = null
  db.last = 0
  db.error = ''
  // Freeze previously paired data locally. Never silently upload it to another computer.
  db.frozen = true
  await save()
}
export async function resolve(id, action) {
  if (!db.problems[id] || db.problems[id].error) throw Error('请编辑后重试')
  const local = db.items[id],
    remote = db.problems[id]?.current
  if (action === 'copy') {
    const copy = {
      ...local,
      id: uuid(),
      version: '',
      title: local.title + ' · 副本',
    }
    if (!db.items[copy.goal]) copy.goal = ''
    db.items[copy.id] = copy
    db.pending[copy.id] = { op: uuid(), item: copy, delete: false }
    if (local.kind === 'goal' && !remote)
      for (const p of Object.values(db.pending))
        if (p.item.goal === id) {
          p.item.goal = copy.id
          db.items[p.item.id].goal = copy.id
        }
  }
  if (remote) db.items[id] = remote
  else delete db.items[id]
  delete db.pending[id]
  delete db.problems[id]
  await save()
}
export async function ask(request) {
  if (!db.link) throw Error('请先配对电脑，或改用手机直连。')
  const link = db.link
  const result = await send(link, { type: 'pilo', request })
  if (link !== db.link || result.error === 'revoked') throw Error('配对已失效，请重新连接电脑。')
  if (result.error) throw Error(result.error)
  if (!result.answer || result.route !== request.route) throw Error('请更新并重新打开电脑端 PlanPilot。')
  return result.answer
}
export let syncing = false
export async function sync() {
  if (!db.link || active || writing || db.frozen) return false
  active = syncing = true
  changed()
  try {
    const link = db.link
    const check = (result) => {
      if (result.error === 'revoked') throw Error('设备授权已撤销，请重新配对')
    }
    for (const id of Object.keys(db.pending).sort(
      (a, b) =>
        Number(db.items[b]?.kind === 'goal') -
        Number(db.items[a]?.kind === 'goal'),
    )) {
      const change = db.pending[id]
      if (!change || db.problems[id] || db.pending[change.item.goal]) continue
      const sent =
        change.sent && change.sent !== true
          ? change.sent
          : { op: change.op, item: change.item, delete: change.delete }
      change.sent = sent
      await save({notify:false})
      const receipt = await send(link, { type: 'write', change: sent })
      check(receipt)
      const latest = db.pending[id]
      if (receipt.conflict || receipt.error) {
        latest.sent = null
        db.problems[id] = { ...receipt, local: latest.item }
      } else {
        if (receipt.old !== id || (!sent.delete && !receipt.item?.version))
          throw Error('回执不完整，将自动重试')
        delete db.items[id]
        delete db.pending[id]
        if (receipt.item) {
          const remote = receipt.item
          if(id!==remote.id){
            if(db.taskPrefs?.[id]){db.taskPrefs[remote.id]=db.taskPrefs[id];delete db.taskPrefs[id]}
            if(db.focus?.id===id)db.focus.id=remote.id
            for(const m of Object.values(db.taskPrefs||{}))if(m.generated===id)m.generated=remote.id
            for(const [day,order] of Object.entries(db.orders||{}))db.orders[day]=order.map(x=>x===id?remote.id:x)
          }
          for(const entry of db.lastPlan?.entries || []){
            if(entry.after.id===id && JSON.stringify(entry.after)===JSON.stringify(sent.item)){
              entry.after={...remote}
              if(entry.before)entry.before={...entry.before,id:remote.id,version:remote.version}
            }
            if(entry.after.goal===id)entry.after.goal=remote.id
          }
          if (latest.op !== sent.op) {
            const rebased = {
              ...latest.item,
              id: remote.id,
              version: remote.version,
              goal: remote.goal || latest.item.goal,
            }
            db.items[remote.id] = rebased
            db.pending[remote.id] = { ...latest, item: rebased, sent: null }
          } else db.items[remote.id] = remote
          if (sent.item.kind === 'goal' && id !== remote.id) {
            window.dispatchEvent(
              new CustomEvent('goalReplaced', {
                detail: { from: id, to: remote.id },
              }),
            )
            for (const rec of Object.values(db.items))
              if (rec.goal === id) rec.goal = remote.id
            for (const p of Object.values(db.pending))
              if (p.item.goal === id) p.item.goal = remote.id
          }
        }
      }
      await save({notify:false})
    }
    const known = Object.fromEntries(
      Object.values(db.items)
        .filter((i) => i.version)
        .map((i) => [i.id, i.version]),
    )
    const result = await send(link, { type: 'pull', known })
    check(result)
    for (const i of result.items) if (!db.pending[i.id]) db.items[i.id] = i
    for (const id of result.removed) if (!db.pending[id]) delete db.items[id]
    db.goalInfo = result.goalInfo || {}
    db.inbox = result.inbox
    db.timezone = result.timezone
    if (typeof result.piloLocalOnly === 'boolean') db.piloLocalOnly = result.piloLocalOnly
    db.last = Date.now()
    db.error = ''
    await save()
    return true
  } catch (e) {
    db.error = e.message
    try { await save() } catch {}
    throw e
  } finally {
    active = syncing = false
    changed()
  }
}
