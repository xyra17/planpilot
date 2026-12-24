import { expect, test, type Page } from "@playwright/test";

async function dismissGuestHomeIntro(page: Page) {
  const dialog = page.getByRole("dialog", { name: "访客体验" });
  await dialog.waitFor({ state: "visible", timeout: 2_000 }).catch(() => undefined);
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: "继续体验" }).click();
  }
}

function localIso(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function currentWeekDate(index: number, today = new Date()) {
  const mondayIndex = (today.getDay() + 6) % 7;
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - mondayIndex + index);
  return date;
}

test("首页工作概览使用四张卡并保留深色背景和原有动效", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 631 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  await page.goto("/studio/work");

  const overview = page.getByRole("region", { name: "工作概览" });
  const metrics = overview.locator(".tech-telemetry");
  const cards = metrics.locator("article");
  const scan = overview.locator(".tech-scan");
  await expect(overview).toBeVisible();
  await expect(overview).toHaveCSS("background-image", /linear-gradient\(145deg, rgb\(7, 9, 25\)/);
  await expect(scan).toHaveCSS("animation-name", "tech-scan");
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toHaveCSS("border-radius", "11px");
  await expect(cards.first()).toHaveCSS("animation-name", "tech-cell-in");
  await expect(cards.last()).toHaveCSS("animation-delay", "0.33s");
  await overview.evaluate((element) => {
    const entrance = element.getAnimations().find((animation) => animation instanceof CSSAnimation && animation.animationName === "tech-layer-in");
    return entrance?.finished;
  });
  const firstLink = cards.first().getByRole("link");
  await firstLink.hover();
  await expect(firstLink.locator(".tech-metric-arrow")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 5, 0)");
  await expect.poll(() => overview.evaluate((element) => element.style.getPropertyValue("--tech-x"))).toMatch(/%$/);
  await page.mouse.move(0, 0);
  await expect.poll(() => overview.evaluate((element) => element.style.getPropertyValue("--tech-x"))).toBe("");
  await expect(metrics.getByRole("link", { name: /今日待办/ })).toHaveAttribute("href", "#today-plan");
  await expect(metrics.getByRole("link", { name: /今日提醒/ })).toHaveAttribute("href", "/studio/work/goals?focus=attention#goal-milestones");
  await expect(metrics.getByRole("link", { name: /本周任务/ })).toHaveAttribute("href", "#weekly-rhythm");
  await expect(cards.last().getByRole("link", { name: /上下班时长.*登录录入/ })).toHaveAttribute("href", "/login?next=%2Fstudio%2Fwork%23work-hours");
  await expect(page.locator("#weekly-rhythm")).not.toContainText("上下班时长");
  const desktopRows = await cards.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(new Set(desktopRows).size).toBe(1);

  await page.evaluate(() => {
    window.addEventListener("planpilot:open-search", () => document.body.setAttribute("data-search-opened", "true"), { once: true });
  });
  await overview.getByRole("button", { name: "搜索任务" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-search-opened", "true");
  await page.keyboard.press("Escape");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(scan).toHaveCSS("animation-name", "none");
  await page.setViewportSize({ width: 375, height: 780 });
  const rows = await cards.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(rows[0]).toBe(rows[1]);
  expect(rows[2]).toBeGreaterThan(rows[0]);
  expect(rows[2]).toBe(rows[3]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBe(0);
});

test("首页QuickDesk入口打开可用的小窗", async ({ context, page }) => {
  await context.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "quick-workbench-user", username: "测试", email: "quick@example.test", timezone: "Asia/Shanghai",
  } }));
  let done = false;
  let rejectOnce = true;
  const task = () => ({ id: "today-task", title: "确认演示范围", goalTitle: "客户演示", status: done ? "completed" : "pending", done });
  await context.route("**/api/v1/tasks/today-task", (route) => {
    expect(route.request().method()).toBe("PATCH");
    if (rejectOnce) {
      rejectOnce = false;
      return route.fulfill({ status: 503, json: { detail: "保存失败" } });
    }
    done = route.request().postDataJSON().done;
    return route.fulfill({ json: task() });
  });
  await context.route("**/api/v1/tasks?date=*", (route) => route.fulfill({ json: [
    task(),
    { id: "done-task", title: "已完成任务", goalTitle: "客户演示", status: "completed", done: true },
  ] }));
  await context.route("**/api/v1/knowledge/notes", (route) => route.fulfill({ status: 201, json: { id: "saved-note" } }));
  await context.route("**/api/v1/agent/stream", (route) => route.fulfill({
    contentType: "text/event-stream",
    body: 'event: token\ndata: {"text":"优先确认演示范围。"}\n\nevent: done\ndata: {}\n\n',
  }));
  await context.route("**/api/v1/coach/conversations/*", (route) => route.fulfill({ json: {} }));

  await page.goto("/studio/work");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "QuickDesk" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/\/quick-workbench$/);
  await expect(popup.getByText("确认演示范围", { exact: true })).toBeVisible();
  await expect(popup.getByText("1 项未完成")).toBeVisible();
  await expect(popup.getByText("已完成任务", { exact: true })).toBeHidden();
  const box = popup.getByRole("checkbox", { name: "确认演示范围" });
  await box.click();
  await expect(popup.getByRole("tabpanel").getByRole("alert")).toContainText("未保存");
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(popup.getByText("0 项未完成")).toBeVisible();
  await popup.locator("summary").click();
  await expect(box).toBeChecked();
  await box.click();
  await expect(popup.getByText("1 项未完成")).toBeVisible();
  await expect(box).not.toBeChecked();
  await popup.getByRole("button", { name: "记一笔" }).click();
  const input = popup.getByRole("textbox", { name: "快速记录内容" });
  await expect(input).toBeFocused();
  await expect(popup.getByRole("heading", { name: "QuickDesk" })).toBeVisible();
  await popup.setViewportSize({ width: 320, height: 403 });
  await input.fill("确认产品演示口径");
  await expect(popup.getByText("8 / 500")).toBeVisible();
  await popup.getByRole("button", { name: "保存记录" }).click();
  await expect(popup.getByRole("status")).toHaveText("已保存到工作记录");
  await popup.getByRole("tab", { name: "AI 助手" }).click();
  await expect(popup.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await popup.getByRole("button", { name: "今天先做什么？" }).click();
  await expect(popup.getByText("优先确认演示范围。")).toBeVisible();
  await popup.getByRole("button", { name: "夜间" }).click();
  await expect(popup.getByRole("button", { name: "夜间" })).toHaveAttribute("aria-pressed", "true");
});

test("macOS 首页内容紧接标题栏，浏览器和窄屏保留导航间距", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 630 });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  await page.goto("/studio/work");

  const lead = page.getByRole("region", { name: "工作概览" });
  await expect(lead).toBeVisible();
  expect((await lead.boundingBox())?.y).toBeGreaterThan(0);

  await page.locator("html").evaluate((root) => {
    root.dataset.planpilotWorkspaceTitlebar = "";
    root.style.setProperty("--planpilot-workspace-top-inset", "16px");
    root.style.setProperty("--planpilot-workspace-rail-inset", "18px");
  });
  await expect.poll(async () => (await lead.boundingBox())?.y).toBe(16);

  await page.setViewportSize({ width: 375, height: 780 });
  const menu = page.getByRole("button", { name: "打开导航" });
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect((await lead.boundingBox())?.y).toBeGreaterThanOrEqual(menuBox!.y + menuBox!.height);
});

test("桌面本周计划可滚到任务区，细滚动条按需显示", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 520 });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  await page.goto("/studio/work?view=week");
  const scroller = page.getByRole("region", { name: "本周计划内容" });
  const agenda = scroller.locator(".week-focus-task-list");
  await expect(scroller).toBeVisible();
  await page.locator("html").evaluate((root) => {
    root.dataset.planpilotWorkspaceTitlebar = "";
    root.style.setProperty("--planpilot-workspace-top-inset", "16px");
  });
  await expect(scroller).toHaveCSS("overflow-y", "auto");
  const idleColor = await scroller.evaluate((element) => getComputedStyle(element).getPropertyValue("scrollbar-color"));
  expect(idleColor).toBe("rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)");
  const bounds = (await scroller.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 9, bounds.y + 70);
  await expect(scroller).not.toHaveCSS("scrollbar-color", idleColor);

  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 155);
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(async () => {
    await page.mouse.wheel(0, 1000);
    await expect(agenda).toBeInViewport({ ratio: 0.95, timeout: 750 });
  }).toPass({ timeout: 6000 });
  await expect(scroller).toHaveCSS("scrollbar-color", idleColor);

  await scroller.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
});

