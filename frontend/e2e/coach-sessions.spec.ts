import { expect, test } from "@playwright/test";

test("快速切换保留消息，新对话清空当前聊天，窄屏可搜索并恢复", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio/coach");
  const rail = page.getByRole("complementary", { name: "会话列表" });
  const feed = page.locator(".companion-feed");
  const title = "单独讨论周五的评审";
  const composer = page.getByLabel("给 Pilo 发送消息");
  await expect(rail.locator(".coach-session-open").first()).toBeVisible();
  await expect(page.locator(".companion-insight-card.is-opening-card")).toHaveCount(0);
  await rail.getByRole("button", { name: "收起会话列表" }).click();
  await expect(rail.locator(".coach-sessions")).toBeHidden();
  await rail.getByRole("button", { name: "展开会话列表" }).click();
  await composer.fill(title);
  await page.evaluate(() => {
    document.querySelector<HTMLTextAreaElement>("#companion-composer")!.form!.requestSubmit();
    queueMicrotask(() => document.querySelector<HTMLButtonElement>(".coach-session-open")!.click());
  });
  const session = rail.getByRole("button", { name: title, exact: true });
  await expect(session).toBeVisible();
  await expect(feed).not.toContainText(title);
  await session.click();
  await expect(session).toHaveAttribute("aria-current", "true");
  await expect(feed).toContainText(title);
  await page.getByRole("button", { name: "查看历史会话" }).click();
  await page.getByRole("button", { name: "开始新对话" }).click();
  await expect(feed).not.toContainText(title);
  await page.setViewportSize({ width: 375, height: 812 });
  await rail.getByRole("button", { name: "搜索和管理会话" }).click();
  const dialog = page.getByRole("dialog", { name: "对话记录" });
  await expect(dialog.locator(".companion-history-weekdays")).toHaveCount(0);
  await dialog.getByPlaceholder("搜索会话").fill("找不到的会话");
  await expect(dialog.getByText("没有匹配的会话")).toBeVisible();
  await dialog.getByRole("button", { name: "清除筛选" }).click();
  await dialog.getByPlaceholder("搜索会话").fill(title);
  await dialog.locator(".coach-session-open").click();
  await expect(feed).toContainText(title);
  await expect(rail.locator(".coach-find")).toContainText(title);
});

async function openWelcome(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.route("**/api/v1/auth/me", route => route.fulfill({ json: {
    id: "coach-empty", username: "测试用户", email: "coach@example.com", created_at: "2026-01-01T00:00:00Z",
  } }));
  await page.route("**/api/v1/coach/archive", route => route.fulfill({ json: { conversations: [], preferences: null, version: 2 } }));
  await page.route("**/api/v1/learner/proposals**", route => route.fulfill({ json: [] }));
  const archiveReady = page.waitForResponse("**/api/v1/coach/archive");
  await page.goto("/studio/coach");
  await archiveReady;
}

test("欢迎页 Pilo 回应互动，空闲休息并在输入时倾听", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.install();
  await openWelcome(page);
  const pilo = page.getByRole("button", { name: "和 Pilo 打招呼" });
  await expect(pilo).toHaveAttribute("data-pose", "idle");
  await pilo.hover();
  await expect(pilo).toHaveAttribute("data-pose", "curious");
  await pilo.click();
  await expect(pilo).toHaveAttribute("data-pose", /greeting|waiting|tea-break|capture-idea/);
  await page.mouse.move(5, 5);
  const composer = page.getByLabel("给 Pilo 发送消息");
  await composer.fill("帮我整理今天的安排");
  await expect(pilo).toHaveAttribute("data-pose", "listening");
  await composer.clear();
  await expect(pilo).toHaveAttribute("data-pose", "idle");
  await page.clock.fastForward(91000);
  await expect(pilo).toHaveAttribute("data-pose", /nap|stretching/);
  await page.mouse.move(15, 15);
  await expect(pilo).toHaveAttribute("data-pose", "idle");
});

test("减少动态效果时欢迎页 Pilo 保持静止", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWelcome(page);
  const avatar = page.locator(".coach-pilo .pilo-avatar");
  await expect(avatar).toHaveAttribute("data-pilo-mood", "idle");
  await expect(avatar).toHaveAttribute("data-pilo-frame", "0");
  await expect(avatar).toHaveCSS("animation-name", "none");
});

