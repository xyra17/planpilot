import {
  createElement,
  ChevronLeft,
  ChevronRight,
  X,
  Plus,
  CalendarDays,
  ListChecks,
  NotebookText,
  FolderOpen,
  Check,
} from 'lucide'
export const icon = (shape) =>
  createElement(shape, { 'aria-hidden': 'true' }).outerHTML
export const localDate = (date = new Date()) => date.toLocaleDateString('sv-SE')
export function esc(s) {
  return String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )
}
export const dayFrom = (key) => new Date(key + 'T12:00:00')
export function offsetDay(date, n) {
  const next = new Date(date)
  next.setDate(next.getDate() + n)
  return next
}
export const overdue = (t) => !!t.date && !t.done && t.date < localDate()
export function filterTasks(tasks, filter) {
  const today = localDate()
  const last = localDate(offsetDay(new Date(), 6))
  return tasks
    .filter((t) => {
      if (filter === 'late') return overdue(t)
      if (filter === 'high') return !t.done && t.priority === 'high'
      if (filter === 'soon') return !t.done && t.date >= today && t.date <= last
      return true
    })
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
}
export function filters(active) {
  return (
    '<div class="taskFilters" role="group" aria-label="筛选任务">' +
    Object.entries({
      all: '全部',
      late: '已逾期',
      soon: '未来 7 天',
      high: '重要',
    })
      .map(
        ([key, name]) =>
          `<button data-filter="${key}" aria-pressed="${key === active}">${name}</button>`,
      )
      .join('') +
    '</div>'
  )
}
export function quickDates() {
  const now = new Date()
  return (
    '<div class="quickDates">' +
    [
      ['今天', 0],
      ['明天', 1],
      ['下周一', 8 - (now.getDay() || 7)],
    ]
      .map(
        ([label, d]) =>
          `<button type="button" data-quick="${localDate(offsetDay(now, d))}">${label}</button>`,
      )
      .join('') +
    '</div>'
  )
}
export function bindDates(panel) {
  const field = panel.querySelector('[name=date]')
  const buttons = panel.querySelectorAll('[data-quick]')
  const update = () =>
    buttons.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.quick === field.value)),
    )
  field.addEventListener('input', update)
  buttons.forEach(
    (b) =>
      (b.onclick = () => {
        field.value = b.dataset.quick
        update()
      }),
  )
  update()
}
export function monthPicker(selected, tasks, modal, onPick) {
  const panel =
    modal(`<button class="close" data-close>${icon(X)}</button><h2>月历</h2>
    <div class="monthHead"><strong aria-live="polite"></strong><button id="currentDay">今天</button><button id="prevMonth" aria-label="上个月">${icon(ChevronLeft)}</button><button id="nextMonth" aria-label="下个月">${icon(ChevronRight)}</button></div>
    <div class="monthDays">${Array.from('一二三四五六日', (x) => '<span>' + x + '</span>').join('')}</div>
    <div class="monthGrid"></div><div class="monthFoot"></div>`)
  const cursor = dayFrom(selected)
  cursor.setDate(1)
  const stats = new Map()
  for (const t of tasks) {
    if (!t.date) continue
    const s = stats.get(t.date) || { total: 0, left: 0 }
    s.total++
    if (!t.done) s.left++
    stats.set(t.date, s)
  }
  const grid = panel.querySelector('.monthGrid')
  function draw() {
    const year = cursor.getFullYear(),
      month = cursor.getMonth()
    panel.querySelector('.monthHead strong').textContent =
      year + '年 ' + (month + 1) + '月'
    const first = (cursor.getDay() + 6) % 7
    const count = new Date(year, month + 1, 0).getDate()
    let left = 0,
      done = 0
    grid.innerHTML = Array.from({ length: count }, (_, i) => {
      const date = offsetDay(cursor, i),
        key = localDate(date)
      const s = stats.get(key)
      const state = s ? (s.left ? 'pending' : 'finished') : ''
      if (s) {
        left += s.left
        done += s.total - s.left
      }
      return `<button data-day="${key}" ${i === 0 ? 'style="grid-column:' + (first + 1) + '"' : ''} aria-pressed="${key === selected}" ${key === localDate() ? 'aria-current="date"' : ''} aria-label="${key}，${s ? s.left + ' 项待办，已完成 ' + (s.total - s.left) + ' 项' : '没有任务'}"><b>${i + 1}</b><i class="${state}"></i></button>`
    }).join('')
    panel.querySelector('.monthFoot').innerHTML =
      `<span><i class="pending"></i>待办 ${left}</span><span><i class="finished"></i>已完成 ${done}</span>`
  }
  grid.onclick = (e) => {
    const b = e.target.closest('[data-day]')
    if (b) onPick(b.dataset.day, panel)
  }
  panel.querySelector('#currentDay').onclick = () => onPick(localDate(), panel)
  for (const [id, step] of [
    ['prevMonth', -1],
    ['nextMonth', 1],
  ])
    panel.querySelector('#' + id).onclick = () => {
      cursor.setMonth(cursor.getMonth() + step)
      draw()
    }
  draw()
  return panel
}
export const projectPaused = (goal, info) =>
  info?.[goal.id]?.status === 'paused'
