import { minimal, pulse } from './interaction.js'
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const ease = 'cubic-bezier(.2,.78,.25,1)'
const active = new Set()
let revision = 0
const sheets = new WeakMap()
const reducedNow = () => minimal() || document.hidden
function play(node, frames, duration, delay = 0, easing = ease) {
  if (!node?.isConnected || !node?.animate || reducedNow()) return
  const animation = node.animate(frames, {
    duration,
    delay,
    easing,
    fill: 'backwards',
  })
  active.add(animation)
  const forget = () => active.delete(animation)
  animation.finished.then(forget, forget)
  return animation
}
function stop(inside = null) {
  for (const animation of [...active]) {
    if (inside && !inside.contains(animation.effect?.target)) continue
    animation.cancel()
    active.delete(animation)
  }
}
window.addEventListener('viewrendered', () => {
  for (const animation of active) {
    if (!animation.effect?.target?.isConnected) animation.cancel()
  }
})
reduced.addEventListener('change', () => {
  if (minimal()) stop()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop()
})

const selected = '.week [aria-pressed=true]'
const current = '.bottom [aria-current=true]'
const find = (s) => document.querySelector(s)
const x = (el) => el?.getBoundingClientRect().left
const visible = (rect) =>
  rect &&
  rect.width > 0 &&
  rect.height > 0 &&
  rect.bottom > 0 &&
  rect.top < innerHeight
const position = (node) => node.getBoundingClientRect().top
function positions() {
  const items = new Map()
  for (const item of document.querySelectorAll('.item')) {
    const box = item.getBoundingClientRect()
    if (box.bottom >= 0 && box.top <= innerHeight)
      items.set(item.querySelector('.toggle').dataset.task, box.top)
  }
  return items
}

// Sample visible rows before a local update. Animate only after IndexedDB commits.
export function captureRows() {
  if (reducedNow()) return () => {}
  const view = revision
  const before = positions()
  const fold = find('.fold')
  const y = fold && position(fold)
  const progress = parseFloat(find('.rollingValue')?.textContent) || 0
  return (id) => {
    if (view !== revision || reducedNow()) return
    stop(find('main'))
    const rows = [...document.querySelectorAll('.item')]
    const next = find('.fold')
    if (fold && next) move(next, y - position(next))
    else if (next) play(next, [{ opacity: 0 }, { opacity: 1 }], 170, 190)
    for (const item of rows) {
      const key = item.querySelector('.toggle').dataset.task
      if (!before.has(key)) continue
      const changed = id === key
      const dy = before.get(key) - position(item)
      if (changed) {
        item.classList.add('moving')
        const anim = play(
          item,
          [
            { transform: 'translateY(' + dy + 'px)', opacity: 1 },
            {
              transform: 'translateY(' + dy + 'px) scale(.97)',
              opacity: 0,
              offset: 0.22,
            },
            // Move between sections while hidden so labels never cross.
            {
              transform: 'translateY(4px)',
              opacity: 0,
              offset: 0.64,
              easing: ease,
            },
            { transform: 'translateY(0)', opacity: 1 },
          ],
          340,
          0,
          'linear',
        )
        const clear = () => item.classList.remove('moving')
        if (anim) anim.finished.then(clear, clear)
        else clear()
        if (item.classList.contains('done'))
          item.querySelector('.toggle').classList.add('justDone')
      } else move(item, dy)
    }
    animateProgress(progress)
  }
}

function move(el, delta) {
  if (!delta || Math.abs(delta) > innerHeight) return
  play(
    el,
    [{ transform: `translateY(${delta}px)` }, { transform: 'none' }],
    230,
    60,
  )
}

