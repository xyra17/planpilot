import {setupDevice,openDevice,deviceLink} from './integrations.js'
import {dataLink,recovery,diff} from './recovery.js'
import {timeline,refreshAlerts,finishTask,extras,bindExtras,priorityOrder,taskBadge,trashTask} from './taskTools.js'
import {openInbox,bindHold,editorDraft,receive} from './capture.js'
import scenes from './scenes.json'
import { journalEntries } from './journal.js'
import {
  themes,
  dayHeader,
  matrixSummary,
  byTime,
  slot,
  refreshClock,
  watchClock,
} from './appearance.js'
import {
  minimal,
  bindTaskGestures,
  bindCreate,
  applyMotion,
  installEffects,
  pulse,
} from './interaction.js'
import { scanPairing } from './scanner.js'
import {
  CalendarDays,
  NotebookText,
  Plus,
  CloudOff,
  RefreshCw,
  ListChecks,
  CalendarClock,
  Trash2,
  SquareCheckBig,
  FolderOpen,
  FolderPlus,
  ChevronLeft,
  Pencil,
  Palette,
  Sparkles,
  Check,
  ChevronDown,
  ChevronRight,
  X,
  Feather,
  Search,
  ArrowUpRight,
} from 'lucide'
import {
  db,
  init,
  edit,
  commit,
  pair,
  disconnect,
  sync,
  resolve,
  rows,
  save,
  syncing,
  uuid,
  valid,
} from './sync.js'
import { openPilo } from './pilo.js'
import { mountView } from './surface.js'
import {
  expandSheet,
  captureRows,
  transitionView,
  closeSheet,
  bindWeek,
} from './motion.js'
import {
  icon,
  localDate,
  esc,
  filters,
  filterTasks,
  overdue,
  quickDates,
  bindDates,
  monthPicker,
  projectList,
  projectOrder,
  projectCover,
  projectField,
  projectPaused,
} from './planning.js'
let activeProject = '',
  filter = 'all'
const A = '/assets/',
  artwork = (name) => A + name + '.webp',
  img = (n) => artwork('pilo-' + n)
function sceneKey(theme) {
  const group = scenes[theme]
  if (!group) return ''
  const key = db.scenes?.[theme]
  return typeof key === 'string' &&
    Object.prototype.hasOwnProperty.call(group, key)
    ? key
    : Object.keys(group)[0]
}
function setScene(theme, key) {
  const root = document.documentElement
  if (key) root.dataset.scene = key
  else delete root.dataset.scene
  if (key && key !== 'moon' && key !== 'garden')
    root.style.setProperty('--scene', 'url("' + artwork(key) + '")')
  else root.style.removeProperty('--scene')
  root.toggleAttribute('data-illustrated', theme === 'mist' && key !== 'moon')
}
let tab = 'today',
  overlay = null,
  timer,
  chosen = '',
  showAll = false,
  folded = false
