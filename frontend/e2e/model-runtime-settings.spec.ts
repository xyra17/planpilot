import { expect, test, type Page } from "@playwright/test";

const settings = {
  local_enabled: true,
  local_base_url: "http://host.docker.internal:8080/v1",
  local_model_name: "/models/Qwen3.5-9B-MLX-4bit",
  local_api_key_configured: true,
  local_max_concurrency: 1,
  cloud_enabled: false,
  cloud_provider: "deepseek",
  cloud_base_url: "https://api.deepseek.com",
  cloud_model_name: "deepseek-v4-flash",
  cloud_pro_model_name: "deepseek-v4-pro",
  cloud_api_key_configured: false,
  cloud_routine_max_concurrency: 4,
  cloud_pro_max_concurrency: 1,
  embedding_enabled: true,
  embedding_base_url: "http://host.docker.internal:1234/v1",
  embedding_model_name: "/models/Qwen3-Embedding-0.6B.gguf",
  embedding_dimensions: 1024,
  embedding_api_key_configured: true,
  embedding_max_concurrency: 1,
  coach_agent_enabled: true,
  updated_at: null,
  updated_by: null,
};

async function mockModelSettings(page: Page) {
  await page.route("**/health/ai", route => route.fulfill({json:{roles:{}}}));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { id: "admin", email: "admin@example.com", username: "管理员", is_admin: true, onboarding_completed: true, timezone: "Asia/Shanghai" } }));
  await page.route("**/api/v1/agent-control/gateway/circuits", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/admin/model-settings/probe", (route) => route.fulfill({ json: [
    { target: "local", configured: true, reachable: true, model_match: true, advertised_models: [settings.local_model_name], detail: "连接成功" },
    { target: "cloud", configured: true, reachable: true, model_match: true, advertised_models: ["glm-5"], detail: "连接成功" },
    { target: "embedding", configured: true, reachable: true, model_match: true, advertised_models: [settings.embedding_model_name], detail: "连接成功" },
  ] }));
  await page.route("**/api/v1/admin/model-settings", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      return route.fulfill({ json: { ...settings, ...body, cloud_api_key_configured: Boolean(body.cloud_api_key) } });
    }
    return route.fulfill({ json: settings });
  });
}

