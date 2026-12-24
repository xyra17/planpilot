import { expect, test } from "@playwright/test";

test("主动提醒、风险核对、预览和确认后核验", async ({page}) => {
  page.setDefaultTimeout(6000);
  await page.setViewportSize({width:1360,height:880});
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("planpilot-surface-theme","dark"));
  const goal = {id:"demo",title:"校园阅读项目",status:"active",deadline:"2026-12-18"};
  const steps = ["核对 1 个事项、3 项未完成任务","检查期限、阻塞和跟进日期，1 个事项需要关注","检索最近 2 条关联笔记的开头片段","核对明日任务量和事项可工作日"];
  const tools = ["context.load","analytics.execution_summary","schedule.preview_reschedule","plan.review","tasks.apply_changes"];
  const run = {id:"r",goal_id:goal.id,trace:{review_steps:steps},plan:[],events:[],status:"waiting_approval",
    steps:tools.map((tool_name,index)=>({tool_name,index,status:index===4?"waiting_approval":"completed"})),
    approvals:[{id:"approval",status:"pending",policy_decision:{risk:"low"},change_set:{summary:"将 1 项逾期任务排到明天",operations:[
      {operation_id:"op1",entity:"task",field:"scheduled_date",label:"核对参会名单",before:"2026-12-13",after:"2026-12-16"},
    ]}}]};
  let followOnly=true;
  let approved=false;
  let ignored=false;
  await page.route("**/api/v2/agent/runs**",route=>{
    if(route.request().url().endsWith("/approve")){
      approved=true;
      return route.fulfill({json:{...run,approvals:[],status:"completed",steps:run.steps.map(s=>({...s,status:"completed"})),result:{summary:"已调整排期",last_output:{verification:{verified:true}},undo_available:true}}});
    }
    return route.fulfill({json:[]});
  });
  await page.route("**/api/v1/**", route => {
    const req=route.request();
    const path=new URL(req.url()).pathname;
    if(path.endsWith("/auth/me")) return route.fulfill({json:{id:"review-demo",username:"测试用户",email:"test@example.com"}});
    if(path.endsWith("/coach/archive")) return route.fulfill({json:{conversations:[],version:2,preferences:{initiative:"proactive",memory:"personal"}}});
    if(path.endsWith("/coach/reminder")){
      if(req.method()==="POST"){ignored=req.postDataJSON().choice==="dismiss";return route.fulfill({json:{saved:true}});}
      if (followOnly) return route.fulfill({json:{item:{goal_id:goal.id,title:goal.title,summary:"跟进日期已到（2026-12-14）",kind:"follow",day:"2026-12-15"}}});
      return route.fulfill({json:{item:{goal_id:goal.id,title:goal.title,summary:"2 项逾期，最早为「准备资料」",kind:"late",day:"2026-12-15"}}});
    }
    if(path.endsWith("/agent/stream")){
      expect(req.postDataJSON().goal_id).toBe(goal.id);
      const events=[["token",{text:"校园阅读项目有 1 项逾期，明天已排 70 分钟，事项预算 120 分钟。"}],["work_review",{steps}],["action_run",run],["done",{}]];
      return route.fulfill({contentType:"text/event-stream",body:events.map(([event,data])=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("")});
    }
    if(path.endsWith("/knowledge/files")) return route.fulfill({json:{items:[]}});
    if(path.endsWith("/learner/decision-context")) return route.fulfill({json:{active_patterns:[],knowledge_gaps:[],data_quality:{level:"low"},memories:{semantic:[],episodic:[],short_term:[]},recent_events:[]}});
    if(path.endsWith("/goals")) return route.fulfill({json:[goal]});
    if(path.endsWith("/proposals") || path.endsWith("/tasks")) return route.fulfill({json:[]});
    if(path.includes("/coach/conversations/"))return route.fulfill({json:req.postDataJSON()});
    return route.fulfill({status:404,json:{}});
  });
  const snap=async (name:string)=>{
    if(process.env.PILO_PREVIEW_DIR)await page.screenshot({path:process.env.PILO_PREVIEW_DIR+"/"+name+".png"});
  };
  const followResponse = page.waitForResponse("**/api/v1/coach/reminder");
  await page.goto("/studio/coach");
  await (await followResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByLabel("主动跟进", {exact:true})).toHaveCount(0);
  followOnly=false;
  await page.reload();
  const review=page.getByRole("button",{name:/校园阅读项目.*2 项逾期/});
  await expect(review).not.toContainText("最早为");
  await expect(page.getByText("有帮助",{exact:true})).toHaveCount(0);
  await expect(review).toBeVisible();
  await snap("review-home");
  await page.setViewportSize({width:375,height:812});
  await expect(review).toBeInViewport();
  await snap("review-mobile");
  await review.click();
  await expect(page.getByText(/最早为「准备资料」/)).toBeVisible();
  await page.getByRole("menuitem",{name:"分析风险，安排明天"}).click();
  const input=page.locator("#companion-composer:visible");
  await expect(input).toHaveValue(/交付风险/);
  await page.getByRole("button",{name:/本轮模式/}).click();
  await page.getByRole("menuitemradio",{name:"极简"}).click();
  await input.press("Enter");
  await expect(page.getByText(/明天已排 70 分钟/)).toBeVisible();
  const action=page.getByRole("region",{name:"Pilo 行动任务"});
  await expect(action).toBeVisible();
  expect(approved).toBe(false);
  await expect(action.getByRole("button",{name:"确认执行"})).toBeDisabled();
  await action.getByRole("button",{name:/查看变更明细/}).click();
  await expect(action.getByText("核对参会名单")).toBeVisible();
  await action.getByText("处理过程").click();
  await expect(action.getByText(/检索最近 2 条/)).toBeVisible();
  expect(await action.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await snap("review-steps-mobile");
  await page.setViewportSize({width:1360,height:880});
  await snap("review-steps");
  for(const theme of ["base","notebook"]){
    await page.evaluate(t=>{document.documentElement.dataset.theme=t;document.documentElement.dataset.surfaceTheme=t;},theme);
    await snap("review-steps-"+theme);
  }
  await action.getByRole("button",{name:"确认执行"}).click();
  await expect(action.getByText("已回读核验变更")).toBeVisible();
  expect(approved).toBe(true);
  await page.reload();
  await review.click();
  await page.getByRole("menuitem",{name:"今天略过"}).click();
  await expect(page.getByText("今天不再显示这条提醒")).toBeVisible();
  expect(ignored).toBe(true);
});
