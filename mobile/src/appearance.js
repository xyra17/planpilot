import { ChevronDown, MessageCircle } from 'lucide'
import { icon, localDate, offsetDay } from './planning.js'

// Keep existing preference keys so a saved light or dark appearance stays usable.
export { default as themes } from './themes.json'

// Desktop tasks carry the original title, date and estimate. Read an explicit
// clock prefix without writing a guessed start time or changing the sync format.
export function slot(task) {
  const match = /^(\d|[01]\d|2[0-3])[:：]([0-5]\d)\s+(\S[\s\S]*)$/.exec(
    task.title,
  )
  if (!match) return { title: task.title, order: 1440 }
  return {
    title: match[3],
    order: Number(match[1]) * 60 + Number(match[2]),
    time: match[1].padStart(2, '0') + ':' + match[2],
  }
}
export const byTime = (a, b) => slot(a).order - slot(b).order

const glyphs = [
  '01110/10001/10001/10001/10001/10001/01110',
  '00100/01100/00100/00100/00100/00100/01110',
  '01110/10001/00001/00010/00100/01000/11111',
  '11110/00001/00001/01110/00001/00001/11110',
  '00010/00110/01010/10010/11111/00010/00010',
  '11111/10000/10000/11110/00001/00001/11110',
  '01110/10000/10000/11110/10001/10001/01110',
  '11111/00001/00010/00100/01000/01000/01000',
  '01110/10001/10001/01110/10001/10001/01110',
  '01110/10001/10001/01111/00001/00001/01110',
]
function clockDigits(str, clock = true) {
  return [...str]
    .map((n, i) => {
      if (n === ':')
        return '<g class="colon"><circle cx="77" cy="15" r="3"/><circle cx="77" cy="27" r="3"/></g>'
      const x = clock ? [3, 40, 0, 90, 127][i] : 3 + i * 36
      return glyphs[n]
        .replaceAll('/', '')
        .split('')
        .map((bit, j) =>
          bit === '1'
            ? `<circle cx="${x + (j % 5) * 6}" cy="${3 + Math.floor(j / 5) * 6}" r="${clock ? 2.08 : 2.32}"/>`
            : '',
        )
        .join('')
    })
    .join('')
}
export function matrixCount(value) {
  const digits = String(value).padStart(2, '0')
  return `<svg class="matrixCount" aria-hidden="true" viewBox="0 0 ${digits.length * 36 - 6} 42">${clockDigits(digits, false)}</svg>`
}

