import { expect, test } from "@playwright/test";
import { BUILTIN_GUIDANCE } from "../lib/technology/workspaceGuidance";

test("切换售前岗位后各页面使用同一套引导，并可重新应用通用岗位", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1"));
  await page.goto("/studio/settings#settings-guidance");
  await page.getByRole("button", { name: "应用 AI 售前 · 入职与演示", exact: true }).click();

  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.getByPlaceholder(BUILTIN_GUIDANCE.presales.today.example)).toBeVisible();

  await page.goto("/studio/work/goals/new");
  await expect(page.getByPlaceholder(BUILTIN_GUIDANCE.presales.followUp.name)).toBeVisible();

  await page.goto("/studio/work/knowledge");
  await expect(page.getByText(BUILTIN_GUIDANCE.presales.knowledge.intro)).toBeVisible();

  await page.goto("/studio/work/notes");
  await page.getByRole("button", { name: "新建记录" }).click();
  await page.getByRole("button", { name: "产品学习", exact: true }).click();
  await expect(page.locator(".notion-prosemirror")).toContainText("给客户的一句话");

  await page.goto("/studio/coach");
  await page.getByRole("button", { name: "准备客户演示", exact: true }).click();
  await expect(page.locator("#companion-composer")).toHaveValue(BUILTIN_GUIDANCE.presales.coach.primary[0].prompt);
  await expect(page.getByRole("button", { name: "起草周报", exact: true })).toBeVisible();

  await page.goto("/studio/settings#settings-guidance");
  await page.getByRole("button", { name: "应用 通用工作台", exact: true }).click();
  await expect(page.getByRole("button", { name: "正在使用 通用工作台", exact: true })).toBeDisabled();
  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.getByPlaceholder(BUILTIN_GUIDANCE.general.today.example)).toBeVisible();
});

test("导入和导出岗位配置可用于换岗", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1"));
  await page.goto("/studio/settings#settings-guidance");
  const section = page.locator("#settings-guidance");
  const download = page.waitForEvent("download");
  await section.getByRole("button", { name: "导出配置" }).click();
  expect((await download).suggestedFilename()).toBe("通用工作台.json");

  const custom = structuredClone(BUILTIN_GUIDANCE.presales);
  custom.name = "方案顾问";
  custom.today.example = "例如，确认下一轮客户方案评审";
  await section.locator('input[type="file"]').setInputFiles({
    name: "方案顾问.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ version: 1, guidance: custom })),
  });
  await expect(section.getByRole("button", { name: "正在使用 方案顾问", exact: true })).toBeDisabled();
  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.getByPlaceholder(custom.today.example)).toBeVisible();
});

test("ima 从库与目录选择原文，后续仍需确认上传", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "ima-review", username: "体验账号", email: "ima@example.test", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [
    { id: "demo-item", title: "客户知识库 Demo", type: "work", status: "active" },
  ] }));
  await page.route("**/api/v1/knowledge/kbs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/knowledge/files**", (route) => route.fulfill({ json: { items: [] } }));
  let uploads = 0;
  await page.route("**/api/v1/knowledge/upload", (route) => {
    uploads += 1;
    expect(route.request().postData()).toMatch(/name="goal_ids"\r\n\r\ndemo-item/);
    return route.fulfill({ status: 403, json: { detail: "测试不保存资料" } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, "planpilotDesktop", { value: {
      readIma: async (operation: { action: string; folderId?: string }) => {
        if (operation.action === "libraries") return { data: { items: [{ id: "kb", title: "产品资料库", type: 99 }], cursor: "" } };
        if (operation.action === "entries" && !operation.folderId) return { data: { items: [{ id: "folder", title: "入职学习", type: 99 }], cursor: "" } };
        if (operation.action === "entries") return { data: { items: [{ id: "note", title: "部署说明", type: 11 }], cursor: "" } };
        return { data: { name: "部署说明.txt", bytes: new TextEncoder().encode("明确部署前置条件") } };
      },
    } });
  });
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto("/studio/work/knowledge?goalId=demo-item&import=ima");
  const dialog = page.getByRole("dialog", { name: "从 ima 导入" });
  await dialog.getByLabel("Client ID").fill("test-client");
  await dialog.getByLabel("API Key").fill("test-key");
  await dialog.getByRole("button", { name: "连接并查看知识库" }).click();
  await dialog.getByRole("button", { name: "产品资料库" }).click();
  await dialog.getByRole("button", { name: "入职学习" }).click();
  await dialog.getByRole("checkbox", { name: "部署说明" }).check();
  const bounds = await dialog.boundingBox();
  expect((bounds?.x ?? 375) + (bounds?.width ?? 0)).toBeLessThanOrEqual(375);
  await dialog.getByRole("button", { name: "加入上传队列" }).click();
  const upload = page.getByRole("dialog", { name: "上传工作资料" });
  await expect(upload.getByText("部署说明.txt")).toBeVisible();
  await upload.getByRole("button", { name: /关联跟进事项/ }).click();
  await expect(upload.getByRole("checkbox", { name: "客户知识库 Demo" })).toBeChecked();
  expect(uploads).toBe(0);
  await upload.getByRole("button", { name: "上传 1 份资料" }).click();
  await expect.poll(() => uploads).toBe(1);
});
