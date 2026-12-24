import {expect,test,type Page} from "@playwright/test";

async function prepare(page:Page,theme:string, coachTheme = theme === "dark" ? "dark" : "light") {
  const goal={id:"campus",title:"校园阅读项目",status:"active"};
  const base={goal_id:goal.id,title:goal.title,day:"2026-12-15"};
  const items=[
    {...base,key:"reply",kind:"reply",label:"等待回复",summary:"需要跟进陈老师的回复",evidence:"约定回复日已过 3 天 · 确认培训场地"},
    {...base,key:"load",kind:"load",label:"工作负荷",summary:"明天已排 240 分钟，超过事项预算 120 分钟",evidence:"按明日未完成任务的预计用时合计。"},
    {...base,key:"note",kind:"missing",label:"可能遗漏",summary:"可能还没建任务「提交培训材料」",evidence:"笔记《启动会》中有待办表述，未匹配到该事项的同名任务，请核实。"},
  ];
  let saved:Record<string,unknown>={initiative:"proactive",memory:"personal"};
  await page.setViewportSize({width:1360,height:880});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.addInitScript(([t, lamp])=>{
    localStorage.setItem("planpilot-surface-theme",t);
    localStorage.setItem("planpilot:coach-theme-v1",lamp);
  },[theme, coachTheme]);
  await page.route("**/api/v2/agent/runs**",r=>r.fulfill({json:[]}));
  await page.route("**/api/v1/**",r=>{
    const p=new URL(r.request().url()).pathname;
    if(p.endsWith("/auth/me"))return r.fulfill({json:{id:"scan",username:"测试用户",email:"test@example.com"}});
    if(p.endsWith("/coach/archive"))return r.fulfill({json:{version:2,conversations:[],preferences:saved}});
    if(p.endsWith("/coach/patterns"))return r.fulfill({json:{items:[{kind:"duration",content:"任务耗时可先按原估时的 140% 预留",evidence:"6 项任务的实际与预计用时之比，中位数为 140%。",previous:null,goal_id:null}]}});
    if(p.endsWith("/coach/models"))return r.fulfill({json:{local:true,cloud:false}});
    if(p.endsWith("/coach/preferences")){saved=r.request().postDataJSON();return r.fulfill({json:saved});}
    if(p.endsWith("/coach/reminder/next"))return r.fulfill({json:{item:items[0]}});
    if(p.endsWith("/coach/reminder"))return r.fulfill({json:{item:items[0],items}});
    if(p.includes("/schedule/"))return r.fulfill({json:{blocks:[]}});
    if(p.endsWith("/knowledge/files"))return r.fulfill({json:{items:[]}});
    if(p.endsWith("/learner/decision-context"))return r.fulfill({json:{active_patterns:[],knowledge_gaps:[],data_quality:{level:"low"},memories:{semantic:[],episodic:[],short_term:[]},recent_events:[]}});
    if(p.endsWith("/goals"))return r.fulfill({json:[goal]});
    if(p.endsWith("/learner/proposals")||p.endsWith("/tasks"))return r.fulfill({json:[]});
    return r.fulfill({status:404,json:{}});
  });
  return ()=>saved;
}
async function shot(page:Page,name:string){
  if(process.env.PILO_PREVIEW_DIR)await page.screenshot({path:process.env.PILO_PREVIEW_DIR+"/"+name+".png"});
}
for(const theme of ["base","dark","notebook"])test("洞察依据与偏好 "+theme,async({page})=>{
  const prefs=await prepare(page,theme);
  page.setDefaultTimeout(7000);
  await page.goto("/studio/coach");
  const trigger=page.getByRole("button",{name:/校园阅读项目.*需要跟进/});
  await trigger.click();
  const menu=page.locator('[aria-label="主动跟进"] [role="menu"]');
  await expect(menu).toBeVisible();
  await expect(menu.getByText(/约定回复日已过/)).toBeVisible();
  await shot(page,"insights-"+theme);
  await page.setViewportSize({width:1190,height:660});
  const header = page.locator(".companion-commandbar");
  await expect.poll(async () => {
    const rect = (await header.boundingBox())!;
    return (await menu.boundingBox())!.y - rect.y - rect.height;
  }).toBeGreaterThanOrEqual(0);
  await expect(menu).toBeInViewport({ratio:.99});
  await shot(page,"insights-short-"+theme);
  await menu.getByRole("menuitem",{name:/可能遗漏/}).click();
  await expect(menu.getByText(/笔记《启动会》/)).toBeVisible();
  await page.setViewportSize({width:375,height:812});
  await expect(menu).toBeInViewport({ratio:.98});
  await expect(menu.getByRole("menuitem",{name:/14 天/})).toBeInViewport({ratio:.95});
  await shot(page,"insights-mobile-"+theme);
  await menu.getByRole("menuitem",{name:"带入对话"}).click();
  await expect(page.locator("#companion-composer:visible")).toHaveValue(/提交培训材料/);
  await page.getByRole("button",{name:"打开 Pilo 设置"}).click();
  const panel=page.getByRole("dialog",{name:"Pilo 设置"});
  await panel.getByRole("button",{name:/工作洞察/}).click();
  await panel.getByRole("button",{name:"反复延期"}).click();
  await panel.getByRole("button",{name:"积极跟进"}).click();
  await panel.getByLabel("免打扰开始").fill("21:30");
  await expect.poll(prefs).toMatchObject({insights:{start:"21:30",frequency:"active",delay:true}});
  await panel.getByLabel("免打扰开始").blur();
  await panel.locator("#insights-options").scrollIntoViewIfNeeded();
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  if(process.env.PILO_PREVIEW_DIR)await panel.screenshot({path:process.env.PILO_PREVIEW_DIR+"/settings-"+theme+".png"});
});
test("桌面气泡直达对应洞察",async({page})=>{
  await prepare(page,"dark");
  await page.goto("/studio/work");
  const bubble=page.getByRole("link",{name:/等待回复.*查看依据/});
  await expect(bubble).toBeVisible({timeout:33000});
  await shot(page,"bubble");
  await bubble.click();
  await expect(page.locator('[aria-label="主动跟进"] [role="menu"]')).toBeVisible();
});