// The same glyphs show the selected collection's real totals. Calendar cells
// use local days so the activity strip also works across months and DST.
export function matrixSummary(projects, items) {
  const now = new Date()
  const today = localDate(now)
  const entries = projects ? items.filter((t) => !t.done) : items
  const counts = new Map()
  for (const { date } of entries)
    if (date) counts.set(date, 1 + (counts.get(date) || 0))
  const overdueCount = projects
    ? entries.filter((item) => item.date && item.date < today).length
    : 0
  const unscheduledCount = projects
    ? entries.filter((item) => !item.date).length
    : 0
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = offsetDay(now, projects ? i : i - 6)
    const key = localDate(day)
    return { key, day, count: counts.get(key) || 0 }
  })
  const max = Math.max(1, ...days.map((d) => d.count))
  const caption = projects ? '项待办' : '条记录'
  const total = days.reduce((sum, d) => sum + d.count, 0)
  return `<div class="matrixTotal" aria-label="${total} ${caption}">${matrixCount(total)}<span>${caption}</span></div>
    <div class="activityStrip" role="group" aria-label="${projects ? '未来七天待办' : '近七天记录'}">${days
      .map(({ day, key, count }, index) => {
        const label = day.getMonth() + 1 + '月' + day.getDate() + '日'
        const height = count ? Math.max(1, Math.round((count * 4) / max)) : 0
        const overdueMark = projects && index === 0 && overdueCount ? ' overdueMark' : ''
        return `<button type="button" class="${count ? 'hasActivity' : 'emptyActivity'}${overdueMark}" data-activity="${key}" aria-label="${label}，${count} ${caption}${overdueMark ? '，另有逾期任务' : ''}" ${count ? '' : 'disabled'}>
        <i aria-hidden="true" style="--height:${height * 25}%"></i><small>${key === localDate(now) ? '今天' : String(day.getDate()).padStart(2, '0')}</small></button>`
      })
      .join('')}</div>
    ${projects && (overdueCount || unscheduledCount) ? `<div class="matrixMeta">${overdueCount ? `<span class="matrixOverdue"><i></i>逾期 ${overdueCount}</span>` : ''}${unscheduledCount ? `<span class="matrixUnscheduled"><i></i>待安排 ${unscheduledCount}</span>` : ''}</div>` : ''}`
}
function clockStrip(tasks, date) {
  const markers = tasks.map(slot).filter((s) => s.time)
  // Start with a workday, widening the scale to include every timed task.
  const start = Math.min(8, ...markers.map((s) => Math.floor(s.order / 60)))
  const end = Math.max(20, ...markers.map((s) => Math.ceil(s.order / 60)))
  const span = (end - start) * 60
  const labels = [start * 60, end * 60]
  // Label actual appointments where there is room between adjoining labels.
  for (const { order } of markers) {
    if (labels.every((m) => Math.abs(m - order) >= span * 0.16))
      labels.push(order)
  }
  if (labels.length === 2) labels.push((start + end) * 30)
  labels.sort((a, b) => a - b)
  return `<div class="timeDisplay"><svg id="clock" viewBox="0 0 154 42" role="img"></svg>
    <button type="button" class="scheduleBand" aria-label="按时间查看当天的 ${markers.length} 项定时待办" ${markers.length ? '' : 'disabled'}><span class="ruler" aria-hidden="true" style="--slots:${(end - start) * 4}">
      ${markers.map((s) => `<i style="left:${(100 * (s.order - start * 60)) / span}%"></i>`).join('')}
      ${localDate(date) === localDate() ? `<b id="clockNeedle" data-start="${start * 60}" data-span="${span}"></b>` : ''}
    </span><span class="scale">${labels.map((min) => `<span style="left:${((min - start * 60) * 100) / span}%">${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}</span>`).join('')}</span></button></div>`
}
export function refreshClock() {
  const now = new Date()
  const clock = document.getElementById('clock')
  const minute = now.getHours() * 60 + now.getMinutes()
  if (clock) {
    const str = now.toTimeString().slice(0, 5)
    if (clock.getAttribute('aria-label') !== str) {
      clock.setAttribute('aria-label', str)
      clock.innerHTML = clockDigits(str)
    }
    const needle = document.getElementById('clockNeedle')
    if (needle) {
      const fraction =
        (minute - Number(needle.dataset.start)) / Number(needle.dataset.span)
      needle.hidden = fraction < 0 || fraction > 1
      needle.style.left = 100 * fraction + '%'
    }
  }
  let next = false
  for (const label of document.querySelectorAll('.countdown')) {
    const delta = Number(label.dataset.minute) - minute
    const active = !next && label.dataset.day === localDate(now) && delta >= 0
    label.textContent =
      active && delta <= 60 ? (delta ? delta + ' 分钟后' : '现在') : ''
    label.closest('.item').classList.toggle('nextUp', active)
    next ||= active
  }
}
export function watchClock(onDayChange) {
  let day = localDate()
  let timer
  function tick() {
    clearTimeout(timer)
    if (document.hidden) return
    const current = localDate()
    if (day !== current && onDayChange()) day = current
    refreshClock()
    timer = setTimeout(tick, 60030 - (Date.now() % 60000))
  }
  document.addEventListener('visibilitychange', tick)
  tick()
}

export function dayHeader(theme, date, todo, progress, pet) {
  const day = date.getDate(),
    month = date.getMonth() + 1
  const weekday = '日一二三四五六'[date.getDay()]
  const label = localDate(date) === localDate() ? '今日' : '周' + weekday
  const headings = {
    mist: [`${month}月${day}日`, `周${weekday}`],
    paper: [month + '月', String(date.getFullYear())],
    ink: ['星期' + weekday, `${month} 月 ${day} 日`],
    rose: [
      label,
      `${month}月${day}日${label === '今日' ? '  周' + weekday : ''}`,
    ],
    dots: [
      label,
      `${month}月${day}日${label === '今日' ? '  周' + weekday : ''}`,
    ],
  }
  const [title, sub] = headings[theme]
  const moon = theme === 'mist'
  const calendar = moon
    ? `<h1><button id="month" aria-label="${title} ${sub}，打开月历" aria-haspopup="dialog"><time datetime="${localDate(date)}">${month}<span>月</span>${day}<span>日</span></time><small>${sub}</small>${icon(ChevronDown)}</button></h1>`
    : `<h1>${title}</h1><button id="month" aria-label="打开月历"><small>${sub}</small>${icon(ChevronDown)}</button>`
  return `<div class="hero dailyHero">
    <div class="summary">${calendar}
    <p>${progress}</p></div>
    ${moon ? `<button class="piloLink" id="meetPilo" aria-haspopup="dialog"><span>${icon(MessageCircle)}问问 Pilo</span></button>` : ''}
    ${moon ? `<button class="piloButton" id="pilo" aria-label="打开 Pilo">${pet ? `<img src="${pet}" alt="Pilo">` : ''}</button>` : ''}
    ${theme === 'dots' ? clockStrip(todo, date) : ''}</div>`
}
