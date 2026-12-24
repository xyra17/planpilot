const {webkit}=require('playwright'),assert=require('node:assert/strict'),path=require('node:path')
async function run(){
const b=await webkit.launch()
try{
 const p=await b.newPage({viewport:{width:375,height:812},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
 p.setDefaultTimeout(4500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.clock.setFixedTime(new Date('2026-12-21T09:41:00+08:00'))
 await p.route('**/*',r=>{const url=new URL(r.request().url());return url.hostname==='localhost'?r.fulfill({path:path.join(__dirname,'www',url.pathname)}):r.abort()})
 await p.addInitScript(()=>{
  window.calls=[];window.CapacitorCustomPlatform={name:'ios'}
  const plugins={PocketCapture:['incoming','ack','listen','finish','image'],SystemTools:['addListener','removeListener','settings','snapshot','focus','update'],PlanAlerts:['allow','replace']}
  window.Capacitor={PluginHeaders:Object.entries(plugins).map(([name,methods])=>({name,methods:methods.map(name=>({name,rtype:'promise'}))})),nativeCallback:()=>1,nativePromise:async(name,method,input)=>{
   window.calls.push({name,method,input})
   if(method==='incoming')return {items:[{id:'sample',text:'明天下午两点项目复盘'}]}
   if(method==='settings')return {widget:false,locked:false}
   if(method==='update')return input
   if(method==='listen')return {text:'口述内容'}
   if(method==='image')return {text:'图片文字'}
   return {}
  }}
 })
 await p.goto('http://localhost/index.html')
 const click=async s=>{await p.waitForSelector('.closing',{state:'detached'});await p.locator(s).first().click()}
 await p.waitForFunction(()=>calls.some(c=>c.method==='ack'))
 await click('#status');await click('#deviceSettings')
 await click('[name=widget]');await click('[name=morning]');await click('[name=evening]')
 await p.screenshot({path:'preview/iPhone-options.png'})
 await click('.systemPanel .primary')
 await p.waitForFunction(()=>calls.some(c=>c.method==='snapshot'))
 await click('#add');await click('[data-create=inbox]');await click('#dictate')
 assert.equal(await p.inputValue('#captureText'),'口述内容')
 await p.setInputFiles('#sourceImage',{name:'image.png',mimeType:'image/png',buffer:Buffer.from('test')})
 await p.waitForFunction(()=>document.querySelector('#captureText').value.includes('图片文字'))
 await click('[data-incoming]');await click('#makeTask');await click('summary');await p.selectOption('#remind','15');await click('form .primary')
 await p.waitForFunction(()=>calls.some(c=>c.method==='replace'&&c.input.events.length===3))
 const events=await p.evaluate(()=>calls.filter(c=>c.method==='replace').at(-1).input.events)
 assert.equal(events[1].at,Date.parse('2026-12-22T13:45:00+08:00'))
 assert.deepEqual(errors,[])
 console.log('WebKit PASS simulated iOS sharing, voice, OCR, reminders, widget privacy and time')
}finally{await b.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
