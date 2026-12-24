const { webkit, chromium } = require('playwright')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { join, extname } = require('node:path')
const assert = require('node:assert/strict')
const server = createServer(async (req, res) => {
  const f = req.url === '/' ? '/index.html' : req.url
  try {
    if (!/^\/(assets\/)?[a-z.-]+$/.test(f)) throw Error()
    const data = await readFile(join(__dirname, 'www', f))
    res.setHeader(
      'content-type',
      {
        '.css': 'text/css',
        '.js': 'text/javascript',
        '.html': 'text/html',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp',
      }[extname(f)],
    )
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end()
  }
})
async function run(engine) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome' } : {},
  )
  try {
    const p = await browser.newPage({
      viewport: { width: 375, height: 812 },
      timezoneId: 'Asia/Shanghai',
      hasTouch: true,
    })
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(4500)
    await p.clock.setFixedTime(new Date('2026-12-31T23:10:00+08:00'))
    await p.goto('http://127.0.0.1:' + server.address().port)
    const click = async (s) => {
      await p.waitForSelector('.sheet.closing', { state: 'detached' })
      await p.locator(s).first().click()
    }
    const submit = async () => {
      await click('form .primary')
      await p.waitForSelector('.sheet', { state: 'hidden' })
    }
    const title = (t) => p.fill('[name=title]', t)
    const tab = (t) => click('[data-tab=' + t + ']')
    await click('#month')
    await click('#nextMonth')
    assert.equal(await p.textContent('.monthHead strong'), '2027年 1月')
    await click('[data-day="2027-01-02"]')
    await click('#first')
    assert.equal(await p.inputValue('[name=date]'), '2027-01-02')
    await click('[data-quick="2027-01-04"]')
    assert.equal(await p.inputValue('[name=date]'), '2027-01-04')
    await click('.close')
    await tab('projects')
    await click('[data-new-project]')
    await title('发布项目 & 验收')
    await p.fill('[name=date]', '2026-12-29')
    await click('form .primary')
    await p.getByText('新的截止日期不能早于今天').waitFor()
    await p.fill('[name=date]', '2027-01-15')
    await submit()
    await click('[data-add-child=task]')
    const goal = await p.inputValue('[name=goal]')
    assert(goal)
    await title('评审交互')
    await p.check('[value=high]')
    await p.fill('[name=date]', '2026-12-30')
    await submit()
    await click('[data-add-child=note]')
    assert.equal(await p.inputValue('[name=goal]'), goal)
    await title('原记录')
    await p.fill('textarea', '保留文本 <b> & "')
    await submit()
    await click('[data-from-note]')
    assert.equal(await p.inputValue('[name=title]'), '原记录')
    assert.equal(await p.inputValue('textarea'), '保留文本 <b> & "')
    assert.equal(await p.inputValue('[name=goal]'), goal)
    await title('从记录跟进')
    await click('[data-quick="2027-01-01"]')
    await submit()
    assert.equal(await p.locator('.item').count(), 2)
    assert.equal(await p.locator('.note').count(), 1)
    await click('.projectHead [data-edit]')
    await p.check('[name=done]')
    await click('form .primary')
    await p.getByText('请先完成项目下的待办。').waitFor()
    await click('.close')
    await p.reload()
    await p.waitForSelector('#scope')
    assert.match(await p.textContent('.lateCount'), /1 项逾期/)
    await click('.lateCount')
    assert.equal(
      await p.getAttribute('[data-filter=late]', 'aria-pressed'),
      'true',
    )
    assert.equal(await p.locator('.item').count(), 1)
    await click('[data-filter=soon]')
    assert.match(await p.textContent('.item'), /从记录跟进/)
    await click('[data-filter=high]')
    assert.match(await p.textContent('.item'), /评审交互/)
    await p.locator('.details').press('ArrowLeft')
    await click('[data-action=date]')
    await click('[data-quick="2026-12-31"]')
    await submit()
    await click('[data-filter=late]')
    await p.getByText('没有逾期任务').waitFor()
    await tab('projects')
    await click('[data-project]')
    assert.match(await p.textContent('.projectInfo'), /发布项目 & 验收/)
    await click('.item:not(.done) .toggle')
    await p.waitForSelector('.item.done')
    await click('.item:not(.done) .toggle')
    await p.waitForFunction(
      () => document.querySelectorAll('.item.done').length === 2,
    )
    await click('.projectHead [data-edit]')
    await title('已验收')
    await p.check('[name=done]')
    await submit()
    await p.reload()
    await click('#find')
    await p.fill('#query', '已验收')
    assert.equal(await p.locator('.result').count(), 4)
    await click('.result:has-text("已验收")')
    await p.waitForSelector('.projectInfo')
    assert.equal(await p.locator('[data-add-child=task]').count(), 0)
    const state = await p.context().storageState({ indexedDB: true })
    const data = state.origins[0].indexedDB[0].stores[0].records[0].value
    assert.equal(Object.keys(data.pending).length, 4)
    assert.equal(
      Object.values(data.pending).filter((x) => x.item.goal === goal).length,
      3,
    )
    assert(data.pending[goal].item.done)
    await tab('notes')
    assert.equal(await p.textContent('.note span'), '保留文本 <b> & "')
    for (const style of ['ink', 'paper', 'rose', 'dots', 'mist']) {
      await click('#palette')
      await click('.choice[data-style=' + style + ']')
      await p.waitForSelector('.sheet', { state: 'hidden' })
      for (const width of [320, 375, 1150]) {
        await p.setViewportSize({ width, height: 740 })
        await tab('projects')
        await click('[data-project]')
        assert(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        await tab('today')
        await click('#month')
        assert(
          await p.evaluate(
            () =>
              document.querySelector('.sheet section').scrollWidth <=
              Math.min(innerWidth, 540),
          ),
        )
        await click('.close')
      }
    }
    await tab('projects')
    await click('[data-project]')
    await require('./tests/project-sync.cjs')(p)
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      'PASS: calendar year boundary, projects, linked items, note preservation, quick dates, filters, offline queue, reload, widths and themes',
    )
  } finally {
    await Promise.all(browser.contexts().map((context) => context.close()))
    await browser.close()
  }
}
server.listen(0, '127.0.0.1', () =>
  run(webkit)
    .then(() => run(chromium))
    .catch((e) => {
      console.error(e)
      process.exitCode = 1
    })
    .finally(() => {
      server.close()
      server.closeAllConnections?.()
    }),
)
