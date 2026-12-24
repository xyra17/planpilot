const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')
const read = (file) => fs.readFileSync(file, 'utf8')
const data = (file, format) =>
  'data:image/' + format + ';base64,' + fs.readFileSync(file).toString('base64')
const bundle = (entry, globalName) =>
  buildSync({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName,
    write: false,
    minify: true,
    target: ['safari14', 'chrome90'],
  }).outputFiles[0].text
const originals = Object.fromEntries(
  ['paper', 'ink'].map((key) => [
    key,
    data('preview/notes-' + key + '.png', 'png'),
  ]),
)
const css = ['journal/base.css', 'www/journal.css', 'journal/board.css']
  .map(read)
  .join('\n')
  .replace(
    /url\(assets\/([\w.-]+)\)/g,
    (_, file) =>
      'url(' +
      data('www/assets/' + file, file.endsWith('svg') ? 'svg+xml' : 'webp') +
      ')',
  )
const demo = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>PlanPilot · 折页与暮光</title>
<style>${css}</style></head><body>
<header><div class="wordmark">PlanPilot<h1>记录样式</h1></div>
<div class="toolbar"><div class="modes" role="group" aria-label="预览方式"><button data-view="live" aria-pressed="true">元素拆解</button><button data-view="original" aria-pressed="false">原页对照</button></div>
<button class="reset"></button></div></header>
<main></main><footer>点选图层查看变化，点色块复制色值。示例中的记录和按钮可查看排版参数。</footer>
<output role="status"></output>
<script>const originals=${JSON.stringify(originals)};${bundle('journal/board.js').replace(/<\/script/gi, '<\\/script')}</script></body></html>`
fs.mkdirSync('preview', { recursive: true })
fs.mkdirSync('release', { recursive: true })
fs.writeFileSync('preview/PlanPilot-paper-ink.html', demo)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planpilot-styles-'))
try {
  fs.mkdirSync(path.join(dir, 'assets'))
  for (const file of [
    'www/journal.css',
    'journal/base.css',
    'journal/README.md',
    'www/assets/dusk.webp',
    'www/assets/grain.svg',
    'node_modules/lucide/LICENSE',
  ]) {
    const dest = file.endsWith('LICENSE')
      ? 'LICENSE-lucide.txt'
      : file.replace(/^(www|journal)\//, '')
    fs.copyFileSync(file, path.join(dir, dest))
  }
  fs.writeFileSync(path.join(dir, 'index.html'), demo)
  fs.writeFileSync(
    path.join(dir, 'journal.js'),
    bundle('src/journal.js', 'PlanPilotJournal'),
  )
  execFileSync(
    'zip',
    [
      '-qr',
      'styles.zip',
      'index.html',
      'base.css',
      'journal.css',
      'journal.js',
      'assets',
      'README.md',
      'LICENSE-lucide.txt',
    ],
    { cwd: dir },
  )
  fs.copyFileSync(
    path.join(dir, 'styles.zip'),
    'release/PlanPilot-paper-ink.zip',
  )
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
