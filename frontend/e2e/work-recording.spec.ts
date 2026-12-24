import { expect, test } from "@playwright/test";

test("录音转写可以在工作记录内校对、整理并跟随选中的事项", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.addInitScript(() => {
    class FakeRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["synthetic recording"], { type: this.mimeType }) });
        this.onstop?.();
      }
    }
    Object.defineProperty(window, "MediaRecorder", { value: FakeRecorder });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => new MediaStream() });
    Object.defineProperty(window, "planpilotDesktop", { value: {
      workTranscriptionStatus: async () => true,
      requestWorkMicrophone: async () => true,
      transcribeWorkAudio: async (bytes?: Uint8Array) => bytes?.byteLength
        ? new Promise(resolve => window.addEventListener("test-transcript-ready", () => {
          resolve({ text: "明天下午三点开会。\n把客户调研报告发给项目组。" });
        }, { once: true }))
        : { error: "没有收到录音" },
      organizeWorkTranscript: async () => ({ text: "待办\n• 向项目组发送客户调研报告。" }),
    } });
  });
  await page.goto("/studio/work/notes?goalId=guest-skill");
  await page.getByRole("button", { name: "新建记录", exact: true }).click();
  await page.getByRole("button", { name: "会议录音" }).click();
  const dialog = page.getByRole("dialog", { name: "会议录音" });
  if (process.env.PILO_PREVIEW_DIR) await page.screenshot({path: process.env.PILO_PREVIEW_DIR+"/prepare.png"});
  await dialog.getByRole("button", { name: "开始录音" }).click();
  const bar = page.getByRole("region", { name: "会议录音控制" });
  await expect(dialog).toBeHidden();
  await expect(bar.getByText("正在录音")).toBeVisible();
  const editor = page.locator(".notion-prosemirror");
  await editor.fill("会议中手动记下的决定");
  await expect(editor).toBeFocused();
  const grip = bar.getByTitle("拖动悬浮条");
  const rect = (await grip.boundingBox())!;
  await page.mouse.move(rect.x + 10, rect.y + 10);
  await page.mouse.down();
  await page.mouse.move(570, 500, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await grip.boundingBox())!.x).toBeCloseTo(560, 0);
  if (process.env.PILO_PREVIEW_DIR) await page.screenshot({path: process.env.PILO_PREVIEW_DIR+"/recording.png"});
  await page.setViewportSize({width:375,height:812});
  await expect(bar).toBeInViewport({ ratio: 1 });
  if (process.env.PILO_PREVIEW_DIR) await page.screenshot({path: process.env.PILO_PREVIEW_DIR+"/mobile.png"});
  await bar.getByRole("button", { name: "停止并转写" }).click();
  await expect(dialog).toBeHidden();
  await expect(editor).toContainText("会议中手动记下的决定");
  await page.setViewportSize({width:1280,height:800});
  await expect(bar.getByText("正在本机转写")).toBeVisible();
  await editor.press("End");
  await page.keyboard.insertText("，转写期间补充");
  await page.evaluate(() => window.dispatchEvent(new Event("test-transcript-ready")));
  await expect(bar.getByText("转写已完成")).toBeVisible();
  await expect(editor).toBeFocused();
  await bar.getByRole("button", { name: "校对文字" }).click();
  await expect(dialog.getByLabel("转写文字")).toHaveValue(/明天下午三点/);
  await dialog.getByRole("button", { name: "本机整理纪要" }).click();
  await expect(dialog.getByLabel("纪要草稿")).toHaveValue(/向项目组发送客户调研报告/);
  await dialog.getByLabel("纪要草稿").fill("待办\n• 今日向项目组发送调研稿。");
  await dialog.getByRole("button", { name: "新建工作记录" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => {
    const notes = JSON.parse(localStorage.getItem("planpilot-v2-notes") || "[]") as Array<{ content: string; goalId: string }>;
    if (!notes.some(note => note.content.includes("会议中手动记下的决定，转写期间补充"))) return null;
    return notes.find((note) => note.content.includes("今日向项目组发送调研稿") && note.content.includes("明天下午三点"))?.goalId;
  })).toBe("guest-skill");
});

test("浏览器提示在桌面端录音，保留普通新建入口", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/studio/work/notes");
  await page.getByRole("button", { name: "会议录音" }).click();
  await expect(page.getByRole("dialog", { name: "会议录音" })).toContainText("请在本机 PlanPilot 桌面端使用");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("button", { name: "新建记录", exact: true })).toBeVisible();
});
