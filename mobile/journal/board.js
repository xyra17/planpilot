import { journalEntries } from '../src/journal.js'
import { icon } from '../src/planning.js'
import { Check, RotateCcw, Ruler } from 'lucide'
import themes from '../src/themes.json'

const projects = {
  launch: { kind: 'goal', title: '产品体验升级' },
  team: { kind: 'goal', title: '团队协作手册' },
}
const notes = [
  {
    id: 'review',
    goal: 'launch',
    date: '2026-12-16',
    title: '设计评审',
    body: '本周重点体验日历拖选、任务改期和新建菜单。',
  },
  {
    id: 'handbook',
    goal: 'team',
    date: '2026-12-15',
    title: '协作手册 · 初稿',
    body: '先写入组流程，再补上每周例会和文档归档的约定。',
  },
]
const samples = {
  paper: {
    edition: '02  /  PAPER',
    text: '宋体标题 · 19 px　正文行距 · 25 px',
    layers: [
      ['纸纹', '--journal-grain', 'none', '纸张颗粒 · 不透明度 11.5%'],
      [
        '装订线',
        '--journal-binding',
        'transparent',
        '装订线 · 距左边缘 13 px，宽 1 px',
      ],
      ['横线', '--journal-rule', 'transparent', '横线 · 1 px，间距 25 px'],
      [
        '折角',
        '--journal-fold',
        '0px',
        '折角 · 23 px，按压时在 0.24 秒内放大至 1.4 倍',
      ],
    ],
    colors: [
      ['纸白', '--paper'],
      ['墨色', '--ink'],
      ['紫棠', '--accent'],
      ['折角', '--journal-corner'],
    ],
    caption: '按住便笺，观察右下角的折页。',
  },
  ink: {
    edition: '03  /  TWILIGHT',
    text: '宋体标题 · 20 px　日期数字 · 28 px',
    layers: [
      ['暮光', '--scene', 'none', '建筑暮光 · 饱和度 76%，下缘渐隐'],
      [
        '纵轴',
        '--journal-track',
        'transparent',
        '日期栏 · 宽 61 px，纵线宽 1 px',
      ],
      ['光晕', '--journal-halo', 'none', '节点 · 直径 7 px，光晕半径 12 px'],
      ['呼吸', 'motion', 'minimal', '节点明暗变化 · 每 2.8 秒交替一次'],
    ],
    colors: [
      ['夜幕', '--paper'],
      ['月白', '--ink'],
      ['浅藤', '--accent'],
      ['光点', '--journal-light'],
    ],
    caption: '光点沿时间轴排列，每 2.8 秒明暗交替。',
  },
}
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const main = document.querySelector('main')
const status = document.querySelector('output')
const reset = document.querySelector('.reset')
reset.innerHTML = icon(RotateCcw) + '还原'
let timer
function notice(message) {
  status.textContent = message
  clearTimeout(timer)
  timer = setTimeout(() => (status.textContent = ''), 2100)
}
async function copy(value, button) {
  try {
    await navigator.clipboard.writeText(value)
    notice('已复制 ' + value)
  } catch {
    const range = document.createRange()
    range.selectNodeContents(button.querySelector('span'))
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    notice('已选中色值，可手动复制')
  }
}
function sample(theme, config) {
  const title = themes[theme][0]
  const article = document.createElement('article')
  article.setAttribute('aria-label', title)
  article.innerHTML = `
    <div class="live">
      <section class="journal-sample" data-style="${theme}" data-motion="immersive">
        <div class="library">
          <header><div class="scenery"></div><div class="edition">${config.edition}</div>
          <h2>${title}</h2><p>${config.text}</p></header>
          <div class="entries">${journalEntries(notes, { theme, projects, currentYear: 2026 })}</div>
        </div>
      </section>
      <div class="tools">
        <div class="layers" role="group" aria-label="${title}图层"></div>
        <div class="palette" role="group" aria-label="${title}取色"></div>
        <div class="caption">${icon(Ruler)}<span aria-live="polite"></span></div>
      </div>
    </div>
    <figure hidden><figcaption>${title}</figcaption><img class="original" alt="${title}记录页截图" src="${originals[theme]}"></figure>`
  main.append(article)
  const root = article.querySelector('section')
  const info = article.querySelector('.caption span')
  const original = () => {
    info.textContent = motion.matches
      ? '系统已开启减弱动态效果。'
      : config.caption
  }
  const controls = config.layers.map(([name, key, off, detail]) => {
    const button = document.createElement('button')
    button.className = 'layer'
    button.innerHTML = '<i>' + icon(Check) + '</i>' + name
    button.title = detail
    const apply = (on) => {
      if (key === 'motion') root.dataset.motion = on ? 'immersive' : off
      else if (on) root.style.removeProperty(key)
      else root.style.setProperty(key, off)
      button.setAttribute('aria-pressed', String(on))
    }
    button.onclick = () => {
      const on = button.getAttribute('aria-pressed') !== 'true'
      apply(on)
      info.textContent = (on ? '已开启　' : '已关闭　') + detail
    }
    article.querySelector('.layers').append(button)
    return () => {
      button.disabled = key === 'motion' && motion.matches
      apply(!button.disabled)
    }
  })
  for (const [name, key] of config.colors) {
    const color = getComputedStyle(root)
      .getPropertyValue(key)
      .trim()
      .toUpperCase()
    const button = document.createElement('button')
    button.setAttribute('aria-label', '复制' + name + ' ' + color)
    button.title = '复制 ' + color
    button.innerHTML = `<i style="background:${color}"></i><b>${name}</b><span>${color}</span>`
    button.onclick = () => copy(color, button)
    article.querySelector('.palette').append(button)
  }
  for (const button of root.querySelectorAll('button')) {
    const action = button.hasAttribute('data-from-note')
    button.setAttribute(
      'aria-label',
      action ? '查看建任务按钮样式' : '查看记录排版',
    )
    button.title = button.getAttribute('aria-label')
    button.onclick = () => {
      const style = (el) => getComputedStyle(el).fontSize
      info.textContent = action
        ? `操作文字 ${style(button)} · 图标 ${getComputedStyle(button.querySelector('svg')).height} · 触控高度 ${button.offsetHeight}px`
        : `标题 ${style(button.querySelector('strong'))} · 摘要 ${style(button.querySelector('span'))} · 日期标签 ${style(button.querySelector('.noteMeta'))}`
    }
  }
  function restore() {
    controls.forEach((reset) => reset())
    original()
  }
  restore()
  return restore
}
const restoreAll = Object.entries(samples).map(([theme, config]) =>
  sample(theme, config),
)
reset.onclick = () => {
  restoreAll.forEach((restore) => restore())
  notice('已还原两套样式')
}
motion.addEventListener('change', () =>
  restoreAll.forEach((restore) => restore()),
)
const modes = document.querySelectorAll('[data-view]')
for (const mode of modes)
  mode.onclick = () => {
    const live = mode.dataset.view === 'live'
    for (const b of modes) b.setAttribute('aria-pressed', String(b === mode))
    for (const item of document.querySelectorAll('.live,footer,.reset'))
      item.hidden = !live
    for (const item of document.querySelectorAll('figure')) item.hidden = live
  }