test("macOS 工作页面底部留白随窗口高度调整，首页四边等距", async ({ page }) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  const routes = [
    ["/studio/work/goals", ".workspace-pagebar", [".goals-list-panel", ".goals-side-stack"]],
    ["/studio/work/knowledge", ".workspace-pagebar", [".knowledge-reference-grid"]],
    ["/studio/work/notes", ".workspace-pagebar", [".notes-workspace"]],
    ["/studio/coach", ".companion-commandbar", [".companion-canvas", ".companion-input-note"]],
    ["/studio/work", ".theme-lead", [".today-panel", ".rhythm-panel"]],
  ] as const;
  for (const [route, heading, content] of routes) {
    await page.goto(route);
    const header = page.locator(heading);
    const root = page.locator("html");
    await expect(header).toBeVisible();
    await expect(root).toHaveAttribute("data-theme", "default");
    await root.evaluate((element) => {
      element.dataset.planpilotWorkspaceTitlebar = "";
      element.style.setProperty("--planpilot-workspace-top-inset", "16px");
      element.style.setProperty("--planpilot-workspace-rail-inset", "18px");
    });
    for (const height of [631, 700]) {
      await page.setViewportSize({ width: 1190, height });
      await expect.poll(async () => Math.abs((await header.boundingBox())!.y - 16)).toBeLessThanOrEqual(1);
      const bottomInset = route === "/studio/work" ? 16 : 10;
      for (const selector of content) {
        await expect.poll(async () => {
          const box = await page.locator(selector).boundingBox();
          return box ? Math.abs(height - bottomInset - (box.y + box.height)) : Infinity;
        }).toBeLessThanOrEqual(1);
      }
    }
  }

  await page.addStyleTag({ content: `
    .app-shell .dashboard-page { scrollbar-width: auto !important; }
    .app-shell .dashboard-page::-webkit-scrollbar { width: 11px; }
  ` });
  const insets = await page.locator(".dashboard-page:visible").evaluate((dashboard) => {
    const workspace = dashboard.closest(".app-main")!.getBoundingClientRect();
    const cards = dashboard.querySelector(".today-workspace-primary")!.getBoundingClientRect();
    return [cards.top - workspace.top, workspace.right - cards.right, workspace.bottom - cards.bottom, cards.left - workspace.left];
  });
  for (const inset of insets) expect(inset).toBeCloseTo(16, 0);

  await page.getByRole("region", { name: "工作安排提醒" }).scrollIntoViewIfNeeded();
  expect(await page.locator(".dashboard-page").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("桌面空任务框与本周两张摘要卡的底边对齐", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 660 });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
    window.localStorage.setItem("planpilot-v2-tasks", "[]");
    window.localStorage.setItem("planpilot:guest-dataset-version", "4");
  });
  await page.goto("/studio/work");
  const empty = page.locator(".today-task-empty:visible");
  await expect(empty).toBeVisible();
  await page.locator("html").evaluate((element) => {
    element.dataset.planpilotWorkspaceTitlebar = "";
    element.style.setProperty("--planpilot-workspace-top-inset", "16px");
    element.style.setProperty("--planpilot-workspace-rail-inset", "18px");
  });

  for (const width of [1190, 1350]) {
    await page.setViewportSize({ width, height: 660 });
    await expect.poll(() => page.locator(".dashboard-page:visible").evaluate((dashboard) => {
      const lead = dashboard.querySelector(".theme-lead")!.getBoundingClientRect();
      const today = dashboard.querySelector(".today-panel")!.getBoundingClientRect();
      const rhythm = dashboard.querySelector(".rhythm-panel")!.getBoundingClientRect();
      return Math.max(
        Math.abs(lead.right - rhythm.right),
        Math.abs(today.width - rhythm.width),
        rhythm.right - dashboard.getBoundingClientRect().right,
      );
    })).toBeLessThanOrEqual(1);
    await expect.poll(() => page.locator(".workspace-grid:visible").evaluate((grid) => {
      const bottom = grid.querySelector(".today-task-empty")!.getBoundingClientRect().bottom;
      const summaries = [...grid.querySelectorAll(".rhythm-summary > article")];
      return Math.max(...summaries.map((card) => Math.abs(bottom - card.getBoundingClientRect().bottom)));
    })).toBeLessThanOrEqual(1);
  }

  await page.setViewportSize({ width: 375, height: 780 });
  await expect.poll(() => empty.locator("..").evaluate((list) => list.style.minHeight)).toBe("");
});

test("通知按钮和侧栏日期在各主题中水平对齐", async ({ page }) => {
  await page.setViewportSize({ width: 1190, height: 640 });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("planpilot:guest-home-intro-seen:v1", "1");
  });
  await page.goto("/studio/work");
  const date = page.locator(".sidebar-rotating-status > span");
  const notification = page.getByRole("button", { name: "通知", exact: true });

  for (const theme of ["base", "dark", "notebook"]) {
    await page.evaluate((value) => localStorage.setItem("planpilot-surface-theme", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "base" ? "default" : theme);
    await expect(date).toBeVisible();
    await expect(notification).toBeVisible();
    await expect.poll(async () => {
      const [dateBox, notificationBox] = await Promise.all([date.boundingBox(), notification.boundingBox()]);
      if (!dateBox || !notificationBox) return Infinity;
      return Math.abs(dateBox.y + dateBox.height / 2 - (notificationBox.y + notificationBox.height / 2));
    }).toBeLessThanOrEqual(1);

    await notification.click();
    const panel = page.locator(".sidebar-notification-popover");
    await expect(panel).toBeVisible();
    const [buttonBox, panelBox] = await Promise.all([notification.boundingBox(), panel.boundingBox()]);
    expect(panelBox!.y).toBeGreaterThanOrEqual(buttonBox!.y + buttonBox!.height);
    await panel.getByRole("button", { name: "关闭通知" }).click();
  }
});