test("空会话默认收起，输入区快捷操作可以填入草稿", async ({ page }) => {
  await openWelcome(page);
  await expect(page.locator(".coach-welcome-art:visible")).toHaveCount(1);
  const main = await page.locator(".app-main").boundingBox();
  const workspace = await page.locator(".companion-workspace:visible").boundingBox();
  expect(workspace!.x).toBe(main!.x);
  expect(workspace!.width).toBe(main!.width);
  await expect(page.getByRole("button", { name: "和 Pilo 打招呼" })).toBeVisible();
  await expect(page.getByLabel("给 Pilo 发送消息")).toHaveAttribute("rows", "1");
  const panel = page.locator(".companion-chat-panel.is-welcome:visible");
  const input = await panel.locator(".companion-composer").boundingBox();
  const prompts = await panel.locator(".companion-prompt-chips").boundingBox();
  expect(input!.y - prompts!.y - prompts!.height).toBeCloseTo(4, 0);
  expect(input!.height).toBeLessThan(116);
  expect(input!.height).toBeGreaterThan(85);
  const actions = panel.locator(".companion-prompt-chips > button, .companion-more-capabilities > button");
  await expect(actions).toHaveCount(4);
  const colors = await panel.locator(".companion-prompt-chips > button > svg").evaluateAll(
    icons => icons.map(icon => getComputedStyle(icon).color),
  );
  expect(new Set(colors).size).toBe(3);
  await expect(page.getByRole("button", { name: /本轮模式/ })).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  for (const action of await actions.all()) {
    await expect(action).toHaveCSS("border-top-width", "0px");
    await expect(action).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(action).toHaveCSS("box-shadow", "none");
  }
  await expect(page.locator(".companion-commandbar").getByRole("button", { name: "新对话" })).toHaveCount(0);
  const note = await panel.locator(".companion-input-note").boundingBox();
  expect(note!.y + note!.height).toBeGreaterThan(630);
  await expect(page.getByRole("button", { name: "展开会话列表" })).toBeVisible();
  await expect(page.locator(".coach-rail-empty")).toBeHidden();
  await expect(page.locator(".companion-insight-card.is-opening-card")).toHaveCount(0);
  await page.getByRole("button", { name: "起草周报", exact: true }).click();
  await expect(page.getByLabel("给 Pilo 发送消息")).toHaveValue(/周报/);
  await page.getByRole("button", { name: "试试其他" }).click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole("menuitem").first()).toBeInViewport();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("会话分组常驻，分隔线支持拖动、键盘调宽与恢复默认宽度", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.goto("/studio/coach");
  const rail = page.getByRole("complementary", { name: "会话列表" });
  await expect(rail.getByRole("heading", { name: "收藏", exact: true })).toBeVisible();
  await expect(rail.getByRole("heading", { name: "最近会话", exact: true })).toBeVisible();
  const divider = rail.getByRole("separator");
  const bounds = (await divider.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 8 });
  await page.mouse.up();
  await expect(rail).toHaveCSS("width", "276px");
  await divider.press("ArrowRight");
  await expect(rail).toHaveCSS("width", "284px");
  await page.reload();
  await expect(rail).toHaveCSS("width", "284px");
  await rail.getByRole("button", { name: "收起会话列表" }).click();
  await expect(divider).toBeHidden();
  await rail.getByRole("button", { name: "展开会话列表" }).click();
  await expect(rail).toHaveCSS("width", "284px");
  await divider.dblclick();
  await expect(rail).toHaveCSS("width", "216px");
});

