import {actionIntent} from './actions.js'
import { Capacitor, registerPlugin } from '@capacitor/core'
import {
  ArrowUp,
  ArrowLeft,
  Clock3,
  CalendarClock,
  AlarmClock,
  Flag,
  FileText,
  MessageCircle,
  ListTree,
  ScanSearch,
  ChevronDown,
  ChevronRight,
  Cloud,
  Monitor,
  Smartphone,
  X,
  Plus,
  NotebookPen,
  Check,
  Square,
  Paperclip,
  ListChecks,
  Sparkles,
} from 'lucide'
import {
  icon,
  esc,
  localDate,
  projectPaused,
  overdue,
  filterTasks,
} from './planning.js'
import { byTime } from './appearance.js'
import { ask, db, rows, uuid } from './sync.js'
import { pulse } from './interaction.js'

const direct = registerPlugin('PiloCloud')
const ios =
  Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('PiloCloud')
const routes = {
  cloud: [
    ios ? '电脑转接' : 'DeepSeek Flash',
    Cloud,
    '通过已配对的电脑使用 DeepSeek Flash',
  ],
  direct: ['iPhone 直连', Smartphone, '直连 DeepSeek Flash，无需电脑在线'],
  local: ['电脑本地', Monitor, '使用已配对电脑的本地模型'],
}
const sessions = new Map()
let workspace
const clip = (s, limit) => {
  const chars = Array.from(
    String(s || '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  return chars.length > limit
    ? chars.slice(0, limit).join('') + '…'
    : chars.join('')
}

function snapshot({ tab, date, goalID, allTasks, filter }) {
  const items = rows()
  const project = tab === 'projects',
    journal = tab === 'notes'
  const goal = project && goalID ? db.items[goalID] : null
  const goals = items.filter(
    (x) => x.kind === 'goal' && (!goalID || x.id === goalID),
  )
  const selected = items.filter(
    (x) =>
      x.kind === 'task' &&
      (project
        ? goalID
          ? x.goal === goalID
          : db.items[x.goal]?.kind === 'goal'
        : allTasks || x.date === date),
  )
  const tasks = allTasks ? filterTasks(selected, filter) : selected
  const notes = items
    .filter((x) => x.kind === 'note')
    .reverse()
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  const pending = tasks
    .filter(
      (t) =>
        !t.done &&
        (!project ||
          (db.items[t.goal] &&
            !db.items[t.goal].done &&
            !projectPaused(db.items[t.goal], db.goalInfo))),
    )
    .sort(
      (a, b) =>
        (a.date || '9999').localeCompare(b.date || '9999') || byTime(a, b),
    )
  const first = journal ? notes[0] : pending[0]
  const label = journal
    ? '最近记录'
    : project
      ? goal?.title || '全部项目'
      : allTasks
        ? { late: '已逾期', soon: '未来 7 天', high: '重要待办' }[filter] ||
          '全部任务'
        : date === localDate()
          ? '今日日程'
          : date.slice(5).replace('-', ' 月 ') + ' 日'
  const summary = journal
    ? notes.length + ' 条记录'
    : project && !goal
      ? goals.length + ' 个项目 · ' + pending.length + ' 项待办'
      : pending.length +
        ' 项待办 · ' +
        tasks.filter((t) => t.done).length +
        ' 项完成'
  const heading = journal
    ? '最近的记录'
    : project && first && overdue(first)
      ? '逾期待办'
      : '下一项待办'
  const quick = first
    ? first.title || '未命名记录'
    : project && !goal
      ? '新建项目'
      : '写一条记录'
  const starters = journal
    ? [
        [
          ListChecks,
          '提炼待办',
          '提取记录中的待办、负责人和期限，未写明的请标为待确认。',
        ],
        [FileText, '整理纪要', '按结论、分歧和下一步整理成简短的纪要。'],
        [ScanSearch, '查找线索', '哪些记录提到了同一个问题？列出日期和依据。'],
        [Flag, '梳理决定', '列出已经确定的决定和仍需确认的问题。'],
        [MessageCircle, '起草回复', '根据最近一条记录，拟一段简洁的跟进回复。'],
        [
          NotebookPen,
          '工作回顾',
          '把这些记录整理成简短的工作回顾，按日期标明进展。',
        ],
      ]
    : project
      ? [
          [
            ListChecks,
            goal ? '规划下一步' : '跟进顺序',
            goal
              ? '这个项目下一步怎么推进？'
              : '哪些项目最需要跟进？请列出依据。',
          ],
          [
            Flag,
            '识别风险',
            '结合截止日期与未完成项，找出项目风险并给出应对建议。',
          ],
          [
            FileText,
            '进度汇报',
            '帮我拟一段项目进度汇报，分清已知进展和后续计划。',
          ],
          [
            CalendarClock,
            '核对期限',
            '按时间梳理项目和待办的期限，标出逾期或可能冲突的事项。',
          ],
          [
            MessageCircle,
            '催办草稿',
            '选出最需要跟进的事项，写一段礼貌的催办消息，不要发送。',
          ],
          [
            ListTree,
            '拆分任务',
            '把最需要推进的待办拆成三个可以直接开始的步骤。',
          ],
        ]
      : [
          [ListChecks, '排优先级', '帮我排一下任务优先级，并说明先做哪一项。'],
          [
            Clock3,
            '安排半小时',
            '如果只有半小时，先做什么？给我一份能执行的计划。',
          ],
          [
            CalendarClock,
            '检查冲突',
            '检查安排中的时间冲突，只按明确的开始时间和时长判断，信息不足的请标出。',
          ],
          [
            AlarmClock,
            '梳理逾期',
            '梳理逾期任务，按紧急程度给我一份补做建议。',
            'late',
          ],
          [
            ListTree,
            '拆分任务',
            '把最重要的待办拆成三个小步骤，并给出第一步。',
          ],
          [
            NotebookPen,
            '调整安排',
            '按已安排的时间和预计时长给出调整方案，标明哪些需要我确认。',
          ],
        ]
  const lines = [
    '今天是 ' + localDate(),
    (project || journal || allTasks ? clip(label, 100) : date) +
      ' · ' +
      summary,
  ]
  if (journal) {
    for (const n of notes.slice(0, 5))
      lines.push(
        [n.date, clip(n.title, 90), n.rich ? '仅标题' : clip(n.body, 330)]
          .filter(Boolean)
          .join(' · '),
      )
    if (notes.length > 5) lines.push('仅列出最近 5 条，正文为节选。')
  } else {
    if (project) {
      for (const g of goals.slice(0, 6))
        lines.push(
          [
            clip(g.title, 65),
            g.done
              ? '已完成'
              : projectPaused(g, db.goalInfo)
                ? '已暂停'
                : '进行中',
            g.date && '截止 ' + g.date,
          ]
            .filter(Boolean)
            .join(' · '),
        )
      if(goal){
        const linked=notes.filter(n=>n.goal===goal.id)
        for(const n of linked.slice(0,3))lines.push('关联记录 · '+clip(n.title,60)+' · '+(n.rich?'仅标题':clip(n.body,180)))
      }
      if (goals.length > 6) lines.push('仅列出前 6 个项目。')
    }
    for (const t of pending.slice(0, 12))
      lines.push(
        [
          t.date,
          clip(t.title, 94),
          t.priority === 'high' ? '重要' : '',
          t.minutes != null ? t.minutes + ' 分钟' : '',
          project && !goal ? clip(db.items[t.goal]?.title, 44) : '',
        ]
          .filter(Boolean)
          .join(' · '),
      )
    if (pending.length > 12) lines.push('仅列出前 12 个待办。')
  }
  return {
    label,
    summary,
    first,
    heading,
    quick,
    starters,
    context: Array.from(lines.join('\n')).slice(0, 4000).join(''),
    scope: [
      tab,
      project
        ? goalID
        : journal
          ? 'recent'
          : allTasks
            ? 'filter-' + filter
            : date,
    ].join('/'),
  }
}

export function openPilo(options) {
  const { modal, img, editor, projectEditor, syncDialog, tab, goalID } = options
  const page = snapshot(options)
  let info = page
  if (workspace !== db.workspace) {
    sessions.clear()
    workspace = db.workspace
  }
  const available = ios ? ['direct', 'cloud', 'local'] : ['cloud', 'local']
  let route = db.piloLocalOnly
    ? 'local'
    : available.includes(db.piloRoute)
      ? db.piloRoute
      : !db.link && ios
        ? 'direct'
        : 'cloud'
  const reference = () =>
    info !== page
      ? '逾期任务'
      : tab === 'projects'
        ? '项目'
        : tab === 'notes'
          ? '记录'
          : options.allTasks
            ? '任务'
            : info.label
  const panel = modal(`
    <div class="pilotHead">
      <h2>问问 Pilo</h2>
      <button id="pickModel" aria-expanded="false" aria-controls="modelChoices"></button>
      <button id="newChat" aria-label="新对话">${icon(Plus)}</button>
      <button class="close" aria-label="关闭" data-close>${icon(X)}</button>
    </div>
    <div class="pilotScroll">
      <div id="modelChoices" hidden>
        ${available.map((r) => `<button data-route="${r}">${icon(routes[r][1])}<span>${routes[r][0]}<small>${routes[r][2]}</small></span>${icon(Check)}</button>`).join('')}
        <div class="pilotTools"><button id="mobileSync">${db.link ? '同步与设备' : '配对电脑'}</button>${ios ? '<button id="configureKey">管理直连密钥</button>' : ''}</div>
      </div>
      <div id="starterMenu" hidden>
        <button id="backFromStarters">${icon(ArrowLeft)}快捷提问</button>
        <div class="pilotStarters">${page.starters.map(([glyph, label], i) => `<button data-starter="${i}">${icon(glyph)}<span>${label}</span></button>`).join('')}</div>
      </div>
      <div id="pageDetails" hidden>
        <button id="backToChat">返回提问</button>
        <div class="piloCard ${tab !== 'today' ? 'moonReview' : ''}">
          <img alt="" src="${img(tab === 'projects' ? 'working' : tab === 'notes' ? 'reading' : 'checking')}">
          <div><small>${esc(info.label)}</small><strong>${esc(info.summary)}</strong></div>
          <button id="quick"><span>${info.first ? esc(info.heading) + ' · ' : ''}${esc(info.quick)}</span>${icon(ChevronRight)}</button>
        </div>
        <p class="pilotSnapshot">${esc(info.context)}</p>
        <button id="attachPage" class="primary" aria-pressed="false">引用这份摘要</button>
      </div>
      <div id="turns" role="log" aria-label="当前对话"></div>
      <div id="requestState" role="status"></div>
    </div>
    <div class="pilotDock">
      <div class="pilotComposer">
        <textarea id="question" rows="2" maxlength="3000" placeholder="想问 Pilo 什么？" aria-label="向 Pilo 提问"></textarea>
        <div class="pilotContext">
          <button id="seePage" aria-controls="pageDetails" aria-expanded="false"></button>
          <button id="showStarters" aria-label="快捷提问" aria-expanded="false" aria-controls="starterMenu">${icon(Sparkles)}</button>
          <button id="ask" aria-label="发送问题">${icon(ArrowUp)}</button>
        </div>
      </div>
      <div class="pilotFoot"><small id="pilotPrivacy"></small><button id="setupRoute"></button></div>
    </div>`)
  panel.classList.add('pilotSheet')
  // A software keyboard may resize only the visual viewport in WKWebView.
  const viewport = window.visualViewport
  const resize = () => {
    if (!viewport) return
    const visibleHeight = Math.min(innerHeight, viewport.height)
    panel.style.height = visibleHeight < innerHeight ? visibleHeight + 'px' : ''
    panel.style.top = viewport.offsetTop + 'px'
    if (visibleHeight < innerHeight)
      panel.style.setProperty('--visible-height', visibleHeight + 'px')
    else panel.style.removeProperty('--visible-height')
    panel.classList.toggle('keyboardUp', innerHeight - visibleHeight > 100)
  }
  const detach = () => {
    window.removeEventListener('resize', resize)
    viewport?.removeEventListener('resize', resize)
    viewport?.removeEventListener('scroll', resize)
  }
  const dismiss = () => {
    detach()
    panel.remove()
  }
  resize()
  window.addEventListener('resize', resize)
  viewport?.addEventListener('resize', resize)
  viewport?.addEventListener('scroll', resize)
  panel.addEventListener('sheetclosing', detach, { once: true })
  const q = (s) => panel.querySelector(s)
  const field = q('#question'),
    log = q('#turns'),
    status = q('#requestState'),
    send = q('#ask'),
    picker = q('#modelChoices'),
    details = q('#pageDetails'),
    starters = q('#starterMenu'),
    scroller = q('.pilotScroll')
  let configured = false,
    checked = !ios,
    pending,
    session
  const active = () => panel.isConnected && !panel.classList.contains('closing')
  const attached = () =>
    q('#attachPage').getAttribute('aria-pressed') === 'true'
  const ready = () => (route === 'direct' ? configured : !!db.link)
  const chooseSession = () => {
    const key = JSON.stringify([info.scope, route, attached()])
    if (!sessions.has(key)) {
      if (sessions.size >= 16) sessions.delete(sessions.keys().next().value)
      sessions.set(key, { turns: [], draft: '' })
    }
    session = sessions.get(key)
  }
  const showView = (view) => {
    const chat = !view
    picker.hidden = view !== picker
    details.hidden = view !== details
    starters.hidden = view !== starters
    q('#showStarters').setAttribute('aria-expanded', String(view === starters))
    q('.pilotDock').hidden = !chat
    log.hidden = status.hidden = !chat
    q('#newChat').hidden = !chat || !session.turns.length
    q('#pickModel').setAttribute('aria-expanded', String(view === picker))
    q('#seePage').setAttribute('aria-expanded', String(view === details))
    if (chat) fit()
    scroller.scrollTop = chat ? scroller.scrollHeight : 0
  }
  const showPicker = (open) => showView(open ? picker : null)
  const fit = () => {
    field.style.height = 'auto'
    field.style.height = Math.min(112, field.scrollHeight) + 'px'
  }
  function controls() {
    const busy = !!pending,
      needsSetup = !ready()
    for (const el of panel.querySelectorAll(
      '#attachPage,#seePage,#showStarters,#pickModel,#newChat,[data-route],[data-starter],#setupRoute,#configureKey,#mobileSync',
    ))
      el.disabled = busy
    panel.querySelectorAll('[data-route]').forEach((el) => {
      el.setAttribute('aria-pressed', String(el.dataset.route === route))
      if (db.piloLocalOnly && el.dataset.route !== 'local') el.disabled = true
    })
    q('#pickModel').innerHTML =
      icon(routes[route][1]) + routes[route][0] + icon(ChevronDown)
    q('#setupRoute').hidden = !needsSetup || (route === 'direct' && !checked)
    q('#setupRoute').textContent = route === 'direct' ? '设置密钥' : '配对电脑'
    const cloud = route !== 'local'
    const destination =
      route === 'direct'
        ? '手机直连 DeepSeek Flash'
        : cloud
          ? '经电脑发至 DeepSeek Flash'
          : '仅发送到电脑本地模型'
    const scope = []
    if (session.turns.length)
      scope.push('最近 ' + Math.min(session.turns.length, 3) + ' 轮')
    if (attached()) scope.push(info === page ? '本页摘要' : '逾期任务摘要')
    q('#pilotPrivacy').textContent = db.preview
      ? '离线预览'
      : db.piloLocalOnly
        ? '仅本地模式'
        : needsSetup
          ? route === 'direct'
            ? 'iPhone 直连'
            : '使用电脑上的模型'
          : destination +
            ' · ' +
            (scope.length ? '含' + scope.join('和') : '仅发送问题')
    q('#newChat').hidden =
      !picker.hidden ||
      !details.hidden ||
      !starters.hidden ||
      !session.turns.length
    q('#seePage').innerHTML =
      icon(attached() ? Check : Paperclip) +
      (attached() ? '已引用' : '引用') +
      esc(reference())
    q('#seePage').classList.toggle('included', attached())
    q('#attachPage').textContent = attached() ? '移除引用' : '引用这份摘要'
    field.placeholder = session.turns.length ? '继续提问…' : '想问 Pilo 什么？'
    send.disabled =
      !busy && (!field.value.trim() || (route === 'direct' && !checked))
    send.setAttribute(
      'aria-label',
      busy ? '停止等待' : needsSetup ? '设置连接并保留问题' : '发送问题',
    )
    send.innerHTML = icon(busy ? Square : needsSetup ? ChevronRight : ArrowUp)
    field.readOnly = busy
  }
  function display() {
    log.innerHTML = session.turns
      .map(
        (t, i) =>
          `<div class="pilotQuestion">${esc(t.question)}</div><div class="pilotReply"><strong>Pilo</strong><p>${esc(t.answer)}</p><div class="replyActions"><button data-keep="${i}">${icon(NotebookPen)}存为记录</button>${t.local?'':`<button data-convert="${i}">${icon(ListChecks)}转为任务</button>`}</div></div>`,
      )
      .join('')
    if (pending)
      log.insertAdjacentHTML(
        'beforeend',
        `<div class="pilotQuestion">${esc(pending.question)}</div>`,
      )
    field.value = pending ? '' : session.draft
    fit()
    controls()
    scroller.scrollTop = scroller.scrollHeight
  }
  function restore() {
    chooseSession()
    status.textContent = ''
    display()
  }
  function cancel() {
    if (!pending) return
    if (route === 'direct') direct.cancel({ id: pending.id }).catch(() => {})
    pending = null
    if (active()) {
      status.textContent = '已停止等待，问题已保留。'
      display()
    }
  }
  panel.addEventListener('sheetclosing', cancel)
  q('#pickModel').onclick = () => showPicker(picker.hidden)
  panel.querySelectorAll('[data-route]').forEach(
    (btn) =>
      (btn.onclick = () => {
        const next = btn.dataset.route
        showPicker(false)
        if (next === route || pending) return
        route = next
        resetAttachment()
        db.piloRoute = route
        options.save().catch(() => {
          if (active()) status.textContent = '本次选择未能保存。'
        })
        restore()
      }),
  )
  q('#newChat').onclick = () => {
    showPicker(false)
    if (!session.turns.length && !field.value) return
    if (!confirm('清空当前对话和输入，开始新对话？')) return
    session.plan = null
    session.turns = []
    session.draft = ''
    status.textContent = ''
    display()
  }
  q('#quick').onclick = () => {
    dismiss()
    if (info.first) {
      const item = db.items[info.first.id]
      if (item && !db.pending[item.id]?.delete) editor(item)
      else options.toast('内容已更新，请重新打开。')
    } else if (tab === 'projects' && !goalID) projectEditor()
    else editor(null, false, { goal: goalID })
  }
  const connect = () => {
    if (db.preview) {
      showView(null)
      status.textContent = '当前是离线预览，请在手机 App 中连接模型。'
      return
    }
    dismiss()
    syncDialog()
  }
  q('#mobileSync').onclick = connect
  async function configure() {
    try {
      const result = await direct.configure()
      configured = result.ready
      checked = true
      if (active()) {
        showPicker(false)
        controls()
        status.textContent = configured
          ? '直连密钥已保存在本机。'
          : '尚未配置直连密钥。'
      }
    } catch (e) {
      if (active()) {
        showView(null)
        status.textContent = e.message
      }
    }
  }
  if (ios) {
    q('#configureKey').onclick = configure
    direct
      .status()
      .then((result) => {
        if (!checked) configured = result.ready
        if (
          configured &&
          !db.piloRoute &&
          !db.piloLocalOnly &&
          active() &&
          !pending &&
          !field.value &&
          !session.turns.length &&
          route !== 'direct'
        ) {
          route = 'direct'
          restore()
        }
      })
      .catch(() => {})
      .finally(() => {
        checked = true
        if (active()) controls()
      })
  }
  q('#setupRoute').onclick = () =>
    route === 'direct' ? configure() : connect()
  q('#showStarters').onclick = () => {
    field.blur()
    showView(starters)
  }
  q('#backFromStarters').onclick = () => showView(null)
  q('#seePage').onclick = () => {
    field.blur()
    showView(details)
  }
  q('#backToChat').onclick = () => showView(null)
  function resetAttachment() {
    q('#attachPage').setAttribute('aria-pressed', 'false')
  }
  function setAttachment(value) {
    const draft = field.value
    session.draft = ''
    q('#attachPage').setAttribute('aria-pressed', String(value))
    showView(null)
    chooseSession()
    if (draft) session.draft = draft
    status.textContent = ''
    display()
  }
  q('#attachPage').onclick = () => setAttachment(!attached())
  panel.querySelectorAll('[data-starter]').forEach(
    (btn) =>
      (btn.onclick = () => {
        const [, , question, scope] = page.starters[Number(btn.dataset.starter)]
        const useLate =
          scope === 'late' && !(options.allTasks && options.filter === 'late')
        const draft = field.value.trim()
        const next = useLate
          ? snapshot({ ...options, allTasks: true, filter: 'late' })
          : page
        if (next.scope !== info.scope) {
          info = next
          resetAttachment()
          chooseSession()
          q('.piloCard small').textContent = info.label
          q('.piloCard strong').textContent = info.summary
          q('#quick span').textContent =
            (info.first ? info.heading + ' · ' : '') + info.quick
          q('.pilotSnapshot').textContent = info.context
        }
        const keep =
          draft && !page.starters.some(([, , text]) => text === draft)
        session.draft = keep ? draft + '\n' + question : question
        showView(null)
        display()
        field.focus()
        if (!attached()) {
          status.textContent =
            '要分析具体内容，请先点「引用' + reference() + '」。'
          scroller.scrollTop = scroller.scrollHeight
        }
      }),
  )
  field.oninput = () => {
    session.draft = field.value
    fit()
    send.disabled = !field.value.trim() || (route === 'direct' && !checked)
    status.textContent = ''
  }
  field.onfocus = () => showPicker(false)
  function localReply(question,answer){
    session.turns.push({question,answer,local:true})
    session.turns=session.turns.slice(-12)
    session.draft=''
    status.textContent=''
    display()
  }
  log.onclick = (e) => {
    const convert=e.target.closest('[data-convert]')
    if(convert&&!pending){
      try{actionIntent(session.turns[Number(convert.dataset.convert)].answer,session,options,a=>localReply('转为任务',a),true)}
      catch(e){status.textContent=e.message}
      return
    }
    const btn = e.target.closest('[data-keep]')
    if (!btn || pending) return
    const t = session.turns[Number(btn.dataset.keep)]
    dismiss()
    editor(null, false, {
      title: clip(t.question, 55),
      body: t.answer,
      goal: goalID,
    })
  }
  async function submit() {
    if (pending) return cancel()
    const question = field.value.trim()
    if (!question) return
    if (Array.from(question).length > 3000) {
      status.textContent = '问题最多 3000 字。'
      return
    }
    try{
      if(actionIntent(question,session,options,a=>localReply(question,a)))return
    }catch(e){status.textContent=e.message;return}
    if (db.piloLocalOnly && route !== 'local') {
      status.textContent = '仅本地模式已开启，请选择电脑本地。'
      return
    }
    if (!ready()) return route === 'direct' ? configure() : connect()
    if (route === 'direct' && !navigator.onLine) {
      status.textContent = '当前离线，联网后可重新发送。'
      return
    }
    const request = {
      question,
      context: attached() ? info.context : '',
      history: session.turns.filter(t=>!t.local).slice(-3).map((t) => ({
        question: t.question,
        answer: Array.from(t.answer).slice(0, 2500).join(''),
      })),
    }
    const token = (pending = { id: uuid(), question })
    showPicker(false)
    status.textContent = 'Pilo 正在思考…'
    display()
    try {
      const answer =
        route === 'direct'
          ? (await direct.ask({ ...request, id: token.id })).answer
          : await ask({ ...request, route })
      if (!active() || pending !== token) return
      if (!answer?.trim()) throw Error('没有收到回答，请重试。')
      session.turns.push({ question, answer })
      if (session.turns.length > 12) session.turns.shift()
      session.draft = ''
      status.textContent = ''
      pulse()
    } catch (e) {
      if (active() && pending === token)
        status.textContent = e.message || '暂时无法回答，问题已保留。'
    } finally {
      if (active() && pending === token) {
        pending = null
        display()
        const last = log.lastElementChild
        if (!status.textContent && last)
          scroller.scrollTop +=
            last.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top -
            12
      }
    }
  }
  send.onclick = submit
  field.onkeydown = (e) => {
    if (
      e.key === 'Enter' &&
      (e.ctrlKey || e.metaKey) &&
      !e.isComposing &&
      !pending
    ) {
      e.preventDefault()
      submit()
    }
  }
  restore()
}