test("工作首页保留任务卡、指标单位与时间规划交互", async ({ page }) => {
  const today = new Date(2026, 11, 10, 8);
  await page.clock.setFixedTime(today);
  const todayIndex = (today.getDay() + 6) % 7;
  const peakIndex = todayIndex === 4 ? 5 : 4;
  const peakDate = currentWeekDate(peakIndex, today);
  const weekDayNames = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const weekdayKeys = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const peakWeekday = weekdayKeys[peakDate.getDay()];
  const seededAvailability = Object.fromEntries(
    weekdayKeys.slice(1).concat("sun").map((day) => [
      day,
      day === peakWeekday
        ? [{ start: "18:00", end: "19:15" }]
        : [{ start: "09:00", end: "11:00" }, { start: "14:00", end: "16:00" }, { start: "20:00", end: "22:00" }],
    ]),
  );
  const seededTasks = [
    { id: 1, goalId: "1", date: localIso(today), title: "完成动态规划练习", goal: "算法基础", duration: "45 分钟", time: "21:00", done: true, priority: "核心" },
    { id: 2, goalId: "1", date: localIso(today), title: "复习链表双指针", goal: "算法基础", duration: "20 分钟", time: "22:00", done: false, priority: "低优先级" },
    { id: 3, goalId: "2", date: localIso(today), title: "整理今日错题", goal: "面试准备", duration: "15 分钟", time: "22:30", done: false, priority: "普通优先级" },
    { id: 4, goalId: "1", date: localIso(peakDate), title: "系统设计笔记复盘", goal: "算法基础", duration: "60 分钟", time: "20:00", done: false, priority: "低优先级" },
    { id: 5, goalId: "2", date: localIso(peakDate), title: "模拟面试", goal: "面试准备", duration: "35 分钟", time: "21:10", done: false, priority: "核心" },
  ];
  await page.addInitScript(({ items, goals, weeklyAvailability }) => {
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify(items));
    window.localStorage.setItem("planpilot:guest-dataset-version", "4");
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify(goals));
    window.localStorage.setItem("planpilot-v2-weekly-availability", JSON.stringify(weeklyAvailability));
  }, {
    items: seededTasks,
    weeklyAvailability: seededAvailability,
    goals: [
      {
        id: "1",
        type: "skill",
        title: "算法基础",
        deadline: "2020-09-01",
        daily_hours: 80 / 60,
        current_level: "入门",
        status: "active",
        created_at: "2026-08-01",
      },
      {
        id: "2",
        type: "exam",
        title: "面试准备",
        deadline: "2020-09-15",
        daily_hours: 1,
        current_level: "入门",
        status: "active",
        created_at: "2026-08-01",
      },
    ],
  });
  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);

  const lead = page.getByRole("region", { name: "工作概览" });
  await expect(lead).toBeVisible();
  await expect(lead.locator(".tech-lead-greeting")).toHaveCount(0);
  await expect(page.locator(".sidebar-rotating-status")).toHaveAttribute(
    "aria-label",
    /\d+月\d+日星期.；.+，/,
  );
  await expect(page.locator(".dashboard-commandbar")).toHaveCount(0);
  await expect(page.locator(".dashboard-view-tabs")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /打开 Pilo 学习伙伴/ })).toBeVisible();

  await page.mouse.move(820, 520);
  await expect(page.locator(".app-shell")).toHaveAttribute("data-pointer-glow", "active");
  await expect(page.locator(".page-pointer-glow")).toHaveCSS("pointer-events", "none");
  await page.mouse.move(90, 280);
  await expect(page.locator(".app-shell")).toHaveCSS("--page-glow-x", "90px");

  const expectedMetrics = [
    ["2", "项", "今日待办"],
    ["0", "项", "今日提醒"],
    ["1/5", "", "本周任务"],
  ] as const;

  const cards = lead.locator(".tech-telemetry article");
  await expect(cards).toHaveCount(expectedMetrics.length + 1);
  const searchButton = lead.getByRole("button", { name: "搜索任务" });
  await expect(searchButton).toBeVisible();
  await expect(searchButton).toHaveClass("theme-lead-icon");
  await expect(lead.getByRole("button", { name: "QuickDesk" })).toHaveClass("theme-lead-quick-workbench");
  await expect(lead.locator(".theme-lead-copy small")).toHaveCount(0);
  const heroAlignment = await lead.locator(".theme-lead-copy").evaluate((element) => {
    const icon = element.querySelector(".theme-lead-icon")!.getBoundingClientRect();
    const copy = element.querySelector(".theme-lead-message")!.getBoundingClientRect();
    const entry = element.querySelector(".theme-lead-actions")!.getBoundingClientRect();
    return { iconRight: icon.right, copyLeft: copy.left, copyRight: copy.right, entryLeft: entry.left,
      verticalOffset: Math.abs(icon.top + icon.height / 2 - copy.top - copy.height / 2) };
  });
  expect(heroAlignment.iconRight).toBeLessThanOrEqual(heroAlignment.copyLeft);
  expect(heroAlignment.copyRight).toBeLessThanOrEqual(heroAlignment.entryLeft);
  expect(heroAlignment.verticalOffset).toBeLessThanOrEqual(1);

  for (let index = 0; index < expectedMetrics.length; index += 1) {
    const [value, unit, label] = expectedMetrics[index];
    const heading = cards.nth(index).locator(".tech-metric-heading");
    await expect(heading.locator("strong")).toHaveText(value);
    await expect(heading.locator(".tech-metric-unit")).toHaveText(unit);
    await expect(heading.locator("span")).toHaveText(label);
    await expect(heading).toBeVisible();
  }

  const todayPanel = page.locator(".today-panel");
  const rhythmPanel = page.locator(".rhythm-panel");
  const [todayBox, rhythmBox, taskOverflow] = await Promise.all([
    todayPanel.boundingBox(),
    rhythmPanel.boundingBox(),
    todayPanel.locator(".task-list").evaluate((element) => getComputedStyle(element).overflowY),
  ]);
  expect(Math.abs((todayBox?.height ?? 0) - (rhythmBox?.height ?? 0))).toBeLessThanOrEqual(1);
  expect(taskOverflow).toBe("auto");

  const verticalSpacing = await page.evaluate(() => {
    const bounds = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    const todayEyebrow = bounds(".today-panel .panel-header small");
    const todayTitle = bounds(".today-panel .panel-header h2");
    const progress = bounds(".today-panel .plan-progress");
    const taskList = bounds(".today-panel .task-list");
    const rhythmEyebrow = bounds(".rhythm-panel .panel-header small");
    const rhythmTitle = bounds(".rhythm-panel .panel-header h2");
    const rhythmHeader = bounds(".rhythm-panel .panel-header");
    const heatmap = bounds(".rhythm-panel .rhythm-heatmap");
    const peakNote = bounds(".rhythm-panel .rhythm-peak-note");
    const summary = bounds(".rhythm-panel .rhythm-summary");
    return {
      todayTitleGap: todayTitle.top - todayEyebrow.bottom,
      rhythmTitleGap: rhythmTitle.top - rhythmEyebrow.bottom,
      progressToTasks: taskList.top - progress.bottom,
      rhythmHeaderToHeatmap: heatmap.top - rhythmHeader.bottom,
      peakToSummary: summary.top - peakNote.bottom,
    };
  });
  expect(verticalSpacing.todayTitleGap).toBeLessThanOrEqual(2);
  expect(verticalSpacing.rhythmTitleGap).toBeLessThanOrEqual(2);
  expect(verticalSpacing.progressToTasks).toBeLessThanOrEqual(11);
  expect(verticalSpacing.rhythmHeaderToHeatmap).toBeLessThanOrEqual(19);
  expect(verticalSpacing.peakToSummary).toBeLessThanOrEqual(12);

  const priorityPicker = todayPanel.getByRole("button", { name: "复习链表双指针优先级" });
  await expect(priorityPicker).toContainText("低");
  const completedTask = todayPanel.locator(".task-item", { hasText: "完成动态规划练习" });
  await expect(completedTask.getByRole("button", { name: "记录实际投入" })).toBeVisible();
  await expect(completedTask.locator(".task-meta > small")).toHaveCount(0);
  await expect(completedTask.getByRole("button", { name: "完成动态规划练习优先级" })).toHaveCount(0);
  const completionControl = completedTask.getByRole("button", { name: "标记为未完成：完成动态规划练习" });
  await completionControl.focus();
  const completionControlGeometry = await completionControl.evaluate((button) => {
    const control = button as HTMLElement;
    const list = control.closest(".task-list")!.getBoundingClientRect();
    const rect = control.getBoundingClientRect();
    const style = getComputedStyle(control);
    return {
      visibleLeftInset: rect.left - list.left,
      borderLeftWidth: style.borderLeftWidth,
      borderLeftColor: style.borderLeftColor,
      outlineStyle: style.outlineStyle,
      transform: style.transform,
    };
  });
  expect(completionControlGeometry.visibleLeftInset).toBeGreaterThanOrEqual(3);
  expect(completionControlGeometry.borderLeftWidth).toBe("2px");
  expect(completionControlGeometry.borderLeftColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(completionControlGeometry.outlineStyle).toBe("none");
  expect(completionControlGeometry.transform).toBe("none");
  const priorityColors = await Promise.all([
    todayPanel.getByRole("button", { name: "整理今日错题优先级" }),
    priorityPicker,
  ].map((picker) => picker.evaluate((element) => ({
    text: getComputedStyle(element.querySelector<HTMLElement>(".task-priority-label")!).color,
    dot: getComputedStyle(element.querySelector<HTMLElement>(".task-priority-dot")!).backgroundColor,
  }))));
  expect(priorityColors).toEqual([
    { text: "rgb(102, 87, 217)", dot: "rgb(102, 87, 217)" },
    { text: "rgb(117, 128, 151)", dot: "rgb(117, 128, 151)" },
  ]);

  const alignedTask = todayPanel.locator(".task-item", { hasText: "复习链表双指针" });
  const alignment = await alignedTask.evaluate((element) => {
    const title = element.querySelector<HTMLElement>(":scope > div > strong")!.getBoundingClientRect();
    const goal = element.querySelector<HTMLElement>(":scope > div > span")!.getBoundingClientRect();
    const time = element.querySelector<HTMLElement>(".task-meta > small")!.getBoundingClientRect();
    const priority = element.querySelector<HTMLElement>(".task-priority-label")!.getBoundingClientRect();
    const titleStyle = getComputedStyle(element.querySelector<HTMLElement>(":scope > div > strong")!);
    const goalStyle = getComputedStyle(element.querySelector<HTMLElement>(":scope > div > span")!);
    const timeStyle = getComputedStyle(element.querySelector<HTMLElement>(".task-meta > small")!);
    return {
      titleTop: title.top,
      goalTop: goal.top,
      timeTop: time.top,
      priorityTop: priority.top,
      titleColor: titleStyle.color,
      goalSize: goalStyle.fontSize,
      goalMarginTop: goalStyle.marginTop,
      timeSize: timeStyle.fontSize,
      timeOffset: timeStyle.top,
    };
  });
  expect(Math.abs(alignment.titleTop - alignment.timeTop)).toBeLessThanOrEqual(6);
  expect(Math.abs(alignment.goalTop - alignment.priorityTop)).toBeLessThanOrEqual(6);
  expect(alignment.titleColor).not.toBe("rgb(25, 31, 52)");
  expect(alignment.goalSize).toBe("11px");
  expect(alignment.goalMarginTop).toBe("3px");
  expect(alignment.timeSize).toBe("11px");
  expect(alignment.timeOffset).toBe("-1px");

  await priorityPicker.click();
  const priorityMenu = page.getByRole("listbox", { name: "选择复习链表双指针的优先级" });
  await expect(priorityMenu).toBeVisible();
  await expect(priorityMenu.getByText("任务优先级", { exact: true })).toBeVisible();
  const menuTypography = await priorityMenu.getByRole("option", { name: /核心/ }).evaluate((element) => ({
    label: Number.parseFloat(getComputedStyle(element.querySelector("strong")!).fontSize),
    description: Number.parseFloat(getComputedStyle(element.querySelector(".task-priority-option-description")!).fontSize),
  }));
  expect(menuTypography.label).toBeGreaterThan(menuTypography.description);
  await priorityMenu.getByRole("option", { name: /核心/ }).click();
  await expect(priorityPicker).toContainText("核心");
  await expect(priorityPicker).toHaveAttribute("aria-expanded", "false");

  const modeSwitch = todayPanel.getByRole("button", { name: "打开时间规划" });
  await expect(modeSwitch).toBeVisible();
  await expect(todayPanel.locator(".plan-progress")).toBeVisible();
  await modeSwitch.click();
  const planner = todayPanel.getByRole("dialog", { name: "自动规划今天的任务" });
  await expect(planner.getByRole("group", { name: "选择规划节奏" })).toBeVisible();
  await planner.getByRole("button", { name: "应用", exact: true }).click();
  await expect(todayPanel.locator(".task-elapsed-progress")).toHaveCount(2);
  await expect(todayPanel.locator(".task-elapsed-progress").first()).toBeVisible();
  await expect(todayPanel.getByRole("button", { name: "重新规划" })).toBeVisible();
  const scheduledTask = todayPanel.locator(".task-item", { hasText: "复习链表双指针" });
  await expect(scheduledTask.locator(".task-meta small")).toHaveText("09:00–09:20");

  const rhythmDays = page.locator(".rhythm-heatmap-grid > article");
  await expect(rhythmDays.nth(todayIndex)).toHaveAttribute("aria-current", "date");
  await expect(page.locator('.rhythm-heatmap-grid > article[aria-current="date"]')).toHaveCount(1);
  await expect(page.locator(".rhythm-heatmap-grid > article.is-future")).toHaveCount(6 - todayIndex);
  await expect(rhythmPanel).toContainText("今天完成用时最多");
  await expect(rhythmPanel).not.toContainText("周四是本周专注高峰");

  const rhythmTypography = await rhythmPanel.evaluate((panel) => {
    const heading = panel.querySelector<HTMLElement>(".rhythm-heatmap > header > span");
    const dayCard = panel.querySelector<HTMLElement>(".rhythm-heatmap-grid > article");
    const summaryAsides = Array.from(panel.querySelectorAll<HTMLElement>(".rhythm-summary-aside"));
    return {
      headingSize: heading ? getComputedStyle(heading).fontSize : "",
      dayLabelSize: dayCard ? getComputedStyle(dayCard.querySelector<HTMLElement>(":scope > span")!).fontSize : "",
      dayUnitSize: dayCard ? getComputedStyle(dayCard.querySelector<HTMLElement>(":scope > small")!).fontSize : "",
      dayStateSize: dayCard ? getComputedStyle(dayCard.querySelector<HTMLElement>(":scope > em")!).fontSize : "",
      asideLabelSizes: summaryAsides.map((item) => getComputedStyle(item.querySelector("span")!).fontSize),
      asideValueSizes: summaryAsides.map((item) => getComputedStyle(item.querySelector("strong")!).fontSize),
      asideWidths: summaryAsides.map((item) => Math.round(item.getBoundingClientRect().width)),
      asideColors: summaryAsides.map((item) => getComputedStyle(item.querySelector("strong")!).color),
    };
  });
  expect(rhythmTypography.headingSize).toBe("13px");
  expect(rhythmTypography.dayLabelSize).toBe("12px");
  expect(rhythmTypography.dayUnitSize).toBe("12px");
  expect(rhythmTypography.dayStateSize).toBe("10px");
  expect(new Set(rhythmTypography.asideLabelSizes).size).toBe(1);
  expect(new Set(rhythmTypography.asideValueSizes).size).toBe(1);
  expect(new Set(rhythmTypography.asideWidths).size).toBe(1);
  expect(new Set(rhythmTypography.asideColors).size).toBe(1);

  const leadBox = await lead.boundingBox();
  const advice = page.getByRole("region", { name: "工作安排提醒" });
  const adviceBox = await advice.boundingBox();
  const gridBox = await page.locator(".workspace-grid").boundingBox();
  // Daily load is compared with that day's configured availability, not the
  // goal's daily_hours preference.
  await expect(advice).toContainText(`${weekDayNames[peakIndex]}计划 95 分钟，超过当天可用容量 20 分钟`);
  await expect(page.locator(".workspace-focus")).toHaveCount(0);
  expect(leadBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(gridBox?.y ?? 0);
  expect(gridBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(adviceBox?.y ?? 0);

  await page.locator(".rhythm-panel").getByRole("button", { name: "本周" }).click();
  await expect(page.getByRole("region", { name: "本周计划", exact: true })).toBeVisible();
  await expect(page.locator(".week-plan-range")).toHaveText(/^第 \d+ 周 · \d+月\d+日—\d+月\d+日$/);
  await expect(page.locator(".week-plan-overview > article")).toHaveCount(3);
  const returnToday = page.getByRole("button", { name: "返回今日" });
  await expect(returnToday).toHaveCSS("border-top-width", "0px");
  await expect(returnToday).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const weekHeadingLayout = await page.locator(".week-plan-heading").evaluate((heading) => {
    const back = heading.querySelector<HTMLElement>(".week-return-today")!.getBoundingClientRect();
    const range = heading.querySelector<HTMLElement>(".week-plan-range")!.getBoundingClientRect();
    const context = heading.querySelector<HTMLElement>(".week-plan-context-track")!.getBoundingClientRect();
    const title = heading.querySelector<HTMLElement>("h2")!.getBoundingClientRect();
    const summary = heading.querySelector<HTMLElement>(".week-plan-summary-track")!.getBoundingClientRect();
    const contextStyle = getComputedStyle(heading.querySelector<HTMLElement>(".week-plan-context-track")!);
    const summaryStyle = getComputedStyle(heading.querySelector<HTMLElement>(".week-plan-summary-track")!);
    const valueSizes = Array.from(heading.querySelectorAll<HTMLElement>(".week-overview-value b")).map((item) => getComputedStyle(item).fontSize);
    const detailSizes = Array.from(heading.querySelectorAll<HTMLElement>(".week-overview-detail")).map((item) => getComputedStyle(item).fontSize);
    return {
      height: heading.getBoundingClientRect().height,
      backSize: Number.parseFloat(getComputedStyle(heading.querySelector(".week-return-today")!).fontSize),
      rangeSize: Number.parseFloat(getComputedStyle(heading.querySelector(".week-plan-range")!).fontSize),
      centers: [back, range].map((box) => Math.round(box.top + box.height / 2)),
      titleGaps: [Math.round(title.top - context.bottom), Math.round(summary.top - title.bottom)],
      contextAnimation: `${contextStyle.animationName} ${contextStyle.animationDuration}`,
      summaryAnimation: `${summaryStyle.animationName} ${summaryStyle.animationDuration}`,
      valueSizes,
      detailSizes,
    };
  });
  expect(weekHeadingLayout.height).toBeLessThanOrEqual(145);
  expect(weekHeadingLayout.backSize).toBeGreaterThan(weekHeadingLayout.rangeSize);
  expect(
    Math.max(...weekHeadingLayout.centers) - Math.min(...weekHeadingLayout.centers),
    JSON.stringify(weekHeadingLayout),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(weekHeadingLayout.titleGaps[0] - weekHeadingLayout.titleGaps[1])).toBeLessThanOrEqual(1);
  expect(weekHeadingLayout.contextAnimation).toContain("week-context-drift 12s");
  expect(weekHeadingLayout.summaryAnimation).toContain("week-summary-drift 14s");
  expect(new Set(weekHeadingLayout.valueSizes).size).toBe(1);
  expect(new Set(weekHeadingLayout.detailSizes).size).toBe(1);
  await returnToday.hover();
  await expect(returnToday.locator(".week-return-arrow")).not.toHaveCSS("transform", "none");
  await expect(page.locator(".week-risk-card")).toContainText("本周安排提示");
  const riskCardBackground = await page.locator(".week-risk-card").evaluate((element) => getComputedStyle(element).backgroundImage);
  expect(riskCardBackground).not.toContain("rgb(13, 20, 41)");

  const todayBar = page.locator(".week-load-chart > button").nth(todayIndex);
  const todayDateLabel = `${today.getMonth() + 1}月${today.getDate()}日`;
  await expect(todayBar).toHaveAttribute("aria-label", new RegExp(`${todayDateLabel}今天计划`));
  await expect(todayBar).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".week-card-source")).toContainText("预计用时");
  await expect(page.locator(".week-card-source")).toContainText("已完成部分");
  const todayAgendaTab = page.getByRole("tab", { name: new RegExp(`/ 今天.*${todayDateLabel}`) });
  await expect(todayAgendaTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".week-day-focus-summary > div")).toHaveCount(0);
  await expect(page.locator(".week-day-focus-status")).toHaveCount(0);
  await expect(page.locator(".week-focus-task-list > article")).toHaveCount(3);
  await expect(page.locator(".week-focus-task-list")).not.toContainText("查看全部");
  await expect(page.locator(".week-focus-task-list")).not.toContainText("进行中");
  await expect(page.locator(".week-focus-task-list")).toHaveCSS("overflow-y", "auto");

  const peakBar = page.locator(".week-load-chart > button").nth(peakIndex);
  await peakBar.hover();
  await expect(peakBar.locator(".week-load-tooltip")).toHaveCSS("opacity", "1");
  await expect(peakBar).toHaveCSS("z-index", "40");
  await expect(peakBar.locator(".week-load-tooltip")).toHaveCSS("z-index", "100");
  await expect(peakBar.locator(".week-load-tooltip")).toContainText("2 项任务 · 预计 95 分钟");
  await peakBar.click();
  await expect(peakBar).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".week-load-selection")).toContainText("95 分钟");
  await expect(page.locator(".week-day-selector").getByRole("tab")).toHaveCount(7);
  await expect(page.locator(".week-day-focus")).toContainText("系统设计笔记复盘");
  await expect(page.locator(".week-focus-task-list > article")).toHaveCount(2);
  await expect(page.locator(".week-load-plan-fill")).toHaveCount(7);
  await expect(page.locator(".week-load-complete-fill")).toHaveCount(7);
  const riskFill = peakBar.locator(".week-load-plan-fill");
  await expect(riskFill).not.toHaveCSS("background-image", /rgb\(242, 178, 105\)/);

  const priorityStyles = await page.locator(".week-focus-task-priority").evaluateAll((items) => items.map((item) => ({
    label: item.textContent?.trim(),
    text: getComputedStyle(item).color,
    dot: getComputedStyle(item.querySelector("i")!).backgroundColor,
  })));
  expect(priorityStyles).toEqual(expect.arrayContaining([
    { label: "核心", text: "rgb(198, 60, 57)", dot: "rgb(198, 60, 57)" },
    { label: "低优先级", text: "rgb(117, 128, 151)", dot: "rgb(117, 128, 151)" },
  ]));
  const taskColumnLayout = await page.locator(".week-focus-task-list > article").first().evaluate((row) => {
    const title = row.querySelector<HTMLElement>(".week-focus-task-copy")!.getBoundingClientRect();
    const meta = row.querySelector<HTMLElement>(".week-focus-task-meta")!.getBoundingClientRect();
    return { titleRight: title.right, metaLeft: meta.left };
  });
  expect(taskColumnLayout.metaLeft).toBeGreaterThan(taskColumnLayout.titleRight);

  await page.locator(".week-risk-adjust").click();
  await expect(page.getByRole("region", { name: "本周计划", exact: true })).toBeVisible();
  await expect(page.locator(".week-agenda")).toBeInViewport();

  await page.getByRole("button", { name: "查看调整建议" }).click();
  const adjustmentPreview = page.getByRole("dialog", { name: "预览本周智能调整" });
  await expect(adjustmentPreview).toContainText("确认后才会更新任务日期");
  await expect(adjustmentPreview).toContainText("系统设计笔记复盘");
  await adjustmentPreview.getByRole("button", { name: "确认并移动" }).click();
  await expect(page.locator(".week-action-notice")).toContainText("已将“系统设计笔记复盘”移至");
  await expect(page.locator(".week-risk-card")).toContainText("本周已安排");
  const movedTaskToggle = page.getByRole("button", { name: "标记为已完成：系统设计笔记复盘" });
  await expect(movedTaskToggle).toBeVisible();
  await movedTaskToggle.click();
  await expect(page.getByRole("button", { name: "标记为未完成：系统设计笔记复盘" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "返回今日" }).click();
  await expect(lead).toBeVisible();

  await page.getByRole("button", { name: /打开 Pilo 学习伙伴/ }).click();
  await expect(page).toHaveURL(/\/studio\/work(?:\?.*)?$/);
  await expect(page.getByRole("dialog", { name: "Pilo 快捷陪伴" })).toBeVisible();
  await expect(page.getByRole("button", { name: "收起 Pilo 学习伙伴" })).toBeVisible();
});

