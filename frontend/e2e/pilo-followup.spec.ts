import { test, expect } from "@playwright/test";

for (const theme of ["notebook","base","dark"]) test("风险清单接续与聚焦悬浮 "+theme,async({page})=>{
  await page.setViewportSize({width:1360,height:880});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.addInitScript(t=>{
    localStorage.setItem("planpilot-surface-theme",t);
    localStorage.setItem("planpilot:coach-theme-v1",t==="dark"?"dark":"light");
  },theme);
  const seen:string[]=[];
  await page.route("**/api/v2/agent/runs**",r=>r.fulfill({json:[]}));
  await page.route("**/api/v1/**",r=>{
    const p=new URL(r.request().url()).pathname;
    if(p.endsWith("/auth/me"))return r.fulfill({json:{id:"follow",username:"测试用户",email:"test@example.com"}});
    if(p.endsWith("/coach/archive"))return r.fulfill({json:{version:2,conversations:[],preferences:{tone:"direct"}}});
    if(p.endsWith("/coach/models"))return r.fulfill({json:{local:true,cloud:false}});
    if(p.endsWith("/coach/preferences")||p.includes("/coach/conversations/"))return r.fulfill({json:r.request().postDataJSON()});
    if(p.endsWith("/agent/stream")){
      seen.push(r.request().postDataJSON().review_turn);
      const rows=["需跟进场地确认回复","「培训名单」逾期，原定 12 月 13 日"];
      const data={turn:"check"+seen.length,title:"校园阅读项目",rows,selected:seen.length===1?null:1,notes:2};
      return r.fulfill({contentType:"text/event-stream",body:[["token",{text:seen.length===1?"**校园阅读项目**\n\n1. "+rows[0]+"\n2. "+rows[1]:"「培训名单」预计 40 分钟。"}],["review_focus",data],["done",{}]].map(([e,d])=>"event: "+e+"\ndata: "+JSON.stringify(d)+"\n\n").join("")});
    }
    if(p.endsWith("/knowledge/files"))return r.fulfill({json:{items:[]}});
    if(p.endsWith("/learner/decision-context"))return r.fulfill({json:{active_patterns:[],knowledge_gaps:[],data_quality:{level:"low"},memories:{semantic:[],episodic:[],short_term:[]},recent_events:[]}});
    if (p.endsWith("/goals") || p.endsWith("/learner/proposals") || p.endsWith("/tasks")) return r.fulfill({json:[]});
    return r.fulfill({status:404,json:{}});
  });
  page.setDefaultTimeout(6000);
  await page.goto("/studio/coach");
  const shot=async(name:string)=>{if(process.env.PILO_PREVIEW_DIR)await page.screenshot({path:process.env.PILO_PREVIEW_DIR+"/"+name+"-"+theme+".png"});};
  const pick=page.getByRole("button",{name:/本轮聚焦：/});
  await pick.hover();
  await expect(pick).toHaveCSS("border-radius","13px");
  expect(await pick.getAttribute("data-tooltip")).toBeNull();
  await shot("hover");
  await page.getByRole("button",{name:"打开 Pilo 设置"}).click();
  const panel=page.getByRole("dialog",{name:"Pilo 设置"});
  await expect(panel.getByRole("radio",{name:/直接清晰/})).toBeChecked();
  await panel.getByRole("radio",{name:/自然交流/}).click();
  await expect(panel.getByRole("radio",{name:/自然交流/})).toBeChecked();
  if(process.env.PILO_PREVIEW_DIR)await panel.screenshot({path:process.env.PILO_PREVIEW_DIR+"/tone-"+theme+".png"});
  await panel.getByRole("button",{name:/记忆范围/}).click();
  await expect(panel.getByRole("switch",{name:/接续风险清单/})).toBeChecked();
  await panel.getByRole("button",{name:"关闭 Pilo 设置"}).click();
  const input=page.locator("#companion-composer:visible");
  await input.fill("检查校园阅读项目风险");
  await input.press("Enter");
  const focus=page.getByRole("button",{name:/当前上下文/});
  await expect(page.locator(".companion-markdown ol")).toHaveCSS("list-style-type","decimal");
  await focus.click();
  await expect(page.getByRole("region",{name:"当前风险清单"})).toBeVisible();
  await shot("context");
  await page.setViewportSize({width:375,height:812});
  await expect(input).toBeInViewport();
  await shot("mobile");
  await page.getByRole("button",{name:/培训名单/}).click();
  await expect(input).toHaveValue("先处理第2项");
  await input.press("Enter");
  await expect(page.getByText(/预计 40 分钟/)).toBeVisible();
  await page.getByRole("button",{name:"移除本次风险上下文"}).click();
  await expect(focus).toHaveCount(0);
  await input.fill("检查风险"); await input.press("Enter");
  await expect.poll(()=>seen).toEqual(["","check1",""]);
});
