import { expect, test } from "@playwright/test";

const goal = {
  id: "goal-v2",
  type: "skill",
  title: "软件测试双项目",
  deadline: "2026-10-31",
  daily_hours: 2,
  current_level: "beginner",
  status: "active",
  meta: {},
  created_at: "2026-09-10T00:00:00Z",
  work_schedule: "all",
  kb_id: null,
};

function unit(index: number) {
  return {
    id: `unit-${index}`,
    phase_id: "phase-1",
    learning_day: index,
    scheduled_date: `2026-09-${String(9 + index).padStart(2, "0")}`,
    title: `测试学习日 ${index}`,
    objective: `完成 ${index} 个可检查成果`,
    estimated_mins: 90,
    type: "practice",
    locked: false,
    boundaries: { must_master: ["等价类和边界值"], understand: ["组合测试"], may_skip: ["源码级算法"] },
    steps: [
      { mode: "ai_explanation", instruction: "让 AI 用反例解释边界", estimated_mins: 30, ai_prompt: "请用反例解释边界值" },
      { mode: index === 3 ? "review" : "independent_practice", instruction: "独立完成测试设计", estimated_mins: 45, ai_prompt: null },
    ],
    project_task: { brief: "为 Medusa 购物车补充测试", deliverable: `第 ${index} 日测试资产` },
    assessment: { must_answer: ["边界值为什么容易出错？"], follow_ups: ["空值如何处理？"], practical: ["独立写出 5 条用例"] },
    pass_criteria: ["15 分钟内独立写出 5 条用例且覆盖 3 类边界"],
    remediation: ["只针对遗漏边界补写 2 条用例"],
    prerequisites: index === 1 ? [] : [`unit-${index - 1}`],
    resources: [{ source_key: "OFFICIAL", item_id: null, item_title: "官方文档", locator: "Testing guide", source_type: "official", snippet: "" }],
  };
}

function draft(revision = 1) {
  const units = [unit(1), unit(2), unit(3)];
  return {
    plan_id: "plan-v2-draft",
    status: "draft",
    goal_intent_version: 1,
    draft_revision: revision,
    contract_version: 2,
    strategy: { objective: goal.title, approach: "阶段蓝图 + 滚动窗口", capacity_minutes: 6000, buffer_minutes: 600, assumptions: [] },
    diagnosis: { understanding: "34 天内形成双项目测试证据", capacity: { available_learning_days: 34, daily_minutes: 120, total_minutes: 4080, buffer_minutes: 286 }, conflicts: [], recommended_strategy: "项目驱动并逐日验收" },
    generation: { kind: "model", fallback_used: false, latency_ms: 300 },
    source_summary: { mode: "no_kb", items_read: 0, excerpts_read: 0, excerpts_cited: 0 },
    replacement_summary: { current_plan_id: null, pending_tasks_to_replace: 0, completed_tasks_preserved: true },
    change_summary: revision > 1 ? { preserved: ["unit-1"], modified: ["unit-2", "unit-3"], deleted: [], time_change_minutes: -36, goal_impact: "阶段目标与验收门槛保持不变" } : null,
    total_tasks: 3,
    start_date: units[0].scheduled_date,
    estimated_completion_date: units[2].scheduled_date,
    rolling_window: units,
    phases: [{ id: "phase-1", name: "基础与项目", focus: "测试设计", outcome: "项目证据", gate: ["完成 10 条用例"], dependencies: [], estimated_mins: 3000, days: 3, start_date: units[0].scheduled_date, end_date: units[2].scheduled_date, tasks: units.map((item) => ({ ...item, execution_guide: item })) }],
  };
}

