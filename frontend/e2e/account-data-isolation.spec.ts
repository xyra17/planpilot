import { expect, test, type Page } from "@playwright/test";

const currentUser = {
  id: "test-user",
  email: "test@example.com",
  username: "test",
  ui_theme: "base",
};

async function holdAuthentication(page: Page) {
  let releaseAuth!: () => void;
  let markAuthRequested!: () => void;
  const authGate = new Promise<void>((resolve) => { releaseAuth = resolve; });
  const authRequested = new Promise<void>((resolve) => { markAuthRequested = resolve; });

  await page.addInitScript(() => {
    localStorage.setItem("user_info", JSON.stringify({
      id: "previous-user",
      email: "previous@example.com",
      username: "previous",
    }));
  });
  await page.route("**/api/v1/auth/me", async (route) => {
    markAuthRequested();
    await authGate;
    await route.fulfill({ json: currentUser });
  });

  return { authRequested, releaseAuth };
}

test("笔记页认证确认前不显示访客或上一账号内容", async ({ page }) => {
  const { authRequested, releaseAuth } = await holdAuthentication(page);
  await page.route("**/api/v1/knowledge/notes", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));

  await page.goto("/studio/work/notes");
  await authRequested;

  await expect(page.getByRole("status", { name: "正在安全加载当前账号的笔记" })).toBeVisible();
  await expect(page.getByText("客户调研访谈纪要", { exact: false })).toHaveCount(0);
  await expect(page.getByText("previous", { exact: true })).toHaveCount(0);

  releaseAuth();
  await expect(page.getByRole("heading", { name: "工作记录", exact: true })).toBeVisible();
  await expect(page.getByText("客户调研访谈纪要", { exact: false })).toHaveCount(0);
});

test("知识空间认证确认前不显示访客或上一账号内容", async ({ page }) => {
  const { authRequested, releaseAuth } = await holdAuthentication(page);
  await page.route("**/api/v1/knowledge/kbs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/knowledge/files", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));

  await page.goto("/studio/work/knowledge");
  await authRequested;

  await expect(page.getByRole("status", { name: "正在安全加载当前账号的知识空间" })).toBeVisible();
  await expect(page.getByText("内部流程优化", { exact: true })).toHaveCount(0);
  await expect(page.getByText("previous", { exact: true })).toHaveCount(0);

  releaseAuth();
  await expect(page.getByRole("heading", { name: "工作资料", exact: true })).toBeVisible();
  await expect(page.getByText("内部流程优化", { exact: true })).toHaveCount(0);
});