test("本周按任务计完成率，标明未估时并跳到对应日期", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-13T04:00:00Z"));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "week-metrics", username: "测试账号", email: "week@example.test", timezone: "Asia/Shanghai", onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [
    { id: "metrics-goal", title: "演示准备", type: "work", status: "active" },
  ] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [] }));
  let includeInbox = false;
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [
    { id: "estimated", title: "已完成事项", date: "2026-12-13", estimatedMinutes: 30, actualMinutes: 55, done: true, goalId: "metrics-goal", goalTitle: "演示准备" },
    { id: "unestimated", title: "未估时事项", date: "2026-12-12", estimatedMinutes: 0, done: false, goalId: "metrics-goal", goalTitle: "演示准备" },
    ...(includeInbox ? [{ id: "inbox", title: "待排期的客户回访", date: "2026-12-13", estimatedMinutes: 0, done: false, inbox: true }] : []),
  ] }));
  await page.route("**/api/v1/schedule/*", (route) => route.fulfill({ json: { date: "2026-12-13", blocks: [] } }));
  await page.goto("/studio/work?view=week");

  const weekBoard = page.getByRole("region", { name: "本周计划", exact: true });
  await expect(weekBoard.getByRole("heading", { level: 2 })).toHaveText("本周已安排 2 天，共 2 项任务。");
  await expect(weekBoard.locator(".is-progress .week-overview-value")).toHaveText("50%");
  const unestimatedBar = weekBoard.getByRole("button", { name: /查看12月12日.*1 项未估时/ });
  await expect(unestimatedBar.locator("b")).toHaveText("—");
  const hint = weekBoard.locator(".week-risk-card");
  await expect(hint).toContainText("已估时 30 分钟，1 项未估时");
  await hint.getByRole("button", { name: "查看12月12日任务" }).click();
  await expect(weekBoard.locator(".week-agenda")).toContainText("未估时事项");
  await expect(weekBoard.locator(".week-load-selection")).toContainText("1 项未估时");

  includeInbox = true;
  await page.reload();
  await expect(hint).toContainText("还有 1 项任务待安排");
  await expect(weekBoard.locator(".is-progress .week-overview-value")).toHaveText("50%");
  await hint.getByRole("button", { name: "查看待安排任务" }).click();
  await expect(page.locator("#today-plan")).toContainText("待排期的客户回访");
  await expect(page).toHaveURL(/date=2026-12-13/);
});

