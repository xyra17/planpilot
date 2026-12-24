import { expect, test } from "@playwright/test";

test("在今日工作内补录上下班时间，刷新后查看和更正记录", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1190, height: 760 });
  await page.clock.setFixedTime(new Date("2026-12-11T07:00:00Z"));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "test-work-hours", username: "体验账号", email: "hours@example.test", timezone: "Asia/Shanghai",
  } }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/schedule/*", (route) => route.fulfill({ json: {
    date: new URL(route.request().url()).pathname.split("/").pop(), blocks: [],
  } }));

  type Entry = { work_date: string; start_time: string; end_time: string; ends_next_day: boolean; duration_minutes: number };
  const entries = new Map<string, Entry>();
  await page.route("**/api/v1/work-hours**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET") {
      const from = url.searchParams.get("date_from") ?? "";
      const to = url.searchParams.get("date_to") ?? "";
      return route.fulfill({ json: [...entries.values()].filter((entry) => entry.work_date >= from && entry.work_date <= to) });
    }
    const date = url.pathname.split("/").pop()!;
    if (request.method() === "DELETE") {
      entries.delete(date);
      return route.fulfill({ status: 204 });
    }
    const time = request.postDataJSON() as Omit<Entry, "duration_minutes" | "work_date">;
    const [startHour, startMinute] = time.start_time.split(":").map(Number);
    const [endHour, endMinute] = time.end_time.split(":").map(Number);
    const duration = (endHour - startHour) * 60 + endMinute - startMinute + (time.ends_next_day ? 1440 : 0);
    const saved = { ...time, work_date: date, duration_minutes: duration };
    entries.set(date, saved);
    return route.fulfill({ json: saved });
  });

  await page.goto("/studio/work");
  const navigation = page.getByRole("navigation", { name: "产品导航" });
  await expect(navigation.getByRole("link", { name: "上下班时长" })).toHaveCount(0);
  const hours = page.getByRole("region", { name: "工作概览" }).locator("article").last();
  await expect(hours).toHaveAttribute("id", "work-hours");
  await expect(page.locator("#weekly-rhythm")).not.toContainText("上下班时长");
  const openEditor = hours.getByRole("button", { name: /上下班时长/ });
  const editor = page.getByRole("dialog", { name: "上下班时长" });
  await expect(editor).toHaveCount(0);
  await openEditor.click();
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/studio\/work$/);
  const datePicker = editor.getByRole("button", { name: "上班日期", exact: true });
  await expect(datePicker).toHaveText("2026年12月11日");
  await expect(editor.getByText("填入企微上的打卡时间。")).toHaveCount(0);
  const startTime = editor.getByLabel("上班时间", { exact: true });
  const endTime = editor.getByLabel("下班时间", { exact: true });
  await startTime.pressSequentially("0930");
  await expect(startTime).toHaveValue("09:30");
  await endTime.fill("1760");
  await expect(editor.getByRole("button", { name: "保存记录" })).toBeDisabled();
  await endTime.fill("1745");
  await expect(endTime).toHaveValue("17:45");
  await page.getByRole("button", { name: "保存记录" }).click();
  await expect(editor.getByText("已保存", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "关闭" }).click();
  await expect(openEditor).toContainText("8:15");
  await expect(openEditor).toHaveAccessibleName(/今日 8 小时 15 分钟/);
  await openEditor.click();
  await datePicker.click();
  const calendar = editor.getByRole("dialog", { name: "选择上班日期" });
  await expect(calendar.getByRole("button", { name: "2026年12月12日", exact: true })).toBeDisabled();
  await calendar.getByRole("button", { name: "2026年12月10日", exact: true }).click();
  await startTime.fill("0906");
  await expect(startTime).toHaveValue("09:06");
  await page.getByLabel("下班时间", { exact: true }).fill("18:32");
  await expect(page.getByLabel("上下班间隔")).toHaveText("9 小时 26 分钟");
  await page.getByRole("button", { name: "保存记录" }).click();
  const weekToggle = editor.locator("summary");
  const week = editor.getByRole("list", { name: "一周记录" });
  await expect(weekToggle).toContainText("17 小时 41 分钟");
  await weekToggle.click();
  await expect(week.getByRole("button", { name: /周四/ })).toContainText("9 小时 26 分钟");

  await datePicker.click();
  await calendar.getByRole("button", { name: "2026年12月4日", exact: true }).click();
  await expect(page.getByLabel("上班时间", { exact: true })).toBeEmpty();
  await expect(weekToggle).toContainText("11月30日 – 12月6日");
  await editor.getByRole("button", { name: "关闭" }).click();
  await expect(editor).toHaveCount(0);
  await expect(openEditor).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("work-hours-today.png"), fullPage: true });

  await page.reload();
  await expect(openEditor).toContainText("8:15");
  await openEditor.click();
  await weekToggle.click();
  await week.getByRole("button", { name: /周四/ }).click();
  await expect(page.getByLabel("上班时间", { exact: true })).toHaveValue("09:06");
  await expect(page.getByLabel("下班时间", { exact: true })).toHaveValue("18:32");
  await page.getByLabel("上班时间", { exact: true }).fill("22:43");
  await page.getByLabel("下班时间", { exact: true }).fill("05:16");
  await expect(page.getByRole("button", { name: "保存记录" })).toBeDisabled();
  await page.getByLabel("次日下班").check();
  await expect(page.getByLabel("上下班间隔")).toHaveText("6 小时 33 分钟");
  await page.getByRole("button", { name: "保存记录" }).click();
  await expect(week.getByRole("button", { name: /周四/ })).toContainText("次日 05:16");

  await page.evaluate(() => localStorage.setItem("planpilot-surface-theme", "dark"));
  await page.setViewportSize({ width: 375, height: 780 });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await openEditor.click();
  await weekToggle.click();
  await week.getByRole("button", { name: /周四/ }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await expect(page.getByLabel("次日下班")).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("work-hours-dialog-dark-mobile.png") });

  await page.getByRole("button", { name: "删除记录", exact: true }).click();
  await editor.getByRole("button", { name: "确认删除" }).click();
  await expect(week.getByRole("button", { name: /周四/ })).toContainText("未录入");
  await expect(page.getByLabel("上班时间", { exact: true })).toBeEmpty();
});
