import { expect, test, type Page } from "@playwright/test";
const settings = {
  local_enabled: false, local_base_url: "http://localhost:8080/v1", local_model_name: "qwen", local_api_key_configured: false, local_max_concurrency: 1,
  cloud_enabled: false, cloud_provider: "custom", cloud_base_url: "", cloud_model_name: "", cloud_pro_model_name: "", cloud_api_key_configured: false, cloud_routine_max_concurrency: 2, cloud_pro_max_concurrency: 1,
  embedding_enabled: false, embedding_base_url: "http://localhost:8081/v1", embedding_model_name: "embedding", embedding_dimensions: 1024, embedding_api_key_configured: false, embedding_max_concurrency: 1, coach_agent_enabled: true, updated_at: null, updated_by: null,
};
async function mockAdmin(page: Page) {
  await page.route("**/health/ai", route => route.fulfill({json:{roles:{}}}));
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) return route.fulfill({ json: { id: "admin", username: "管理员", is_admin: true, onboarding_completed: true, timezone: "Asia/Shanghai" } });
    if (path.endsWith("/model-settings")) return route.fulfill({ json: settings });
    if (path.endsWith("/gc/preview")) return route.fulfill({ json: { scanned: 8, referenced: 5, orphaned: 0, deleted: 0, bytes_reclaimed: 0 } });
    return route.fulfill({ json: [] });
  });
}
for (const width of [1440, 375]) {
  test(`后台各页在 ${width}px 清楚呈现空状态且无横向溢出`, async ({ page }, testInfo) => {
    await mockAdmin(page); await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    const routes = [
      ["/admin/gateway", "模型与连接", "模型运行配置"], ["/admin/traces", "调用记录", "暂时没有系统调用记录"], ["/admin/storage", "文件存储", "当前无需清理"],
    ];
    for (const [path, title, content] of routes) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      await expect(page.getByText(content, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`${path.split("/").pop()}-${width}.png`), fullPage: true });
    }
  });
}
test("调用记录支持模型搜索、状态筛选和加载更多", async ({ page }) => {
  await mockAdmin(page);
  const records = Array.from({ length: 25 }, (_, index) => ({ id: `${index}`, username: `账户${index}`, model_name: index === 2 ? "special-model" : "daily-model", trace_id: `trace-${index}`, success: index % 2 === 0, fallback: false, latency_ms: 600, created_at: "2026-11-21T01:00:00Z" }));
  await page.route("**/api/v1/agent-control/admin/invocations?**", (route) => route.fulfill({ json: records }));
  await page.goto("/admin/traces");
  await expect(page.getByRole("button", { name: /的调用详情/ })).toHaveCount(20);
  await page.getByRole("button", { name: "查看更多记录" }).click();
  await expect(page.getByRole("button", { name: /的调用详情/ })).toHaveCount(25);
  await page.getByRole("searchbox", { name: "搜索调用记录" }).fill("special-model");
  await expect(page.getByRole("button", { name: /的调用详情/ })).toHaveCount(1);
  await page.getByRole("button", { name: "未完成", exact: true }).click();
  await expect(page.getByText("没有匹配的调用记录。试试其他关键词，或切换为全部状态。")).toBeVisible();
  await page.getByRole("searchbox").fill("");
  await expect(page.getByRole("button", { name: /的调用详情/ })).toHaveCount(12);
  await expect(page.getByText("调用未完成", { exact: true })).toHaveCount(12);
});
test("模型配置加载失败后可以原地重试", async ({ page }) => {
  await mockAdmin(page); let failed = true;
  await page.route("**/api/v1/admin/model-settings", (route) => failed ? route.fulfill({ status: 503, json: { detail: "配置服务暂时不可用" } }) : route.fulfill({ json: settings }));
  await page.goto("/admin/gateway");
  await expect(page.getByRole("heading", { name: "模型配置暂时无法加载" })).toBeVisible();
  failed = false; await page.getByRole("button", { name: "重新加载模型配置" }).click();
  await expect(page.getByRole("heading", { name: "模型运行配置" })).toBeVisible();
});
test("清理文件先预览、再确认，失败可重试", async ({ page }) => {
  await mockAdmin(page); await page.setViewportSize({ width: 375, height: 812 }); let failed = true; let writes = 0;
  await page.route("**/api/v1/admin/storage/gc/preview", (route) => failed ? route.fulfill({ status: 503, json: { detail: "存储暂时不可用" } }) : route.fulfill({ json: { scanned: 8, referenced: 5, orphaned: 3, deleted: 0, bytes_reclaimed: 0 } }));
  await page.route("**/api/v1/admin/storage/gc", (route) => { writes++; return route.fulfill({ json: { deleted: 3, bytes_reclaimed: 1024 } }); });
  await page.goto("/admin/storage"); await expect(page.getByRole("alert").filter({ hasText: "存储暂时不可用" })).toContainText("存储暂时不可用");
  failed = false; await page.getByRole("button", { name: "重新加载文件预览" }).click();
  await page.getByRole("button", { name: "立即清理", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("3 个符合条件的文件"); expect(writes).toBe(0);
  await page.getByRole("button", { name: "取消", exact: true }).click(); expect(writes).toBe(0);
  await page.getByRole("button", { name: "1 分钟后清理", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("将在确认后 1 分钟执行");
  await page.getByRole("button", { name: "确认安排清理" }).click();
  await expect.poll(() => writes).toBe(1); await expect(page.getByRole("status")).toContainText("已安排清理");
});

test("旧后台入口统一跳到模型配置，侧栏仅保留三项", async ({page}) => {
  await mockAdmin(page);
  const legacyRequests: string[] = [];
  page.on("request", req => {
    if (/agent-control\/(overview|evaluations|experiments|versions|admin\/(product-validation|beta))/.test(req.url())) legacyRequests.push(req.url());
  });
  for (const path of ["/admin", "/admin/product", "/admin/beta", "/admin/canary", "/admin/experiments"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin\/gateway$/);
    await expect(page.getByRole("navigation", {name:"管理后台导航"}).getByRole("link")).toHaveText(["模型与连接", "调用记录", "文件存储"]);
    await expect(page.getByRole("heading",{name:"模型连接状态"})).toBeVisible();
  }
  expect(legacyRequests).toEqual([]);
});

test("QuickDesk 空状态、主题与主窗口入口", async ({page}, testInfo) => {
  await mockAdmin(page);
  await page.setViewportSize({width:320,height:377});
  await page.addInitScript(() => Object.assign(window, {planpilotDesktop: {controlQuickWorkbench: async (id:string) => {
    document.body.dataset.lastAction = id;
    return true;
  }}}));
  await page.goto("/quick-workbench");
  await expect(page.getByText("今天暂无待办任务")).toBeVisible();
  for (const theme of ["夜间","白昼"]) {
    await page.getByRole("button",{name:theme}).click();
    await expect(page.getByRole("button",{name:theme})).toHaveAttribute("aria-pressed","true");
    await page.waitForTimeout(500);
    await page.screenshot({path:testInfo.outputPath(theme+".png")});
  }
  await page.getByRole("button",{name:"打开今日工作"}).click();
  await expect(page.locator("body")).toHaveAttribute("data-last-action","today");
  for (const name of ["快速记录","AI 助手","今日待办"]) {
    await page.getByRole("tab",{name}).click();
    expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  }
});