test("本周页在没有任务时不生成虚构负荷与建议", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("planpilot-v2-tasks", "[]");
    window.localStorage.setItem("planpilot:guest-dataset-version", "4");
  });
  await page.goto("/studio/work?view=week");

  await expect(page.getByRole("region", { name: "本周计划", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "本周还没有安排任务。" })).toBeVisible();
  await expect(page.locator(".week-risk-card")).toContainText("补充任务日期后");
  await expect(page.locator(".week-load-chart > button")).toHaveCount(7);
  await expect(page.locator(".week-load-chart > button").filter({ hasText: "95" })).toHaveCount(0);
  await expect(page.locator(".week-day-focus")).toContainText("当天尚未安排任务。");
});

test("工作概览根据工作安排生成并避开旧学习洞察", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: {
      id: "member-habit",
      email: "habit@example.com",
      username: "学习者",
      timezone: "Asia/Shanghai",
      onboarding_completed: true,
    },
  }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/schedule/*", (route) => route.fulfill({ json: { date: localIso(new Date()), blocks: [] } }));
  await page.route("**/api/v1/learner/decision-context**", (route) => route.fulfill({
    json: {
      active_patterns: [{
        id: "habit-evening",
        goal_id: null,
        scope: "user",
        pattern_type: "preferred_learning_time",
        pattern_value: { peak_hours: [19, 20] },
        confidence: 0.82,
        evidence_count: 18,
        last_confirmed_at: null,
        evidence: [],
        evidence_summary: { observation_window_days: 28 },
        explanation: "你的任务完成记录显示出稳定的学习时段偏好",
      }],
    },
  }));

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const lead = page.locator(".theme-lead-tech:visible");
  await expect(lead.getByRole("heading", { name: "今天暂无待办任务" })).toBeVisible();
  await expect(lead.getByRole("link", { name: /0 项.*今日待办/ })).toBeVisible();
  await expect(lead.getByRole("link", { name: /今日提醒/ })).toContainText("今天暂无提醒");
  await expect(lead).not.toContainText("LEARNING SIGNAL");
  await expect(lead).not.toContainText("你的任务完成记录显示出稳定的学习时段偏好");
});

test("登录用户的工作摘要全部由实际接口数据生成，并能打开对应事项", async ({ page }) => {
  const today = "2026-12-09";
  await page.clock.setFixedTime(new Date(`${today}T04:00:00Z`));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: { id: "member-metrics", email: "metrics@example.com", username: "工作台用户", timezone: "Asia/Shanghai", onboarding_completed: true },
  }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [
    { goal_id: "overdue", total_tasks: 5, completed_tasks: 4, days_ahead_or_behind: -1 },
    { goal_id: "closed", total_tasks: 3, completed_tasks: 2, days_ahead_or_behind: -1 },
  ] }));
  const goalDefaults = { type: "work", daily_hours: 1, current_level: "beginner", status: "active", created_at: "2026-12-01" };
  const goals = [
    { id: "overdue", title: "补齐调研数据", deadline: "2026-12-08", contract: { constraints: { notes: "等数据" } } },
    { id: "blocked", title: "安排评审", deadline: "2026-12-17", contract: { constraints: { notes: "等排期" } } },
    { id: "due-next-week", title: "提交评审意见", deadline: "2026-12-16" },
    { id: "due-today", title: "发布调研报告", deadline: today, contract: { constraints: { notes: "等负责人确认", follow_up_date: today } } },
    { id: "call", title: "联系客户", deadline: "", contract: { constraints: { follow_up_date: today } } },
    { id: "reply", title: "跟进预算", deadline: "2026-12-28", contract: { constraints: { waiting: { date: today, person: "财务", request: "核对预算" } } } },
    { id: "closed", title: "归档纪要", deadline: today, status: "completed" },
  ].map((goal) => ({ ...goalDefaults, ...goal }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: goals }));

  const taskDefaults = { goalId: "due-today", goalTitle: "发布调研报告", done: false, estimatedMinutes: 30, date: today, priority: "medium", status: "pending" };
  const tasks = [
    { id: "task-1", title: "整理调研结论", priority: "high" },
    { id: "task-2", title: "核对数据" },
    { id: "task-3", title: "汇总访谈记录", done: true, status: "completed" },
    { id: "task-4", title: "已跳过的工作", status: "skipped" },
    { id: "task-5", title: "已取消的工作", status: "abandoned" },
    { id: "task-6", title: "同步项目进度", date: "2026-12-11" },
    { id: "task-7", title: "上周已完成的工作", done: true, status: "completed", date: "2026-12-06" },
  ].map((task) => ({ ...taskDefaults, ...task }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: tasks }));
  await page.route("**/api/v1/schedule/today", (route) => route.fulfill({ json: { date: today, blocks: [] } }));
  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const cards = page.getByRole("region", { name: "工作概览" }).locator(".tech-telemetry");
  for (const [label, value, unit, detail] of [
    ["今日待办", "2", "项", "含 1 项核心任务"],
    ["今日提醒", "3", "项", "1 项到期 · 2 项待跟进"],
    ["本周任务", "1/4", "", "已完成 / 已安排"],
  ]) {
    const card = cards.getByRole("link", { name: new RegExp(label) });
    await expect(card.locator("strong")).toHaveText(value);
    await expect(card.locator(".tech-metric-unit")).toHaveText(unit);
    await expect(card.getByText(detail)).toBeVisible();
  }

  await cards.getByRole("link", { name: /今日提醒/ }).click();
  const followUps = page.getByRole("region", { name: "接下来关注" });
  const rows = followUps.locator(".goal-milestone");
  await expect(followUps.getByRole("button", { name: "切换关注范围：今日提醒" })).toBeVisible();
  await expect(rows.locator("strong")).toHaveText(["发布调研报告", "联系客户", "跟进预算"]);
  await expect(rows.first()).toContainText("今天到期 · 今天跟进");
  await expect(rows.last()).toContainText("跟进财务：核对预算");
  await expect(rows.last()).toHaveAttribute("href", "/studio/work/goals/reply?focus=follow-up");

  await page.setViewportSize({ width: 375, height: 780 });
  await followUps.getByRole("button", { name: "切换关注范围：今日提醒" }).click();
  await followUps.getByRole("option", { name: /临近截止/ }).click();
  await expect(followUps.getByRole("button", { name: "切换关注范围：临近截止" })).toBeVisible();
  await expect(followUps).toBeInViewport();
  await expect(rows.locator("strong")).toHaveText(["发布调研报告", "提交评审意见"]);
  await expect(rows.first()).toContainText("今天到期");
  await expect(rows.last()).toContainText("距离截止还有 7 天");
  await expect(rows.first()).toHaveAttribute("href", "/studio/work/goals/due-today");

  await followUps.getByRole("button", { name: "切换关注范围：临近截止" }).click();
  await followUps.getByRole("option", { name: /全部进行中事项/ }).click();
  await expect(page).toHaveURL(/\/studio\/work\/goals#goal-milestones$/);
  await expect(followUps.getByRole("button", { name: "切换关注范围：全部事项" })).toBeVisible();
  await expect(rows.locator("strong")).toContainText(["安排评审"]);
});

