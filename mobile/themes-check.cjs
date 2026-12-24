// A disposable browser profile using only the bundled app and a fixed local day.
const { webkit, chromium, devices } = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const { tmpdir } = require('node:os')
const record = process.argv.includes('--video')

async function run(engine) {
  const iphone = engine === webkit
  const browser = await engine.launch(iphone ? {} : { channel: 'chrome' })
  const videoDir =
    record && iphone ? await fs.mkdtemp(path.join(tmpdir(), 'pp-looks-')) : null
  const viewport = { width: 393, height: 852 }
  try {
    const page = await browser.newPage({
      ...(iphone ? devices['iPhone 15 Pro'] : {}),
      viewport,
      hasTouch: true,
      timezoneId: 'Asia/Shanghai',
      deviceScaleFactor: 2,
    })
    const errors = []
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (
        url.hostname !== 'localhost' ||
        !/^\/(assets\/)?[a-z.-]+$/.test(url.pathname)
      )
        return route.abort()
      return route.fulfill({ path: path.join(__dirname, 'www', url.pathname) })
    })
    await page.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
    await page.goto('http://localhost/index.html')
    await page.waitForSelector('#first')
    const tap = async (selector) => {
      await page.waitForSelector('.sheet.closing', { state: 'detached' })
      await page.locator(selector).first().tap()
    }
    for (const title of [
      '14:00 整理项目笔记',
      '16:30 确认下周排期',
      '10:00 产品评审',
    ]) {
      await tap('#add')
      await tap('[data-create=task]')
      await page.fill('[name=title]', title)
      await tap('form .primary')
      await page.waitForSelector('.sheet', { state: 'detached' })
    }
    await page.reload()
    await page.waitForSelector('.nextUp')
    assert.equal(
      await page.locator('.nextUp .countdown').textContent(),
      '19 分钟后',
    )
    const shot = async (key) => {
      if (!iphone) return
      await page.waitForTimeout(650)
      await page.screenshot({
        path: 'preview/theme-' + key + '.png',
        scale: 'css',
      })
    }
    for (const key of ['mist', 'paper', 'ink', 'rose', 'dots']) {
      await tap('#palette')
      if (key === 'mist') await shot('picker')
      assert.equal(await page.locator('.choice').count(), 5)
      await tap('.choice[data-style=' + key + ']')
      await page.waitForSelector('.sheet', { state: 'detached' })
      await page.reload()
      await page.waitForSelector('html[data-style=' + key + '] .item')
      assert.equal(
        await page
          .locator('.week [aria-pressed=true]')
          .getAttribute('data-date'),
        '2026-12-16',
      )
      assert.deepEqual(
        await page.locator('.details strong').allTextContents(),
        ['产品评审', '整理项目笔记', '确认下周排期'],
      )
      assert.equal(await page.locator('.time').first().textContent(), '10:00')
      await shot(key)
      if (key === 'dots') {
        assert.equal(
          await page.locator('#clock').getAttribute('aria-label'),
          '09:41',
        )
        assert.equal(await page.locator('.ruler i').count(), 3)
        assert.deepEqual(await page.locator('.scale span').allTextContents(), [
          '08:00',
          '10:00',
          '14:00',
          '16:30',
          '20:00',
        ])
        await tap('.scheduleBand')
        assert.deepEqual(
          await page.locator('.sheet .result strong').allTextContents(),
          ['10:00 产品评审', '14:00 整理项目笔记', '16:30 确认下周排期'],
        )
        await tap('.close')
        await page.clock.setFixedTime(new Date('2026-12-16T09:49:00+08:00'))
        await page.evaluate(() =>
          document.dispatchEvent(new Event('visibilitychange')),
        )
        assert.equal(
          await page.locator('#clock').getAttribute('aria-label'),
          '09:49',
        )
        assert.equal(
          await page.locator('.nextUp .countdown').textContent(),
          '11 分钟后',
        )
      }
      await tap('#pilo')
      await tap('#seePage')
      assert.match(await page.textContent('.piloCard'), /产品评审/)
      await tap('.close')
      await tap('[data-date="2026-12-17"]')
      await page.waitForSelector('#first')
      await tap('[data-date="2026-12-16"]')
      await page.waitForSelector('.nextUp')
      await tap('.item .toggle')
      await page.waitForSelector('.done')
      await tap('#palette')
      await tap('[data-level=immersive]')
      await page.waitForSelector('[data-level=immersive]:enabled')
      await tap('.close')
      await page.waitForSelector('.sheet', { state: 'detached' })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForFunction(() => !document.getAnimations().length)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await tap('.done .toggle')
      await page.waitForSelector('.done', { state: 'detached' })
      await tap('#palette')
      await tap('[data-level=flow]')
      await page.waitForSelector('[data-level=flow]:enabled')
      await tap('.close')
    }
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: 5 themes, Pilo, clock and countdown, ordering, persistence, motion and date selection',
    )
    if (videoDir) {
      const clip = await browser.newPage({
        viewport,
        timezoneId: 'Asia/Shanghai',
        hasTouch: true,
        recordVideo: { dir: videoDir, size: viewport },
      })
      await clip.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
      await clip.goto(
        require('node:url').pathToFileURL(
          path.join(__dirname, 'preview/PlanPilot-preview.html'),
        ).href,
      )
      const app = clip.mainFrame()
      const press = async (s, wait = 880) => {
        await app.locator(s).first().tap()
        await clip.waitForTimeout(wait)
      }
      await app.waitForSelector('#pilo')
      await clip.waitForTimeout(1400)
      await press('#meetPilo')
      await press('.close', 500)
      for (const key of ['paper', 'dots', 'ink', 'rose', 'mist']) {
        await press('#palette', 730)
        await press('.choice[data-style=' + key + ']', 1350)
        if (key === 'paper') {
          await press('[data-date="2026-12-18"]', 700)
          await press('[data-date="2026-12-16"]', 670)
        }
        if (key === 'ink') await press('.toggle', 1300)
      }
      const video = clip.video()
      await clip.close()
      execFileSync('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-i',
        await video.path(),
        '-vf',
        'crop=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        'preview/PlanPilot-themes.mp4',
      ])
    }
  } finally {
    await browser.close()
    if (videoDir) await fs.rm(videoDir, { recursive: true, force: true })
  }
}
run(webkit)
  .then(() => run(chromium))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