const $ = (id) => document.getElementById(id)
function applyStyle(style) {
  document.documentElement.dataset.style = Object.prototype.hasOwnProperty.call(
    themes,
    style,
  )
    ? style
    : style === 'neon'
      ? 'ink'
      : 'mist'
  const theme = document.documentElement.dataset.style
  setScene(theme, sceneKey(theme))
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(
    document.documentElement,
  )
    .getPropertyValue('--sky')
    .trim()
}
const modes = {
  minimal: ['极简', '静态界面，保留必要的状态反馈'],
  flow: ['灵动', '日期跟手切换，完成任务后轻柔归位'],
  immersive: ['沉浸', '场景光影缓慢流动，时间轴与点阵轻轻闪烁'],
}
function lookOptions() {
  const current = document.documentElement.dataset
  function option(theme, label, key = '', original = true) {
    const selected = current.style === theme && (current.scene || '') === key
    const photo = original
      ? ''
      : ' style="background-image:url(' + artwork(key) + ')"'
    return `<button class="look ${original ? 'choice' : 'variant'}" data-style="${theme}" data-art="${key}" aria-pressed="${selected}">
      <span class="sample"${photo}>${icon(Check)}</span><span>${label}</span></button>`
  }
  const groups = Object.entries(scenes).map(
    ([theme, variants]) => `
    <h3>${themes[theme][0]}</h3><div class="lookRow" role="group" aria-label="${themes[theme][0]}">
      ${Object.entries(variants)
        .map(([key, label], i) => option(theme, label, key, i === 0))
        .join('')}
    </div>`,
  )
  const rest = Object.entries(themes).filter(([theme]) => !scenes[theme])
  return (
    groups.join('') +
    `<h3>其他主题</h3><div class="lookRow classic" role="group" aria-label="其他主题">
    ${rest.map(([theme, [label]]) => option(theme, label)).join('')}</div>`
  )
}
function palette() {
  const mode = document.documentElement.dataset.motion
  modal(`<button class="close" data-close aria-label="关闭">${icon(X)}</button><h2>外观</h2>
    <div class="themeMode" role="group" aria-label="明暗主题"><button data-theme-mode="light" aria-pressed="${!['mist', 'ink'].includes(document.documentElement.dataset.style)}">浅色阅读</button><button data-theme-mode="dark" aria-pressed="${['mist', 'ink'].includes(document.documentElement.dataset.style)}">深色沉浸</button></div>
    <div class="choices">${lookOptions()}</div>
    <h3>动效</h3><div class="modes" role="group" aria-label="动效强度">${Object.entries(
      modes,
    )
      .map(
        ([key, [name]]) =>
          `<button data-level="${key}" aria-pressed="${key === mode}">${name}</button>`,
      )
      .join('')}</div>
    <p class="hint" id="modeHint">${modes[mode][1]}</p><p class="localHint">外观仅保存在本机，动效遵循系统设置</p>`)
  const sheet = overlay
  sheet.classList.add('appearance')
  for (const button of sheet.querySelectorAll('[data-theme-mode]')) {
    button.onclick = async () => {
      const next = button.dataset.themeMode === 'light' ? 'paper' : 'ink'
      const oldTheme = db.theme
      if (oldTheme === next) return
      sheet.querySelectorAll('button').forEach((el) => (el.disabled = true))
      try {
        db.theme = next
        applyStyle(next)
        await save()
        sheet.querySelectorAll('[data-theme-mode]').forEach((el) => el.setAttribute('aria-pressed', String(el === button)))
        sheet.querySelectorAll('.look').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.style === next && !el.dataset.art)))
        render()
        pulse()
      } catch {
        db.theme = oldTheme
        applyStyle(oldTheme)
        toast('未能切换主题，请重试')
      } finally {
        sheet.querySelectorAll('button').forEach((el) => (el.disabled = false))
      }
    }
  }
  const levels = sheet.querySelectorAll('[data-level]')
  function showMode(level) {
    applyMotion(level)
    for (const b of levels)
      b.setAttribute('aria-pressed', String(b.dataset.level === level))
    sheet.querySelector('#modeHint').textContent = modes[level][1]
  }
  for (const button of levels)
    button.onclick = async () => {
      const old = document.documentElement.dataset.motion
      const level = button.dataset.level
      if (old === level) return
      sheet.querySelectorAll('button').forEach((el) => (el.disabled = true))
      showMode(level)
      db.motion = level
      try {
        await save()
        pulse()
      } catch {
        db.motion = old
        showMode(old)
        toast('动效保存失败，请重试')
      } finally {
        sheet.querySelectorAll('button').forEach((el) => (el.disabled = false))
      }
    }
  for (const button of sheet.querySelectorAll('.look')) {
    button.onclick = async (event) => {
      const focusAfterClose = () => {
        if (!event.detail) $('palette')?.focus({ preventScroll: true })
      }
      if (button.getAttribute('aria-pressed') === 'true') {
        closeSheet(sheet)
        focusAfterClose()
        return
      }
      const oldTheme = db.theme,
        oldScenes = db.scenes
      const { style, art } = button.dataset
      const controls = sheet.querySelectorAll('button')
      controls.forEach((el) => (el.disabled = true))
      sheet.setAttribute('aria-busy', 'true')
      try {
        if (art) {
          const image = new Image()
          image.src = artwork(art)
          await image.decode()
          db.scenes = { ...oldScenes, [style]: art }
        }
        db.theme = style
        applyStyle(style)
        await save()
      } catch {
        db.theme = oldTheme
        db.scenes = oldScenes
        applyStyle(oldTheme)
        toast('未能应用外观，请重试')
        return
      } finally {
        sheet.removeAttribute('aria-busy')
        controls.forEach((el) => (el.disabled = false))
      }
      if (!minimal()) {
        document.querySelector('.app header')?.animate?.(
          [
            { opacity: 0.4, transform: 'translateY(-4px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1)' },
        )
      }
      pulse()
      closeSheet(sheet)
      focusAfterClose()
    }
  }
}
function toast(t) {
  document.querySelector('.toast')?.remove()
  const n = document.createElement('div')
  n.className = 'toast'
  n.setAttribute('role', 'status')
  n.textContent = t
  document.body.append(n)
  clearTimeout(timer)
  timer = setTimeout(() => n.remove(), 1800)
}
const weekdays = '日一二三四五六'
function dateTitle(date) {
  return `${date.getMonth() + 1}月${date.getDate()}日　星期${weekdays[date.getDay()]}`
}
function week(date, tasks) {
  const marked = new Set(tasks.filter((t) => !t.done).map((t) => t.date))
  const monday = new Date(date)
  monday.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return `<div class="week" aria-label="本周任务">${Array.from(
    { length: 7 },
    (_, i) => {
      const d = new Date(monday)
      d.setDate(d.getDate() + i)
      const key = localDate(d)
      return `<button data-date="${key}" aria-label="${dateTitle(d)}" aria-pressed="${!showAll && key === localDate(date)}" class="${marked.has(key) ? 'marked' : ''}"><i class="marker"></i><span>${weekdays[d.getDay()]}</span><b>${d.getDate()}</b></button>`
    },
  ).join('')}</div>`
}
function taskRows(tasks, completed, showDate = showAll) {
  if (!tasks.length) return ''
  return `<div class="tasks">${tasks
    .map((t) => {
      const { title, order, time } = slot(t)
      return `<div class="item ${completed ? 'done' : ''}">
    <div class="rowActions" aria-hidden="true"><button tabindex="-1" data-action="date">${icon(CalendarClock)}改期</button><button tabindex="-1" data-action="delete">${icon(Trash2)}删除</button></div>
    <div class="face"><button class="toggle" aria-label="${completed ? '重新打开' : '完成'}${esc(t.title)}" data-task="${esc(t.id)}"><span class="tick">${completed ? icon(Check) : ''}</span></button>
    <button class="details" data-edit="${esc(t.id)}"><span><strong>${t.priority === 'high' ? '<em class="important">重要</em>' : ''}${esc(title)}</strong>${taskBadge(t)}${time && !showDate && !completed ? `<small class="countdown" data-minute="${order}" data-day="${esc(t.date)}"></small>` : ''}${showDate ? `<small class="${overdue(t) ? 'late' : ''}">${overdue(t) ? '已逾期 · ' : ''}${esc(t.date || '未安排')}</small>` : ''}</span>
    <small class="time ${time ? 'scheduled' : ''}">${time || (t.minutes ?? 30) + ' 分钟'}</small></button></div></div>`
    })
    .join('')}</div>`
}
function empty(today) {
  return `<div class="empty"><i>${icon(today ? ListChecks : Feather)}</i><strong>${today ? (showAll ? '还没有任务' : chosen && chosen !== localDate() ? '这天还没有安排' : '今天还没有安排') : '还没有记录'}</strong><button id="first">${icon(Plus)}${today ? '添加任务' : '写一条记录'}</button></div>`
}
function completion(total, finished) {
  if (!total) return '暂无安排'
  if (!finished) return '<span class="openCount">' + total + ' 项待办</span>'
  const percent = (100 * finished) / total
  const remaining = total - finished
  const display = remaining ? Math.min(99, Math.round(percent)) : 100
  return `<svg class="completion" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle class="arc" cx="12" cy="12" r="9" pathLength="100" stroke-dasharray="100" style="stroke-dashoffset:${100 - percent}"/></svg>已完成 <span class="percentage" role="img" aria-label="${display}%"><span class="rollingValue" aria-hidden="true">${display}%</span></span><span class="count">${remaining ? '剩余 ' + remaining + ' 项' : '共 ' + total + ' 项'}</span>`
}
function noteRows(notes, detail = false) {
  return journalEntries(notes, {
    theme: document.documentElement.dataset.style,
    projects: db.items,
    detail,
  })
}
function readerDate(note) {
  if (!note?.date || !/^\d{4}-\d{2}-\d{2}$/.test(note.date)) return '未标日期'
  const date = new Date(note.date + 'T12:00:00')
  return `${date.getFullYear()}年 ${date.getMonth() + 1}月 ${date.getDate()}日　星期${weekdays[date.getDay()]}`
}
function readerParagraphs(body) {
  const text = String(body || '').trim()
  if (!text) return '<p class="readerEmpty">这条记录还没有正文。</p>'
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${esc(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('')
}
function recordReader(note) {
  const project = note.goal && db.items[note.goal]?.kind === 'goal'
    ? db.items[note.goal].title
    : ''
  const cover = typeof note.cover === 'string' && /^(https?:|data:image\/|assets\/)/.test(note.cover)
    ? `<figure class="readerCover"><img src="${esc(note.cover)}" alt=""></figure>`
    : ''
  const panel = modal(`<div class="readerChrome"><button class="readerBack" data-close>${icon(ChevronLeft)}<span>记录</span></button><div class="readerActions"><button data-reader-task>建任务</button><button data-reader-edit>编辑</button></div></div>
    <article class="readerArticle">
      <p class="readerEyebrow">${project ? esc(project) : 'PlanPilot 记录'}</p>
      <h1>${esc(note.title || '未命名记录')}</h1>
      <div class="readerMeta"><span>${esc(readerDate(note))}</span><span>文字摘录</span></div>
      ${readerParagraphs(note.body)}
      ${cover}
      <div class="readerSource"><span>来源 · ${project ? esc(project) : '个人记录'}</span><span>→</span></div>
    </article>
    <div class="readerFooter"><span>${esc(readerDate(note))}</span><span>文字摘录</span></div>`)
  panel.classList.add('readerSheet')
  panel.querySelector('[data-reader-edit]').onclick = () => {
    panel.remove()
    editor(note)
  }
  panel.querySelector('[data-reader-task]').onclick = () => {
    panel.remove()
    editor(null, true, { ...note, fromNote: true })
  }
  return panel
}
function projectDetail(goal, all, notes) {
  const tasks = filterTasks(
    all.filter((t) => t.kind === 'task' && t.goal === goal.id),
    'all',
  )
  const open = tasks.filter((t) => !t.done),
    done = tasks.filter((t) => t.done)
  const related = notes.filter((n) => n.goal === goal.id)
  const paused = projectPaused(goal, db.goalInfo)
  const index = projectOrder(
    all.filter((g) => g.kind === 'goal'),
    db.goalInfo,
  ).findIndex((g) => g.id === goal.id)
  const cover = projectCover(
    goal,
    { completed: done.length, total: tasks.length, notes: related.length },
    index,
    db.goalInfo,
    true,
  )
  return `<div class="projectHead projectBack"><button id="projectsBack">${icon(ChevronLeft)}全部项目</button><button data-edit="${esc(goal.id)}">${icon(Pencil)}编辑</button></div>
 <div class="projectInfo">${cover}${goal.body ? '<p>' + esc(goal.body) + '</p>' : ''}</div>
 <section class="librarySection detailSection"><div class="projectHead"><h2>任务</h2>${!paused && !goal.done ? '<button data-add-child="task">' + icon(Plus) + '添加任务</button>' : ''}</div>
 ${tasks.length ? taskRows(open, false, true) + taskRows(done, true, true) : '<p class="hint">暂无任务</p>'}</section>
 <section class="librarySection detailSection"><div class="projectHead"><h2>记录</h2><button data-add-child="note">${icon(Plus)}写记录</button></div>
 ${related.length ? noteRows(related, true) : '<p class="hint">暂无关联记录</p>'}</section>`
}
const navigation = `<nav class="bottom" aria-label="主导航"><div class="tabs">
 <button data-tab="today"><i class="marker"></i>${icon(CalendarDays)}今日</button>
 <button data-tab="projects"><i class="marker"></i>${icon(FolderOpen)}项目</button>
 <button data-tab="notes"><i class="marker"></i>${icon(NotebookText)}记录</button></div>
 <button id="dismissCreate" aria-label="关闭新建菜单" hidden tabindex="-1"></button>
 <div id="createMenu" role="group" aria-label="新建" hidden>
   <button data-create="timeline">${icon(CalendarClock)}时间轴与专注</button>
   <button data-create="inbox">${icon(ListChecks)}快速收集</button>
   <button data-create="task">${icon(SquareCheckBig)}新建任务</button>
   <button data-create="goal">${icon(FolderPlus)}新建项目</button>
   <button data-create="note">${icon(Feather)}写记录</button>
 </div>
 <button class="primary" id="add" aria-label="新建" aria-expanded="false" aria-controls="createMenu">${icon(Plus)}</button></nav>`

function render() {
  const all = rows(),
    today = tab === 'today',
    date = chosen ? new Date(chosen + 'T12:00:00') : new Date()
  const tasks = all.filter((x) => x.kind === 'task'),
    ts = showAll
      ? filterTasks(tasks, filter)
      : tasks.filter((t) => t.date === localDate(date))
  const goals = all.filter((g) => g.kind === 'goal')
  const projects = tab === 'projects'
  const project = projects && goals.find((g) => g.id === activeProject)
  const lateCount = tasks.filter(overdue).length
  const ns = all
    .filter((x) => x.kind === 'note')
    .reverse()
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  const todo = ts.filter((x) => !x.done),
    done = ts.filter((x) => x.done),
    pending = Object.keys(db.pending).length,
    online = !!db.link
  const conflictsPending = Object.keys(db.problems).length > 0
  const synced =
    online &&
    db.last &&
    !syncing &&
    !db.error &&
    !pending &&
    !conflictsPending &&
    navigator.onLine
  const syncLabel = !online
    ? '离线使用'
    : syncing
      ? '同步中'
      : db.error
        ? '同步异常'
        : conflictsPending
          ? '待处理'
          : pending
            ? pending + ' 条待同步'
            : synced
              ? '已同步'
              : '已配对'
  const daily = today && !showAll
  const theme = document.documentElement.dataset.style
  const quietStatus =
    daily &&
    theme === 'mist' &&
    !(online && (syncing || db.error || conflictsPending || pending))
  if (daily) {
    todo.sort(priorityOrder(localDate(date)))
    done.sort(byTime)
  }
  const minutes = todo.reduce((sum, t) => sum + Number(t.minutes ?? 30), 0)
  const duration =
    (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时' : '') +
    (minutes % 60 ? ' ' + (minutes % 60) + ' 分钟' : '')
  const title = today ? '全部任务' : projects ? '项目' : '记录'
  const projectTasks = projects
    ? tasks.filter((t) =>
        project ? t.goal === project.id : db.items[t.goal]?.kind === 'goal',
      )
    : []
  const workspaceCaption = projects
    ? (project ? '项目详情' : goals.length + ' 个项目') +
      '　·　' +
      projectTasks.filter((t) => !t.done).length +
      ' 项待办'
    : ns.length + ' 条记录'
  const matrix = !today && theme === 'dots'
  const moon = !today && theme === 'mist'
  const illustrated = document.documentElement.hasAttribute('data-illustrated')
  const sceneAction = moon
    ? `<button id="pilo" class="moonGuide" aria-label="${projects ? '让 Pilo 查看项目待办' : '让 Pilo 找到最近的记录'}">${illustrated ? '' : `<img src="${img(projects ? 'working' : 'reading')}" alt="Pilo">`}</button>`
    : matrix
      ? matrixSummary(projects, projects ? projectTasks : ns)
      : ''
  const caption = matrix
    ? projects
      ? '未来 7 天'
      : '近 7 天'
    : workspaceCaption
  const section = today
    ? ''
    : 'library ' +
      (projects ? 'withProjects' : 'withNotes') +
      (project ? ' projectPage' : '')
  const content = projects
    ? project
      ? projectDetail(project, all, ns)
      : projectList(goals, all, db.goalInfo)
    : today
      ? `
   ${showAll ? filters(filter) : ''}
   <section class="agendaSection currentSection"><div class="group"><h2>${done.length && !todo.length ? '已全部完成' : daily ? (localDate(date) === localDate() ? '今日日程' : '当日日程') : '待办'}${minutes ? '<small class="remaining">' + duration.trim() + '</small>' : ''}</h2><div class="scopeActions">${!showAll && lateCount ? '<button class="lateCount">' + lateCount + ' 项逾期</button>' : ''}<button id="scope">${showAll ? '回到今天' : '全部任务'}${icon(ChevronRight)}</button></div></div>
   ${ts.length ? taskRows(todo, false) : showAll && filter !== 'all' ? '<div class="empty"><strong>' + { late: '没有逾期任务', soon: '未来 7 天暂无待办', high: '没有重要待办' }[filter] + '</strong><button data-filter="all">查看全部任务</button></div>' : empty(true)}</section>
   ${done.length ? `<section class="agendaSection completedSection"><button class="fold" aria-expanded="${!folded}">已完成 <small>${done.length}</small>${icon(folded ? ChevronRight : ChevronDown)}</button>${folded ? '' : taskRows(done, true)}</section>` : ''}`
      : ns.length
        ? noteRows(ns)
        : empty(false)
  const conflicts = Object.entries(db.problems || {})
    .map(([id, problem]) => {
      const local = problem.local,
        remote = problem.current
      const describe = (x) =>
        x
          ? `<strong>${esc(x.title)}</strong> <small>${esc(x.date)} ${x.kind === 'task' ? (x.done ? '已完成' : '待办') : ''}</small><p>${esc(x.body)}</p>`
          : '已删除或移出同步范围'
      return `<section class="conflict" data-conflict="${esc(id)}">${
        problem.error
          ? `<strong>这条修改未同步</strong><p>${esc(problem.error)}</p><button data-edit="${esc(id)}">检查「${esc(local.title)}」</button>`
          : `<strong>两端内容不一致</strong><div>手机 · ${describe(local)}</div><div>电脑 · ${describe(remote)}${diff(local,remote)}</div>
     <button data-resolve="copy">保留手机副本</button><button data-resolve="server">${remote ? '使用电脑版本' : '接受电脑删除'}</button>`
      }</section>`
    })
    .join('')
  const top = `<div class="top">${daily && ['rose', 'dots'].includes(theme) ? `<button class="brand assistantBrand" id="pilo" aria-label="PlanPilot，打开 Pilo">PlanPilot${icon(Sparkles)}</button>` : '<div class="brand">PlanPilot</div>'}
 ${daily && ['paper', 'ink'].includes(theme) ? `<button id="pilo" class="piloMini" aria-label="打开 Pilo"><img src="${img('greeting')}" alt="Pilo"></button>` : ''}
 <button class="state" id="status"></button>
 <button id="find" aria-label="搜索任务、项目和记录">${icon(Search)}</button><button id="palette" aria-label="外观">${icon(Palette)}</button></div>`
  const hero = daily
    ? dayHeader(
        theme,
        date,
        todo,
        completion(ts.length, done.length),
        illustrated
          ? ''
          : img(todo.length || !done.length ? 'sitting' : 'success'),
      )
    : `<div class="hero"><div class="summary">${today ? `<button id="month" aria-label="打开月历"><small>${dateTitle(new Date())}</small>${icon(ChevronDown)}</button>` : ''}<h1 class="${today && title.length > 3 ? 'long' : ''}">${title}</h1>
 <p>${today ? (showAll && filter !== 'all' ? { late: '已逾期', soon: '未来 7 天', high: '重要待办' }[filter] + '　·　' + ts.length + ' 项' : completion(ts.length, done.length)) : caption}</p></div>${sceneAction}</div>`
  mountView({
    classes: `app ${daily ? 'daily' : ''} ${today ? 'withWeek' : section}`,
    theme,
    top,
    hero,
    conflicts,
    content,
    tab,
    syncLabel,
    syncDescription: syncLabel + '，查看同步状态',
    syncContent:
      icon(synced ? Check : online ? RefreshCw : CloudOff) +
      (quietStatus ? '' : syncLabel),
    week: today ? week(date, tasks) : '',
    ask:
      !daily && !moon
        ? `<button class="askPilo" aria-haspopup="dialog">${icon(Sparkles)}问问 Pilo</button>`
        : '',
    nav: navigation,
  })
  bind()
  const schedule = document.querySelector('.scheduleBand:enabled')
  if (schedule)
    schedule.onclick = () =>
      openActivity(
        localDate(date),
        todo.filter((t) => slot(t).time),
      )
  if (moon) $('pilo').onclick = pilo
  const morePilo = document.querySelector('.askPilo')
  if (morePilo) morePilo.onclick = pilo
  if (matrix) {
    const entries = projects ? projectTasks.filter((t) => !t.done) : ns
    document.querySelectorAll('[data-activity]:enabled').forEach((button) => {
      button.onclick = () => openActivity(button.dataset.activity, entries)
    })
  }
  refreshClock()
  window.dispatchEvent(new Event('viewrendered'))
}
function switchView() {
  transitionView(render)
}
let listScroll = 0
function viewProject(id, source) {
  const leaving = activeProject
  if (id && !leaving) listScroll = tab === 'projects' ? scrollY : 0
  tab = 'projects'
  activeProject = id
  transitionView(render, {
    from: id ? source : document.querySelector('.projectInfo .cover'),
    to: id
      ? '.projectInfo .cover'
      : '[data-project="' + CSS.escape(leaving) + '"]',
    top: id ? 0 : listScroll,
    returning: !id,
  })
}
function bind() {
  if ($('month'))
    $('month').onclick = () => {
      const panel = monthPicker(
        chosen || localDate(),
        rows().filter((t) => t.kind === 'task'),
        modal,
        (date, panel) => {
          closeSheet(panel)
          chosen = date
          showAll = false
          transitionView(render, { top: 0, day: true })
        },
      )
      expandSheet(panel, document.querySelector('.week'), 'calendar')
    }
  document.querySelectorAll('[data-filter]').forEach(
    (b) =>
      (b.onclick = () => {
        filter = b.dataset.filter
        switchView()
      }),
  )
  document
    .querySelectorAll('[data-project]')
    .forEach((b) => (b.onclick = () => viewProject(b.dataset.project, b)))
  if ($('projectsBack')) $('projectsBack').onclick = () => viewProject('')
  document
    .querySelectorAll('[data-new-project]')
    .forEach((b) => (b.onclick = () => projectEditor()))
  document
    .querySelectorAll('[data-add-child]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          editor(null, b.dataset.addChild === 'task', { goal: activeProject })),
    )
  document.querySelectorAll('[data-from-note]').forEach(
    (b) =>
      (b.onclick = () => {
        const note = db.items[b.dataset.fromNote]
        if (note) editor(null, true, { ...note, fromNote: true })
      }),
  )
  $('find').onclick = searchDialog
  $('palette').onclick = palette
  document.querySelectorAll('[data-tab]').forEach(
    (x) =>
      (x.onclick = () => {
        if (x.dataset.tab === 'today') {
          chosen = ''
          showAll = false
        }
        if (x.dataset.tab === 'projects' && tab === 'projects' && activeProject)
          return viewProject('')
        activeProject = ''
        if (
          tab === x.dataset.tab &&
          tab !== 'today' &&
          !document.querySelector('.projectPage')
        ) {
          window.scrollTo(0, 0)
          return
        }
        tab = x.dataset.tab
        transitionView(render, { top: 0 })
      }),
  )
  bindWeek(document.querySelector('.week'), (key, previewed) => {
    if (!showAll && key === (chosen || localDate())) return
    chosen = key
    showAll = false
    transitionView(render, { previewed, day: true })
  })
  const late = document.querySelector('.lateCount')
  if (late)
    late.onclick = () => {
      filter = 'late'
      showAll = true
      chosen = ''
      switchView()
    }
  if ($('scope'))
    $('scope').onclick = () => {
      filter = 'all'
      showAll = !showAll
      chosen = ''
      switchView()
    }
  const fold = document.querySelector('.fold')
  if (fold)
    fold.onclick = () => {
      folded = !folded
      render()
      if (!folded) document.querySelector('.fold')?.classList.add('unfolded')
      document.querySelector('.fold')?.focus({ preventScroll: true })
    }
  document
    .querySelectorAll('[data-edit]')
    .forEach((x) => (x.onclick = () => editor(db.items[x.dataset.edit])))
  bindHold({modal,editor,toast})
  bindCreate((kind) =>
    kind==='timeline'?timeline(chosen||localDate(),{modal,toast,editor,autoSync}):kind==='inbox'?openInbox({modal,editor,toast}):kind === 'goal'
      ? projectEditor()
      : editor(null, kind === 'task', {
          goal: tab === 'projects' ? activeProject : '',
        }),
  )
  bindTaskGestures(document.querySelector('.list'), taskAction)
  if ($('first')) $('first').onclick = () => editor(null, tab === 'today')
  if (tab === 'today' && $('pilo')) $('pilo').onclick = pilo
  if ($('meetPilo')) $('meetPilo').onclick = pilo
  $('status').onclick = () => syncDialog()
  document
    .querySelectorAll('[data-task]')
    .forEach((x) => (x.onclick = () => toggle(x.dataset.task)))
  document.querySelectorAll('[data-note]').forEach(
    (x) =>
      (x.onclick = () => {
        const note = db.items[x.dataset.note]
        if (!note) return
        recordReader(note)
        expandSheet(overlay, x, 'journal')
      }),
  )
  document.querySelectorAll('[data-resolve]').forEach(
    (x) =>
      (x.onclick = () => {
        const id = x.closest('[data-conflict]').dataset.conflict
        if (
          x.dataset.resolve === 'server' &&
          !confirm('这会放弃手机上的修改，确定继续吗？')
        )
          return
        resolve(id, x.dataset.resolve)
          .then(autoSync)
          .catch((e) => toast(e.message))
      }),
  )
}
function modal(inner, submit) {
  document.querySelectorAll('.sheet.closing').forEach((el) => el.remove())
  const s = document.createElement('div')
  s.className = 'sheet open'
  s.innerHTML = '<section>' + inner + '</section>'
  document.body.append(s)
  overlay = s
  s.querySelectorAll('[data-close]').forEach(
    (x) => (x.onclick = () => closeSheet(s)),
  )
  s.querySelector('.close')?.setAttribute('aria-label', '关闭')
  s.querySelector('section').setAttribute('role', 'dialog')
  s.querySelectorAll('.field').forEach((field) => {
    const input = field.querySelector('input, textarea, select')
    input.id = 'field-' + input.name
    field.querySelector('label').htmlFor = input.id
  })
  s.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !s.querySelector('[aria-busy=true]'))
      closeSheet(s)
    if (e.key !== 'Tab') return
    const controls = [
      ...section.querySelectorAll('button,input,textarea,select'),
    ].filter((el) => !el.disabled && el.getClientRects().length)
    const first = controls[0],
      last = controls[controls.length - 1]
    if (!first) return
    if (e.shiftKey && [section, first].includes(document.activeElement)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  })
  const section = s.querySelector('section')
  section.tabIndex = -1
  section.setAttribute('aria-modal', 'true')
  section.setAttribute(
    'aria-label',
    section.querySelector('h2')?.textContent || '详情',
  )
  section.focus({ preventScroll: true })
  const f = s.querySelector('form')
  if (f)
    f.onsubmit = async (e) => {
      e.preventDefault()
      if (f.ariaBusy === 'true') return
      f.ariaBusy = 'true'
      const data = new FormData(f)
      const controls = s.querySelectorAll('button,input,textarea,select')
      controls.forEach((el) => (el.disabled = true))
      try {
        await submit(data)
      } finally {
        f.ariaBusy = 'false'
        controls.forEach((el) => (el.disabled = false))
      }
    }
  return s
}
function projectEditor(old) {
  const requiresDate =
    old && db.goalInfo?.[old.id]?.type && db.goalInfo[old.id].type !== 'work'
  const panel = modal(
    `<button class="close" data-close>${icon(X)}</button><h2>${old ? '编辑' : '新建'}项目</h2>
 <form><div class="field"><label>项目名称</label><input name="title" maxlength="500" placeholder="例如，产品发布" required value="${esc(old?.title)}"></div>
 <div class="field"><label>截止日期${requiresDate ? '' : '（选填）'}</label><input name="date" type="date" ${requiresDate ? 'required' : ''} value="${esc(old?.date)}"></div>
 <div class="field"><label>项目说明</label><textarea name="body" maxlength="100000" placeholder="目标、范围或关键节点（选填）">${esc(old?.body)}</textarea></div>
 ${old && !projectPaused(old, db.goalInfo) ? '<label class="finishProject"><input type="checkbox" name="done" ' + (old.done ? 'checked' : '') + '>标记项目已完成</label>' : ''}
 <div class="actions"><button type="button" data-close>取消</button><button class="primary">保存</button></div><div class="error" role="alert"></div></form>`,
    async (f) => {
      try {
        const date = String(f.get('date')),
          title = String(f.get('title')).trim()
        if (!title) throw Error('请填写项目名称')
        if (date && date !== old?.date && date < localDate())
          throw Error('新的截止日期不能早于今天')
        if (old && db.items[old.id] !== old)
          throw Error('项目已更新，请重新打开。')
        const done = f.has('done')
        if (
          done &&
          !old?.done &&
          rows().some((x) => x.kind === 'task' && x.goal === old.id && !x.done)
        )
          throw Error('请先完成项目下的待办。')
        const item = {
          ...(old || { id: 'm-' + uuid(), kind: 'goal', version: '' }),
          title,
          date,
          body: String(f.get('body')).trim(),
          done,
        }
        await edit(item)
        closeSheet(panel)
        viewProject(item.id)
        toast('已保存到手机')
        autoSync()
      } catch (e) {
        panel.querySelector('.error').textContent = e.message
      }
    },
  )
}
function editor(old, newTask = false, seed = {}) {
  if (old?.kind === 'goal') return projectEditor(old)
  if (old?.rich) {
    modal(
      `<button class="close" data-close>×</button><h2>${esc(old.title)}</h2><p class="hint">富文本记录，请在电脑上编辑</p><p style="white-space:pre-wrap">${esc(old.body)}</p>`,
    )
    return
  }
  const task = old ? old.kind === 'task' : newTask,
    today = (tab === 'today' && !showAll && chosen) || localDate()
  const goals = rows().filter((g) => g.kind === 'goal')
  const originalGoal = old?.goal || seed.goal || ''
  const allowed = goals.some(
    (g) =>
      g.id === originalGoal &&
      (!task || (!g.done && !projectPaused(g, db.goalInfo))),
  )
  const initial = allowed ? originalGoal : ''
  const canChoose =
    !old ||
    (!old.version &&
      !db.pending[old.id]?.sent &&
      (!originalGoal || allowed || db.problems[old.id]?.error))
  const projectInput = canChoose
    ? projectField(goals, initial, db.goalInfo, task)
    : db.items[originalGoal]
      ? '<p class="localHint">所属项目 · ' +
        esc(db.items[originalGoal].title) +
        '</p>'
      : ''
  const draft = old || seed
  const panel = modal(
    `<button class="close" data-close>×</button>
   <div class="editorIntro"><span class="editorKicker">${task ? '任务安排' : '工作记录'}</span><h2>${seed.fromNote ? '从记录新建任务' : (old ? '编辑' : '新建') + (task ? '任务' : '记录')}</h2><p>${task ? '先确定今天要推进的事情，再补充细节。' : '记录当下的想法、进展或决定。'}</p></div>
   ${seed.fromNote ? '<p class="hint editorNotice">已复制标题和正文，保存后原记录保留。</p>' : ''}
   ${!old && originalGoal && !allowed ? '<p class="hint editorNotice">原项目不可用，请选择其他项目或使用默认收件箱。</p>' : ''}<form class="taskEditorForm">
   <div class="editorBlock editorCore"><div class="field"><label>标题</label><input name="title" maxlength="500" required value="${esc(draft.title)}" placeholder="${task ? '例如 10:00 产品评审' : '给记录起个标题'}"></div>
   ${
     task
       ? `<div class="rowFields"><div class="field"><label>日期</label><input name="date" type="date" required value="${esc(old?.date || seed.date || today)}"></div>
   <div class="field"><label>预计用时 <em>分钟</em></label><input name="minutes" type="number" min="0" max="1440" value="${old?.minutes ?? 30}"></div></div></div>
   <div class="editorBlock editorSchedule"><div class="blockHeading"><strong>安排日期</strong><span>快速选择或自定义</span></div>${quickDates()}<div class="priorityHeading"><strong>优先级</strong><span>影响首页排序</span></div><div class="priorities">${[
     ['low', '低优先'],
     ['medium', '普通'],
     ['high', '重要'],
   ]
     .map(
       ([v, n]) =>
         `<label><input type="radio" name="priority" value="${v}" ${(old?.priority || 'medium') === v ? 'checked' : ''}><span>${n}</span></label>`,
     )
     .join('')}</div></div>`
       : ''
   }
   ${projectInput ? '<div class="editorBlock editorProject"><div class="blockHeading"><strong>归属</strong><span>方便之后按项目查看</span></div>' + projectInput + '</div>' : ''}
   ${task?`<div class="editorBlock editorAdvanced">${extras(old)}</div>`:''}
   <div class="editorBlock editorNotes"><div class="blockHeading"><strong>${task ? '备注' : '内容'}</strong><span>${task ? '选填' : '把上下文留在这里'}</span></div><div class="field"><label class="sr-only">${task ? '备注' : '内容'}</label><textarea name="body" placeholder="${task ? '补充任务细节（选填）' : '写下想法或工作进展…'}" maxlength="100000" ${task ? '' : 'required'}>${esc(draft.body)}</textarea></div></div>
   <div class="actions"><button type="button" data-close>取消</button><button class="primary">保存</button></div><div class="error" role="alert"></div></form>`,
    async (f) => {
      const item = old || {
        id: 'm-' + uuid(),
        kind: task ? 'task' : 'note',
        version: '',
        goal: '',
      }
      const goal = canChoose ? f.get('goal') || '' : item.goal
      const next = Object.assign({}, item, {
        goal,
        title: String(f.get('title')).trim(),
        body: String(f.get('body')).trim(),
        ...(task ? { priority: String(f.get('priority')) } : {}),
        date: task ? String(f.get('date')) : old?.date || localDate(),
        minutes: Number(f.get('minutes') || 30),
        done: item.done || false,
      })
      if (!next.title) {
        overlay.querySelector('.error').textContent = '请填写标题'
        return
      }
      try {
        if (old && db.items[old.id] !== old)
          throw Error('内容已更新，请先保留输入，再重新打开编辑。')
        if (
          canChoose &&
          goal &&
          (!db.items[goal] ||
            (task &&
              (db.items[goal].done ||
                projectPaused(db.items[goal], db.goalInfo))))
        )
          throw Error('项目已变化，请重新选择项目。')
        const prefs=task?await readPrefs(f,next):{}
        if(old&&db.items[old.id]!==old)throw Error('任务有更新，请重新打开。')
        await commit([{item:next}],{...prefs,...(seed.incoming?{incoming:(db.incoming||[]).filter(r=>r.id!==seed.incoming)}:{})})
        clearDraft()
        if (!old && !(tab === 'projects' && goal && goal === activeProject)) {
          tab = task ? 'today' : 'notes'
          if (task) {
            showAll = false
            filter = 'all'
          }
          window.scrollTo(0, 0)
        }
        if (task && tab === 'today' && !showAll) chosen = next.date
        closeSheet(overlay)
        toast('已保存到手机')
        render()
        autoSync()
      } catch (e) {
        overlay.querySelector('.error').textContent = e.message
      }
    },
  )
  panel.classList.add('taskEditorSheet')
  if (task) bindDates(panel)
  const readPrefs=task?bindExtras(panel,old):null
  const clearDraft=editorDraft(panel,task,old,seed)
}
function taskAction(id, action) {
  const task = db.items[id]
  if (!task || task.kind !== 'task') return
  const remove = action === 'delete'
  const title = remove ? '删除任务' : '更改日期'
  modal(
    `<button class="close" data-close>${icon(X)}</button><h2>${title}</h2>
    <p class="actionTitle">${esc(task.title)}</p>
    <form>${
      remove
        ? '<p class="hint">可在「时间轴与专注 → 回收站」恢复。配对后删除也会同步到电脑。</p>'
        : `<div class="field"><label>安排在</label><input name="date" type="date" required value="${esc(task.date || localDate())}"></div>${quickDates()}`
    }
    <div class="actions"><button data-close type="button">取消</button><button class="primary ${remove ? 'destructive' : ''}">${remove ? '确认删除' : '保存'}</button></div><div class="error" role="alert"></div></form>`,
    async (form) => {
      try {
        if (db.items[id] !== task) throw Error('任务已更新，请重新打开。')
        const next = remove ? task : { ...task, date: String(form.get('date')) }
        if(remove)await trashTask(task)
        else await edit(next)
        closeSheet(panel)
        pulse()
        toast(remove ? '已删除任务' : '已改至 ' + next.date)
        autoSync()
      } catch (err) {
        panel.querySelector('.error').textContent = err.message
      }
    },
  )
  const panel = overlay
  if (!remove) bindDates(panel)
}
const toggling = new Set()
async function toggle(id) {
  const i = db.items[id]
  if (!i || toggling.has(id)) return
  if (
    i.done &&
    (db.items[i.goal]?.done ||
      (db.items[i.goal] && projectPaused(db.items[i.goal], db.goalInfo)))
  )
    return toast('请先重新开启所属项目')
  toggling.add(id)
  const animateRows = captureRows()
  try {
    if(!await finishTask(i))return
    pulse()
    toast(i.done ? '已重新打开' : '已完成')
    animateRows(id)
    autoSync()
  } catch (e) {
    toast(e.message)
  } finally {
    toggling.delete(id)
  }
}
function openActivity(date, entries) {
  const selected = entries.filter((t) => t.date === date).sort(byTime)
  const panel =
    modal(`<button class="close" data-close>${icon(X)}</button><h2>${dateTitle(new Date(date + 'T12:00:00'))}</h2><div class="results">
    ${selected.map((t) => `<button class="result"><span><small>${esc(db.items[t.goal]?.title || (t.kind === 'task' ? '待办' : '记录'))}</small><strong>${esc(t.title || '未命名记录')}</strong></span>${icon(ChevronRight)}</button>`).join('')}</div>`)
  panel.querySelectorAll('.result').forEach(
    (b, i) =>
      (b.onclick = () => {
        panel.remove()
        editor(selected[i])
      }),
  )
}

function pilo() {
  openPilo({
    tab,
    date: chosen || localDate(),
    goalID: tab === 'projects' ? activeProject : '',
    allTasks: tab === 'today' && showAll,
    filter,
    modal,
    img,
    editor,
    projectEditor,
    autoSync,
    syncDialog,
    save,
    toast,
  })
}
function searchDialog() {
  modal(
    `<button class="close" data-close>×</button><h2>搜索</h2><input id="query" type="search" aria-label="搜索任务、项目和记录" placeholder="搜索任务、项目和记录" autocomplete="off"><div class="results"></div>`,
  )
  const panel = overlay,
    input = $('query'),
    results = panel.querySelector('.results')
  const entries = rows()
    .filter((i) => ['note', 'task', 'goal'].includes(i.kind))
    .reverse()
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  function update() {
    const query = input.value.trim().toLocaleLowerCase()
    const matches = entries.filter((i) =>
      [i.title, i.body, i.date, db.items[i.goal]?.title].some((v) =>
        v?.toLocaleLowerCase().includes(query),
      ),
    )
    results.innerHTML = `<p class="hint" role="status">${query ? '找到 ' + matches.length + ' 项' : '任务、项目和记录'}</p>`
    let limit = 0
    function more() {
      results.querySelector('.more')?.remove()
      for (const item of matches.slice(limit, limit + 30)) {
        const el = document.createElement('button')
        el.className = 'result'
        const text = item.body || '',
          pos = Math.max(0, text.toLocaleLowerCase().indexOf(query) - 20)
        el.innerHTML = `<span><small>${item.kind === 'goal' ? '项目' : item.kind === 'note' ? '记录' : item.done ? '已完成' : '待办'}　${esc(item.date)}</small><strong>${esc(item.title || '未命名记录')}</strong>${text ? `<small>${esc(text.slice(pos, pos + 76))}</small>` : ''}</span>${icon(ArrowUpRight)}`
        el.onclick = () => {
          panel.remove()
          if (item.kind === 'goal') viewProject(item.id)
          else editor(item)
        }
        results.append(el)
      }
      limit += 30
      if (limit < matches.length) {
        const btn = document.createElement('button')
        btn.className = 'more'
        btn.textContent = '加载更多'
        btn.onclick = more
        results.append(btn)
      }
    }
    more()
  }
  input.oninput = update
  update()
  input.focus()
}
function syncDialog() {
  const pending = Object.keys(db.pending).length
  const info = db.link
    ? `<div class="syncbox"><strong>${esc(db.link.host)}</strong>
 <span class="hint">${db.last ? '上次同步 ' + new Date(db.last).toLocaleString('zh-CN') : '尚未完成首次同步'} · ${pending} 条待同步</span><p class="error" role="alert">${esc(db.error)}</p>
 <button class="primary" id="now">立即同步</button><button id="unlink">解除配对，保留手机内容</button>${dataLink()}</div>`
    : `<div class="scans"><button type="button" id="scan">扫描二维码</button><label for="ticket">从相册识别</label><input id="ticket" type="file" accept="image/*" hidden></div>
 <video muted playsinline hidden></video><p role="status" class="hint"></p>
 <form><div class="field"><label>电脑地址</label><input name="host" placeholder="例如 192.168.1.20" required autocomplete="off"></div><div class="field"><label>32 位配对码</label><input name="code" type="password" required autocomplete="off" placeholder="扫描后自动填写，也可手动粘贴"></div>
 <div class="actions"><button class="primary">配对并同步</button></div><div class="error" role="alert"></div></form>`
  let stop
  modal(
    `<button class="close" data-close>×</button><h2>同步与设备</h2><p class="hint">${db.link ? '在同一局域网内，打开应用或恢复连接后会自动同步。' : '在电脑的「设置 → 空间与设备」选择「配对手机」。配对后会双向同步项目、任务和记录。'}${db.frozen ? ' 请重新连接原工作空间。' : ''}</p>${info}${deviceLink()}`,
    async (f) => {
      stop?.()
      try {
        await pair(String(f.get('host')).trim(), String(f.get('code')))
        panel.remove()
        toast('已配对，正在同步')
        autoSync()
      } catch (e) {
        panel.querySelector('.error').textContent = e.message
      }
    },
  )
  const panel = overlay
  if($('deviceSettings'))$('deviceSettings').onclick=()=>{stop?.();panel.remove();openDevice({modal,toast})}
  if($('recovery'))$('recovery').onclick=()=>{stop?.();panel.remove();recovery({modal,toast,autoSync})}
  if (!db.link) {
    stop = scanPairing(panel, valid)
    return
  }
  const now = $('now'),
    unlink = $('unlink')
  now.onclick = async () => {
    if (syncing) {
      toast('正在同步，请稍候')
      return
    }
    now.disabled = unlink.disabled = true
    try {
      if (await sync()) {
        panel.remove()
        toast(
          Object.keys(db.problems).length
            ? '有修改需要确认'
            : Object.keys(db.pending).length
              ? '还有修改待同步'
              : '同步完成',
        )
      }
    } catch (e) {
      panel.querySelector('.error').textContent = e.message
    } finally {
      now.disabled = unlink.disabled = false
    }
  }
  unlink.onclick = async () => {
    if (!confirm('解除后将停止同步，手机内容会保留。确定解除配对吗？')) return
    try {
      await disconnect()
      panel.remove()
      toast('已解除配对')
    } catch (e) {
      toast(e.message)
    }
  }
}
window.addEventListener('goalReplaced', ({ detail: { from, to } }) => {
  if (activeProject === from) activeProject = to
  for (const option of document.querySelectorAll('select[name=goal] option'))
    if (option.value === from) option.value = to
})
window.addEventListener('stored', render)
window.addEventListener('stored',()=>refreshAlerts(toast))
async function boot() {
  try {
    await init()
    applyStyle(db.theme)
    applyMotion(db.motion)
    render()
    installEffects()
    refreshAlerts(toast)
    watchClock(() => {
      if (
        !document.querySelector(
          '.sheet, .creating, .tracking, .lifted, .scrubbing',
        ) &&
        document.activeElement?.id !== 'question'
      ) {
        render()
        return true
      }
      return false
    })
    return true
  } catch {
    $('app').innerHTML =
      '<div class="empty" role="alert"><strong>暂时无法打开本机数据</strong><p>请检查可用空间后重试，暂时不要卸载应用。</p><button id="retry">重新打开</button></div>'
    $('retry').onclick = () => location.reload()
    return false
  }
}

let retryTimer
let retryDelay = 1500
function scheduleSyncRetry(delay = retryDelay) {
  clearTimeout(retryTimer)
  retryTimer = setTimeout(autoSync, delay)
}
async function autoSync() {
  if (!db.link || syncing || db.frozen || document.hidden || !navigator.onLine)
    return
  if (
    document.querySelector(
      '.sheet:not(.closing), .creating, .tracking, .revealed, .scrubbing, .lifted',
    ) ||
    document.activeElement?.id === 'question'
  )
    return
  try {
    const hadWrites = Object.keys(db.pending).length > 0
    await sync()
    retryDelay = 1500
    if (
      hadWrites &&
      Object.values(db.pending).some(
        (p) => !p.sent && !db.problems[p.item.id] && !db.pending[p.item.goal],
      )
    ) {
      scheduleSyncRetry(1200)
    }
  } catch {
    /* Keep the status visible, then retry with a bounded backoff. */
    retryDelay = Math.min(60000, Math.round(retryDelay * 1.8))
    scheduleSyncRetry()
  }
}
boot().then((ready) => {
  if (!ready) return
  const incoming=()=>receive().catch(e=>toast(e.message))
  setupDevice({toast,receive:incoming,editor})
  incoming()
  window.addEventListener('online', autoSync)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden){incoming();refreshAlerts(toast);autoSync()}
  })
  setInterval(autoSync, 60000)
  autoSync()
})