test("登录用户任务行隐藏开始按钮并在执行时段触发内部观察", async ({ page }) => {
  const today = localIso(new Date());
  let observedStarts = 0;
  const pendingTask = {
    id: "task-layout-0",
    title: "未安排任务",
    goalId: "goal-start",
    goalTitle: "验证首个行动",
    done: false,
    status: "pending",
    estimatedMinutes: 25,
    actualMinutes: null,
    date: today,
    priority: "high",
    masteryLevel: "unknown",
  };
  const taskFixtures = [pendingTask, ...["构建混合检索流程", "实现 ReAct 推理循环", "重构会话摘要管线"].map((title, index) => ({
    ...pendingTask,
    id: `task-layout-${index + 1}`,
    title,
  }))];
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    id: "member-task-start",
    email: "start@example.com",
    username: "开始用户",
    timezone: "Asia/Shanghai",
    onboarding_completed: true,
  } }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [{
    id: "goal-start",
    type: "skill",
    title: "验证首个行动",
    deadline: "2099-09-01",
    daily_hours: 1,
    current_level: "beginner",
    status: "active",
    created_at: "2026-08-01",
  }] }));
  await page.route("**/api/v1/tasks**", async (route) => {
    if (route.request().method() === "POST" && route.request().url().endsWith("/observe-start")) {
      observedStarts += 1;
      await route.fulfill({ json: { ...pendingTask, status: "in_progress" } });
      return;
    }
    await route.fulfill({ json: taskFixtures });
  });
  await page.route("**/api/v1/schedule/**", (route) => route.fulfill({ json: { date: today, blocks: [{
    id: "observed-window",
    label: pendingTask.title,
    taskId: pendingTask.id,
    goalTitle: pendingTask.goalTitle,
    startHour: 0,
    durationMinutes: 1439,
    color: "#7c6cf2",
    progress: 0,
  }] } }));
  await page.route("**/api/v1/learner/decision-context**", (route) => route.fulfill({ json: { active_patterns: [], knowledge_gaps: [] } }));

  await page.goto("/studio/work");
  const row = page.locator(".task-item", { hasText: "未安排任务" });
  await expect(row).toContainText("00:00–23:59");
  await expect(row.getByRole("button", { name: /开始任务|任务进行中/ })).toHaveCount(0);
  await expect.poll(() => observedStarts).toBe(1);

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(row).toContainText("00:00–23:59");
  const geometry = await row.evaluate((element) => ({
    documentWidth: document.documentElement.scrollWidth,
    rowRight: element.getBoundingClientRect().right,
    viewportWidth: document.documentElement.clientWidth,
  }));
  expect(geometry.rowRight).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  const rowLayout = await page.locator(".task-item").evaluateAll((rows) => rows.map((element, index) => {
    const row = element.getBoundingClientRect();
    const meta = element.querySelector<HTMLElement>(".task-meta")!.getBoundingClientRect();
    const next = rows[index + 1]?.getBoundingClientRect();
    return {
      metaInsideRow: meta.bottom <= row.bottom + 1,
      clearOfNextRow: !next || meta.bottom <= next.top + 1,
    };
  }));
  expect(rowLayout.every((item) => item.metaInsideRow && item.clearOfNextRow)).toBe(true);
});

test("高屏幕下工作卡片按内容等高且学习伙伴紧跟其后", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const todayIso = localIso(new Date());
  await page.addInitScript(({ isoDate }) => {
    if (window.localStorage.getItem("planpilot-v2-tasks")) return;
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify([
      { id: "1", type: "work", title: "客户上线", deadline: "2099-09-01", status: "active" },
    ]));
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify(
      Array.from({ length: 7 }, (_, index) => ({
        id: 700 + index,
        goalId: "1",
        date: isoDate,
        title: `对齐测试任务 ${index + 1}`,
        goal: "算法基础",
        duration: "40 分钟",
        time: `18:${String(index * 5).padStart(2, "0")}`,
        done: false,
        priority: "普通优先级",
      })),
    ));
  }, { isoDate: todayIso });
  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  await expect(page.locator(".theme-lead-tech:visible")).toBeVisible();
  await expect(page.locator(".coach-strip-goal-advice:visible").first()).toBeVisible();
  await page.waitForTimeout(800);

  const geometry = await page.evaluate(() => {
    const lead = document.querySelector<HTMLElement>(".theme-lead-tech")!.getBoundingClientRect();
    const grid = [...document.querySelectorAll<HTMLElement>(".workspace-grid")]
      .map((element) => element.getBoundingClientRect())
      .find((bounds) => bounds.width > 0 && bounds.height > 0)!;
    const today = document.querySelector<HTMLElement>(".today-panel")!.getBoundingClientRect();
    const rhythm = document.querySelector<HTMLElement>(".rhythm-panel")!.getBoundingClientRect();
    const progress = document.querySelector<HTMLElement>(".today-panel .plan-progress")!.getBoundingClientRect();
    const rhythmHeader = document.querySelector<HTMLElement>(".rhythm-panel .panel-header")!.getBoundingClientRect();
    const heatmap = document.querySelector<HTMLElement>(".rhythm-panel .rhythm-heatmap")!.getBoundingClientRect();
    const summary = document.querySelector<HTMLElement>(".rhythm-summary")!.getBoundingClientRect();
    const partner = [...document.querySelectorAll<HTMLElement>(".coach-strip-goal-advice")]
      .map((element) => element.getBoundingClientRect())
      .find((bounds) => bounds.width > 0 && bounds.height > 0)!;
    const taskList = document.querySelector<HTMLElement>(".today-panel .task-list")!;
    return {
      gridHeight: grid.height,
      leadToGrid: grid.top - lead.bottom,
      cardHeightDifference: Math.abs(today.height - rhythm.height),
      rhythmBottomGap: rhythm.bottom - summary.bottom,
      gridToPartner: partner.top - grid.bottom,
      taskListClientHeight: taskList.clientHeight,
      taskListScrollHeight: taskList.scrollHeight,
      progressToTasks: taskList.getBoundingClientRect().top - progress.bottom,
      headerToHeatmap: heatmap.top - rhythmHeader.bottom,
    };
  });
  expect(geometry.gridHeight).toBeLessThan(450);
  expect(geometry.leadToGrid).toBeLessThanOrEqual(13);
  expect(geometry.cardHeightDifference).toBeLessThanOrEqual(1);
  expect(geometry.rhythmBottomGap).toBeLessThanOrEqual(24);
  expect(geometry.gridToPartner).toBeLessThanOrEqual(11);
  expect(geometry.taskListClientHeight).toBeLessThanOrEqual(232);
  expect(geometry.taskListScrollHeight).toBeGreaterThan(geometry.taskListClientHeight);
  expect(geometry.progressToTasks).toBeGreaterThanOrEqual(5);
  expect(geometry.headerToHeatmap).toBeGreaterThanOrEqual(5);
});