// The accessible value changes immediately. Only the visible two-line strip
// rolls, so cancellation cannot leave a stale value or announce each step.
function animateProgress(before) {
  const value = find('.rollingValue')
  if (!value) return
  const after = parseFloat(value.textContent)
  if (!Number.isFinite(after) || before === after) return
  const direction = after > before ? 1 : -1
  value.dataset.before = before + (value.closest('.percentage') ? '%' : '')
  value.style.setProperty('--previous', -direction * 100 + '%')
  const roll = play(
    value,
    [{ transform: `translateY(${direction * 100}%)` }, { transform: 'none' }],
    320,
  )
  const clear = () => delete value.dataset.before
  if (roll) roll.finished.then(clear, clear)
  else clear()
  const arc = find('.arc')
  if (arc)
    play(
      arc,
      [
        { strokeDashoffset: String(100 - before) },
        { strokeDashoffset: arc.style.strokeDashoffset },
      ],
      320,
    )
  const orbit = find('.projectInfo .orbitMeter circle + circle')
  if (orbit)
    play(
      orbit,
      [
        { strokeDasharray: before + ' 100' },
        { strokeDasharray: after + ' 100' },
      ],
      320,
    )
  const bar = find('.projectInfo .coverMeter b')
  if (bar) play(bar, [{ width: before + '%' }, { width: after + '%' }], 320)
}

function slideMarker(selector, lastX) {
  const marker = find(selector + ' .marker')
  const delta = lastX - x(marker)
  if (!delta) return
  play(
    marker,
    [{ transform: `translateX(${delta}px)` }, { transform: 'none' }],
    235,
  )
}

function reveal(nodes, delay, dx = 0) {
  let count = 0
  for (const el of nodes) {
    if (count === 3 || el.getBoundingClientRect().top >= innerHeight) break
    if (!visible(el.getBoundingClientRect())) continue
    play(
      el,
      [
        { opacity: 0.38, transform: `translate(${dx}px, ${dx ? 0 : 6}px)` },
        { opacity: 1, transform: 'none' },
      ],
      200,
      delay + count++ * 45,
    )
  }
}

function travel(node, from, returning) {
  const to = node?.getBoundingClientRect()
  if (!visible(from) || !visible(to)) return false
  const dx = from.left - to.left,
    dy = from.top - to.top
  const scaleX = from.width / to.width
  const scaleY = from.height / to.height
  const anim = play(
    node,
    [
      {
        transform: `translate(${dx}px,${dy}px) scale(${scaleX},${scaleY})`,
        transformOrigin: '0 0',
      },
      { transform: 'translate(0,0) scale(1)', transformOrigin: '0 0' },
    ],
    returning ? 260 : 330,
  )
  if (!anim) return false
  anim.id = 'project-travel'
  node.classList.add('traveling')
  const release = () => node.classList.remove('traveling')
  anim.finished.then(release, release)
  return true
}

export function transitionView(
  render,
  { previewed, from, to, top, returning, day } = {},
) {
  revision++
  // Sample the in-flight geometry before canceling, including fast reversals.
  const start = from?.getBoundingClientRect()
  const date = x(find(selected + ' .marker'))
  const nav = x(find(current + ' .marker'))
  stop(find('#app'))
  render()
  if (top != null) window.scrollTo(0, top)
  const target = to && find(to)
  if (returning) target?.focus({ preventScroll: true })
  else if (target) find('#projectsBack')?.focus({ preventScroll: true })
  if (reducedNow()) return
  if (!previewed) pulse()
  if (!previewed && document.documentElement.dataset.style !== 'paper')
    slideMarker(selected, date)
  slideMarker(current, nav)
  if (target && travel(target, start, returning)) {
    if (!returning)
      reveal(document.querySelectorAll('.projectInfo > p, .detailSection'), 105)
    return
  }
  if (day) {
    const direction = Math.sign(x(find(selected + ' .marker')) - date) || 0
    reveal(
      document.querySelectorAll('.schedule > .agendaSection'),
      0,
      direction * 12,
    )
  } else {
    reveal(
      document.querySelectorAll(
        '.list > .noteWrap, .list > .librarySection, .schedule, .projectInfo',
      ),
      0,
    )
  }
}

// Reveal the real editor from the tapped region without scaling text, cloning
// form controls, or taking over vertical scrolling inside the sheet.
function sheetFrames(section, origin) {
  const source = origin?.getBoundingClientRect()
  const rect = section.getBoundingClientRect()
  if (!visible(source) || !visible(rect)) return
  const dx = source.left + source.width / 2 - rect.left - rect.width / 2
  const dy = source.top - rect.top
  const inset = Math.max(0, (rect.width - source.width) / 2)
  const bottom = Math.max(0, rect.height - source.height)
  return [
    {
      transform: `translate(${dx}px, ${dy}px)`,
      clipPath: `inset(0px ${inset}px ${bottom}px round 19px)`,
      opacity: 0.45,
    },
    {
      transform: 'translate(0,0)',
      clipPath: 'inset(0px 0px 0px round 0px)',
      opacity: 1,
    },
  ]
}