for(const theme of ["base","notebook","dark"])test("学习模式和证据 "+theme,async({page})=>{
  const prefs=await prepare(page,theme);
  await page.goto("/studio/coach");
  await page.getByRole("button",{name:"打开 Pilo 设置"}).click();
  const panel=page.getByRole("dialog",{name:"Pilo 设置"});
  await panel.getByRole("button",{name:/Pilo 对我的了解/}).click();
  await panel.getByText(/任务耗时可先/).click();
  await expect(panel.getByText(/6 项任务的实际/)).toBeVisible();
  const refreshed=page.waitForResponse(r=>r.url().includes("/coach/patterns"));
  await panel.getByRole("button",{name:"自动学习"}).click();
  await refreshed;
  await expect.poll(prefs).toMatchObject({learning:"auto"});
  await expect(panel.getByText(/任务耗时可先/)).toBeVisible();
  if(!await panel.getByText(/6 项任务的实际/).isVisible()) await panel.getByText(/任务耗时可先/).click();
  await panel.getByText(/6 项任务的实际/).scrollIntoViewIfNeeded();
  await shot(page,"learn-"+theme);
  await page.setViewportSize({width:375,height:812});
  await panel.getByRole("button",{name:"修正并保存"}).click();
  await panel.getByRole("button",{name:"确认保存"}).scrollIntoViewIfNeeded();
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await shot(page,"edit-"+theme);
  await panel.getByRole("button",{name:"关闭学习"}).click();
  await expect.poll(prefs).toMatchObject({learning:"off"});
  await expect(panel.getByText(/任务耗时可先/)).toHaveCount(0);
});

