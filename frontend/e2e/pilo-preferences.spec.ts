import { expect, test } from "@playwright/test";

test("Pilo 对话偏好跨入口保存，模型受配置限制，窄屏可操作", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 880 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("planpilot-surface-theme", "dark"));
  let saved: Record<string, unknown> | null = null;
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url()).pathname;
    if (url.endsWith("/auth/me")) return route.fulfill({ json: { id:"pref-test", username:"测试用户", email:"test@example.com" } });
    if (url.endsWith("/coach/archive")) return route.fulfill({ json: { conversations: [], preferences: saved, version: 2 } });
    if (url.endsWith("/coach/models")) return route.fulfill({ json: { local: true, cloud: false } });
    if (url.endsWith("/coach/preferences")) {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: saved });
    }
    if (url.endsWith("/agent/stream")) return route.fulfill({ contentType: "text/event-stream", body: 'event: token\ndata: {"text":"收到"}\n\nevent: done\ndata: {}\n\n' });
    if (url.endsWith("/knowledge/files")) return route.fulfill({json:{items:[]}});
    if (url.endsWith("/learner/decision-context")) return route.fulfill({json:{active_patterns:[],knowledge_gaps:[],data_quality:{level:"low"},memories:{semantic:[],episodic:[],short_term:[]},recent_events:[]}});
    if (url.endsWith("/goals") || url.endsWith("/learner/proposals") || url.endsWith("/tasks")) return route.fulfill({json:[]});
    return route.fulfill({status:404,json:{}});
  });
  await page.goto("/studio/coach");
  page.setDefaultTimeout(8000);
  const panel = page.getByRole("dialog", { name:"Pilo 设置" });
  await page.getByRole("button", { name:"打开 Pilo 设置" }).click();
  await panel.getByRole("radio", { name:/直接清晰/ }).click();
  await expect(panel.getByText(/已同步到账户/)).toBeVisible();
  const capture = async (name:string) => {
    if (process.env.PILO_PREVIEW_DIR) await panel.screenshot({path:process.env.PILO_PREVIEW_DIR + "/" + name + ".png"});
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  };
  await capture("pilo-preferences");
  await panel.getByRole("button", {name:/对话模型/}).click();
  await expect(panel.getByRole("radio", {name:/仅云端/})).toBeDisabled();
  await panel.getByRole("radio", {name:/仅本地/}).click();
  await panel.getByRole("button", {name:/思考深度/}).click();
  await panel.getByRole("radio", {name:/深入推演/}).click();
  await page.setViewportSize({width:375,height:812});
  await panel.getByRole("button", {name:/记忆范围/}).click();
  await panel.getByRole("radio", {name:/仅当前会话/}).click();
  await expect.poll(() => saved).toMatchObject({tone:"direct", model:"local", memory:"session", reasoning:"deep"});
  await capture("pilo-pref-mobile");
  for (const theme of ["base","notebook"]) {
    await page.evaluate(t => {document.documentElement.dataset.theme=t;document.documentElement.dataset.surfaceTheme=t;},theme);
    await capture("pilo-pref-"+theme);
  }
  await page.reload();
  await page.getByRole("button", {name:"打开 Pilo 设置"}).click();
  await expect(panel.getByRole("button",{name:/记忆范围/})).toContainText("仅当前会话");
  await panel.getByRole("button",{name:/行动自主性/}).click();
  await panel.getByRole("radio",{name:/^主动建议 /}).click();
  await panel.getByRole("button",{name:"5 项",exact:true}).click();
  await expect.poll(() => saved).toMatchObject({autonomy:"suggest",scheduleLimit:5});
  await capture("pilo-autonomy-mobile");
  await panel.getByRole("button",{name:/回复信息量/}).click();
  await panel.getByRole("switch",{name:/默认展开处理过程/}).click();
  await expect.poll(() => saved).toMatchObject({expandSteps:true});
  await page.reload();
  await page.setViewportSize({width:1360,height:880});
  const trigger = page.getByRole("button",{name:/本轮模式/});
  await expect(trigger).toHaveAccessibleName(/深入推演，标准/);
  await trigger.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const screenshot = async (name:string) => {
    if(process.env.PILO_PREVIEW_DIR) await page.screenshot({path:process.env.PILO_PREVIEW_DIR+"/"+name+".png"});
    await expect(menu).toBeInViewport({ratio:0.99});
  };
  await screenshot("pilo-turn");
  await page.setViewportSize({width:375,height:812});
  await menu.getByRole("menuitemradio",{name:/快速回答/}).click();
  await screenshot("pilo-turn-mobile");
  await menu.getByRole("menuitemradio",{name:"极简"}).click();
  const composer = page.locator("#companion-composer:visible");
  await composer.fill("检查项目风险");
  const next = page.waitForRequest("**/api/v1/agent/stream");
  await composer.press("Enter");
  expect((await next).postDataJSON().pilo_preferences).toMatchObject({
    reasoning:"fast",detail:"brief",autonomy:"suggest",expandSteps:true,scheduleLimit:5,
  });
  await expect(trigger).toHaveAccessibleName(/深入推演，标准/);
  await trigger.click();
  await menu.getByRole("menuitem",{name:"设置长期偏好"}).click();
  await expect(panel.getByRole("radio",{name:/深入推演/})).toBeChecked();
  await page.goto("/quick-workbench");
  await page.getByRole("tab",{name:"AI 助手",exact:true}).click({timeout:5000});
  const input = page.getByLabel("输入消息");
  await input.fill("请给我建议");
  const sent = page.waitForRequest("**/api/v1/agent/stream",{timeout:5000});
  await input.press("Enter");
  expect((await sent).postDataJSON().pilo_preferences).toBeUndefined(); // Server uses the saved account preferences.
  await page.evaluate(() => localStorage.setItem("planpilot:pilo-preferences:pref-test:pending", "1"));
  const pending = page.waitForRequest("**/api/v1/agent/stream", {timeout:5000});
  await input.fill("再试一次");
  await expect(page.getByRole("button", {name:"发送",exact:true})).toBeEnabled();
  await input.press("Enter");
  expect((await pending).postDataJSON().pilo_preferences).toMatchObject({tone:"direct",model:"local",memory:"session",reasoning:"deep"});
});
