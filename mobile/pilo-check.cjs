// Run the actual app against an isolated browser and a stub iPhone plugin.
// The native setup dialog never passes a key to the web view.
const { webkit, chromium } = require('playwright')
const path = require('node:path')
const assert = require('node:assert/strict')
async function run(engine) {
  const b = await engine.launch(engine === webkit ? {} : { channel: 'chrome' })
  const p = await b.newPage({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    timezoneId: 'Asia/Shanghai',
    deviceScaleFactor: 2,
  })
  try {
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(5500)
    await p.clock.setFixedTime(new Date('2026-12-16T09:41:00+08:00'))
    await p.route('**/*', (r) => {
      const url = new URL(r.request().url())
      if (
        url.hostname !== 'localhost' ||
        !/^\/(assets\/)?[a-z.-]+$/.test(url.pathname)
      ) {
        errors.push(url.hostname)
        return r.abort()
      }
      return r.fulfill({ path: path.join(__dirname, 'www', url.pathname) })
    })
    await p.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'ios' }
      window.calls = []
      window.Capacitor = {
        PluginHeaders: [
          {
            name: 'PiloCloud',
            methods: ['ask', 'cancel', 'status', 'configure'].map((name) => ({
              name,
              rtype: 'promise',
            })),
          },
        ],
        nativePromise: async (name, method, input) => {
          if (name !== 'PiloCloud') return {}
          window.calls.push({ method, input })
          if (method === 'status') return { ready: !!window.ready }
          if (method === 'configure') {
            window.ready = true
            return { ready: true }
          }
          if (method === 'cancel') return {}
          if (input.question === '测试失败') throw Error('暂时无法回答')
          if (input.question === '稍等')
            await new Promise((r) => setTimeout(r, 950))
          return { answer: '收到 ' + input.question }
        },
      }
    })
    await p.goto('http://localhost/index.html')
    await p.addStyleTag({ content: 'html{--safe-top:59px;--safe-bottom:34px}' })
    const tap = async (sel) => {
      await p.waitForSelector('.closing', { state: 'detached' })
      await p.locator(sel).first().click()
    }
    for (const title of [
      '10:00 产品评审',
      '14:00 整理项目笔记',
      '16:30 确认下周排期',
    ]) {
      await tap('#add')
      await tap('[data-create=task]')
      await p.fill('[name=title]', title)
      await tap('form .primary')
    }
    await tap('#meetPilo')
    await p.waitForSelector('#setupRoute')
    assert.match(await p.innerText('#pickModel'), /iPhone 直连/)
    await tap('#setupRoute')
    await p.waitForSelector('#setupRoute', { state: 'hidden' })
    await p.waitForSelector('.toast', { state: 'detached' })
    await tap('.close')
    await tap('#meetPilo')
    await p.waitForSelector('#setupRoute', { state: 'hidden' })
    await p.waitForTimeout(420)
    assert.equal(
      await p.locator('.piloCard:visible, #newChat:visible').count(),
      0,
    )
    if (engine === webkit) await p.screenshot({ path: 'preview/Pilo-home.png' })
    await tap('#pickModel')
    assert.equal(await p.locator('[data-route]').count(), 3)
    if (engine === webkit) {
      await p.waitForTimeout(500)
      await p.screenshot({ path: 'preview/Pilo-models.png' })
    }
    await tap('#pickModel')
    assert.equal(await p.locator('[data-starter]:visible').count(), 0)
    await tap('#showStarters')
    assert.equal(await p.locator('[data-starter]:visible').count(), 6)
    if (engine === webkit)
      await p.screenshot({ path: 'preview/Pilo-shortcuts.png' })
    await tap('[data-starter="3"]')
    assert.match(await p.inputValue('#question'), /逾期/)
    await tap('#seePage')
    assert.match(await p.textContent('.pilotSnapshot'), /已逾期/)
    assert(!(await p.textContent('.pilotSnapshot')).includes('产品评审'))
    await tap('#backToChat')
    await tap('#showStarters')
    await tap('[data-starter="0"]')
    assert.match(await p.inputValue('#question'), /优先级/)
    assert.equal(await p.locator('[data-starter]:visible').count(), 0)
    await tap('#seePage')
    assert.match(await p.textContent('.pilotSnapshot'), /产品评审/)
    await tap('#attachPage')
    await p.waitForTimeout(300)
    if (engine === webkit)
      await p.screenshot({ path: 'preview/Pilo-question.png' })
    assert.equal(
      await p.evaluate(
        () => window.calls.filter((c) => c.method === 'ask').length,
      ),
      0,
    )
    await tap('#ask')
    await p.waitForSelector('.pilotReply')
    const sent = await p.evaluate(
      () => window.calls.find((c) => c.method === 'ask').input,
    )
    assert.match(sent.context, /产品评审/)
    assert.deepEqual(Object.keys(sent).sort(), [
      'context',
      'history',
      'id',
      'question',
    ])
    await tap('#seePage')
    await tap('#attachPage')
    assert.equal(await p.locator('.pilotReply').count(), 0)
    await p.context().setOffline(true)
    await p.fill('#question', '离线草稿')
    await tap('#ask')
    await p.getByText(/当前离线/).waitFor()
    assert.equal(await p.inputValue('#question'), '离线草稿')
    await p.context().setOffline(false)
    await p.waitForFunction(() => navigator.onLine)
    await p.fill('#question', '测试失败')
    await tap('#ask')
    await p.getByText('暂时无法回答').waitFor()
    assert.equal(await p.inputValue('#question'), '测试失败')
    await p.fill('#question', '稍等')
    await tap('#ask')
    await tap('#ask[aria-label="停止等待"]')
    await p.fill('#question', '普通问题')
    await tap('#ask')
    await p.waitForSelector('.pilotReply')
    await p.waitForTimeout(1050)
    assert.equal(await p.innerText('.pilotReply p'), '收到 普通问题')
    assert.equal(
      await p.evaluate(
        () => window.calls.filter((c) => c.method === 'cancel').length,
      ),
      1,
    )
    await tap('.close')
    await tap('[data-date="2026-12-17"]')
    await tap('#pilo')
    assert.equal(await p.locator('.pilotReply').count(), 0)
    await tap('#seePage')
    assert(!(await p.innerText('.pilotSnapshot')).includes('产品评审'))
    await tap('#backToChat')
    await tap('.close')
    await tap('[data-tab=today]')
    await tap('#pilo')
    await p.waitForSelector('.pilotReply')
    p.once('dialog', (d) => d.accept())
    await tap('#newChat')
    assert.equal(await p.locator('.pilotReply').count(), 0)
    for (const [width, height] of [
      [320, 568],
      [375, 385],
      [440, 956],
    ]) {
      await p.setViewportSize({ width, height })
      assert(
        await p.evaluate(() => {
          const box = (s) => document.querySelector(s).getBoundingClientRect()
          return (
            box('#ask').right <= innerWidth &&
            box('#ask').bottom <= innerHeight &&
            box('#question').width > 140 &&
            box('.pilotHead').width <= innerWidth &&
            box('.pilotHead .close').right <= innerWidth
          )
        }),
        width + 'x' + height,
      )
    }
    await tap('.close')
    const before = await p.evaluate(
      () => window.calls.filter((c) => c.method === 'ask').length,
    )
    for (const [tab, label] of [
      ['today', '排优先级'],
      ['projects', '跟进顺序'],
      ['notes', '提炼待办'],
    ]) {
      await tap('[data-tab=' + tab + ']')
      await tap('#pilo')
      const drafts = new Set()
      for (let i = 0; i < 6; i++) {
        await tap('#showStarters')
        assert.equal(
          (await p.locator('[data-starter] span').first().textContent()).trim(),
          label,
        )
        await tap('[data-starter="' + i + '"]')
        const draft = await p.inputValue('#question')
        assert(
          draft && !draft.includes('\n'),
          tab + ' starter should replace previous suggestion',
        )
        drafts.add(draft)
      }
      assert.equal(drafts.size, 6)
      await tap('.close')
    }
    assert.equal(
      await p.evaluate(
        () => window.calls.filter((c) => c.method === 'ask').length,
      ),
      before,
    )
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: simulated iOS setup, consent, context, failure, cancellation, stale answers, date isolation, keyboard layout, 18 contextual shortcuts',
    )
  } finally {
    await b.close()
  }
}
run(webkit)
  .then(() => run(chromium))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
