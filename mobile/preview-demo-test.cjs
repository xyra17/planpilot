const { webkit, chromium } = require('playwright')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
async function test(engine) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome' } : {},
  )
  try {
    const desktop = engine === chromium
    const page = await browser.newPage({
      viewport: desktop
        ? { width: 1120, height: 920 }
        : { width: 393, height: 852 },
      hasTouch: true,
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url())
    })
    page.setDefaultTimeout(4500)
    await page.goto(
      pathToFileURL(__dirname + '/preview/PlanPilot-preview.html').href,
    )
    const app = desktop ? page.frames()[1] : page.mainFrame()
    await app.waitForSelector('.done')
    await app.evaluate(() =>
      Promise.all([...document.images].map((i) => i.decode())),
    )
    await page.screenshot({
      path: 'preview/' + (desktop ? 'demo-desktop' : 'demo-mobile') + '.png',
    })
    if (desktop) {
      for (const key of Object.keys(require('./src/themes.json'))) {
        await page.click('[data-key=' + key + ']')
        await app.waitForSelector('html[data-style=' + key + '] .done')
        await page.waitForSelector('[data-key=' + key + '][aria-pressed=true]')
      }
      await page.click('[data-key=mist]')
      await app.waitForSelector('html[data-style=mist] .done')
    }
    await app.evaluate(() => window.scrollTo(0, 414))
    await app.waitForSelector('.week.pinned')
    await page.waitForTimeout(650)
    if (!desktop) await page.screenshot({ path: 'preview/demo-scroll.png' })
    await app.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(300)
    await app.click('#add')
    await app.click('[data-create=note]')
    await app.fill('input[name=title]', '体验记录')
    await app.fill('textarea', '动效测试')
    await app.click('form .primary')
    await app.getByText('体验记录').waitFor()
    await page.reload()
    const next = desktop ? page.frames()[1] : page.mainFrame()
    await next.waitForSelector('.done')
    await next.click('[data-tab=notes]')
    assert.equal(await next.locator('.note').count(), 3)
    if (desktop) {
      for (const target of ['notes', 'projects', 'detail']) {
        if (target === 'projects') await next.click('[data-tab=projects]')
        if (target === 'detail') await next.click('[data-project=launch]')
        const selector = {
          notes: '.withNotes .note',
          projects: '.withProjects [data-project]',
          detail: '.projectInfo',
        }[target]
        for (const key of Object.keys(require('./src/themes.json'))) {
          await page.click('[data-key=' + key + ']')
          await next.waitForSelector('html[data-style=' + key + '] ' + selector)
        }
      }
    }
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: portable preview, embedded assets, scroll, add, reset, no network',
    )
  } finally {
    await browser.close()
  }
}
test(webkit)
  .then(() => test(chromium))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
