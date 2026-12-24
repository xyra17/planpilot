import { expect, test, type Page } from "@playwright/test";

const user = {
  id: "investigation-user",
  email: "investigation@example.com",
  username: "调查体验测试",
  avatar_url: null,
  created_at: "2026-01-01T00:00:00Z",
};

const waitingRun = {
  id: "investigation-run",
  goal_id: "investigation-goal",
  request: "深入分析为什么学习计划持续延期",
  run_kind: "investigation",
  status: "waiting_input",
  current_step: 1,
  error: null,
  result: null,
  plan: [],
  steps: [{ id: "investigation-step-1", index: 0, tool_name: "context.load", status: "completed", risk: "low" }],
  approvals: [],
  events: [{ id: "event-1", sequence: 1, type: "investigation.input_requested", summary: "需要确认最近最困扰你的具体表现" }],
  budgets: { steps: { used: 1, limit: 12 }, tokens: { used: 120, limit: 20_000 } },
  investigation: {
    phase: "waiting_input",
    objective: "深入分析为什么学习计划持续延期",
    hypotheses: [
      { id: "h1", statement: "任务负荷超过稳定执行容量", confidence: 0.72, status: "supported" },
      { id: "h2", statement: "知识掌握断层拖慢后续任务", confidence: 0.35, status: "open" },
    ],
    evidence: [
      { id: "e1", label: "context.load", summary: "读取到 1 个目标、4 项任务和 2 条打卡", tool_name: "context.load" },
      { id: "e2", label: "learning.patterns.load", summary: "读取到 3 条有效学习模式", tool_name: "learning.patterns.load" },
    ],
    attempted_tools: ["context.load", "learning.patterns.load"],
    candidate_interventions: [
      { id: "keep_current", label: "保持当前计划", risk: "high" },
      { id: "reduce_load", label: "降低两周负荷", risk: "medium" },
    ],
    pending_question: "最近最困扰你的是任务太多、知识卡点，还是可用时间发生了变化？",
    next_action: { rationale: "需要你的实际情况来区分三个仍然成立的解释", expected_information_gain: 0.9 },
    confidence: 0.72,
    iteration: 2,
    stop_reason: null,
  },
};

async function mockCoach(page: Page, getRun: () => typeof waitingRun) {
  await page.addInitScript((cachedUser) => {
    localStorage.setItem("access_token", "investigation-token");
    localStorage.setItem("user_info", JSON.stringify(cachedUser));
  }, user);
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 200, json: user }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ status: 200, json: [{ id: "investigation-goal", title: "算法进阶", status: "active", type: "skill", deadline: "2026-11-01", daily_hours: 1 }] }));
  await page.route("**/api/v1/knowledge/files", (route) => route.fulfill({ status: 200, json: { items: [] } }));
  await page.route("**/api/v1/learner/decision-context**", (route) => route.fulfill({ status: 200, json: { profile: null, cognitive_profile: null, memories: { short_term: [], episodic: [], semantic: [] }, knowledge_gaps: [], recent_events: [], goal_context: null, data_quality: { profile_event_count: 0, profile_scope: "goal", pattern_count: 0, memory_count: 0, cognitive_confidence: 0, knowledge_gap_count: 0, low_confidence_fields: [], level: "low" }, active_patterns: [] } }));
  await page.route("**/api/v1/learner/proposals**", (route) => route.fulfill({ status: 200, json: [] }));
  await page.route("**/api/v1/coach/archive", (route) => route.fulfill({ status: 200, json: { version: 1, conversations: [], preferences: null } }));
  await page.route("**/api/v2/agent/runs?limit=20", (route) => route.fulfill({ status: 200, json: [getRun()] }));
  await page.route("**/api/v2/agent/runs/investigation-run", (route) => route.fulfill({ status: 200, json: getRun() }));
  await page.route("**/api/v2/agent/runs/investigation-run/events/stream", (route) => route.fulfill({ status: 200, contentType: "text/event-stream", body: ": connected\n\n" }));
}

test("调查卡展示动态依据并允许补充信息后继续", async ({ page }, testInfo) => {
  let submittedAnswer = "";
  let currentRun = waitingRun;
  await mockCoach(page, () => currentRun);
  await page.route("**/api/v2/agent/runs/investigation-run/input", async (route) => {
    submittedAnswer = (await route.request().postDataJSON()).answer;
    currentRun = {
      ...waitingRun,
      status: "queued",
      investigation: { ...waitingRun.investigation, phase: "investigating", pending_question: "" },
    };
    await route.fulfill({
      status: 200,
      json: currentRun,
    });
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/studio/coach");
  const card = page.getByRole("region", { name: "Pilo 行动任务" });
  await expect(card).toBeVisible();
  await expect(card.locator(":scope > header > span")).toHaveText("等你补充");
  await expect(card.getByText("调查路径与依据", { exact: true })).toBeVisible();
  await expect(card.getByText("任务负荷超过稳定执行容量", { exact: true })).toBeVisible();
  await expect(card.getByText("2 项证据 · 置信度 72%", { exact: true })).toBeVisible();
  await expect(card.getByText("中风险", { exact: false })).toBeVisible();
  await expect(card.getByText("确认前不会修改", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("investigation-desktop.png"), fullPage: true });

  const answer = "最近可用时间减少，而且线性代数任务明显排得太密。";
  await card.getByPlaceholder("补充你的实际情况…").fill(answer);
  await card.getByRole("button", { name: "提交并继续调查" }).click();
  await expect.poll(() => submittedAnswer).toBe(answer);
  await expect(card.locator(":scope > header > span")).toHaveText("正在准备调查");
});

test("调查卡在 375px 首次加载时完整显示且不横向溢出", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockCoach(page, () => waitingRun);
  await page.goto("/studio/coach");
  const card = page.getByRole("region", { name: "Pilo 行动任务" });
  await expect(card).toBeVisible();
  await expect(card.getByPlaceholder("补充你的实际情况…")).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  const geometry = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
  const cardBox = await card.boundingBox();
  expect(cardBox?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((cardBox?.x ?? 0) + (cardBox?.width ?? 0)).toBeLessThanOrEqual(375);
  const textarea = card.getByPlaceholder("补充你的实际情况…");
  await expect(textarea).toHaveCSS("background-color", "rgb(16, 28, 48)");
  await expect(textarea).toHaveCSS("color", "rgb(244, 247, 251)");
  await page.screenshot({ path: testInfo.outputPath("investigation-mobile-dark.png"), fullPage: true });

  await page.getByRole("button", { name: "拉灯切换到明亮模式" }).click();
  await expect(page.locator(".companion-workspace")).toHaveClass(/is-light/);
  await expect(textarea).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(textarea).toHaveCSS("color", "rgb(38, 50, 72)");
  await page.screenshot({ path: testInfo.outputPath("investigation-mobile-light.png"), fullPage: true });
});
