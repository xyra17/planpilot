const { webkit, chromium } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const scenes = require('./src/scenes.json')
const viewport = { width: 393, height: 852 }
const preview = pathToFileURL(
  path.resolve('preview/PlanPilot-preview.html'),
).href
const dest = path.resolve('preview/glass')
fs.mkdirSync(dest, { recursive: true })

async function gallery(browser, name, labels) {
  const slides = Object.entries(labels)
  const width = slides.length === 3 ? 332 : 295
  const gap = 22
  const page = await browser.newPage({
    viewport: {
      width: slides.length * (width + gap) + 60 - gap,
      height: Math.ceil((width * viewport.height) / viewport.width) + 102,
    },
  })
  const contents = slides
    .map(([key, title]) => {
      const src = fs
        .readFileSync(path.join(dest, key + '.png'))
        .toString('base64')
      return (
        '<section><h2>' +
        title +
        '</h2><img src="data:image/png;base64,' +
        src +
        '"></section>'
      )
    })
    .join('')
  await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    body{box-sizing:border-box;min-height:100vh;margin:0;padding:24px 30px 0;display:flex;gap:${gap}px;background:linear-gradient(135deg,#f8f6fc,#eae6f4);font-family:-apple-system,"PingFang SC",sans-serif;color:#282339}
    h2{font-size:19px;line-height:26px;margin:0 0 15px 4px;font-weight:580}
    img{display:block;width:${width}px;border-radius:26px;box-shadow:0 10px 24px #271b481c}
    </style><body>${contents}</body></html>`)
  await page.evaluate(() =>
    Promise.all([...document.images].map((i) => i.decode())),
  )
  await page.screenshot({ path: path.join(dest, name + '.png') })
  await page.close()
}

async function check(engine) {
  const iphone = engine === webkit
  const browser = await engine.launch(iphone ? {} : { channel: 'chrome' })
  try {
    const page = await browser.newPage({
      viewport,
      deviceScaleFactor: iphone ? 2 : 1,
      hasTouch: true,
      timezoneId: 'Asia/Shanghai',
      reducedMotion: 'reduce',
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5500)
    let fail = false
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (
        url.hostname !== 'localhost' ||
        !/^\/(assets\/)?[a-z.-]+$/.test(url.pathname)
      )
        return route.abort()
      if (fail && url.pathname === '/assets/boat.webp') return route.abort()
      return route.fulfill({ path: path.join(__dirname, 'www', url.pathname) })
    })
    await page.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
    await page.goto('http://localhost/index.html')
    const tap = async (s) => page.locator(s).first().tap()
    const closed = async () =>
      page.waitForSelector('.sheet', { state: 'detached' })
    const pick = async (k) => {
      await tap('#palette')
      assert.equal(await page.locator('.look[aria-pressed=true]').count(), 1)
      await tap('.look[data-art=' + k + ']')
      await closed()
      await page.waitForSelector('html[data-scene=' + k + ']')
    }
    const shot = async (name) => {
      if (!iphone) return
      await page.evaluate(async () => {
        document.activeElement.blur()
        await Promise.all([...document.images].map((i) => i.decode()))
        await document.fonts.ready
      })
      await page.waitForTimeout(160)
      await page.screenshot({ path: path.join(dest, name + '.png') })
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
      await closed()
    }
    await page.waitForSelector('.nextUp')
    fail = true
    await tap('#palette')
    await tap('[data-art=boat]')
    await page.getByText('未能应用外观，请重试').waitFor()
    assert.equal(await page.getAttribute('html', 'data-scene'), 'moon')
    await tap('.close')
    await closed()
    fail = false
    await page.reload()
    for (const [theme, variants] of Object.entries(scenes)) {
      for (const key of Object.keys(variants)) {
        await pick(key)
        await page.reload()
        await page.waitForSelector(
          'html[data-style=' + theme + '][data-scene=' + key + '] .nextUp',
        )
        assert.equal(await page.locator('.item').count(), 3)
        const bg = await page.evaluate(
          (theme) =>
            theme === 'mist'
              ? getComputedStyle(document.querySelector('.scenery'))
                  .backgroundImage
              : getComputedStyle(document.querySelector('.app'), '::after')
                  .backgroundImage,
          theme,
        )
        assert(bg.includes(key + '.webp'), key + ': ' + bg)
        if (theme === 'mist') {
          const brand = page.locator('.top .brand')
          assert(await brand.isVisible())
          assert.equal(await brand.innerText(), 'PlanPilot')
          assert.equal(
            await page.getAttribute('#month time', 'datetime'),
            '2026-12-16',
          )
          assert.equal(await page.innerText('#status'), '')
          assert.match(
            await page.getAttribute('#status', 'aria-label'),
            /离线使用/,
          )
          for (const width of [320, 375, 430, 393]) {
            await page.setViewportSize({
              width,
              height: width === 320 ? 640 : 852,
            })
            const bubble = await page.locator('#meetPilo').boundingBox()
            assert(bubble.width >= 44 && bubble.height >= 44)
            assert(bubble.x > width / 2 && bubble.x + bubble.width <= width)
            await tap('#meetPilo')
            await page.waitForSelector('.pilotSheet #question')
            await tap('.close')
            await closed()
          }
          await tap('#month time')
          await page.waitForSelector('.monthHead')
          await tap('[data-day="2026-12-17"]')
          await closed()
          await page.waitForSelector('time[datetime="2026-12-17"]')
          await tap('[data-tab=today]')
          await page.waitForSelector('time[datetime="2026-12-16"]')
        }
        await shot(key)
        if (['boat', 'water'].includes(key)) {
          await tap('#palette')
          await shot(key + '-picker')
          for (const width of [320, 375, 430, 393]) {
            await page.setViewportSize({
              width,
              height: width === 320 ? 640 : 852,
            })
            assert(
              await page.evaluate(() => {
                const s = document.querySelector('.appearance section')
                return (
                  s.scrollWidth <= s.clientWidth + 1 &&
                  Array.from(s.querySelectorAll('.look')).every(
                    (el) => el.offsetWidth >= 44 && el.offsetHeight >= 44,
                  )
                )
              }),
            )
          }
          await tap('.close')
          await closed()
        }
        await tap('#pilo')
        await page.waitForSelector('.pilotSheet #question')
        await tap('.close')
        await closed()
        for (const tab of ['projects', 'notes']) {
          await tap('[data-tab=' + tab + ']')
          await page.waitForSelector('.library')
          assert.equal(await page.getAttribute('html', 'data-scene'), key)
          if (theme === 'mist') {
            assert.equal(await page.locator('#pilo').count(), 1)
            await tap('#pilo')
            await page.waitForSelector('.pilotSheet #question')
            await tap('.close')
            await closed()
          }
        }
        await tap('[data-tab=today]')
      }
    }
    await tap('#palette')
    await tap('.choice[data-style=paper]')
    await closed()
    assert.equal(await page.getAttribute('html', 'data-scene'), null)
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--scene'),
      ),
      '',
    )
    // A decoded image must not override the last saved theme on a storage error.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        IDBObjectStore.prototype.put = put
        const request = put.apply(this, args)
        this.transaction.abort()
        return request
      }
    })
    await tap('#palette')
    await tap('[data-art=boat]')
    await page.getByText('未能应用外观，请重试').waitFor()
    assert.equal(await page.getAttribute('html', 'data-style'), 'paper')
    assert.equal(await page.getAttribute('html', 'data-scene'), null)
    await page.reload()
    await page.waitForSelector('html[data-style=paper] .nextUp')
    await pick('boat')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await tap('#palette')
    await tap('[data-level=immersive]')
    await page.waitForSelector('[data-level=immersive]:enabled')
    await tap('.close')
    await closed()
    await page.waitForFunction(() =>
      document.getAnimations().some((a) => a.animationName === 'sceneLight'),
    )
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => !document.getAnimations().length)
    const desktop = await browser.newPage({
      viewport: { width: 1120, height: 890 },
      reducedMotion: 'reduce',
      timezoneId: 'Asia/Shanghai',
    })
    desktop.setDefaultTimeout(6000)
    desktop.on('pageerror', (e) => errors.push(e.message))
    desktop.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push(r.url())
    })
    await desktop.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
    await desktop.goto(preview)
    const app = desktop.frames()[1]
    await desktop.click('[data-art=book]')
    await app.waitForSelector('html[data-scene=book] .nextUp')
    await app.click('[data-tab=notes]')
    await desktop.click('[data-key=rose]')
    await desktop.click('[data-art=rain]')
    await app.waitForSelector('html[data-scene=rain] .note')
    await desktop.click('[data-key=mist]')
    await app.waitForSelector('html[data-scene=book] .note')
    await app.click('#palette')
    await app.click('[data-art=boat]')
    await app.waitForSelector('.sheet', { state: 'detached' })
    await desktop.waitForSelector('[data-art=boat][aria-pressed=true]')
    await app.click('[data-tab=projects]')
    await app.click('[data-project=launch]')
    await desktop.click('[data-key=rose]')
    await app.waitForSelector('html[data-scene=rain] .projectInfo')
    await desktop.click('[data-key=mist]')
    await app.waitForSelector('html[data-scene=boat] .projectInfo')
    await app.click('[data-tab=today]')
    await desktop.waitForTimeout(300)
    if (iphone)
      await desktop.screenshot({ path: path.join(dest, 'desktop.png') })
    assert.deepEqual(errors, [])
    if (iphone) {
      await gallery(browser, 'PlanPilot-glass', {
        boat: '琉璃灯舟',
        'water-picker': '切换场景',
        water: '云上水院',
      })
      for (const [theme, variants] of Object.entries(scenes))
        await gallery(browser, theme, variants)
    }
    console.log(
      engine.name(),
      'PASS: 8 scenes, failed image rollback, offline reload, Pilo, tabs, picker widths, reduced motion and desktop preview',
    )
  } finally {
    await browser.close()
  }
}
check(webkit)
  .then(() => check(chromium))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
