const { webkit, chromium } = require('playwright')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

async function run(engine) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome' } : {},
  )
  try {
    const page = await browser.newPage({
      viewport: { width: 375, height: 530 },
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
    await page.waitForSelector('.week')
    await page.addStyleTag({
      content: 'html { --safe-top: 59px; --safe-bottom: 34px; }',
    })
    // Exercise interruptions synchronously, before Playwright waits for stability.
    const states = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const click = (s) => q(s).click()
      const running = (id) => document.getAnimations().some((a) => a.id === id)
      const stored = () => window.dispatchEvent(new Event('stored'))
      const week = q('.week'),
        nav = q('.bottom'),
        hero = q('.hero'),
        scene = q('.scenery')
      const result = {}
      click('#add')
      stored()
      result.menu = !q('#createMenu').hidden && hero === q('.hero')
      click('#dismissCreate')
      for (const index of [0, 6, 3, 2])
        week.querySelectorAll('button')[index].click()
      stored()
      result.week =
        q('.week') === week &&
        q('.week [aria-pressed=true]').dataset.date === '2026-12-16'
      click('#month')
      result.calendar = running('calendar-expand')
      click('.sheet .close')
      for (const tab of ['projects', 'notes', 'today', 'projects'])
        click('[data-tab=' + tab + ']')
      const scenery = getComputedStyle(scene)
      result.safeArea =
        q('.top').getBoundingClientRect().top >= 59 &&
        q('.bottom').getBoundingClientRect().bottom <= innerHeight - 34 &&
        (scenery.maskImage || scenery.webkitMaskImage).includes('36px')
      result.shell =
        nav === q('.bottom') &&
        scene === q('.scenery') &&
        q('[aria-current=true]').dataset.tab === 'projects'
      scrollTo(0, 100)
      const y = scrollY
      click('[data-project=team]')
      result.open =
        running('project-travel') &&
        scrollY === 0 &&
        document.activeElement === q('#projectsBack')
      click('#projectsBack')
      result.back =
        running('project-travel') &&
        y > 0 &&
        Math.abs(scrollY - y) < 1 &&
        document.activeElement === q('[data-project=team]')
      click('[data-tab=notes]')
      click('[data-note=note]')
      result.journal =
        running('journal-expand') &&
        document.querySelectorAll('.sheet').length === 1
      click('[data-reader-edit]')
      const body = q('textarea')
      body.focus()
      body.value = '临时草稿保留'
      body.setSelectionRange(2, 4)
      stored()
      result.draft =
        document.activeElement === body &&
        q('textarea').value === '临时草稿保留' &&
        body.selectionStart === 2 &&
        body.selectionEnd === 4
      click('.sheet .close')
      click('[data-tab=today]')
      return result
    })
    for (const [key, ok] of Object.entries(states))
      assert(ok, key + ' ' + JSON.stringify(states))
    await page.waitForSelector('.sheet', { state: 'detached' })
    const metrics = () =>
      page.evaluate(() =>
        ['.week', '.tabs', '#add'].map((s) => {
          const { left, width, height, top } = document
            .querySelector(s)
            .getBoundingClientRect()
          return [left, width, height, s === '.week' ? 0 : top]
        }),
      )
    const atTop = await metrics()
    await page.evaluate(() => scrollTo(0, 390))
    await page.waitForSelector('.week.pinned')
    assert.deepEqual(await metrics(), atTop)
    await page.evaluate(() => {
      scrollTo(0, 0)
      const toggle = document.querySelector('[data-task=demo-0]')
      toggle.click()
      toggle.click()
    })
    await page.waitForSelector('.item.done [data-task=demo-0]')
    assert.equal(await page.textContent('.percentage'), '33%')
    await page.waitForSelector('.rollingValue[data-before]', {
      state: 'detached',
    })
    await page.evaluate(() => document.querySelector('#month').click())
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(
      () => !document.getAnimations().some((a) => a.id === 'calendar-expand'),
    )
    await page.evaluate(() => document.querySelector('.sheet .close').click())
    assert.equal(await page.locator('.sheet').count(), 0)
    await page.evaluate(() => {
      for (const s of [
        '[data-tab=projects]',
        '[data-project=launch]',
        '#projectsBack',
        '[data-tab=notes]',
        '[data-note=note]',
      ])
        document.querySelector(s).click()
      document.querySelector('[data-reader-edit]').click()
    })
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
    assert.equal(await page.inputValue('[name=title]'), '设计评审')
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: interrupted navigation, retained scroll/focus, sheets, refresh, sticky geometry, double tap, reduced motion',
    )
  } finally {
    await browser.close()
  }
}
;(async () => {
  for (const engine of [webkit, chromium]) await run(engine)
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