export function expandSheet(sheet, origin, kind) {
  sheets.set(sheet, origin)
  sheet.dataset.origin = kind
  if (reducedNow()) return sheet
  const panel = sheet.querySelector('section')
  const frames = sheetFrames(panel, origin)
  if (frames) {
    const animation = play(panel, frames, 305)
    if (animation) animation.id = kind + '-expand'
    play(
      panel.querySelector(kind === 'calendar' ? '.monthGrid' : 'form'),
      [{ opacity: 0.25 }, { opacity: 1 }],
      185,
      95,
    )
  }
  return sheet
}

export function closeSheet(sheet) {
  if (!sheet?.isConnected || sheet.classList.contains('closing')) return
  sheet.classList.add('closing')
  sheet.dispatchEvent(new Event('sheetclosing'))
  sheet.inert = true
  const panel = sheet.querySelector('section')
  const origin = sheets.get(sheet)
  if (origin?.isConnected)
    origin.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true })
  if (origin?.matches('button') && origin.isConnected)
    origin.focus({ preventScroll: true })
  const style = getComputedStyle(panel)
  const start = {
    transform: style.transform,
    opacity: style.opacity,
    clipPath: style.clipPath,
  }
  stop(sheet)
  const end = (origin?.isConnected && sheetFrames(panel, origin)?.[0]) || {
    transform: 'translateY(105%)',
  }
  const anim = play(panel, [start, end], 190)
  if (!anim) return sheet.remove()
  play(sheet, [{ opacity: 1 }, { opacity: 0 }], 190)
  const remove = () => sheet.remove()
  anim.finished.then(remove, remove)
}

// Keep native taps, keyboard clicks and vertical scrolling. Preview a day only
// after horizontal intent is established, then commit once on release.
const boundWeeks = new WeakSet()
export function bindWeek(week, select) {
  if (!week || boundWeeks.has(week)) return
  boundWeeks.add(week)
  const days = [...week.querySelectorAll('[data-date]')]
  let gesture,
    preview,
    suppressClick = false
  const reset = () => {
    preview?.classList.remove('preview')
    week.classList.remove('scrubbing')
    week.style.removeProperty('--pull')
    gesture = preview = null
  }
  week.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return
    reset()
    suppressClick = false
    gesture = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }
  week.onpointermove = (e) => {
    if (!gesture || gesture.id !== e.pointerId) return
    if (!preview) {
      const dx = Math.abs(e.clientX - gesture.x)
      const dy = Math.abs(e.clientY - gesture.y)
      if (dy > 7 && dy >= dx) {
        suppressClick = true
        return reset()
      }
      if (dx < 8) return
      suppressClick = true
      week.setPointerCapture(e.pointerId)
      week.classList.add('scrubbing')
    }
    const rect = week.getBoundingClientRect()
    const index = Math.floor(
      ((e.clientX - rect.left) / rect.width) * days.length,
    )
    const day = days[Math.max(0, Math.min(days.length - 1, index))]
    if (!minimal()) {
      const center = rect.left + (rect.width * (index + 0.5)) / days.length
      week.style.setProperty(
        '--pull',
        Math.max(-12, Math.min(12, (e.clientX - center) * 0.58)) + 'px',
      )
    }
    if (preview === day) return
    pulse()
    preview?.classList.remove('preview')
    preview = day
    preview.classList.add('preview')
  }
  week.onlostpointercapture = (e) => {
    // Touch starts with implicit capture on the original date button.
    if (e.target === week) reset()
  }
  week.onpointercancel = reset
  week.onpointerleave = (e) => {
    if (!preview && gesture?.id === e.pointerId) reset()
  }
  week.onpointerup = (e) => {
    if (!gesture || gesture.id !== e.pointerId) return
    const day = preview
    const rect = week.getBoundingClientRect()
    reset()
    if (day && e.clientY >= rect.top - 12 && e.clientY <= rect.bottom + 12)
      select(day.dataset.date, true)
  }
  week.onclick = (e) => {
    if (suppressClick && e.detail) return
    const button = e.target.closest('[data-date]')
    if (button) select(button.dataset.date, false)
  }
}
