// Build a portable, network-free playground from the same entry point.
// Storage and pairing are deliberately absent, so this can be opened from file://.
const fs = require('node:fs')
const esbuild = require('esbuild')
const themes = require('./src/themes.json')
const scenes = require('./src/scenes.json')
const read = (name) => fs.readFileSync(name, 'utf8')
const data = (name) =>
  'data:image/' +
  (name.endsWith('.svg') ? 'svg+xml' : 'webp') +
  ';base64,' +
  fs.readFileSync('www/assets/' + name).toString('base64')
const images = Object.fromEntries(
  fs
    .readdirSync('www/assets')
    .filter((n) => /\.(svg|webp)$/.test(n))
    .map((n) => [n, data(n)]),
)

delete images['night.webp']
delete images['flight.svg']
const sample = `
export const db={preview:true,items:{},problems:{},pending:{},theme:'mist',motion:'immersive'}
export const rows=()=>Object.values(db.items)
export const uuid=()=>String(Math.random()).slice(2)
export function save(){window.dispatchEvent(new Event('stored'));return Promise.resolve()}
export async function edit(item,remove){if(remove)delete db.items[item.id];else db.items[item.id]=item;await save()}
export async function commit(changes,patch={}){for(const c of changes)await edit(c.item,c.remove);Object.assign(db,patch);await save()}
export async function init(){
 const now=new Date()
 const date=now.toLocaleDateString('sv-SE')
 ;['10:00 产品评审','14:00 整理项目笔记','16:30 确认下周排期','确认下周会议时间','更新产品路线图','回复合作方邮件','整理设计规范','复盘用户反馈','归档项目资料','预订会议室','完成本周小结','同步团队日历'].forEach((title,i)=>{
   const id='demo-'+i
   db.items[id]={id,kind:'task',date,title,minutes:[20,45,30,10,35,10][i%6],done:i>=9}
 })
 for(let i=0;i<7;i++){
   const d=new Date(now)
   d.setDate(now.getDate()-((now.getDay()+6)%7)+i)
   const when=d.toLocaleDateString('sv-SE')
   if(when!==date && i%2===0)db.items['next'+i]={id:'next'+i,date:when,title:['梳理项目目标','回访两位新用户','校对周报','整理灵感清单'][i/2],minutes:30,kind:'task'}
 }
 const day=n=>{const d=new Date(now);d.setDate(now.getDate()+n);return d.toLocaleDateString('sv-SE')}
 for(const [id,title,days,body] of [['launch','产品体验升级',6,'梳理访谈反馈，完成新版体验评审。'],['team','团队协作手册',15,''],['archive','季度复盘',-3,'']]){
   db.items[id]={id,kind:'goal',title,date:day(days),body,done:id==='archive'}
 }
 for(let i=0;i<12;i++)db.items['demo-'+i].goal=i>=10?'archive':i%2?'launch':'team'
 db.items['demo-4'].priority='high'
 db.items.yesterday={id:'yesterday',kind:'task',title:'确认体验测试名单',date:day(-1),priority:'high',goal:'launch',minutes:15}
 db.items.tomorrow={id:'tomorrow',kind:'task',title:'更新新版交互说明',date:day(1),goal:'launch',minutes:35}
 db.items.journal={id:'journal',date:day(-3),kind:'note',title:'一周小结',body:'每天下午留出半小时，把零散的反馈收进项目。'}
 db.items.kickoff={id:'kickoff',date:day(-1),kind:'note',goal:'team',title:'协作手册 · 初稿',body:'先写入组流程，再补上每周例会和文档归档的约定。'}
 db.items.note={id:'note',date,kind:'note',goal:'launch',title:'设计评审',body:'本周重点体验日历拖选、任务改期和新建菜单。'}
}
export const syncing=false
export const valid=()=>false
export const sync=()=>{}, pair=()=>{}, resolve=()=>{}, ask=()=>{}, disconnect=()=>{}
export const remoteURL=value=>value
export const probe=async()=>({enabled:true})
export const refreshBackground=async()=>{}
`
async function main() {
  const result = await esbuild.build({
    entryPoints: ['src/app.js'],
    write: false,
    bundle: true,
    format: 'iife',
    minify: true,
    target: ['safari14', 'chrome90'],
    plugins: [
      {
        name: 'playground',
        setup(b) {
          b.onLoad({ filter: /\/src\/sync\.js$/ }, () => ({ contents: sample }))
          b.onLoad({ filter: /\/src\/app\.js$/ }, ({ path }) => {
            let code = read(path)
              .replace("A + name + '.webp'", "demoAssets[name + '.webp']")
              .replace(
                '$' + '{A}planpilot.svg',
                '$' + "{demoAssets['planpilot.svg']}",
              )
            code += `
              function reportLook() {
                if (parent !== window) parent.postMessage({ planpilotTheme: document.documentElement.dataset.style, scene: document.documentElement.dataset.scene }, '*')
              }
              window.addEventListener('stored', reportLook)
              window.addEventListener('load', reportLook)
              window.addEventListener('message', event => {
                const key = event.data?.selectPlanpilotTheme
                if (parent === window || event.source !== parent || !Object.prototype.hasOwnProperty.call(themes,key)) return
                if (document.querySelector('.sheet:not(.closing),.creating')) return toast('请先关闭当前面板')
                const scene=event.data?.scene
                if (scene && Object.prototype.hasOwnProperty.call(scenes[key] || {}, scene))
                  db.scenes={...db.scenes,[key]:scene}
                db.theme=key
                applyStyle(key)
                save()
              })
            `
            code = code
              .replace(
                "$('status').onclick = () => syncDialog()",
                "$('status').onclick = () => toast('仅供体验，刷新后重置示例数据')",
              )
              .replace(
                '    syncDialog()\n  }\n}',
                "    toast('仅供体验，无法连接电脑')\n  }\n}",
              )
              .replace("'离线使用'", "'体验模式'")
              .replace('CloudOff,', 'Info as CloudOff,')
              .replace('，查看同步状态', '，查看预览说明')
              .replace(
                '外观仅保存在本机，动效遵循系统设置',
                '预览刷新后重置，动效遵循系统设置',
              )
              .replaceAll('已保存到手机', '示例已更新')
              .replace(
                '删除后无法恢复。配对后，这项删除也会同步到电脑。',
                '刷新页面即可恢复示例。',
              )
            return {
              contents:
                'const demoAssets=' + JSON.stringify(images) + ';' + code,
              resolveDir: __dirname + '/src',
            }
          })
        },
      },
    ],
  })
  const app = read('www/index.html')
    .replace(/<link rel="stylesheet" href="([\w.-]+\.css)" \/>/g, (_, file) => {
      const css = read('www/' + file).replace(
        /url\(assets\/([\w.-]+)\)/g,
        (_, name) => 'url(' + images[name] + ')',
      )
      return '<style>' + css + '</style>'
    })
    .replace(
      '<script type="module" src="app.js"></script>',
      () =>
        '<script>' +
        result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') +
        '</script>',
    )
  const escape = (str) => str.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>PlanPilot · 五款主题交互预览</title>
 <style>
 *{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;gap:clamp(40px,9vw,155px);background:radial-gradient(ellipse at 74% 54%,#dfd6fc,transparent 56%),#f7f7fc;color:#201e34;font-family:-apple-system,'PingFang SC',sans-serif}
 aside{width:300px} b{display:flex;align-items:center;gap:10px;font-size:20px;letter-spacing:-.6px} img{background:#6846e8;border-radius:10px;width:31px}h1{font-size:33px;letter-spacing:-2px;margin:36px 0 24px}p{font-size:15px;line-height:1.9;color:#645f77;margin:14px 0}strong{color:#29253f;margin-right:10px;font-weight:600}small{display:block;color:#77728b;font-size:13px;margin-top:32px;line-height:1.7}
 iframe{border:5px solid #ffffffd9;border-radius:40px;box-shadow:0 40px 110px #41317127,0 8px 20px #41317110;width:403px;height:min(796px,91vh);background:white}
 @media(max-width:790px){aside{display:none}iframe{position:fixed;inset:0;border:0;border-radius:0;width:100%;height:100%}}
 .looks{display:grid;gap:4px;margin:16px 0}
 .sceneTray{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px}
 .sceneTray[hidden]{display:none}
 .sceneTray button{border:0;background:none;color:#5d5172;font:500 12px/1.5 -apple-system,'PingFang SC',sans-serif;cursor:pointer;padding:3px}
 .sceneTray i{display:block;height:51px;background-size:cover;background-position:center;border-radius:11px;margin-bottom:6px}
 .sceneTray button[aria-pressed=true] i{outline:2px solid #7452aa;outline-offset:2px}
 .sceneTray button[aria-pressed=true]{color:#593496;font-weight:650}
 @media(min-width:791px) and (max-height:760px){aside h1{font-size:26px;margin:12px 0}aside small{margin-top:10px}aside p{font-size:13px;margin:6px 0}body{padding:16px 0;gap:32px}}
 .looks button{display:flex;align-items:center;gap:14px;cursor:pointer;padding:9px 12px;background:transparent;border:1px solid transparent;text-align:left;border-radius:16px;color:inherit;font:500 16px/1.4 -apple-system,'PingFang SC',sans-serif}
 .looks button:hover{background:#ffffff6b}
 .looks [aria-pressed=true]{background:#fff;border-color:#ece7fa;box-shadow:0 6px 20px #392d6012}
 .looks [aria-pressed=true]:after{content:'✓';margin-left:auto;color:#725899}
 .looks i{width:68px;height:44px;border-radius:10px;box-shadow:inset 0 0 0 1px #473b6a12}
 .looks em{display:block;font:400 12px/1.5 -apple-system,'PingFang SC',sans-serif;color:#6d6581}
 .looks [data-key=paper] i{background:linear-gradient(80deg,#e9e4e3,#fff 36%,#987ab7 37%,#724892 62%,#ddd6da 63%,white)}
 .looks [data-key=dots] i{background:radial-gradient(#292638 1.5px,transparent 1.8px) center/7px 7px,white}
 </style><body><aside><b><img src="${images['planpilot.svg']}">PlanPilot</b><h1>五款主题预览</h1>
 <div class="looks">${Object.entries(themes)
   .map(([key, [name, desc]]) => {
     const scene = { mist: 'moon', ink: 'dusk', rose: 'garden' }[key]
     const bg = scene
       ? 'background:url(' + images[scene + '.webp'] + ') center/cover'
       : ''
     return (
       '<button data-key="' +
       key +
       '"><i style="' +
       bg +
       '"></i><span>' +
       name +
       '<em>' +
       desc +
       '</em></span></button>'
     )
   })
   .join('')}</div>
 ${Object.entries(scenes)
   .map(
     ([theme, variants]) =>
       `<div class="sceneTray" data-family="${theme}" hidden>${Object.entries(
         variants,
       )
         .map(
           ([key, name]) =>
             `<button data-art="${key}"><i style="background-image:url(${images[key + '.webp']})"></i>${name}</button>`,
         )
         .join('')}</div>`,
   )
   .join('')}
 <p>选择主题或场景，切换「今日」「项目」「记录」查看效果。</p><small>预览使用示例数据，刷新后重置。<br>不会连接电脑或写入你的日程。</small></aside><template id="phone"><iframe title="PlanPilot 交互预览" sandbox="allow-scripts allow-forms" srcdoc="${escape(app)}"></iframe></template>
 <script>
 const phone = document.querySelector('#phone').content.firstElementChild
 if (matchMedia('(max-width:790px)').matches) {
   // The source is the bundled, offline demo. A full-screen nested frame can
   // misroute bottom-bar taps on small Chrome viewports.
   const demo = new DOMParser().parseFromString(phone.srcdoc, 'text/html')
   const boot = document.createElement('script')
   boot.textContent = demo.querySelector('script').textContent
   document.head.replaceChildren(...demo.head.children)
   document.body.replaceChildren(demo.querySelector('#app'), boot)
 } else {
 document.body.append(phone)
 const app = phone.contentWindow
 const buttons = document.querySelectorAll('[data-key]')
 buttons.forEach(button => button.onclick = () => app.postMessage({selectPlanpilotTheme:button.dataset.key},'*'))
 const trays = document.querySelectorAll('.sceneTray')
 trays.forEach(tray=>tray.querySelectorAll('button').forEach(b=>b.onclick=()=>app.postMessage({selectPlanpilotTheme:tray.dataset.family,scene:b.dataset.art},'*')))
 window.addEventListener('message', e => {
   if(e.source!==app || !e.data?.planpilotTheme) return
   buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.key===e.data.planpilotTheme)))
   trays.forEach(tray=>{
     tray.hidden=tray.dataset.family!==e.data.planpilotTheme
     tray.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.art===e.data.scene)))
   })
 })
 }
 </script></body></html>`
  fs.writeFileSync('preview/PlanPilot-preview.html', html)
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