test("多日排期只带入草稿",async({page})=>{
  await prepare(page,"dark");
  await page.goto("/studio/coach");
  await page.getByRole("button",{name:"试试其他"}).click();
  const item=page.getByRole("menuitem",{name:/多日排期/});
  await expect(item).toBeInViewport();
  await shot(page,"days");
  await page.setViewportSize({width:375,height:812});
  await expect(item).toBeInViewport();
  await shot(page,"days-mobile");
  await item.click();
  await expect(page.locator("#companion-composer:visible")).toHaveValue(/三天安排逾期任务/);
});

test("资料对照保留原文与段号",async({page})=>{
  await prepare(page,"base");
  await page.route("**/api/v1/agent/stream",r=>r.fulfill({contentType:"text/event-stream",body:[
    ["sources",{sources:[{id:"one",title:"交付计划",citation:"交付计划 · 第 4 段",snippet:"验收日期为六月一日"},{id:"two",title:"会议纪要",snippet:"验收日期为六月二日",source_role:"user_note_evidence"}]}],
    ["token",{text:"《交付计划》和《会议纪要》中的验收日期相差一天，需确认最终版本。"}],["answer_review",{checks:["来源标题与日期、金额等数值"],issues:[]}],["done",{}]
  ].map(([e,d])=>"event: "+e+"\ndata: "+JSON.stringify(d)+"\n\n").join("")}));
  await page.goto("/studio/coach");
  await page.getByRole("button",{name:"试试其他"}).click();
  await page.getByRole("menuitem",{name:"对照资料"}).click();
  const input=page.locator("#companion-composer:visible");
  await expect(input).toHaveValue(/对照我的资料/);
  await input.fill("请对比资料中的验收日期");
  await input.press("Enter");
  await page.getByText(/本轮检索 · 2 份/).click();
  await expect(page.getByText(/交付计划 · 第 4 段/)).toBeVisible();
  await expect(page.getByRole("link",{name:"查看资料 →"})).toHaveAttribute("href",/fileId=one/);
  await page.getByText("回答核对 · 1 项").click();
  await expect(page.getByText(/未验证全部结论/)).toBeVisible();
  await shot(page,"sources");
  await page.setViewportSize({width:375,height:812});
  await page.getByText("验收日期为六月二日").scrollIntoViewIfNeeded();
  await shot(page,"sources-mobile");
});

test("欢迎标题原位显示提醒，浅色聊天框在深色工作区也能编辑长文", async ({ page }) => {
  await prepare(page, "dark", "light");
  await page.goto("/studio/coach");
  const title = page.getByRole("heading", { name: "今天，从哪里开始？" });
  const reminder = page.getByLabel("主动跟进", { exact: true });
  const field = page.getByLabel("给 Pilo 发送消息");
  await expect(reminder).toHaveCSS("opacity", "0");
  const initial = await field.boundingBox();
  await page.locator(".coach-welcome-headline").hover();
  await expect(title).toHaveCSS("opacity", "0");
  await expect(reminder).toHaveCSS("opacity", "1");
  expect((await field.boundingBox())!.y).toBe(initial!.y);
  await shot(page, "headline");
  await page.mouse.move(1, 1);
  await expect(title).toHaveCSS("opacity", "1");
  await reminder.getByRole("button").focus();
  await expect(reminder).toHaveCSS("opacity", "1");
  await field.fill("检查本周进度，列出需要跟进的事项。\n".repeat(86));
  await expect(field).toHaveCSS("color", "rgb(36, 53, 82)");
  for (const width of [1360, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(field).toBeInViewport({ratio: 1});
    const size = await field.evaluate(e => [e.clientHeight, e.scrollHeight, e.scrollWidth - e.clientWidth]);
    expect(size[0]).toBeGreaterThan(120);
    expect(size[1]).toBeGreaterThan(size[0]);
    expect(size[2]).toBeLessThanOrEqual(1);
    await shot(page, "draft-" + width);
  }
  await field.fill("测试");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(field).toHaveValue("测试");
  await field.press("Shift+Enter");
  await expect(field).toHaveValue("测试\n");
  await field.clear();
  await expect.poll(async () => (await field.boundingBox())!.height).toBeLessThan(45);
});