for (const viewport of [{ name: "desktop-light", width: 1280, height: 800, theme: "light" as const }, { name: "mobile-dark", width: 375, height: 812, theme: "dark" as const }]) {
  test(`V2 诊断、锁定、修改、确认、下一窗口与撤销 ${viewport.name}`, async ({ page }) => {
    let active = false;
    let edited = false;
    let expanded = false;
    let undone = false;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: viewport.theme });
    await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { id: "v2-user", email: "v2@example.com", username: "V2", email_verified: true, onboarding_completed: true } }));
    await page.route("**/api/v1/goals/goal-v2/progress", (route) => route.fulfill({ json: { goal_id: goal.id, total_tasks: 0, completed_tasks: 0, avg_completion_rate: 0, streak_days: 0, debt_count: 0, days_ahead_or_behind: 0 } }));
    await page.route("**/api/v1/goals/goal-v2/plan", (route) => route.fulfill({ json: { plan: active ? { id: "plan-v2-draft", version: 1, created_at: "2026-09-10", contract_version: 2, next_window_strategy: "依据证据滚动", phases: [], total_tasks: 3, completed_tasks: 3, can_undo: true } : null } }));
    await page.route("**/api/v1/goals/goal-v2", (route) => route.fulfill({ json: goal }));
    await page.route("**/api/v1/tasks", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/debts/goal-v2", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/knowledge/files", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/agent/plan-context/goal-v2", (route) => route.fulfill({ json: { kb_overview: [], initial_understanding: "生成双项目路线" } }));
    await page.route("**/api/v1/agent/intent-placeholder/goal-v2", (route) => route.fulfill({ json: { placeholder: "补充成果" } }));
    await page.route("**/api/v1/agent/plan-diagnosis/goal-v2**", (route) => route.fulfill({ json: draft().diagnosis }));
    await page.route("**/api/v1/agent/macro-plan/goal-v2", (route) => route.fulfill({ json: draft() }));
    await page.route("**/api/v1/agent/plan-drafts/plan-v2-draft", (route) => { edited = true; const value = draft(2); value.phases[0].tasks[0].locked = true; value.phases[0].tasks[0].execution_guide.locked = true; return route.fulfill({ json: value }); });
    await page.route("**/api/v1/agent/macro-plan/goal-v2/plan-v2-draft/confirm", (route) => { active = true; return route.fulfill({ json: { status: "active", created_tasks: 3 } }); });
    await page.route("**/api/v1/agent/plans/goal-v2/expand-window", (route) => { expanded = true; return route.fulfill({ json: { status: "expanded", created_tasks: 3, generation: { kind: "model" } } }); });
    await page.route("**/api/v1/agent/macro-plan/goal-v2/plan-v2-draft/undo", (route) => { undone = true; active = false; return route.fulfill({ json: { status: "undone" } }); });

    await page.goto("/studio/work/goals/goal-v2?tab=plan");
    await page.getByRole("button", { name: "学习计划", exact: true }).click();
    await page.getByRole("button", { name: "设置资料并生成计划" }).click();
    const mode = page.getByRole("dialog", { name: "选择计划生成方式" });
    await mode.getByRole("button", { name: /暂不使用参考资料/ }).click();
    await expect(mode.getByText("生成前诊断", { exact: true })).toBeVisible();
    await mode.getByRole("button", { name: "开始生成" }).click();
    const preview = page.getByRole("dialog", { name: /确认.*的行动计划/ });
    await expect(preview.getByText("知识边界", { exact: true }).first()).toBeVisible();
    await preview.getByRole("button", { name: "锁定学习日" }).first().click();
    await preview.getByRole("button", { name: "节奏太快" }).click();
    expect(edited).toBe(true);
    await expect(preview.getByText(/保留 1 · 修改 2/)).toBeVisible();
    await preview.getByRole("button", { name: "采用并写入任务" }).click();
    expect(active).toBe(true);
    await page.getByRole("button", { name: "根据证据展开下一窗口" }).click();
    expect(expanded).toBe(true);
    await expect(page.getByText(/模型生成/)).toBeVisible();
    await page.getByRole("button", { name: "撤销本次替换" }).click();
    expect(undone).toBe(true);
  });
}
