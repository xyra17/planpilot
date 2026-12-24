const { webkit } = require('playwright')
const { pathToFileURL } = require('node:url')
const { execFileSync } = require('node:child_process')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')
async function run() {
  const dir = await mkdtemp(join(tmpdir(), 'pp-planning-'))
  const b = await webkit.launch()
  try {
    const viewport = { width: 390, height: 844 }
    const p = await b.newPage({
      viewport,
      deviceScaleFactor: 2,
      timezoneId: 'Asia/Shanghai',
      hasTouch: true,
      recordVideo: { dir, size: viewport },
    })
    p.setDefaultTimeout(4800)
    await p.goto(
      pathToFileURL(__dirname + '/preview/PlanPilot-preview.html').href,
    )
    const a = p.mainFrame()
    const shot = async (name) => {
      if (name)
        await p.screenshot({
          scale: 'css',
          path: 'preview/iphone-' + name + '.png',
        })
    }
    const tap = async (s, name, wait = 900) => {
      await a.locator(s).first().tap()
      await p.waitForTimeout(Math.min(480, wait))
      await shot(name)
      if (wait > 480) await p.waitForTimeout(wait - 480)
    }
    await a.waitForSelector('#month')
    await p.waitForTimeout(850)
    await tap('#month', 'month', 1500)
    await tap('#nextMonth', null, 650)
    await tap('#currentDay')
    await tap('#scope')
    await tap('[data-filter=late]', 'late', 1100)
    await tap('[data-filter=high]', 'high', 1050)
    await tap('[data-tab=projects]', 'projects', 1600)
    await tap('[data-project=launch]', 'project-detail', 1400)
    await tap('[data-add-child=task]', 'project-task', 1050)
    await tap('.close')
    await tap('[data-tab=notes]', 'notes-convert')
    await tap('[data-from-note]', 'convert', 1160)
    await tap('[data-quick]:nth-child(2)')
    assert.equal(await a.inputValue('select'), 'launch')
    await tap('form .primary', null, 1550)
    await tap('[data-tab=projects]')
    await tap('#palette')
    await tap('[data-style=ink].choice', 'projects-ink', 1150)
    await p.context().close()
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-i',
      await p.video().path(),
      '-ss',
      '0.28',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-crf',
      '16',
      '-movflags',
      '+faststart',
      'preview/iphone-planning.mp4',
    ])
  } finally {
    await b.close()
    await rm(dir, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