export function projectOrder(goals, info) {
  const rank = (g) => (g.done ? 2 : projectPaused(g, info) ? 1 : 0)
  return [...goals].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.date || '9999').localeCompare(b.date || '9999') ||
      a.id.localeCompare(b.id),
  )
}
function deadline(g, info) {
  if (projectPaused(g, info)) return '已暂停'
  if (g.done) return '已完成'
  if (!g.date) return '未设截止日'
  const date = dayFrom(g.date)
  const prefix =
    date.getFullYear() === new Date().getFullYear()
      ? ''
      : date.getFullYear() + '年'
  return (
    prefix +
    (date.getMonth() + 1) +
    '月' +
    date.getDate() +
    '日' +
    (overdue(g) ? ' · 已逾期' : ' 截止')
  )
}
export function projectCover(
  g,
  { total, completed, notes },
  index,
  info,
  detail = false,
) {
  const value = total
    ? Math.min(
        completed === total ? 100 : 99,
        Math.round((completed * 100) / total),
      )
    : 0
  const style = document.documentElement.dataset.style
  const number = String(index + 1).padStart(2, '0')
  const label = deadline(g, info)
  const date =
    g.date && !g.done && !projectPaused(g, info) ? dayFrom(g.date) : null
  const earlyDate =
    date && date.getFullYear() !== new Date().getFullYear()
      ? date.getFullYear() + '年'
      : ''
  const rail = style === 'ink' && date
  const prefix = rail
    ? `<span class="deadlineRail" aria-label="${esc(label)}"><small>${earlyDate}${date.getMonth() + 1}月</small><b>${date.getDate()}</b><small class="${overdue(g) ? 'late' : ''}">${overdue(g) ? '已逾期' : '截止'}</small></span>`
    : style === 'paper' || style === 'dots'
      ? `<span class="indexTab" aria-hidden="true">${number}</span>`
      : ''
  const dial = style === 'mist'
  const meter = total
    ? `<span class="coverValue" aria-label="任务完成 ${value}%">
      ${dial ? '<svg class="orbitMeter" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28"/><circle cx="32" cy="32" r="28" pathLength="100" stroke-dasharray="' + value + ' 100"/></svg>' : ''}
      <span class="valueWindow" aria-hidden="true"><span class="rollingValue">${value}</span></span><sup>%</sup></span>
      ${dial ? '' : '<span class="coverMeter" aria-hidden="true"><b class="' + (value ? '' : 'zero') + '" style="--value:' + value + '%"></b></span>'}`
    : ''
  const tag = detail ? 'div' : 'button'
  return `<${tag} class="cover ${index % 2 ? 'tide' : 'silk'} ${rail ? 'withDeadline' : ''}" ${detail ? '' : 'data-project="' + esc(g.id) + '"'}>
    ${prefix}
    <span class="coverText">
      ${rail ? '' : '<span class="due">' + icon(CalendarDays) + esc(label) + '</span>'}
      <strong>${esc(g.title)}</strong>
    </span>${meter}
    <span class="coverCounts">${icon(ListChecks)}${completed}/${total} 任务<i></i>${icon(NotebookText)}${notes} 条记录</span>
  </${tag}>`
}
export function projectList(goals, all, info) {
  if (!goals.length)
    return `<div class="empty"><i>${icon(FolderOpen)}</i><strong>把相关任务和记录放在一起</strong><button data-new-project>${icon(Plus)}新建项目</button></div>`
  const stats = new Map(
    goals.map((g) => [g.id, { total: 0, completed: 0, notes: 0 }]),
  )
  for (const item of all) {
    const s = stats.get(item.goal)
    if (!s) continue
    if (item.kind === 'task') {
      s.total++
      if (item.done) s.completed++
    } else if (item.kind === 'note') s.notes++
  }
  const ordered = projectOrder(goals, info)
  const active = ordered.filter((g) => !g.done && !projectPaused(g, info))
  const archived = ordered.filter((g) => g.done || projectPaused(g, info))
  const sections = [false, true]
    .map((done) => {
      const group = archived.filter((g) => !!g.done === done)
      if (!group.length) return ''
      return `<section class="archive librarySection"><h2>${done ? '已完成' : '已暂停'}<small>${group.length}</small></h2>${group
        .map((g) => {
          const { completed, total, notes } = stats.get(g.id)
          return `<button data-project="${esc(g.id)}" class="projectRow"><span class="projectGlyph">${icon(done ? Check : FolderOpen)}</span><strong>${esc(g.title)}</strong><small>${completed}/${total} 任务 · ${notes} 条记录</small>${icon(ChevronRight)}</button>`
        })
        .join('')}</section>`
    })
    .join('')
  return `<section class="librarySection activeProjects"><div class="projectHead"><h2>${active.length ? '进行中<small>' + active.length + '</small>' : '项目总览'}</h2><button data-new-project>${icon(Plus)}新建项目</button></div>
  ${active.map((g, i) => projectCover(g, stats.get(g.id), i, info)).join('')}</section>${sections}`
}
export function projectField(goals, initial, info, task) {
  const options = goals.filter(
    (g) => !task || (!g.done && !projectPaused(g, info)),
  )
  if (!options.length && !initial) return ''
  return `<div class="field"><label>所属项目</label><select name="goal"><option value="">${task ? '默认收件箱' : '不关联项目'}</option>${options.map((g) => `<option value="${esc(g.id)}" ${initial === g.id ? 'selected' : ''}>${esc(g.title)}</option>`).join('')}</select></div>`
}
