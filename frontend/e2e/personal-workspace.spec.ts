import { expect, test } from "@playwright/test";

test("个人工作台提供跟进事项、资料、记录与 AI 周报入口", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.addInitScript(() => {
    sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  await page.goto("/studio/work");
  await expect(page.getByRole("heading", { name: "今日工作", exact: true })).toBeVisible();
  const navigation = page.locator(".sidebar");
  await navigation.getByRole("link", { name: "任务跟进" }).click();
  await expect(page.getByRole("heading", { name: "任务跟进", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "新建事项", exact: true }).click();

  const form = page.getByRole("dialog", { name: "新建跟进事项" });
  await form.getByRole("textbox", { name: "事项名称" }).fill("交付客户调研报告");
  await form.getByRole("button", { name: /补充日期与进展/ }).click();
  await form.getByRole("textbox", { name: "当前进展" }).fill("已完成三场访谈");
  await form.getByRole("textbox", { name: /验收标准/ }).fill("提交带引用的访谈总结");
  await form.getByRole("textbox", { name: "当前阻塞" }).fill("等待财务确认预算");
  await form.getByRole("button", { name: "截止日期", exact: true }).click();
  await form.locator(".tech-goal-calendar-days button.is-today").click();
  await form.getByRole("button", { name: "创建事项" }).click();
  await expect(page.getByRole("heading", { name: "交付客户调研报告" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "事项创建结果" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "工作事项概览" })).toContainText("等待财务确认预算");
  await expect(page.getByText("进度与排期")).toHaveCount(0);
  const entry = page.getByRole("textbox", { name: "任务名称", exact: true });
  await expect(entry).toHaveCount(0);
  await expect(page.locator(".work-list-empty a")).toHaveAttribute("href", /\?tab=plan$/);
  await expect(page.locator(".work-item-progress .goal-donut")).toContainText("暂无任务");
  const create = page.getByRole("button", { name: "新建任务", exact: true });
  await create.click();
  await entry.fill("临时草稿");
  await entry.press("Escape");
  await expect(entry).toHaveCount(0);
  await create.click();
  await expect(entry).toHaveValue("");
  await page.getByRole("textbox", { name: "任务名称" }).fill("把访谈结论发给项目组");
  const future = await page.getByRole("button", { name: "安排日期", exact: true }).evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() + 2);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  await page.getByRole("button", { name: "安排日期", exact: true }).click();
  const futureLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${future}T00:00:00Z`));
  await page.getByRole("dialog", { name: "选择安排日期" }).getByRole("button", { name: futureLabel, exact: true }).click();
  await page.getByRole("button", { name: "保存任务" }).click();
  const taskRow = page.locator(".work-task-rows .goal-task-item").filter({ hasText: "把访谈结论发给项目组" });
  await expect(taskRow).toContainText(futureLabel);
  await page.getByRole("button", { name: "今日", exact: true }).click();
  await expect(taskRow).toHaveCount(0);
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(taskRow).toBeVisible();
  await create.click();
  await entry.fill("复核交付清单");
  await entry.press("Enter");
  await expect(page.locator(".work-task-rows")).toContainText("复核交付清单");
  await expect(page.getByRole("progressbar", { name: "任务完成比例" })).toHaveAttribute("max", "2");

  await page.getByRole("button", { name: "记录等待回复" }).click();
  await page.getByLabel("等谁").fill("财务同事");
  await page.getByLabel("等什么").fill("确认本月预算");
  await page.getByRole("button", { name: "保存跟进" }).click();
  await expect(page.getByText(/财务同事 · 确认本月预算/)).toBeVisible();
  const goalHref = new URL(page.url()).pathname;
  await page.getByRole("link", { name: "记录与资料", exact: true }).click();
  const records = page.getByRole("region", { name: "工作记录", exact: true });
  await expect(records).toContainText("还没有记录");
  await expect(page.getByRole("region", { name: "关联资料", exact: true })).toContainText("还没有关联资料");
  const sources = page.locator(".work-item-sources");
  await expect(sources.locator(".work-source-section")).toHaveCount(2);
  await expect.poll(() => sources.evaluate((grid) => {
    const bottom = grid.closest(".goal-work-desk")!.getBoundingClientRect().bottom;
    return Array.from(grid.children).every((panel) => Math.abs(panel.getBoundingClientRect().bottom - bottom) < 1);
  })).toBe(true);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 830 });
  await expect.poll(() => sources.evaluate((grid) =>
    grid.scrollWidth <= grid.clientWidth &&
    grid.children[1].getBoundingClientRect().top > grid.children[0].getBoundingClientRect().bottom
  )).toBe(true);
  await page.setViewportSize(viewport);
  await records.getByRole("link", { name: "新建记录" }).click();
  await page.getByRole("textbox", { name: "笔记标题" }).fill("访谈范围确认");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("planpilot-v2-notes") || "[]")
    .find((item: { title: string }) => item.title === "访谈范围确认")?.goalId)).toBe(goalHref.split("/").at(-1));
  await page.getByRole("link", { name: "返回事项", exact: true }).click();
  await expect(page).toHaveURL(`${goalHref}?tab=records`);
  await records.getByRole("link", { name: /访谈范围确认/ }).click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("访谈范围确认");

  await page.goto("/studio/work/goals");
  const item = page.locator(".goal-list-row").filter({ hasText: "交付客户调研报告" });
  await expect(item).toContainText("有风险");
  await expect(item).toContainText("今天到期");
  await page.goto("/studio/work/goals?focus=risk#goal-milestones");
  await expect(page.locator("#goal-milestones")).toContainText("该跟进 财务同事：确认本月预算");

  await navigation.getByRole("link", { name: "工作资料" }).click();
  await expect(page.getByRole("heading", { name: "工作资料", exact: true })).toBeVisible();
  await navigation.getByRole("link", { name: "工作记录" }).click();
  await expect(page.getByRole("heading", { name: "工作记录", exact: true })).toBeVisible();
  await navigation.getByRole("link", { name: "AI 助手", exact: true }).click();
  await page.getByRole("button", { name: "起草周报" }).click();
  await expect(page.locator("#companion-composer")).toHaveValue(/已完成、进行中、阻塞与下周计划/);
});

test("售前事项可以排期、回查资料和纪要，并从周报回到工作来源", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 620 });
  await page.clock.setFixedTime(new Date("2026-12-09T04:00:00Z"));
  const today = "2026-12-09";
  const goal = {
    id: "demo-review", title: "客户知识库 Demo", type: "work", status: "active",
    deadline: "2026-12-19", daily_hours: 1, created_at: today, work_schedule: "all", current_level: "",
    contract: { baseline: "完成部署验证", constraints: { notes: "等客户确认权限边界" } },
  };
  const goalHref = `/studio/work/goals/${goal.id}`;
  const note = {
    id: "weekly-note", title: "青岚评审纪要", content: "阻塞：等待仓库确认收货窗口。", noteType: "daily_log",
    date: "2026-12-08", goalId: goal.id, goalTitle: goal.title, taskId: null,
  };
  const task = {
    id: "practice", title: "完成内部试讲", goalId: goal.id, goalTitle: goal.title,
    date: "2026-12-10", done: false, version: 4, priority: "medium", status: "pending", estimatedMinutes: 30,
    executionGuide: { source_refs: [{ item_id: note.id, item_title: note.title, locator: "工作记录", snippet: note.content }] },
  };
  const file = {
    id: "demo-guide", name: "部署手册", type: "txt", status: "completed", goalIds: [goal.id], kbIds: [],
    kbId: "", uploadDate: today, size: "22 B", content: "在演示前验证访问权限。", contentFormat: "plain",
  };
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "weekly-review", email: "weekly@example.test", username: "周报体验", timezone: "Asia/Shanghai", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [goal] }));
  await page.route(`**/api/v1/goals/${goal.id}`, (route) => route.fulfill({ json: goal }));
  await page.route("**/api/v1/tasks**", (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().postDataJSON()).toEqual({ date: today, expectedVersion: 4 });
      task.date = today;
      task.version += 1;
      return route.fulfill({ json: task });
    }
    return route.fulfill({ json: [task] });
  });
  await page.route("**/api/v1/knowledge/kbs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/knowledge/files**", (route) => route.fulfill({ json: { items: [file] } }));
  await page.route("**/api/v1/knowledge/notes**", (route) => route.fulfill({ json: [
    { ...note, id: "newer", title: "另一条工作记录", content: "默认选择的较新记录", date: today },
    note,
  ] }));
  await page.route("**/api/v1/agent/stream", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ report_kind: "weekly_work", goal_id: goal.id });
    const report = `## 工作周报草稿

### 进行中与待推进

- [完成内部试讲](${goalHref}?taskId=${task.id})

### 当前阻塞

- [客户知识库 Demo](${goalHref}?focus=follow-up) · 等客户确认权限边界
- [青岚评审纪要](/studio/work/notes?noteId=${note.id})`;
    return route.fulfill({
      contentType: "text/event-stream",
      body: `event: token
data: ${JSON.stringify({ text: report })}

event: done
data: {}

`,
    });
  });

  await page.goto(goalHref);
  const overview = page.getByRole("region", { name: "工作事项概览" });
  await page.getByRole("button", { name: "为“完成内部试讲”记笔记" }).click();
  const drawer = page.getByRole("dialog", { name: "任务笔记" });
  await expect(drawer.locator(".ProseMirror")).toBeVisible();
  await expect.poll(() => drawer.evaluate((panel) => {
    const editor = panel.querySelector(".tiptap-editor")!.getBoundingClientRect();
    const footer = panel.lastElementChild!.getBoundingClientRect();
    return Math.round(footer.top - editor.bottom);
  })).toBe(16);
  await drawer.locator(":scope > div:first-child button").click();
  await expect(overview).toContainText("等客户确认权限边界");
  await expect(page.locator(".goal-detail-heading-copy")).toContainText("截止 2026年12月19日");
  await expect(overview).toContainText("计划 2026年12月10日");
  await page.getByText("进度与排期", { exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "事项完成进度" })).toBeVisible();
  await expect.poll(() => page.locator(".goal-execution").evaluate((panel) => {
    const capacity = panel.querySelector(".goal-execution-capacity")!.getBoundingClientRect();
    const week = panel.querySelector(".goal-execution-week > header")!.getBoundingClientRect();
    const chart = panel.querySelector(".goal-execution-week-chart")!.getBoundingClientRect();
    return Math.min(week.top - capacity.bottom, chart.top - week.bottom);
  })).toBeGreaterThanOrEqual(0);
  await overview.getByRole("button", { name: "排进今天" }).click();
  await expect(overview.getByRole("status")).toContainText("已把「完成内部试讲」排进今日工作");
  await expect(overview).toContainText("已安排在今天");
  await expect(page.getByRole("button", { name: "排进今天" })).toHaveCount(0);

  await page.getByRole("link", { name: "记录与资料", exact: true }).click();
  const records = page.getByRole("region", { name: "工作记录", exact: true });
  await expect(records.getByRole("link", { name: /青岚评审纪要/ })).toHaveCount(1);
  await page.getByRole("region", { name: "关联资料", exact: true }).getByRole("link", { name: /部署手册/ }).click();
  await expect(page).toHaveURL(/goalId=demo-review&fileId=demo-guide/);
  await expect(page.getByText("在演示前验证访问权限。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭预览", exact: true }).click();
  await page.getByRole("link", { name: "返回事项", exact: true }).click();
  await expect(page).toHaveURL(`${goalHref}?tab=records`);
  await page.getByRole("link", { name: "任务与跟进", exact: true }).click();
  await page.getByRole("link", { name: "查看原文：青岚评审纪要" }).click();
  await expect(page.getByLabel("笔记标题", { exact: true })).toHaveValue(note.title);

  await page.goto(goalHref);
  await page.getByRole("navigation", { name: "事项快捷入口" }).getByRole("link", { name: "起草本事项周报" }).click();
  await page.getByRole("button", { name: "发送给 Pilo" }).click();
  await expect(page.getByRole("heading", { name: "工作周报草稿" })).toBeVisible();
  await expect(page.getByRole("button", { name: "复制周报" })).toBeEnabled();
  await page.locator(".companion-message-header summary").filter({ hasText: "更多" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 Markdown" }).click();
  expect((await downloadPromise).suggestedFilename()).toBe("工作周报.md");
  const report = page.locator(".companion-markdown").filter({ hasText: "工作周报草稿" });
  await expect(report.getByRole("link", { name: "青岚评审纪要" })).toHaveAttribute("href", `/studio/work/notes?noteId=${note.id}`);
  await expect(report.getByRole("link", { name: "客户知识库 Demo" })).toHaveAttribute("href", `${goalHref}?focus=follow-up`);
  await report.getByRole("link", { name: "完成内部试讲" }).click();
  await expect(page.locator('[data-search-target="true"]')).toContainText("完成内部试讲");
});

test("空账号可以只填标题快速记下任务", async ({ page }) => {
  const taskTitle = "确认客户的交付时间";
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "capture-review", email: "capture@example.com", username: "录入体验", timezone: "Asia/Shanghai", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/schedule/*", (route) => route.fulfill({ json: { blocks: [] } }));
  await page.route("**/api/v1/tasks/inbox", (route) => {
    const body = route.request().postDataJSON();
    expect(body.title).toBe(taskTitle);
    expect(body.goalId).toBeUndefined();
    return route.fulfill({ status: 201, json: {
      id: "captured-task", title: taskTitle, goalId: "private-inbox", goalTitle: "待安排", inbox: true, unlinked: true,
      date: "2026-12-09", priority: "medium", status: "pending", estimatedMinutes: 0, done: false,
    } });
  });
  await page.clock.setFixedTime(new Date("2026-12-09T04:00:00Z"));
  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加今日任务" });
  await expect(dialog.getByRole("textbox", { name: "任务名称" })).toHaveAttribute("placeholder", /确认客户的交付时间/);
  await expect(dialog.getByRole("combobox", { name: "关联事项" })).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "任务名称" }).fill(taskTitle);
  await dialog.getByRole("button", { name: "保存任务" }).click();
  const task = page.locator(".task-item").filter({ hasText: taskTitle });
  await expect(task).toContainText("日期待定");
  await expect(task).toContainText("未设时段");
  await expect(task).not.toContainText("0 分钟");
  await expect(task.locator(".task-open-button")).toHaveCount(0);
});

test("任务跟进的旧类型事项使用任务进度，保留搜索、风险和计划入口", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 620 });
  await page.clock.setFixedTime(new Date("2026-12-10T04:00:00Z"));
  const item = {
    id: "legacy-work-item", type: "skill", title: "知识库演示准备", status: "active",
    deadline: "2026-12-18", daily_hours: 1, created_at: "2026-12-01",
    work_schedule: "all", current_level: "beginner",
    contract: { constraints: { waiting: { person: "产品同事", request: "确认权限边界", date: "2026-12-10" } } },
  };
  const tasks = [
    { id: "tested", title: "验证演示环境", goalId: item.id, goalTitle: item.title, status: "completed", done: true, date: "2026-12-10", estimatedMinutes: 30 },
    { id: "rehearse", title: "完成内部试讲", goalId: item.id, goalTitle: item.title, status: "pending", done: false, date: "2026-12-11", estimatedMinutes: 40 },
  ];
  let obsoleteMetricRequests = 0;
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "work-follow-up-preview", username: "预览", email: "preview@example.test", timezone: "Asia/Shanghai", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [item,
    { ...item, id: "delivered", title: "发出试点验收清单", status: "completed", contract: {} },
  ] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [
    { goal_id: item.id, total_tasks: 2, completed_tasks: 1, debt_count: 5, streak_days: 12 },
    { goal_id: "delivered", total_tasks: 1, completed_tasks: 1, debt_count: 0, streak_days: 0 },
  ] }));
  await page.route(`**/api/v1/goals/${item.id}`, (route) => route.fulfill({ json: item }));
  await page.route(`**/api/v1/goals/${item.id}/progress`, (route) => {
    obsoleteMetricRequests += 1;
    return route.fulfill({ json: { goal_id: item.id, total_tasks: 2, completed_tasks: 1, debt_count: 5, streak_days: 12 } });
  });
  await page.route(`**/api/v1/goals/${item.id}/plan`, (route) => route.fulfill({ json: { plan: {
    id: "legacy-plan", version: 1, total_tasks: 2, completed_tasks: 1,
    phases: [{ name: "演示准备", total: 2, done: 1, tasks: [
      { ...tasks[0], scheduled_date: tasks[0].date, estimated_mins: 30, mastery_level: "unknown" },
      { ...tasks[1], scheduled_date: tasks[1].date, estimated_mins: 40, mastery_level: "L4" },
    ] }],
  } } }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: tasks }));
  await page.route("**/api/v1/knowledge/files**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/knowledge/notes**", (route) => route.fulfill({ json: [] }));

  await page.goto("/studio/work/goals");
  const list = page.getByRole("region", { name: "跟进事项" });
  const queue = page.getByRole("region", { name: "接下来关注" });
  const itemLink = list.getByRole("link", { name: "查看事项 知识库演示准备" });
  await expect(itemLink).toBeVisible();
  await expect(queue.getByRole("link", { name: /确认权限边界/ })).toHaveAttribute("href", /\?focus=follow-up$/);
  await expect(list.locator(".goal-list-row").first()).toContainText("等待回复");
  await page.getByRole("tab", { name: "已完成" }).click();
  await expect(itemLink).toHaveCount(0);
  await expect(list.getByRole("link", { name: /发出试点验收清单/ })).toBeVisible();
  await page.getByRole("button", { name: /风险事项/ }).click();
  await expect(itemLink).toBeVisible();
  const search = page.getByRole("textbox", { name: "搜索全部任务，包括历史任务" });
  await search.fill("验证演示环境");
  await search.press("Enter");
  await expect(page.getByRole("region", { name: "任务搜索结果" }).getByRole("button", { name: /验证演示环境/ })).toBeVisible();
  await page.getByRole("button", { name: "清除搜索" }).click();
  const menu = list.getByRole("button", { name: "管理事项 知识库演示准备" });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "编辑事项 知识库演示准备" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 375, height: 780 });
  await expect(page.getByRole("button", { name: "新建事项", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);

  await queue.getByRole("link", { name: /确认权限边界/ }).click();
  await expect(page.getByRole("heading", { name: item.title })).toBeVisible();
  await expect(page.getByRole("region", { name: "工作事项概览" })).toBeVisible();
  await page.getByText("进度与排期", { exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "事项完成进度" })).toHaveAttribute("value", "1");
  await expect(page.getByRole("region", { name: "工作事项概览" })).toContainText("已完成 1 / 2 项");
  await expect(page.locator(".work-item-progress .goal-donut")).toContainText("50%");
  const workArea = page.getByRole("region", { name: "事项执行工作区" });
  await expect(workArea.getByRole("region", { name: "未来一周任务安排" })).toBeVisible();
  await workArea.locator(".goal-execution-week-chart > button").first().click();
  await expect(workArea.getByRole("button", { name: "日历", exact: true })).toHaveAttribute("aria-pressed", "true");
  await workArea.getByRole("button", { name: "今日", exact: true }).click();
  await expect(page.getByText(/学习债务|连续学习/)).toHaveCount(0);
  await page.getByRole("link", { name: "执行计划", exact: true }).click();
  await expect(page.getByText("1/2 已完成", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /演示准备.*1\/2/ }).click();
  await expect(page.getByText("已掌握", { exact: true })).toHaveCount(0);
  expect(obsoleteMetricRequests).toBe(0);
});

test("工作事项可以只填名称保存，生成计划时才保存排期设置", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.clock.setFixedTime(new Date("2026-12-10T04:00:00Z"));
  const item = {
    id: "schedule-later", type: "work", title: "核对演示口径", deadline: "",
    daily_hours: 0, work_schedule: "all", current_level: "beginner", status: "active", version: 1,
    contract: { constraints: {} },
  };
  let scheduleSaves = 0;
  let generated = false;
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "schedule-demo", username: "演示用户", email: "schedule@example.test", timezone: "Asia/Shanghai", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: [] });
    expect(route.request().postDataJSON()).toMatchObject({
      title: item.title, deadline: "", daily_hours: 0, constraints: {},
    });
    return route.fulfill({ status: 201, json: item });
  });
  await page.route(`**/api/v1/goals/${item.id}`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: item });
    expect(route.request().method()).toBe("PATCH");
    expect(route.request().postDataJSON()).toEqual({
      deadline: "2026-12-18", daily_hours: 1.5, work_schedule: "weekend", expected_version: 1,
    });
    scheduleSaves += 1;
    return route.fulfill({ json: { ...item, ...route.request().postDataJSON(), version: 2 } });
  });
  await page.route(`**/api/v1/goals/${item.id}/plan`, (route) => route.fulfill({ json: { plan: null } }));
  await page.route(`**/api/v1/agent/macro-plan/${item.id}`, (route) => {
    expect(scheduleSaves).toBe(1);
    generated = true;
    return route.fulfill({ status: 503, json: { detail: "模拟生成服务繁忙" } });
  });
  await page.route("**/api/v1/agent/plan-diagnosis/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/v1/agent/plan-context/**", (route) => route.fulfill({ json: { kb_overview: [], initial_understanding: "" } }));
  await page.route("**/api/v1/knowledge/files**", (route) => route.fulfill({ json: { items: [] } }));

  await page.goto("/studio/work/goals/new");
  const form = page.getByRole("dialog", { name: "新建跟进事项" });
  await expect(form.getByRole("button", { name: "下次跟进日" })).toBeHidden();
  await expect(form.getByRole("button", { name: "仅工作日" })).toHaveCount(0);
  await expect(form.getByLabel("每日投入小时数")).toHaveCount(0);
  await form.getByRole("textbox", { name: "事项名称" }).fill(item.title);
  await form.getByRole("button", { name: "创建事项" }).click();
  await expect(page.getByRole("heading", { name: item.title })).toBeVisible();
  expect(scheduleSaves).toBe(0);
  expect(generated).toBe(false);
  await page.getByRole("link", { name: "执行计划", exact: true }).click();
  const schedule = page.getByRole("complementary", { name: "排期设置" });
  await expect(schedule.getByText("未设置", { exact: true })).toHaveCount(3);
  await expect.poll(() => page.locator(".work-plan-layout").evaluate((grid) =>
    grid.children[1].getBoundingClientRect().left > grid.children[0].getBoundingClientRect().right
  )).toBe(true);
  await page.getByRole("button", { name: "生成执行计划", exact: true }).click();
  const planner = page.getByRole("dialog", { name: "选择计划生成方式" });
  await planner.getByRole("button", { name: /不使用参考资料|不使用资料/ }).click();
  const deadlinePicker = planner.getByRole("button", { name: "计划截止日期", exact: true });
  await expect(deadlinePicker).toHaveText("选择日期");
  await expect(planner.getByLabel("每日可投入时间（小时）")).toHaveValue("");
  await planner.getByRole("button", { name: "保存排期并生成" }).click();
  await expect(planner.getByRole("alert")).toContainText("请填写有效的计划截止日期");
  expect(scheduleSaves).toBe(0);

  await page.setViewportSize({ width: 375, height: 780 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await deadlinePicker.click();
  await planner.getByRole("dialog", { name: "选择计划截止日期" }).getByRole("button", { name: "2026年12月18日", exact: true }).click();
  await planner.getByLabel("每日可投入时间（小时）").fill("1.5");
  await planner.getByRole("button", { name: "仅周末" }).click();
  await planner.getByRole("button", { name: "保存排期并生成" }).click();
  await expect(planner.getByRole("alert")).toContainText("执行计划生成失败");
  expect(generated).toBe(true);
  await expect(planner.getByRole("button", { name: "开始生成" })).toBeEnabled();
});

test("单独设置下次跟进日会进入待跟进列表", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.clock.setFixedTime(new Date("2026-12-10T04:00:00Z"));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto("/studio/work/goals/new");
  const form = page.getByRole("dialog", { name: "新建跟进事项" });
  await form.getByRole("textbox", { name: "事项名称" }).fill("请产品同事核对版本");
  await form.getByRole("button", { name: /补充日期与进展/ }).click();
  await form.getByRole("button", { name: "下次跟进日", exact: true }).click();
  const picker = form.getByRole("dialog", { name: "选择下次跟进日" });
  await picker.locator(".tech-goal-calendar-days .is-today").click();
  await form.getByRole("button", { name: "创建事项" }).click();
  await expect(page.getByText("下次跟进 2026年12月10日", { exact: true })).toBeVisible();
  await expect(page.getByText("每日计划投入", { exact: false })).toHaveCount(0);
  await page.goto("/studio/work/goals?focus=risk#goal-milestones");
  const reminder = page.getByRole("region", { name: "接下来关注" }).getByRole("link", { name: /请产品同事核对版本/ });
  await expect(reminder).toContainText("待跟进");
  await expect(reminder).not.toContainText("到期");
});

test("今日任务编辑保留关联事项和任务编号，支持设置与取消时段", async ({ page }) => {
  const date = "2026-12-14";
  await page.clock.setFixedTime(new Date(date + "T01:00:00Z"));
  const goal = { id: "review", title: "客户评审", type: "work", status: "active", deadline: "", daily_hours: 0, created_at: date };
  const task = { id: "draft", title: "复核材料", goalId: goal.id, goalTitle: goal.title, date, done: false, priority: "high", estimatedMinutes: 0, status: "pending" };
  await page.route("**/api/v1/auth/me", r => r.fulfill({ json: { id: "editor", username: "编辑测试", timezone: "Asia/Shanghai", onboarding_completed: true } }));
  await page.route("**/api/v1/goals", r => r.fulfill({ json: [goal] }));
  await page.route("**/api/v1/schedule/**", r => r.fulfill({ json: { date, blocks: [] } }));
  let saves = 0;
  await page.route("**/api/v1/tasks**", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: [task] });
    if (r.request().method() !== "PUT") return r.fulfill({ json: task });
    expect(r.request().url()).toContain("/tasks/draft/with-schedule");
    const body = r.request().postDataJSON();
    expect(body.goalId).toBe(goal.id);
    expect(body.blocks).toHaveLength(saves++ === 0 ? 1 : 0);
    return r.fulfill({ json: { ...task, title: body.title, estimatedMinutes: body.estimatedMinutes } });
  });
  await page.goto("/studio/work");
  const row = page.locator(".task-item").filter({ hasText: "复核材料" });
  await expect(row).toContainText("未设时段");
  await expect(row).not.toContainText("0 分钟");
  await row.getByText("复核材料", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑任务", exact: true });
  await expect(dialog.getByRole("combobox", { name: "关联事项" })).toContainText(goal.title);
  await dialog.getByLabel("任务名称").fill("复核材料第二版");
  const toggle = dialog.getByRole("checkbox");
  await toggle.check();
  await dialog.getByLabel("今日任务开始时间", { exact: true }).fill("0906");
  await dialog.getByLabel("今日任务结束时间", { exact: true }).fill("0930");
  const save = dialog.getByRole("button", { name: "保存修改", exact: true });
  await save.click();
  await expect(row).toContainText("09:06–09:30");
  await row.getByText("复核材料第二版").click();
  await expect(toggle).toBeChecked();
  await expect(dialog.getByLabel("今日任务开始时间", { exact: true })).toHaveValue("09:06");
  await toggle.uncheck();
  await save.click();
  await expect(row).toContainText("未设时段");
  expect(saves).toBe(2);
});

test("首页收起安排后仍关联到所选事项，日历不拉伸相邻字段", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.addInitScript(() => sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1"));
  await page.route("**/api/v1/auth/me", route => route.fulfill({ status: 401, json: {} }));
  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加今日任务" });
  const title = "整理本周访谈纪要";
  await dialog.getByLabel("任务名称").fill(title);
  await dialog.getByRole("button", { name: "补充安排" }).click();
  await dialog.getByRole("combobox", { name: "关联事项" }).click();
  await page.getByRole("option", { name: /客户调研报告/ }).click();
  await dialog.getByRole("button", { name: "收起安排" }).click();
  await dialog.getByRole("button", { name: "保存任务" }).click();
  await page.getByRole("button", { name: `打开任务：${title}` }).click();
  const row = page.locator(".work-task-rows").getByText(title, { exact: true });
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "今日", exact: true }).click();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const options = page.locator(".work-task-composer-options");
  const before = await options.boundingBox();
  await options.getByRole("button", { name: "安排日期" }).click();
  await expect(page.getByRole("dialog", { name: "选择安排日期" })).toBeInViewport({ ratio: 1 });
  expect((await options.boundingBox())!.height).toBeCloseTo(before!.height, 0);
  for (const control of await options.locator("input, select").all()) {
    expect((await control.boundingBox())!.height).toBe(42);
  }
  await page.keyboard.press("Escape");
  await expect(options).toBeVisible();
});

test("登录后新增关联任务无需重载即可在任务跟进中查看", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T01:00:00Z"));
  const goal = { id: "client", title: "客户交付", type: "work", status: "active", deadline: "", daily_hours: 0, created_at: "2026-12-14" };
  const task = { id: "review", title: "复核交付材料", goalId: goal.id, goalTitle: goal.title, date: "2026-12-14", done: false, priority: "medium", estimatedMinutes: 30, status: "pending" };
  let saved = false;
  await page.route("**/api/v1/auth/me", r => r.fulfill({ json: { id: "link-test", username: "关联测试", timezone: "Asia/Shanghai", onboarding_completed: true } }));
  await page.route("**/api/v1/goals", r => r.fulfill({ json: [goal] }));
  await page.route("**/api/v1/goals/client", r => r.fulfill({ json: goal }));
  await page.route("**/api/v1/schedule/**", r => r.fulfill({ json: { date: task.date, blocks: [] } }));
  await page.route("**/api/v1/tasks**", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: saved ? [task] : [] });
    expect(r.request().postDataJSON()).toMatchObject({ goalId: goal.id, title: task.title, date: task.date });
    saved = true;
    return r.fulfill({ status: 201, json: task });
  });
  await page.goto("/studio/work");
  await page.getByRole("button", { name: "添加任务", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加今日任务" });
  await dialog.getByLabel("任务名称").fill(task.title);
  await dialog.getByRole("button", { name: "补充安排" }).click();
  await dialog.getByRole("combobox", { name: "关联事项" }).click();
  await page.getByRole("option", { name: /客户交付/ }).click();
  await dialog.getByRole("button", { name: "保存任务" }).click();
  await page.getByRole("button", { name: `打开任务：${task.title}` }).click();
  await expect(page.locator(".work-task-rows .goal-task-item")).toHaveCount(1);
  await expect(page.locator(".work-task-rows")).toContainText(task.title);
  await expect(page.getByText("该待办已删除或不在此事项中。")).toHaveCount(0);
});

test("窄屏周计划展示七天和本周概况，记录工具栏不挡筛选", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1"));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto("/studio/work?view=week");
  const bars = page.locator(".week-load-chart > button");
  await expect(bars).toHaveCount(7);
  await expect(bars.first().locator(".week-load-date-short")).toBeVisible();
  await expect.poll(() => bars.evaluateAll((buttons) => buttons.every((button) => {
    const bounds = button.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth;
  }))).toBe(true);
  await expect(page.locator(".week-risk-card")).toBeVisible();
  await expect.poll(() => page.locator(".week-risk-card").evaluate((card) =>
    card.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await page.goto("/studio/work/notes");
  await page.getByRole("button", { name: "筛选笔记目标" }).click();
  await expect(page.getByRole("listbox", { name: "可筛选目标" })).toBeVisible();
});

test("访客任务笔记立即关闭也保存在本机，重新打开定位到同一条记录", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto("/studio/work/goals/guest-skill");
  const trigger = page.getByRole("button", { name: /记笔记/ }).first();
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "任务笔记" });
  await drawer.locator(".ProseMirror").fill("明早核对交付数据");
  await drawer.getByRole("button", { name: "关闭任务笔记" }).click();
  await trigger.click();
  await expect(drawer.locator(".ProseMirror")).toContainText("明早核对交付数据");
  await drawer.locator(".ProseMirror").fill("已经核对完成");
  await drawer.getByRole("button", { name: "打开笔记页面" }).click();
  await expect(page).toHaveURL(/notes\?.*noteId=/);
  await expect(page.locator(".notion-prosemirror").first()).toContainText("已经核对完成");
});

test("任务笔记读取和保存失败都能重试，连写时只新建一次", async ({ page }) => {
  const goal = { id: "audit", title: "测试事项", type: "work", status: "active", daily_hours: 1, contract: {} };
  const task = { id: "audit-task", title: "交付确认", goalId: goal.id, goalTitle: goal.title, date: "2026-12-14", status: "pending", estimatedMinutes: 20 };
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ json: { id: "audit", username: "演示", onboarding_completed: true } }));
  await page.route("**/api/v1/goals", (r) => r.fulfill({ json: [goal] }));
  await page.route("**/api/v1/goals/audit", (r) => r.fulfill({ json: goal }));
  await page.route("**/api/v1/tasks**", (r) => r.fulfill({ json: [task] }));
  let failLoad = true;
  let creates = 0;
  let updates = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/knowledge/notes**", async (r) => {
    if (r.request().method() === "GET") return failLoad ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: [] });
    if (r.request().method() === "POST") {
      creates++;
      await gate;
      return r.fulfill({ status: 201, json: { id: "saved" } });
    }
    expect(r.request().url()).toMatch(/notes\/saved$/);
    expect(r.request().postDataJSON().content).toContain("最终内容");
    return ++updates === 1 ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: {} });
  });
  await page.goto("/studio/work/goals/audit");
  await page.getByRole("button", { name: /记笔记/ }).click();
  const drawer = page.getByRole("dialog", { name: "任务笔记" });
  await expect(drawer.getByText("重新加载")).toBeVisible();
  failLoad = false;
  await drawer.getByText("重新加载").click();
  await drawer.locator(".ProseMirror").fill("第一版");
  await expect.poll(() => creates).toBe(1);
  await drawer.locator(".ProseMirror").fill("最终内容");
  await drawer.getByRole("button", { name: "关闭任务笔记" }).click();
  release();
  await expect(drawer.getByText("保存失败", { exact: false })).toBeVisible();
  await drawer.getByRole("button", { name: "重试" }).click();
  await expect(drawer.getByText("已保存", { exact: true })).toBeVisible();
  expect(creates).toBe(1);
  expect(updates).toBe(2);
});

test("工作记录慢保存时继续输入，跳转前补存最新内容，不回写访客数据", async ({ page }) => {
  let creates = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const titles: string[] = [];
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ json: { id: "writer", username: "演示", onboarding_completed: true } }));
  await page.route("**/api/v1/goals**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/tasks**", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/v1/knowledge/notes**", async (r) => {
    const method = r.request().method();
    if (method === "GET") return r.fulfill({ json: [] });
    const body = r.request().postDataJSON();
    titles.push(body.title);
    if (method === "POST") { creates++; await gate; }
    else expect(r.request().url()).toMatch(/notes\/record-1$/);
    return r.fulfill({ json: { ...body, id: "record-1", createdAt: "2026-12-14T10:00:00" } });
  });
  await page.goto("/studio/work/notes?create=1");
  const title = page.getByLabel("笔记标题", { exact: true });
  await title.fill("首次提交");
  await expect.poll(() => creates).toBe(1);
  await title.fill("补充了会议结论");
  await page.getByRole("link", { name: "任务跟进", exact: true }).click();
  release();
  await expect(page).toHaveURL(/work\/goals$/);
  expect(titles).toEqual(["首次提交", "补充了会议结论"]);
  expect(await page.evaluate(() => localStorage.getItem("planpilot-v2-notes"))).toBeNull();
});

test("访客明确确认删除事项后只清理该事项的关联任务", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ status: 401, json: {} }));
  await page.goto("/studio/work/goals");
  const manage = page.getByRole("button", { name: "管理事项 客户调研报告" });
  await manage.click();
  const tasks = () => page.evaluate(() => JSON.parse(localStorage.getItem("planpilot-v2-tasks") ?? "[]") as { id: string; goalId: string }[]);
  const before = await tasks();
  expect(before.some((task) => task.goalId === "guest-skill")).toBe(true);
  await page.getByRole("menuitem", { name: "删除事项 客户调研报告" }).click();
  await page.getByRole("button", { name: "保留事项" }).click();
  expect(await tasks()).toEqual(before);
  await manage.click();
  await page.getByRole("menuitem", { name: "删除事项 客户调研报告" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect.poll(tasks).toEqual(before.filter((task) => task.goalId !== "guest-skill"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "任务跟进" })).toBeVisible();
  await expect(manage).toHaveCount(0);
});

test("任务跟进修改时长和优先级会同步首页，取消删除后仍保留任务", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ status: 401, json: {} }));
  await page.addInitScript(() => sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1"));
  await page.goto("/studio/work/goals/guest-skill");
  await page.getByRole("button", { name: "编辑任务“完成调研报告初稿”" }).click();
  const editor = page.locator(".goal-task-inline-editor");
  await editor.getByRole("spinbutton").fill("65");
  await editor.getByRole("button", { name: "低", exact: true }).click();
  await editor.getByRole("button", { name: "应用编辑" }).click();
  await page.getByRole("button", { name: "删除任务“完成调研报告初稿”" }).click();
  await page.getByRole("button", { name: "保留任务" }).click();
  await page.goto("/studio/work");
  const row = page.locator(".today-panel .task-item").filter({ hasText: "完成调研报告初稿" });
  await expect(row).toContainText("65 分钟");
  await expect(row.getByRole("button", { name: /优先级/ })).toContainText("低");
});

test("跟进任务保存失败保留输入，删除失败保留任务", async ({ page }) => {
  const goal = { id: "check", title: "交付", type: "work", status: "active", daily_hours: 1, contract: {} };
  const task = { id: "test-1", title: "确认时间", goalId: goal.id, goalTitle: goal.title, date: "2026-12-14", done: false, priority: "medium", estimatedMinutes: 30 };
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ json: { id: "check", username: "检查", onboarding_completed: true } }));
  await page.route("**/api/v1/goals", (r) => r.fulfill({ json: [goal] }));
  await page.route("**/api/v1/goals/check", (r) => r.fulfill({ json: goal }));
  await page.route("**/api/v1/tasks", (r) => r.fulfill({ json: [task] }));
  await page.route("**/api/v1/tasks/test-1", (r) => r.fulfill({ status: 503, json: {} }));
  await page.goto("/studio/work/goals/check");
  await page.getByRole("button", { name: /编辑任务“确认时间”/ }).click();
  await page.getByLabel("编辑任务名称").fill("新的截止时间");
  await page.getByRole("button", { name: "应用编辑" }).click();
  await expect(page.getByText("任务修改未保存，请重试")).toBeVisible();
  await expect(page.getByLabel("编辑任务名称")).toHaveValue("新的截止时间");
  await page.getByRole("button", { name: "取消编辑" }).click();
  await page.getByRole("button", { name: /删除任务“确认时间”/ }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByText("任务删除失败，请重试")).toBeVisible();
  await expect(page.locator(".work-task-rows")).toContainText(task.title);
});