test("已完成任务用实际投入替换时间与优先级且可保存", async ({ page }) => {
  const today = localIso(new Date());
  await page.addInitScript(({ isoDate }) => {
    if (window.localStorage.getItem("planpilot-v2-tasks")) return;
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify([
      { id: "1", type: "work", title: "客户上线", deadline: "2099-09-01", status: "active" },
    ]));
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify([
      {
        id: 91,
        goalId: "1",
        date: isoDate,
        title: "完成后的投入记录",
        goal: "算法基础",
        duration: "30 分钟",
        time: "20:00",
        done: true,
        priority: "核心",
        actualMinutes: null,
      },
      {
        id: 92,
        goalId: "1",
        date: isoDate,
        title: "紧随其后的待办任务",
        goal: "算法基础",
        duration: "20 分钟",
        time: "21:00",
        done: false,
        priority: "普通",
        actualMinutes: null,
      },
    ]));
  }, { isoDate: today });

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const row = page.locator(".task-item", { hasText: "完成后的投入记录" });
  const actualButton = row.getByRole("button", { name: "记录实际投入" });
  await expect(actualButton).toBeVisible();
  await expect(actualButton).toHaveCSS("border-top-width", "0px");
  await expect(actualButton).toHaveCSS("border-bottom-width", "1px");
  await expect(actualButton).toHaveCSS("border-radius", "0px");
  await expect(actualButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(row.locator(".task-meta > small")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "完成后的投入记录优先级" })).toHaveCount(0);

  await row.getByRole("button", { name: "记录实际投入" }).click();
  const actualEditor = row.getByRole("form", { name: "记录“完成后的投入记录”的实际投入" });
  const actualInput = row.getByLabel("实际投入（分钟）");
  const saveButton = actualEditor.getByRole("button", { name: "保存", exact: true });
  await expect(actualEditor).toBeVisible();
  await expect(actualEditor).toContainText("分钟");
  await expect(actualInput).toHaveCSS("border-top-width", "0px");
  await expect(actualInput).toHaveCSS("border-radius", "0px");
  await expect(actualInput).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(saveButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(saveButton).toHaveCSS("border-radius", "0px");
  const editorPlacement = await row.evaluate((element) => {
    const rowRect = element.getBoundingClientRect();
    const editorRect = element.querySelector<HTMLElement>(".task-actual-editor")!.getBoundingClientRect();
    const nextRect = element.nextElementSibling?.getBoundingClientRect();
    return {
      editorBottom: editorRect.bottom,
      editorHeight: editorRect.height,
      editorTop: editorRect.top,
      nextTop: nextRect?.top ?? Number.POSITIVE_INFINITY,
      rowBottom: rowRect.bottom,
      rowTop: rowRect.top,
    };
  });
  expect(editorPlacement.editorHeight).toBeLessThanOrEqual(34);
  expect(editorPlacement.editorTop).toBeGreaterThanOrEqual(editorPlacement.rowTop);
  expect(editorPlacement.editorBottom).toBeLessThanOrEqual(editorPlacement.rowBottom + 1);
  expect(editorPlacement.editorBottom).toBeLessThanOrEqual(editorPlacement.nextTop);
  await page.getByRole("heading", { name: "今日工作" }).click();
  await expect(row.getByLabel("实际投入（分钟）")).toHaveCount(0);
  await row.getByRole("button", { name: "记录实际投入" }).click();
  await row.getByLabel("实际投入（分钟）").fill("37");
  await row.getByRole("button", { name: "保存" }).click();
  await expect(row.getByRole("button", { name: "实际 37 分钟" })).toBeVisible();

  await page.reload();
  const restoredRow = page.locator(".task-item", { hasText: "完成后的投入记录" });
  await expect(restoredRow.getByRole("button", { name: "实际 37 分钟" })).toBeVisible();
  await restoredRow.getByRole("button", { name: "标记为未完成：完成后的投入记录" }).click();
  await expect(restoredRow.getByRole("button", { name: "完成后的投入记录优先级" })).toBeVisible();
  await expect(restoredRow.locator(".task-meta > small")).toContainText("20:00");
  await expect(restoredRow.getByRole("button", { name: "实际 37 分钟" })).toHaveCount(0);
});

test("实际投入内联控件在 375px 下不造成页面横向溢出", async ({ page }) => {
  const today = localIso(new Date());
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(({ isoDate }) => {
    if (window.localStorage.getItem("planpilot-v2-tasks")) return;
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify([
      { id: "1", type: "work", title: "客户上线", deadline: "2099-09-01", status: "active" },
    ]));
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify([{
      id: 93,
      goalId: "1",
      date: isoDate,
      title: "窄屏投入记录",
      goal: "算法基础",
      duration: "30 分钟",
      time: "20:00",
      done: true,
      priority: "核心",
      actualMinutes: null,
    }]));
  }, { isoDate: today });

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const row = page.locator(".task-item", { hasText: "窄屏投入记录" });
  await row.getByRole("button", { name: "记录实际投入" }).click();
  const geometry = await row.evaluate((element) => {
    const rowRect = element.getBoundingClientRect();
    const editorRect = element.querySelector<HTMLElement>(".task-actual-editor")!.getBoundingClientRect();
    return {
      documentWidth: document.documentElement.scrollWidth,
      editorBottom: editorRect.bottom,
      editorHeight: editorRect.height,
      editorRight: editorRect.right,
      rowBottom: rowRect.bottom,
      rowRight: rowRect.right,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(geometry.editorHeight).toBeLessThanOrEqual(34);
  expect(geometry.editorBottom).toBeLessThanOrEqual(geometry.rowBottom + 1);
  expect(geometry.editorRight).toBeLessThanOrEqual(geometry.rowRight + 1);
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth);
});

test("本周任务用时汇总实际值和预计值，取消完成后同步扣除", async ({ page }) => {
  const today = localIso(new Date());
  const todayWeekday = new Date(`${today}T12:00:00`).getDay();
  const elapsedWeekDays = todayWeekday === 0 ? 7 : todayWeekday;
  const initialAverage = Math.round(84 / elapsedWeekDays);
  const remainingAverage = Math.round(40 / elapsedWeekDays);
  await page.addInitScript(({ isoDate }) => {
    if (window.localStorage.getItem("planpilot-v2-tasks")) return;
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify([
      { id: "1", type: "work", title: "客户上线", deadline: "2099-09-01", status: "active" },
    ]));
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify([
      {
        id: 201,
        goalId: "1",
        date: isoDate,
        title: "第一项已打卡任务",
        goal: "算法基础",
        duration: "40 分钟",
        time: "18:00",
        done: true,
        priority: "普通",
        actualMinutes: 44,
      },
      {
        id: 202,
        goalId: "1",
        date: isoDate,
        title: "第二项已打卡任务",
        goal: "算法基础",
        duration: "40 分钟",
        time: "19:00",
        done: true,
        priority: "普通",
        actualMinutes: null,
      },
    ]));
  }, { isoDate: today });

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const rhythmPanel = page.locator(".rhythm-panel:visible");
  const rhythmSummary = rhythmPanel.locator(".rhythm-summary");
  await expect(rhythmPanel.getByRole("heading", { name: "本周任务用时" })).toBeVisible();
  await expect(rhythmPanel.locator(".rhythm-peak-note")).toContainText("未填写时按预计时长计");
  await expect(rhythmSummary).toContainText(`日均完成用时${initialAverage} 分钟`);
  await expect(rhythmSummary).toContainText("本周完成用时84 分钟");
  await expect(rhythmPanel.locator(".rhythm-peak-note")).toContainText("完成用时最多 · 84 分钟");
  const todayRhythmState = rhythmPanel.locator(".rhythm-heatmap-grid > article.is-today > em");
  await expect(todayRhythmState).toHaveText("完成");
  const todayRhythmAppearance = await rhythmPanel.locator(".rhythm-heatmap-grid > article.is-today").evaluate((element) => {
    const state = element.querySelector<HTMLElement>(":scope > em")!;
    return {
      textColor: getComputedStyle(element).color,
      stateFits: state.scrollWidth <= state.clientWidth,
    };
  });
  expect(todayRhythmAppearance.textColor).not.toBe("rgb(255, 255, 255)");
  expect(todayRhythmAppearance.stateFits).toBe(true);

  await page.getByRole("button", { name: "标记为未完成：第一项已打卡任务" }).click();
  await expect(rhythmSummary).toContainText(`日均完成用时${remainingAverage} 分钟`);
  await expect(rhythmSummary).toContainText("本周完成用时40 分钟");
  await expect(rhythmPanel.locator(".rhythm-peak-note")).toContainText("完成用时最多 · 40 分钟");
  await expect(rhythmPanel).not.toContainText("完成用时最多 · 84 分钟");

  await page.getByRole("button", { name: "标记为未完成：第二项已打卡任务" }).click();
  await expect(rhythmPanel.locator(".rhythm-peak-note")).toContainText("完成任务后汇总用时");
  await expect(rhythmSummary).toContainText("日均完成用时—");
  await expect(rhythmSummary).toContainText("本周完成用时—");
});