test("侧栏独立滚动、分批显示并搜索全部会话正文", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  const conversations = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), session_id: String(i), title: "会话 " + i, is_favorite: i < 20,
    created_at: new Date(1700000000000 - i * 1000).toISOString(),
    updated_at: new Date(1700000000000 - i * 1000).toISOString(),
    messages: [{ id: String(i), role: "user", content: i === 99 ? "年度汇报" : "普通消息" }],
    summary: "", goal_title: "",
  }));
  await page.route("**/api/v1/auth/me", r => r.fulfill({ json: { id: "rail-test", username: "测试", timezone: "Asia/Shanghai" } }));
  await page.route("**/api/v1/coach/archive", r => r.fulfill({ json: { conversations, preferences: null, version: 2 } }));
  await page.route("**/api/v1/coach/conversations/*", r => r.fulfill({ json: {} }));
  await page.goto("/studio/coach");
  const rail = page.getByRole("complementary", { name: "会话列表" });
  const stars = rail.getByRole("region", { name: "收藏" });
  const recent = rail.getByRole("region", { name: "最近会话" });
  const rows = recent.locator(".coach-session");
  await expect(rows).toHaveCount(30);
  await expect(stars.locator(".coach-session")).toHaveCount(20);
  await expect(stars).toHaveCSS("scrollbar-width", "none");
  const header = rail.getByRole("button", { name: "最近会话", exact: true });
  const y = (await header.boundingBox())!.y;
  await stars.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await stars.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await recent.evaluate(el => el.scrollTop)).toBe(0);
  for (const count of [60, 80]) {
    await recent.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(rows).toHaveCount(count);
  }
  expect((await header.boundingBox())!.y).toBe(y);
  await header.click();
  await expect(recent).toBeHidden();
  await header.click();
  const search = rail.getByRole("textbox", { name: "搜索侧栏会话" });
  await search.fill("年度汇报");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("会话 99");
  await expect(page.getByRole("dialog", { name: "对话记录" })).toHaveCount(0);
  await search.press("Escape");
  await expect(rows).toHaveCount(30);
});

test("Pilo 功能每五秒轮换，打开清单可追加到草稿且不会发送", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.route("**/api/v1/auth/me", route => route.fulfill({ json: {
    id: "capability-test", username: "示例用户", email: "demo@example.com",
  } }));
  await page.route("**/api/v1/coach/archive", route => route.fulfill({ json: { conversations: [], preferences: null, version: 2 } }));
  await page.route("**/api/v1/learner/proposals**", route => route.fulfill({ json: [] }));
  await page.clock.install();
  await page.goto("/studio/coach");
  const sky = page.locator(".coach-sky:visible");
  const hint = page.getByRole("button", { name: /Pilo 可以帮你.*功能清单/ });
  await expect(sky).toBeVisible();
  await expect(sky.locator("i").first()).toHaveCSS("animation-name", "coach-glimmer");
  await expect(hint).toContainText("理清下一步");
  await page.clock.fastForward(5000);
  await expect(hint).toContainText("检查交付风险");
  await hint.hover();
  await page.clock.fastForward(5500);
  await expect(hint).toContainText("检查交付风险");
  const input = page.getByLabel("给 Pilo 发送消息");
  await input.fill("保留我的草稿");
  await hint.click();
  const dialog = page.getByRole("dialog", { name: "Pilo 功能清单" });
  await expect(dialog.locator("button > span")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(hint).toBeFocused();
  await page.setViewportSize({ width: 375, height: 660 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(sky.locator("i").first()).toHaveCSS("animation-name", "none");
  await hint.click();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: /拆分交付/ }).click();
  await expect(dialog).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/^保留我的草稿\n把当前事项拆成/);
  await expect(sky).toBeVisible();
});

test("长文粘贴保留末尾空行，正文可见且字数在下方右侧", async ({ page }) => {
  await openWelcome(page);
  const field = page.locator("#companion-composer:visible");
  const counter = page.locator(".companion-composer-side > span:visible");
  const text = "有内容的段落".repeat(265);
  const value = text + "\n".repeat(58);
  for (const width of [1190, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 660 });
    await field.fill("");
    await field.focus();
    await page.keyboard.insertText(value);
    await expect(field).toHaveValue(value);
    await expect(field).toHaveCSS("font-size", "16px");
    await expect(counter).toHaveText("1648 字");
    await expect.poll(() => field.evaluate((e: HTMLTextAreaElement) =>
      e.scrollHeight - e.scrollTop - e.clientHeight)).toBeGreaterThan(1400);
    const body = (await field.boundingBox())!;
    const count = (await counter.boundingBox())!;
    expect(count.y).toBeGreaterThan(body.y + body.height);
    expect(count.x).toBeGreaterThan(body.x + body.width / 2);
    await expect(counter).toBeInViewport({ ratio: 1 });
    await page.keyboard.insertText("补充");
    await expect(field).toHaveValue(text + "补充" + "\n".repeat(58));
  }
});
