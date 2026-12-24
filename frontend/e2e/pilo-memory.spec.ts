import { expect, test } from "@playwright/test";

test("对话记忆需要确认，可修正、查看引用和遗忘", async ({page}) => {
  await page.setViewportSize({width:1360,height:880});
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("planpilot-surface-theme","dark"));
  const preview = { content:"我习惯上午写报告", goal_id:null, previous:null };
  let row: Record<string, unknown> | null = null;
  await page.route("**/api/v1/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/auth/me")) return route.fulfill({json:{id:"memory-demo",username:"测试用户",email:"test@example.com"}});
    if (path.endsWith("/coach/archive")) return route.fulfill({json:{conversations:[],version:2}});
    if (path.endsWith("/coach/models")) return route.fulfill({json:{local:true, cloud:false}});
    if (path.includes("/coach/memories")) {
      if (req.method()==="DELETE") { row=null; return route.fulfill({status:204}); }
      if (req.method()==="PUT") {
        row = {...req.postDataJSON(),id:"one",revision:"rev",updated_at:"2026-12-15T00:00:00Z",expires_at:"2027-01-14T00:00:00Z"};
        return route.fulfill({json:row});
      }
      return route.fulfill({json:{items:row?[row]:[], enabled:true}});
    }
    if (path.endsWith("/agent/stream")) {
      const event = row ? "memory_used" : "memory_suggestion";
      const data = row ? {items:[{...row,reason:"安排工作时段"}]} : preview;
      const text = row ? "可以把报告安排在上午。" : "要在以后的对话里参考这条偏好吗？";
      return route.fulfill({contentType:"text/event-stream",body:
        `event: token\ndata: ${JSON.stringify({text})}\n\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\nevent: done\ndata: {}\n\n`});
    }
    if (path.endsWith("/knowledge/files")) return route.fulfill({json:{items:[]}});
    if (path.endsWith("/learner/decision-context")) return route.fulfill({json:{active_patterns:[],knowledge_gaps:[],data_quality:{level:"low"},memories:{semantic:[],episodic:[],short_term:[]},recent_events:[]}});
    if (/\/(goals|proposals|tasks|patterns\/manage|pattern-audits)$/.test(path)) return route.fulfill({json:[]});
    return route.fulfill({status:404,json:{}});
  });
  const capture = async (name:string) => {
    if (process.env.PILO_PREVIEW_DIR) await page.screenshot({path:process.env.PILO_PREVIEW_DIR+"/"+name+".png"});
  };
  await page.goto("/studio/coach");
  const input = page.locator("#companion-composer:visible");
  await input.fill("请记住，我习惯上午写报告");
  await input.press("Enter");
  await page.getByLabel("记忆有效期").selectOption("30");
  expect(row).toBeNull();
  await capture("memory-preview");
  await page.setViewportSize({width:375,height:812});
  const save = page.getByRole("button",{name:"确认保存"});
  await expect(save).toBeInViewport();
  await capture("memory-mobile");
  await save.click();
  await expect.poll(()=>row).toMatchObject({days:30,confirmed:true});
  await input.fill("帮我安排工作");
  await input.press("Enter");
  await page.getByText("本次参考了 1 条偏好").click();
  await expect(page.getByText(/安排工作时段/)).toBeVisible();
  await page.goto("/studio/coach/memory");
  const list = page.getByRole("region",{name:"对话记忆"});
  await expect(list.getByText(preview.content,{exact:true})).toBeVisible();
  await capture("memory-list-mobile");
  await page.setViewportSize({width:1360,height:880});
  await capture("memory-list");
  for (const theme of ["base", "notebook"]) {
    await page.evaluate(t => { document.documentElement.dataset.theme=t; document.documentElement.dataset.surfaceTheme=t; },theme);
    await capture("memory-list-"+theme);
  }
  await list.getByText("修正",{exact:true}).click();
  await page.getByLabel("偏好内容").fill("我习惯下午写报告");
  await page.getByText("确认替换").click();
  await expect(list.getByText("我习惯下午写报告",{exact:true})).toBeVisible();
  await list.getByText("遗忘",{exact:true}).click();
  await page.getByRole("button",{name:"确认遗忘"}).click();
  await expect.poll(()=>row).toBeNull();
  await page.goto("/quick-workbench");
  await page.getByRole("tab",{name:"AI 助手",exact:true}).click();
  const quick = page.getByLabel("输入消息");
  await quick.fill("请记住，我习惯上午写报告");
  await quick.press("Enter");
  await page.getByRole("button",{name:"不保存",exact:true}).click();
  await expect(page.getByText("未保存",{exact:true})).toBeVisible();
  expect(row).toBeNull();
});