test("管理员可以选择供应商、保存密钥并检查模型连接", async ({ page }) => {
  await mockModelSettings(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/admin/gateway");

  await expect(page.getByRole("heading", { name: "模型运行配置" })).toBeVisible();
  await page.getByRole("button", { name: "使用 API", exact: true }).click();
  await page.getByRole("button", { name: "智谱 GLM" }).click();
  await expect(page.getByRole("textbox", { name: "Base URL", exact: true })).toHaveValue("https://open.bigmodel.cn/api/paas/v4");
  await expect(page.getByRole("switch", { name: "启用云端模型" })).toHaveAttribute("aria-checked","true");
  await page.getByRole("spinbutton", { name: "任务模型并发上限" }).fill("6");
  await page.getByRole("textbox", { name: "API Key 密钥只写入后端加密文件，不会回显。" }).fill("test-secret");
  await page.getByRole("button", { name: "保存并切换" }).click();
  await expect(page.getByText("模型配置已加密保存，新的 API 与 Worker 调用会立即使用。")).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "任务模型并发上限" })).toHaveValue("6");
  await expect(page.getByRole("textbox", { name: "API Key 密钥只写入后端加密文件，不会回显。" })).toHaveValue("");

  await page.getByRole("button", { name: "检查已保存连接" }).click();
  await expect(page.getByText("连接检查完成。")).toBeVisible();
  await expect(page.getByText("本机模型", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "模型运行配置" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("可以切回仅本机配置并保留 API 设置", async ({ page }) => {
  await mockModelSettings(page);
  await page.goto("/admin/gateway");
  await page.getByRole("button", { name: "使用 API", exact: true }).click();
  await expect(page.getByRole("switch", { name: "启用云端模型" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "使用本机 Ollama 配置" }).click();
  await expect(page.getByRole("button", { name: "仅本机", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("textbox", { name: "模型名", exact: true })).toHaveValue("qwen3:14b");
  await expect(page.getByRole("textbox", { name: "Embedding 模型名", exact: true })).toHaveValue("qwen3-embedding:0.6b");
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/v1/admin/model-settings") && response.request().method() === "PUT");
  await page.getByRole("button", { name: "保存并切换" }).click();
  const requestBody = (await saved).request().postDataJSON();
  expect(requestBody).toMatchObject({
    local_enabled: true, cloud_enabled: false, cloud_model_name: settings.cloud_model_name,
    local_base_url: "http://host.docker.internal:11434/v1", clear_cloud_api_key: false,
  });
});

for (const width of [1440, 375]) {
  test(`语义检索提示直达后台 Embedding 配置并定位（${width}px）`, async ({ page }, testInfo) => {
    await mockModelSettings(page);
    await page.route("**/health/ai", (route) => route.fulfill({
      json: { cloud_routine_configured: true, embedding_configured: false, embedding_reachable: false },
    }));
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await page.goto("/studio/settings");
    const notice = page.getByRole("status", { name: "AI 配置提示" });
    await expect(notice).toContainText("语义检索尚未配置");
    const link = notice.getByRole("link", { name: "查看配置方式" });
    await expect(link).toHaveAttribute("href", "/admin/gateway#embedding-model-settings");
    await link.click();
    await expect(page).toHaveURL(/\/admin\/gateway#embedding-model-settings$/);
    const section = page.locator("#embedding-model-settings");
    await expect(section).toBeFocused();
    await expect(section.getByRole("heading", { name: "知识库 Embedding" })).toBeInViewport();
    await expect(section.getByRole("textbox", { name: "Embedding Base URL" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`embedding-configuration-${width}.png`), fullPage: true });
    expect(page.context().pages()).toHaveLength(1);
  });
}

test("查看模型调用量和部分上报的 Token",async ({page})=>{
  await mockModelSettings(page);
  await page.route("**/health/ai",route=>route.fulfill({json:{
    metrics:{local:{requests:10,average_latency_ms:920},flash:{requests:4,average_latency_ms:1380}},
    usage:{local:{reported_tokens:0,metered_requests:0,failure_rate:0},flash:{reported_tokens:2480,metered_requests:3,failure_rate:0.25}},
  }}));
  await page.goto("/admin/gateway");
  await page.getByText("模型用量与响应时间",{exact:true}).click();
  const panel=page.locator("details").filter({hasText:"模型用量与响应时间"});
  await expect(panel.getByText("25.0%")).toBeVisible();
  await expect(panel.getByText("暂无上报")).toBeVisible();
  for(const width of [1360,375]){
    await page.setViewportSize({width,height:880});
    if(process.env.PILO_PREVIEW_DIR) await panel.screenshot({path:process.env.PILO_PREVIEW_DIR+"/usage-"+width+".png"});
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  }
});

test("桌面版 Ollama 预设使用本机地址，不自动保存", async ({ page }) => {
  await mockModelSettings(page);
  await page.addInitScript(() => Object.assign(window, { planpilotDesktop: {} }));
  const writes: string[] = [];
  page.on("request", req => { if (req.method() === "PUT") writes.push(req.url()); });
  await page.goto("/admin/gateway");
  await page.getByRole("button", { name: "使用本机 Ollama 配置" }).click();
  await expect(page.locator('input[value="http://127.0.0.1:11434/v1"]')).toHaveCount(2);
  expect(writes).toEqual([]);
});

test("本机预设保留已选的 Ollama 对话模型", async ({page}) => {
  await mockModelSettings(page);
  await page.route("**/api/v1/admin/model-settings", route => route.fulfill({json:{
    ...settings, local_base_url:"http://127.0.0.1:11434/v1", local_model_name:"qwen3:14b",
  }}));
  await page.goto("/admin/gateway");
  await page.getByRole("button", { name: "使用本机 Ollama 配置" }).click();
  await expect(page.getByRole("textbox", { name: "模型名", exact: true })).toHaveValue("qwen3:14b");
});

test("DeepSeek Pro 默认关闭，保存后可开启并切回 Flash", async ({ page }, testInfo) => {
  await mockModelSettings(page);
  let enabled = false;
  await page.route("**/api/v1/admin/model-settings", async route => {
    if (route.request().method() === "PUT") {
      enabled = route.request().postDataJSON().cloud_pro_enabled;
    }
    await route.fulfill({ json: { ...settings, cloud_enabled: true, cloud_api_key_configured: true, cloud_pro_enabled: enabled } });
  });
  await page.goto("/admin/gateway");
  const toggle = page.getByRole("switch", { name: "允许使用 DeepSeek Pro" });
  await expect(toggle).not.toBeChecked();
  for (const [width, value] of [[1280, true], [375, false]] as const) {
    await page.setViewportSize({width, height: 900});
    await toggle.click();
    await page.getByRole("button", {name:"保存并切换"}).click();
    await expect(page.getByText(/模型配置已加密保存/)).toBeVisible();
    expect(enabled).toBe(value);
    await page.reload();
    await expect(toggle).toBeChecked({checked:value});
    await expect(page.getByText(value ? /复杂问答、规划和评分优先使用 Pro/ : /所有 DeepSeek 请求都使用 Flash/)).toBeVisible();
    await page.getByTestId("deepseek-pro-setting").screenshot({path:testInfo.outputPath(`switch-${width}.png`)});
  }
});
