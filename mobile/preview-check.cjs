const { chromium, webkit, devices } = require('playwright')
const iphone = process.argv.includes('--iphone')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { extname, join } = require('node:path')
const types = {
  '.js': 'text/javascript',
  '.html': 'text/html; charset=UTF-8',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
const server = createServer(async (req, res) => {
  try {
    const file = req.url === '/' ? '/index.html' : req.url
    if (!/^\/(assets\/)?[a-z.-]+$/.test(file)) throw Error()
    const data = await readFile(join(__dirname, 'www', file))
    res.setHeader('Content-Type', types[extname(file)])
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end()
  }
})
async function slide(page, row, dx = -155) {
  const box = await row.boundingBox()
  const x = box.x + box.width * 0.72,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 14 })
  await page.mouse.up()
  await page.waitForTimeout(350)
}
async function gestureChecks(p, shot) {
  const first = p.locator('.item').first()
  await slide(p, first)
  await first.locator('[data-action=date]').waitFor({ state: 'visible' })
  await shot('swipe')
  await p.click('.dailyHero .summary p')
  assert.equal(await p.locator('.revealed').count(), 0)
  await slide(p, first)
  await first.locator('[data-action=delete]').click()
  await p.getByRole('button', { name: '取消' }).click()
  await p.waitForSelector('.sheet', { state: 'hidden' })
  assert.equal(await p.locator('.item').count(), 4)
  const row = await first.boundingBox()
  await p.mouse.move(row.x + 120, row.y + 25)
  await p.mouse.down()
  await p.waitForSelector('.lifted')
  await shot('lift')
  await p.mouse.up()
  await p.waitForSelector('.revealed')
  await first.locator('[data-action=date]').click()
  await p.waitForSelector('input[type=date]')
  await p.click('.close')
  await p.waitForSelector('.sheet', { state: 'hidden' })
  await p.click('#palette')
  for (const mode of ['minimal', 'immersive', 'flow']) {
    await p.click('[data-level=' + mode + ']')
    await p.waitForSelector(
      'html[data-motion=' + mode + '] [data-level=' + mode + ']:enabled',
    )
    await p.reload()
    await p.waitForSelector('html[data-motion=' + mode + '] .done')
    if (mode === 'immersive') {
      assert(
        await p.evaluate(() =>
          document
            .getAnimations()
            .some((a) => a.animationName === 'floatLight'),
        ),
      )
      await p.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(await p.evaluate(() => document.getAnimations().length), 0)
      await p.emulateMedia({ reducedMotion: 'no-preference' })
    }
    if (mode !== 'flow') await p.click('#palette')
  }
  // Use an isolated long list for scroll, cancel, reschedule and deletion checks.
  const old = p.viewportSize()
  await p.setViewportSize({ width: 375, height: 490 })
  await p.evaluate(() => window.scrollTo(0, 295))
  await p.waitForSelector('.week.pinned')
  await p.waitForTimeout(550)
  await shot('pinned')
  await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  await p.waitForFunction(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect()
    return (
      box('.completedSection').bottom < box('.bottom').top &&
      Math.abs(box('.schedule').bottom - innerHeight) < 2
    )
  })
  assert(
    await p.evaluate(
      () => document.querySelector('.week').getBoundingClientRect().top < 12,
    ),
  )
  await p.evaluate(() => window.scrollTo(0, 0))
  await p.setViewportSize(old)
  await p.waitForSelector('.week:not(.pinned)')
}
// Reuse the isolated fixture database. The recording never touches a paired device.
async function recordDemo(browser, source) {
  const { mkdtemp, rm } = require('node:fs/promises')
  const { tmpdir } = require('node:os')
  const { execFileSync } = require('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'planpilot-motion-'))
  const viewport = { width: 390, height: 844 }
  const storageState = await source.context().storageState({ indexedDB: true })
  const { items } =
    storageState.origins[0].indexedDB[0].stores[0].records[0].value
  const template = Object.values(items).find((x) => x.kind === 'task' && x.done)
  ;[
    '更新产品路线图',
    '回复合作方邮件',
    '整理设计规范',
    '复盘用户反馈',
    '归档项目资料',
    '预订会议室',
    '完成本周小结',
    '同步团队日历',
  ].forEach((title, i) => {
    const id = 'clip-' + i
    items[id] = {
      ...template,
      id,
      title,
      done: i >= 6,
      minutes: [20, 15, 30, 45][i % 4],
    }
  })
  const context = await browser.newContext({
    ...(iphone ? devices['iPhone 15 Pro'] : {}),
    viewport,
    timezoneId: 'Asia/Shanghai',
    hasTouch: true,
    deviceScaleFactor: 2,
    storageState,
    recordVideo: { dir, size: viewport },
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const pause = (ms) => page.waitForTimeout(ms)
  const tap = async (selector, delay = 950) => {
    await page.locator(selector).first().tap()
    await pause(delay)
  }
  try {
    await page.goto(source.url())
    await page.waitForSelector('.done')
    const today = await page
      .locator('[data-date][aria-pressed=true]')
      .getAttribute('data-date')
    await pause(1150)
    await page.evaluate(() => window.scrollTo({ top: 414, behavior: 'smooth' }))
    await page.waitForSelector('.week.pinned')
    await pause(1100)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }))
    await page.waitForSelector('.week:not(.pinned)')
    await pause(850)
    await tap('#add', 1200)
    await tap('#add', 580)
    const from = await page
      .locator('[data-date][aria-pressed=true]')
      .boundingBox()
    const to = await page
      .locator('[data-date][aria-pressed=false]')
      .first()
      .boundingBox()
    const y = from.y + from.height * 0.62
    await page.mouse.move(from.x + from.width / 2, y)
    await page.mouse.down()
    for (let i = 1; i <= 18; i++) {
      await page.mouse.move(
        from.x + from.width / 2 + ((to.x - from.x) * i) / 18,
        y,
      )
      await pause(35)
    }
    await page.mouse.up()
    await pause(900)
    await tap('[data-date="' + today + '"]', 1000)
    await tap('.item:not(.done) .toggle', 1550)
    const first = page.locator('.item:not(.done)').first()
    await slide(page, first)
    await pause(890)
    await tap('.revealed [data-action=date]', 1000)
    await tap('.close', 600)
    const rect = await first.boundingBox()
    await page.mouse.move(rect.x + 125, rect.y + 30)
    await page.mouse.down()
    await pause(950)
    await page.mouse.up()
    await pause(650)
    await tap('.revealed .toggle', 600)
    await tap('#palette', 900)
    await tap('[data-level=immersive]', 820)
    await tap('.choice[data-style=ink]', 1900)
    await tap('[data-tab=notes]', 1400)
    await tap('[data-tab=today]', 1200)
    await tap('#palette', 600)
    await tap('.choice[data-style=mist]', 1700)
  } finally {
    await context.close()
  }
  const clip = await page.video().path()
  try {
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-i',
      clip,
      '-ss',
      '0.32',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-crf',
      '16',
      '-movflags',
      '+faststart',
      'preview/' + (iphone ? 'iphone-' : '') + 'motion.mp4',
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
async function run() {
  const b = iphone
    ? await webkit.launch()
    : await chromium.launch({ channel: 'chrome' })
  try {
    const p = await b.newPage({
      ...(iphone ? devices['iPhone 15 Pro'] : {}),
      viewport: iphone
        ? { width: 393, height: 852 }
        : { width: 390, height: 844 },
      timezoneId: 'Asia/Shanghai',
      hasTouch: true,
    })
    p.setDefaultTimeout(7000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto('http://127.0.0.1:' + server.address().port)
    await p.waitForSelector('#first')
    const shot = async (name) => {
      await p.evaluate(async () => {
        await Promise.all([...document.images].map((i) => i.decode()))
        await Promise.all(
          document
            .getAnimations()
            .filter(
              (a) => a.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((a) => a.finished.catch(() => {})),
        )
      })
      await p.screenshot({
        scale: 'css',
        path: 'preview/' + (iphone ? 'iphone-' : '') + name + '.png',
      })
    }
    const submit = async () => {
      await p.click('form .primary')
      await p.waitForSelector('.sheet', { state: 'hidden' })
    }
    const frameAtBottom = async () => {
      const result = await p.evaluate(() => {
        const frame = document.querySelector(
          document.documentElement.dataset.style === 'rose'
            ? '.daily .agenda .list'
            : '.daily .schedule',
        )
        const style = getComputedStyle(frame)
        const rect = (selector) =>
          document.querySelector(selector).getBoundingClientRect()
        return {
          left: rect('.bottom').left - frame.getBoundingClientRect().left,
          right: frame.getBoundingClientRect().right - rect('.bottom').right,
          gapBetween: rect('#add').left - rect('.tabs').right,
          minTab: Math.min(
            ...Array.from(
              document.querySelectorAll('.tabs button'),
              (el) => el.getBoundingClientRect().width,
            ),
          ),
          aligned: Math.abs(
            rect('.bottom').left - rect('.currentSection .group').left,
          ),
          gap:
            document.querySelector('.app').getBoundingClientRect().bottom -
            frame.getBoundingClientRect().bottom,
          edge: parseFloat(style.borderLeftWidth),
          corner: style.borderBottomLeftRadius,
        }
      })
      assert(
        result.left >= 10 &&
          result.right >= 10 &&
          result.aligned < 1 &&
          result.minTab >= 44 &&
          result.gapBetween >= 7,
        'controls inset symmetrically inside frame ' + JSON.stringify(result),
      )
      assert(
        Math.abs(result.gap) < 1 && result.edge >= 1 && result.corner === '0px',
        'daily frame should reach the bottom ' + JSON.stringify(result),
      )
    }
    await shot('home')
    await frameAtBottom()
    if (iphone) {
      const previous = p.viewportSize()
      await p.setViewportSize({ width: 440, height: 956 })
      const insets = await p.addStyleTag({
        content: 'html{--safe-top:62px;--safe-bottom:34px}',
      })
      for (const art of ['greenhouse', 'moon']) {
        await p.click('#palette')
        await p.click('[data-art=' + art + ']')
        await p.waitForSelector('.sheet', { state: 'detached' })
        await p.waitForSelector('html[data-scene=' + art + ']')
        await frameAtBottom()
        if (art === 'greenhouse') await shot('greenhouse-frame')
      }
      await insets.evaluate((el) => el.remove())
      await p.setViewportSize(previous)
    }
    for (const [title, min] of [
      ['核对本周项目进度', 20],
      ['整理客户访谈纪要', 45],
      ['准备周五评审材料', 30],
      ['确认下周会议时间', 10],
    ]) {
      await p.click('#add')
      await p.click('[data-create=task]')
      await p.fill('[name=title]', title)
      await p.fill('[name=minutes]', String(min))
      await submit()
    }
    await p.locator('.toggle').last().click()
    await p.waitForSelector('.done')
    await p.reload()
    await p.waitForSelector('.done')
    await shot('today')
    await gestureChecks(p, shot)
    await p.click('#add')
    await shot('create-menu')
    await p.click('#add')
    await p.waitForSelector('#createMenu', { state: 'hidden' })
    await p.waitForTimeout(450)
    assert.equal(await p.locator('.percentage').textContent(), '25%')
    assert.match(await p.locator('.remaining').textContent(), /1 小时 35 分钟/)
    const progress = () =>
      p.locator('.arc').evaluate((el) => parseFloat(el.style.strokeDashoffset))
    assert.equal(await progress(), 75)
    assert.equal(await p.locator('canvas').count(), 0)
    assert.equal(
      await p.evaluate(() => document.getAnimations().length),
      0,
      'no idle animation',
    )
    const selectedDate = await p
      .locator('[data-date][aria-pressed=true]')
      .getAttribute('data-date')
    const dateBox = await p
      .locator('[data-date][aria-pressed=true]')
      .boundingBox()
    const other = p.locator('[data-date][aria-pressed=false]').first()
    const target = await other.getAttribute('data-date')
    const targetBox = await other.boundingBox()
    const startX = dateBox.x + dateBox.width / 2
    const endX = targetBox.x + targetBox.width / 2
    const centerY = dateBox.y + dateBox.height / 2
    await p.mouse.move(startX, centerY)
    await p.mouse.down()
    await p.mouse.move(endX, centerY, { steps: 9 })
    assert.equal(
      await p.locator('.week .preview').getAttribute('data-date'),
      target,
    )
    assert.equal(await p.locator('.item').count(), 4)
    await p.mouse.up()
    assert.equal(
      await p.locator('.week [aria-pressed=true]').getAttribute('data-date'),
      target,
    )
    assert.equal(await p.locator('.item').count(), 0)
    await p.locator('[data-date="' + selectedDate + '"]').click()
    await p.mouse.move(startX, centerY)
    await p.mouse.down()
    await p.mouse.move(startX + 2, centerY + 33, { steps: 5 })
    await p.mouse.move(endX, centerY + 55, { steps: 6 })
    await p.mouse.up()
    assert.equal(
      await p
        .locator('[data-date][aria-pressed=true]')
        .getAttribute('data-date'),
      selectedDate,
    )
    assert.equal(await p.locator('.week .preview').count(), 0)
    await p.locator('.item:not(.done) .toggle').first().click()
    await p.waitForSelector('.done .justDone')
    assert.equal(await p.locator('.percentage').textContent(), '50%')
    await p.locator('.done .justDone').click()
    await p.waitForFunction(
      () => document.querySelector('.percentage').textContent === '25%',
    )
    assert.equal(await progress(), 75)
    for (const id of ['paper', 'rose', 'ink', 'dots', 'mist']) {
      await p.click('#palette')
      await p.click('.choice[data-style=' + id + ']')
      await p.waitForSelector('.sheet', { state: 'hidden' })
      await p.reload()
      await p.waitForSelector('html[data-style=' + id + '] .done')
      await shot(id)
      for (const width of [320, 375, 390, 393, 430, 440, 1150]) {
        await p.setViewportSize({ width, height: 740 })
        await frameAtBottom()
        assert(
          await p.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              document.querySelector('.bottom').getBoundingClientRect()
                .bottom <=
                innerHeight + 1,
          ),
        )
        if (id === 'mist' && [375, 1150].includes(width))
          await shot('check-' + width)
      }
      await p.setViewportSize(
        iphone ? { width: 393, height: 852 } : { width: 390, height: 844 },
      )
    }
    // Simulate a notched screen: WebKit in headless mode reports zero insets.
    const safeArea = await p.addStyleTag({
      content: 'html { --safe-top: 59px; --safe-bottom: 34px; }',
    })
    await shot('safe-area')
    await frameAtBottom()
    assert(
      await p.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect()
        return (
          box('.top').top >= 59 &&
          box('.bottom').bottom <= innerHeight - 34 &&
          box('.done').bottom < box('.bottom').top
        )
      }),
      'four sample tasks should fit between the safe areas',
    )
    await safeArea.evaluate((el) => el.remove())
    await p.click('#palette')
    await shot('appearance')
    await p.click('.close')
    await p.click('.fold')
    assert.equal(await p.locator('.done').count(), 0)
    await p.click('.fold')
    await p.locator('.details').first().click()
    await p.fill('[name=title]', '更新本周进度')
    await p.fill('[name=body]', '整理里程碑和待确认的问题')
    await p.check('[value=high]')
    await shot('edit-task')
    await submit()
    await p.getByText('更新本周进度').waitFor()
    await p.locator('[data-date][aria-pressed=false]').first().click()
    await p.click('#first')
    assert.equal(
      await p.locator('[name=date]').inputValue(),
      await p
        .locator('[data-date][aria-pressed=true]')
        .getAttribute('data-date'),
    )
    await p.fill('[name=title]', '其他日期的任务')
    await submit()
    assert.equal(await p.locator('.item').count(), 1)
    const temp = p.locator('.item').first()
    const previousDate = await p
      .locator('[data-date][aria-pressed=true]')
      .getAttribute('data-date')
    await slide(p, temp)
    await temp.locator('[data-action=date]').click()
    await p.fill('input[name=date]', selectedDate)
    await submit()
    assert.equal(await p.locator('.item').count(), 0)
    await p.click('[data-date="' + selectedDate + '"]')
    assert.equal(await p.locator('.item').count(), 5)
    const moved = p.locator('.item').filter({ hasText: '其他日期的任务' })
    await slide(p, moved)
    await moved.locator('[data-action=delete]').click()
    await submit()
    await p.reload()
    await p.waitForSelector('.done')
    assert.equal(await p.locator('.item').count(), 4)
    await p.click('[data-date="' + previousDate + '"]')
    await p.click('#first')
    await p.fill('[name=title]', '其他日期的任务')
    await submit()
    await p.click('#scope')
    assert.equal(await p.locator('#pilo').count(), 0)
    assert.equal(await p.locator('.item').count(), 5)
    await p.click('#scope')
    assert.equal(await p.locator('.item').count(), 4)
    await p.click('[data-tab=notes]')
    await p.click('#add')
    await p.click('[data-create=note]')
    await p.fill('input[name=title]', '设计评审')
    await p.fill('textarea', '周五前整理反馈，确认下一版的优先级。')
    await shot('note')
    await submit()
    await p.click('.note')
    await p.click('[data-reader-edit]')
    await p.fill('textarea', '已整理反馈')
    await submit()
    await p.reload()
    await p.waitForSelector('.done')
    if (process.argv.includes('--video')) await recordDemo(b, p)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await p.waitForTimeout(100)
    assert.equal(await progress(), 75)
    await p.locator('.item:not(.done) .toggle').first().click()
    await p.waitForFunction(
      () => document.querySelector('.percentage').textContent === '50%',
    )
    assert.equal(await progress(), 50)
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0)
    await p.locator('.item.done .toggle').first().click()
    await p.waitForFunction(
      () => document.querySelector('.percentage').textContent === '25%',
    )
    assert.equal(await progress(), 75)
    await p.waitForSelector('.toast', { state: 'hidden' })
    await p.click('[data-tab=notes]')
    await p.getByText('已整理反馈', { exact: true }).waitFor()
    await shot('notes')
    await p.click('#find')
    await p.fill('#query', '里程碑')
    assert.equal(await p.locator('.result').count(), 1)
    await shot('search')
    await p.click('.result')
    assert.equal(await p.locator('[name=title]').inputValue(), '更新本周进度')
    assert(await p.isChecked('[value=high]'))
    await p.click('.close')
    await p.click('#find')
    await p.fill('#query', '已整理反馈')
    assert.equal(await p.locator('.result').count(), 1)
    await p.click('.close')
    await p.click('#status')
    await shot('pairing')
    const qr = require('qrcode')
    const setTicket = async (host) =>
      p.setInputFiles('#ticket', {
        name: 'qr.png',
        mimeType: 'image/png',
        buffer: await qr.toBuffer('planpilot:1:' + host + ':' + 'a'.repeat(32)),
      })
    await setTicket('8.8.8.8')
    await p.getByText(/没有识别到有效/).waitFor()
    assert.equal(await p.locator('[name=host]').inputValue(), '')
    await setTicket('192.168.1.25')
    await p.getByText(/已识别/).waitFor()
    assert.equal(await p.locator('[name=host]').inputValue(), '192.168.1.25')
    assert.equal(await p.locator('[name=code]').inputValue(), 'a'.repeat(32))
    await p.waitForSelector('[name=host]')
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0)
    await p.click('.close')
    await p.click('.moonGuide')
    await p.click('#seePage')
    assert.match(await p.textContent('.moonReview'), /设计评审/)
    await p.click('.close')
    await p.click('[data-tab=today]')
    await p.click('#pilo')
    await p.click('#seePage')
    await p.click('#quick')
    await p.waitForSelector('.item')
    assert.deepEqual(errors, [])
    console.log(
      'PASS: calendar drag, progress, palettes, persistence, widths, task edit/complete, date scope, notes, Pilo, sync sheet, reduced motion',
    )
  } finally {
    await Promise.all(b.contexts().map((context) => context.close()))
    await b.close()
  }
}
server.listen(0, '127.0.0.1', () =>
  run()
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => {
      server.close()
      server.closeAllConnections?.()
    }),
)
