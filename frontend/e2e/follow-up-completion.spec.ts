import { expect, test } from "@playwright/test";

test("跟进事项随任务完成和重开切换，空说明隐藏，会议来源保留", async ({ page }) => {
  const goal = { id: "meeting", title: "活动启动会", type: "work", status: "active", daily_hours: 0, meta: {} };
  const goals = [
    goal,
    { ...goal, id: "empty", title: "暂无任务" },
    { ...goal, id: "paused", title: "暂停事项", status: "paused" },
    { ...goal, id: "waiting", title: "等待确认", contract: { constraints: { waiting: { person: "小李", request: "确认时间", date: "2030-01-02" } } } },
    { ...goal, id: "rounded", title: "仍有待办" },
  ];
  let done = true;
  const task = () => ({
    id: "minutes", goalId: goal.id, goalTitle: goal.title, title: "整理会议纪要", priority: "medium",
    date: "2026-12-14", estimatedMinutes: 30, done, status: done ? "completed" : "pending",
    executionGuide: { why_now: " ", steps: [], source_refs: [{ locator: "工作记录", item_id: "note", item_title: "启动会记录" }] },
  });
  let added = false;
  await page.route("**/api/v1/**", route => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/v1/auth/me", route => route.fulfill({ json: { id: "sample", username: "示例用户", email: "demo@example.com" } }));
  await page.route("**/api/v1/goals", route => route.fulfill({ json: goals }));
  await page.route("**/api/v1/goals/meeting", route => route.fulfill({ json: goal }));
  await page.route("**/api/v1/goals/progress", route => route.fulfill({ json: goals.map(({ id }) => ({
    goal_id: id, total_tasks: id === "empty" ? 0 : id === "rounded" ? 300 : id === goal.id && added ? 2 : 1,
    completed_tasks: id === "empty" ? 0 : id === "rounded" ? 299 : id === goal.id ? Number(done) : 1,
  })) }));
  await page.route("**/api/v1/tasks", route => route.fulfill({ json: [
    task(), ...(added ? [{ ...task(), id: "new", date: "", done: false, status: "pending", title: "发送纪要",
      executionGuide: { done_criteria: [], pass_criteria: ["参会人已收到"] } }] : []),
  ] }));
  await page.route("**/api/v1/tasks/minutes", route => {
    done = route.request().postDataJSON().done;
    return route.fulfill({ json: task() });
  });
  await page.goto("/studio/work/goals");
  const row = page.locator(".goal-list-row").filter({ hasText: goal.title });
  await expect(row.locator(".goal-list-status")).toHaveText("已完成");
  await expect(row.locator(".goal-list-next")).toHaveCount(0);
  await page.getByRole("tab", { name: "已完成" }).click();
  await expect(page.locator(".goal-list-row")).toHaveCount(1);
  await row.getByRole("link").click();
  await expect(page.locator(".goal-status")).toHaveText("已完成");
  await expect(page.getByText("查看原文：启动会记录")).toBeVisible();
  await expect(page.locator(".goal-today-task-guide")).toHaveCount(0);
  await page.getByLabel("标记为未完成", { exact: true }).click();
  await expect(page.locator(".goal-status")).toHaveText("进行中");
  await page.getByLabel("标记为已完成", { exact: true }).click();
  await expect(page.locator(".goal-status")).toHaveText("已完成");
  added = true;
  await page.goto("/studio/work/goals");
  await expect(row.locator(".goal-list-status")).toHaveText("进行中");
  await expect(row.locator(".goal-list-next")).toHaveText("下一项待办 发送纪要");
  await row.getByRole("link").click();
  await page.getByText("任务说明", { exact: true }).click();
  await expect(page.getByText("参会人已收到")).toBeVisible();
});
