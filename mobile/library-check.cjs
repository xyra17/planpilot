const { webkit, chromium } = require('playwright')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const themes = require('./src/themes.json')
async function run(engine) {
  const iphone = engine === webkit
  const browser = await engine.launch(iphone ? {} : { channel: 'chrome' })
  try {
    const height = 852
    const page = await browser.newPage({
      viewport: { width: 393, height },
      deviceScaleFactor: iphone ? 2 : 1,
      hasTouch: true,
      timezoneId: 'Asia/Shanghai',
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
    await page.goto(
      pathToFileURL(__dirname + '/preview/PlanPilot-preview.html').href,
    )
    const app = page.mainFrame()
    const tap = async (s) => {
      await app.waitForSelector('.sheet.closing', { state: 'detached' })
      await app.locator(s).first().click()
    }
    const shot = async (key, tab) => {
      assert.equal(
        await app.locator('header #pilo').count(),
        key === 'mist' ? 1 : 0,
        key + ' ' + tab,
      )
      assert.equal(
        await app.locator('header img[alt="Pilo"]').count(),
        key === 'mist' ? 1 : 0,
      )
      const header = await app
        .locator('.library .hero')
        .evaluate((el) => el.offsetHeight)
      if (key === 'paper' || key === 'ink') assert(header < 175)
      else assert(header < 300)
      if (key === 'dots') {
        const total = {
          projects: '10 项待办',
          detail: '5 项待办',
          notes: '3 条记录',
        }[tab]
        assert.equal(
          await app.getAttribute('.matrixTotal', 'aria-label'),
          total,
        )
        assert.equal(await app.locator('[data-activity]').count(), 7)
      }
      await app.evaluate(async () => {
        // Capture the resting state after the picker has restored keyboard focus.
        if (document.activeElement?.id === 'palette')
          document.activeElement.blur()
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
      const checkHeader = async () => {
        const geometry = await app.locator('header').evaluate((node) => ({
          scroll: node.scrollLeft,
          brand: node.querySelector('.brand').getBoundingClientRect().left,
          palette: node.querySelector('#palette').getBoundingClientRect().right,
          width: innerWidth,
        }))
        assert(
          geometry.scroll === 0 &&
            geometry.brand >= 0 &&
            geometry.palette <= geometry.width,
          key + ' ' + tab + ' header ' + JSON.stringify(geometry),
        )
      }
      await checkHeader()
      if (iphone)
        await page.screenshot({ path: 'preview/' + tab + '-' + key + '.png' })
      for (const width of [320, 375, 430, 393]) {
        await page.setViewportSize({ width, height })
        await checkHeader()
        if (tab === 'notes' && ['mist', 'rose', 'dots'].includes(key)) {
          assert(
            await app.locator('.noteWrap').evaluateAll((rows) =>
              rows.every((row) => {
                const action = row
                  .querySelector('[data-from-note]')
                  .getBoundingClientRect()
                const title = row
                  .querySelector('strong')
                  .getBoundingClientRect()
                return action.height >= 44 && action.bottom <= title.top + 0.1
              }),
            ),
            key + ' task action ' + width,
          )
        }
        assert(
          await app.evaluate(
            (w) =>
              innerWidth === w &&
              document.documentElement.scrollWidth <= innerWidth,
            width,
          ),
          key + ' ' + tab + ' ' + width,
        )
      }
    }
    const choose = async (key, selector) => {
      await tap('#palette')
      await tap('[data-style=' + key + '].choice')
      await app.waitForSelector('.sheet', { state: 'hidden' })
      await app.waitForSelector('html[data-style=' + key + '] ' + selector)
    }
    await tap('[data-tab=projects]')
    await app.waitForSelector('.withProjects')
    for (const key of Object.keys(themes)) {
      await choose(key, '.withProjects .cover')
      const distinctive = {
        mist: '.orbitMeter',
        paper: '.indexTab',
        ink: '.deadlineRail',
        dots: '.matrixCount',
        rose: '.coverMeter',
      }
      await app.locator(distinctive[key]).first().waitFor()
      assert.equal(
        (await app.locator('.coverValue').first().innerText()).replace(
          /\s/g,
          '',
        ),
        '14%',
      )
      if (key === 'rose')
        assert.equal(
          await app
            .locator('.list')
            .evaluate((el) => getComputedStyle(el).borderRadius),
          '30px',
        )
      await shot(key, 'projects')
      if (key === 'mist') {
        await tap('#pilo')
        await tap('#seePage')
        assert.match(
          await app.textContent('.moonReview'),
          /逾期待办.*确认体验测试名单/,
        )
        await tap('#quick')
        assert.equal(await app.inputValue('[name=title]'), '确认体验测试名单')
        await tap('.close')
      }
      if (key === 'dots') {
        await tap('[data-activity="2026-12-17"]')
        assert.equal(await app.locator('.result').count(), 1)
        await tap('.result')
        assert.equal(await app.inputValue('[name=title]'), '更新新版交互说明')
        await tap('.close')
      }
      await tap('[data-project=launch]')
      await app.waitForSelector('.projectInfo')
      await shot(key, 'detail')
      if (key === 'mist') {
        await tap('#pilo')
        await tap('#seePage')
        assert.match(await app.textContent('.moonReview'), /产品体验升级/)
        await tap('.close')
      }
      await tap('#projectsBack')
      await tap('[data-tab=notes]')
      assert.equal(await app.locator('.note').count(), 3)
      assert.equal(
        await app.locator('.noteMeta em').first().textContent(),
        '产品体验升级',
      )
      await choose(key === 'dots' ? 'paper' : 'dots', '.withNotes .note')
      await choose(key, '.withNotes .note')
      if (key === 'ink' || key === 'mist') {
        assert.equal(await app.locator('.dateRail').count(), 3)
        assert.equal(await app.locator('.dateRail b').first().innerText(), '16')
        assert.match(
          await app.locator('.noteMeta').first().innerText(),
          /星期三/,
        )
      }
      if (key === 'rose' || key === 'paper') {
        const fold = await app
          .locator('.noteWrap')
          .first()
          .evaluate((el) => parseFloat(getComputedStyle(el, '::after').width))
        assert(fold >= 20)
      }
      if (key === 'dots') {
        assert.equal(await app.locator('.serial').first().textContent(), '#03')
        assert.match(
          await app
            .locator('.noteWrap')
            .first()
            .evaluate((el) => getComputedStyle(el, '::after').backgroundImage),
          /repeating-linear-gradient/,
        )
      }
      if (key === 'dots') await app.locator('.serial').first().waitFor()
      await shot(key, 'notes')
      if (key === 'mist') {
        await tap('#pilo')
        await tap('#seePage')
        assert.match(
          await app.textContent('.moonReview'),
          /最近的记录.*设计评审/,
        )
        await tap('#quick')
        assert.equal(await app.inputValue('[name=title]'), '设计评审')
        await tap('.close')
      }
      if (key === 'dots') {
        await tap('[data-activity="2026-12-15"]')
        assert.match(await app.textContent('.result'), /协作手册 · 初稿/)
        await tap('.close')
      }
      await tap('[data-from-note=note]')
      assert.equal(await app.inputValue('select'), 'launch')
      await tap('.close')
      await tap('[data-note=kickoff]')
      await tap('[data-reader-edit]')
      assert.equal(await app.inputValue('[name=title]'), '协作手册 · 初稿')
      await tap('.close')
      await tap('[data-tab=projects]')
      console.log(engine.name(), key, 'PASS')
    }
    await page.clock.setFixedTime(new Date('2026-12-31T23:30:00+08:00'))
    await choose('paper', '.withProjects')
    await choose('dots', '.withProjects')
    assert.equal(
      await app.getAttribute('[data-activity]:last-child', 'data-activity'),
      '2027-01-06',
    )
    assert.equal(await app.locator('[data-activity]:enabled').count(), 0)
    assert.equal(
      await app.getAttribute('.matrixTotal', 'aria-label'),
      '0 项待办',
    )
    assert.deepEqual(errors, [])
    if (iphone)
      for (const tab of ['projects', 'notes', 'detail']) {
        const gallery = await browser.newPage({
          viewport: { width: 1660, height: 782 },
        })
        await gallery.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
   body{margin:0;padding:32px 31px;display:flex;gap:22px;justify-content:center;font-family:-apple-system,'PingFang SC',sans-serif;color:#252236;background:#f0eef4}section{width:300px}h2{font-size:21px;letter-spacing:-.5px;font-weight:590;margin:0}img{display:block;margin-top:18px;width:300px;border-radius:24px;box-shadow:0 10px 23px #2f21451c}</style><body>${Object.entries(
     themes,
   )
     .map(
       ([key, [title]]) =>
         '<section><h2>' +
         title +
         '</h2><img src="data:image/png;base64,' +
         fs
           .readFileSync('preview/' + tab + '-' + key + '.png')
           .toString('base64') +
         '"></section>',
     )
     .join('')}</body></html>`)
        await gallery.evaluate(() =>
          Promise.all([...document.images].map((img) => img.decode())),
        )
        await gallery.screenshot({ path: 'preview/PlanPilot-' + tab + '.png' })
        await gallery.close()
      }
  } finally {
    await browser.close()
  }
}
run(webkit)
  .then(() => run(chromium))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
