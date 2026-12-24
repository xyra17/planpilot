const { chromium, webkit } = require('playwright')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const archive = 'release/PlanPilot-paper-ink.zip'
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-journal-test-'))
const url = (file) => pathToFileURL(path.resolve(file)).href

async function check(engine) {
  const browser = await engine.launch(
    engine === webkit ? {} : { channel: 'chrome' },
  )
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 850 },
    })
    await page.route(/^https?:/, (route) => route.abort())
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url())
    })
    await page.goto(url('preview/PlanPilot-paper-ink.html'))
    const layers = page.locator('.layer')
    assert.equal(await layers.count(), 8)
    const geometry = async () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll('.palette'),
          (el) => el.getBoundingClientRect().top,
        ),
      )
    const tops = await geometry()
    assert.equal(tops[0], tops[1])
    if (engine === webkit)
      await page.screenshot({
        path: 'preview/PlanPilot-paper-ink.png',
        fullPage: true,
      })
    const probe = () =>
      page.evaluate(() => {
        const css = (q, p) => getComputedStyle(document.querySelector(q), p)
        return [
          css('.noteWrap', '::before').backgroundImage,
          css('.note').backgroundImage,
          css('.note span').backgroundImage,
          css('.noteWrap', '::after').width,
          css('[data-style=ink] .scenery').backgroundImage,
          css('.dateRail').borderRightColor,
          css('.dateRail', '::after').boxShadow,
          css('.dateRail', '::after').animationName,
        ]
      })
    const baseline = await probe()
    assert.equal(baseline[3], '23px')
    assert.equal(baseline[7], 'glimmer')
    for (let i = 0; i < 8; i++) {
      await layers.nth(i).click()
      assert.equal(await layers.nth(i).getAttribute('aria-pressed'), 'false')
      const result = await probe()
      assert.notEqual(result[i], baseline[i], 'layer ' + i)
      assert.deepEqual(result.slice(i + 1), baseline.slice(i + 1))
    }
    await page.click('[data-view=original]')
    assert.equal(await page.locator('figure:visible').count(), 2)
    assert(
      await page.evaluate(() =>
        Array.from(document.images).every((i) => i.naturalWidth > 0),
      ),
    )
    await page.click('[data-view=live]')
    await page.click('.reset')
    assert.deepEqual(await probe(), baseline)
    await page.locator('.palette button').first().click()
    await page.waitForFunction(() => /已复制|已选中/.test(document.querySelector('output').textContent))
    assert.match(await page.innerText('output'), /已复制 #FAF7F5|已选中色值/)
    await page.locator('.note').first().click()
    assert.match(await page.locator('.caption').first().innerText(), /19px/)
    await page.locator('[data-from-note]').last().click()
    assert.match(await page.locator('.caption').last().innerText(), /44px/)
    for (const width of [320, 375, 393, 430, 821, 1024]) {
      await page.setViewportSize({ width, height: 812 })
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      )
      if (width > 820) {
        const [a, b] = await geometry()
        assert.equal(a, b)
      }
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForSelector('.layer:disabled')
    assert.equal((await probe())[7], 'none')
    await page.goto(url(path.join(temp, 'example.html')))
    await page.waitForSelector('.dateRail')
    assert.equal(await page.locator('.note strong').innerText(), '设计评审')
    assert.equal(
      await page
        .locator('.dateRail')
        .evaluate((el) => getComputedStyle(el).width),
      '61px',
    )
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: offline, eight layers, colors, original pages, reset, layout, reduced motion, ZIP example',
    )
  } finally {
    await browser.close()
  }
}
;(async () => {
  try {
    execFileSync('unzip', ['-q', archive, '-d', temp])
    const example = fs
      .readFileSync(path.join(temp, 'README.md'), 'utf8')
      .split('```html')[1]
      .split('```')[0]
    fs.writeFileSync(
      path.join(temp, 'example.html'),
      '<!doctype html><meta charset="utf-8">' + example,
    )
    await check(webkit)
    await check(chromium)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