test("本周实际投入按分钟数形成连续的低饱和紫色色阶", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 7, 20, 12));
  await page.addInitScript(() => {
    if (window.localStorage.getItem("planpilot-v2-tasks")) return;
    window.localStorage.setItem("planpilot-v2-goals", JSON.stringify([
      { id: "1", type: "work", title: "客户上线", deadline: "2099-09-01", status: "active" },
    ]));
    window.localStorage.setItem("planpilot-v2-tasks", JSON.stringify([
      { id: 301, goalId: "1", date: "2026-08-17", title: "轻量投入", goal: "算法基础", duration: "20 分钟", time: "18:00", done: true, priority: "普通", actualMinutes: 20 },
      { id: 302, goalId: "1", date: "2026-08-18", title: "稳定投入", goal: "算法基础", duration: "50 分钟", time: "18:00", done: true, priority: "普通", actualMinutes: 50 },
      { id: 303, goalId: "1", date: "2026-08-20", title: "较高投入", goal: "算法基础", duration: "85 分钟", time: "18:00", done: true, priority: "普通", actualMinutes: 85 },
    ]));
  });

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const cards = page.locator(".rhythm-panel:visible .rhythm-heatmap-grid > article");
  await expect(cards.nth(0).locator(":scope > strong")).toHaveText("20");
  await expect(cards.nth(1).locator(":scope > strong")).toHaveText("50");
  await expect(cards.nth(3).locator(":scope > strong")).toHaveText("85");
  const scale = await Promise.all([0, 1, 3].map((index) => cards.nth(index).evaluate((element) => ({
    fill: Number.parseFloat(getComputedStyle(element).getPropertyValue("--rhythm-fill")),
    background: getComputedStyle(element).backgroundImage,
    numberColor: getComputedStyle(element.querySelector<HTMLElement>(":scope > strong")!).color,
    unitColor: getComputedStyle(element.querySelector<HTMLElement>(":scope > small")!).color,
  }))));
  expect(scale[0].fill).toBeLessThan(scale[1].fill);
  expect(scale[1].fill).toBeLessThan(scale[2].fill);
  expect(new Set(scale.map((item) => item.background)).size).toBe(3);
  expect(new Set(scale.map((item) => item.numberColor)).size).toBe(1);
  expect(new Set(scale.map((item) => item.unitColor)).size).toBe(1);
  const investedState = cards.nth(3).locator(":scope > em");
  await expect(investedState).toHaveText("完成");
  await expect(investedState).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(investedState).toHaveCSS("border-radius", "0px");
  await expect(cards.nth(3)).toHaveCSS("outline-style", "none");
  await expect(cards.nth(3)).toHaveCSS("border-top-width", "2px");
  await expect(cards.nth(4)).toHaveClass(/is-planned/);
  expect(await cards.nth(4).evaluate((element) => getComputedStyle(element).getPropertyValue("--rhythm-fill"))).toBe("");
});

test("今日任务可通过轻量交互定位到所属目标中的具体任务", async ({ page }) => {
  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const taskRow = page.locator(".task-item", { hasText: "完成调研报告初稿" });
  const checkButton = page.getByRole("button", { name: "标记为已完成：完成调研报告初稿" });
  await taskRow.locator(":scope > div").click();
  const editor = page.getByRole("dialog", { name: "编辑任务" });
  await expect(editor.getByRole("textbox", { name: "任务名称" })).toHaveValue("完成调研报告初稿");
  await expect(editor.getByRole("combobox", { name: "关联事项" })).toContainText("客户调研报告");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await expect(checkButton).toHaveCount(1);
  await expect(checkButton).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/studio\/work$/);
  const taskLink = page.getByRole("button", { name: "打开任务：完成调研报告初稿" });
  await expect(taskLink.locator(".task-open-indicator")).toBeVisible();
  await taskLink.click();
  await expect(page).toHaveURL(/\/studio\/work\/goals\/guest-skill\?taskId=guest-task-1/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/studio/work?selected=guest-task-1");
});

test("登录用户接口失败时显示错误并可重试，不回退到访客示例", async ({ page }) => {
  let taskRequests = 0;
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: {
      id: "admin-today-error",
      email: "admin@example.com",
      username: "管理员",
      is_admin: true,
      timezone: "Asia/Shanghai",
      onboarding_completed: true,
    },
  }));
  await page.route("**/api/v1/tasks**", (route) => {
    taskRequests += 1;
    return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "任务接口暂时不可用" }) });
  });
  await page.route("**/api/v1/goals", (route) => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ detail: "目标接口暂时不可用" }),
  }));
  await page.route("**/api/v1/schedule/today", (route) => route.fulfill({ json: { date: "2026-08-20", blocks: [] } }));

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  const errorState = page.locator(".pp-data-sync-notice.is-error");
  await expect(errorState).toContainText("今日工作同步失败");
  await expect(errorState).toContainText("任务接口暂时不可用");
  await expect(errorState.getByRole("button", { name: "重新加载" })).toBeVisible();
  await expect(errorState).toHaveCSS("position", "fixed");
  await expect(page.locator(".task-item")).toHaveCount(0);
  await expect(page.locator(".dashboard-page:visible")).not.toContainText("完成动态规划练习");

  await errorState.getByRole("button", { name: "重新加载" }).click();
  await expect.poll(() => taskRequests).toBeGreaterThan(2);
  await expect(errorState).toContainText("任务接口暂时不可用");
});

test("管理后台入口以动作名称为主标题", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: {
      id: "admin-sidebar-type",
      email: "admin-sidebar@example.com",
      username: "管理员",
      is_admin: true,
      timezone: "Asia/Shanghai",
      onboarding_completed: true,
    },
  }));
  await page.route("**/api/v1/tasks**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/schedule/today", (route) => route.fulfill({ json: { date: "2026-08-24", blocks: [] } }));

  await page.goto("/studio/work");
  const entry = page.getByRole("link", { name: /进入管理后台/ });
  await expect(entry).toBeVisible();
  await expect(entry.locator("strong")).toHaveCSS("font-size", "12px");
  await expect(entry.locator("small")).toHaveCSS("font-size", "11px");
});

test("事项列表为空时保留已读取的任务，浏览首页不发删除请求", async ({ page }) => {
  let deletedTaskId = "";
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { id: "orphan-cleanup-user", email: "orphan@example.com", username: "清理用户", email_verified: true, onboarding_completed: true } }));
  await page.route("**/api/v1/schedule/*", (route) => route.fulfill({ json: { date: localIso(new Date()), blocks: [] } }));
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/goals/progress", (route) => route.fulfill({ status: 404, json: { detail: "目标不存在" } }));
  await page.route("**/api/v1/tasks**", (route) => {
    const url = route.request().url();
    if (url.includes("date_from=") || url.includes("date=")) {
      return route.fulfill({ json: [{ id: "orphan-task-1", goalId: "deleted-goal", goalTitle: "已删除目标", title: "失效任务", description: "", estimatedMinutes: 30, date: localIso(new Date()), done: false, priority: "medium", actualMinutes: null }] });
    }
    return route.fulfill({ json: [] });
  });
  await page.route("**/api/v1/tasks/orphan-task-1", async (route) => {
    deletedTaskId = "orphan-task-1";
    await route.fulfill({ status: 204, body: "" });
  });
  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  await expect(page.locator(".pp-data-sync-notice")).toHaveCount(0);
  await expect(page.locator(".task-item", { hasText: "失效任务" })).toBeVisible();
  expect(deletedTaskId).toBe("");
});

test("登录用户补充安排只提交一次并写入事项和日期", async ({ page }) => {
  let createRequests = 0;
  let createBody: Record<string, unknown> | null = null;
  const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const goal = {
    id: "goal-today",
    type: "skill",
    title: "算法基础",
    deadline: "2026-09-01",
    daily_hours: 1,
    current_level: "入门",
    status: "active",
    created_at: "2026-08-01",
  };
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: {
      id: "member-today-add",
      email: "member@example.com",
      username: "学习者",
      timezone: "Asia/Shanghai",
      onboarding_completed: true,
    },
  }));
  await page.route("**/api/v1/tasks**", async (route) => {
    if (route.request().method() === "POST") {
      createRequests += 1;
      createBody = route.request().postDataJSON() as Record<string, unknown>;
      await new Promise((resolve) => setTimeout(resolve, 120));
      await route.fulfill({ json: {
        id: "created-today-task",
        title: "真实接口任务",
        goalId: goal.id,
        goalTitle: goal.title,
        done: false,
        estimatedMinutes: 30,
        actualMinutes: null,
        date: todayIso,
        priority: "medium",
        masteryLevel: "beginner",
      } });
      return;
    }
    await route.fulfill({ json: [] });
  });
  await page.route("**/api/v1/goals", (route) => route.fulfill({ json: [goal] }));
  await page.route("**/api/v1/schedule/today", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ json: { date: todayIso, blocks: [] } });
      return;
    }
    await route.fulfill({ json: { date: todayIso, blocks: [] } });
  });

  await page.goto("/studio/work");
  await dismissGuestHomeIntro(page);
  await page.getByRole("button", { name: "添加任务" }).click();
  const dialog = page.getByRole("dialog", { name: "添加今日任务" });
  await dialog.getByRole("button", { name: "补充安排" }).click();
  await dialog.getByRole("combobox", { name: "关联事项" }).click();
  await page.getByRole("option", { name: /算法基础/ }).click();
  await dialog.getByLabel("任务名称").fill("真实接口任务");
  const submit = dialog.getByRole("button", { name: "保存任务" });
  await submit.evaluate((element) => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  await expect(page.locator(".task-item", { hasText: "真实接口任务" })).toBeVisible();
  expect(createRequests).toBe(1);
  expect(createBody).toMatchObject({ goalId: goal.id, date: todayIso });
  await expect(page.locator(".today-task-success")).toContainText("已记下");
});

test("今日计划在 reduced motion 下不保留动态动画", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio/work?view=week");
  const animation = await page.locator(".week-plan-context-track").evaluate((element) => getComputedStyle(element).animationDuration);
  expect(Number.parseFloat(animation)).toBeLessThanOrEqual(0.0001);
});
