import { expect, test } from "@playwright/test";

const user = {
  id: "download-preview-user",
  email: "preview@example.com",
  username: "体验用户",
  is_admin: true,
  onboarding_completed: true,
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript((cachedUser) => localStorage.setItem("user_info", JSON.stringify(cachedUser)), user);
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: user }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/notes**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/knowledge/**", (route) => route.fulfill({ json: [] }));
});

test("未配置 AI 时说明基础功能仍可使用并提供配置入口", async ({ page }, testInfo) => {
  await page.route("**/health/ai", (route) => route.fulfill({
    json: { cloud_routine_configured: false, local_reachable: false, embedding_configured: false, embedding_reachable: false },
  }));
  await page.goto("/studio/settings");
  const notice = page.getByRole("status", { name: "AI 配置提示" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("事项、任务和工作记录仍可使用");
  const configureLink = notice.getByRole("link", { name: "查看配置方式" });
  await expect(configureLink).toHaveAttribute("href", "/admin/gateway#model-runtime-settings");
  await expect(configureLink).not.toHaveAttribute("target", "_blank");
  await expect(notice).toHaveClass(/pp-data-sync-notice/);
  await expect(notice).toHaveCSS("position", "fixed");
  expect((await notice.boundingBox())?.width).toBeLessThanOrEqual(370);
  await page.screenshot({ path: testInfo.outputPath("ai-setup-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(notice).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("ai-setup-mobile.png"), fullPage: true });
  await notice.getByRole("button", { name: "暂时关闭 AI 配置提示" }).click();
  await expect(notice).toBeHidden();
});

test("普通用户收到联系管理员的提示而非无权限的后台入口", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...user, is_admin: false } }));
  await page.route("**/health/ai", (route) => route.fulfill({
    json: { cloud_routine_configured: true, embedding_configured: false, embedding_reachable: false },
  }));
  await page.goto("/studio/settings");
  const notice = page.getByRole("status", { name: "AI 配置提示" });
  await expect(notice).toContainText("请联系管理员在管理后台配置模型");
  await expect(notice.getByRole("link")).toHaveCount(0);
});

test("生成与向量模型均可用时不显示配置提示", async ({ page }) => {
  await page.route("**/health/ai", (route) => route.fulfill({
    json: { cloud_routine_configured: true, local_reachable: false, embedding_configured: true, embedding_reachable: true },
  }));
  await page.goto("/studio/settings");
  await expect(page.getByRole("status", { name: "AI 配置提示" })).toHaveCount(0);
});

test("已配置但 Embedding 服务暂不可用时明确区分状态", async ({ page }) => {
  await page.route("**/health/ai", (route) => route.fulfill({
    json: { cloud_routine_configured: true, embedding_configured: true, embedding_reachable: false },
  }));
  await page.goto("/studio/settings");
  const notice = page.getByRole("status", { name: "AI 配置提示" });
  await expect(notice).toContainText("Embedding 服务暂不可用");
  await expect(notice).toContainText("已读取到 Embedding 配置");
  await expect(notice).not.toContainText("语义检索尚未配置");
});

test("向量服务恢复后自动收起提示，配置入口定位向量设置", async ({ page }) => {
  let ready = false;
  await page.route("**/health/ai", route => route.fulfill({
    json: { cloud_routine_configured: true, embedding_configured: true, embedding_reachable: ready },
  }));
  await page.goto("/studio/settings");
  const notice = page.getByRole("status", { name: "AI 配置提示" });
  await expect(notice.getByRole("link")).toHaveAttribute("href", "/admin/gateway#embedding-model-settings");
  ready = true;
  await expect(notice).toBeHidden({ timeout: 16000 });
});

test("模型清单缺失与服务离线分开提示", async ({ page }) => {
  await page.route("**/health/ai", route => route.fulfill({
    json: { cloud_routine_configured: true, embedding_configured: true, embedding_reachable: true, embedding_model_available: false },
  }));
  await page.goto("/studio/settings");
  await expect(page.getByRole("status", { name: "AI 配置提示" })).toContainText("未找到指定的向量模型");
});
