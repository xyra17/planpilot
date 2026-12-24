import { Capacitor, registerPlugin } from '@capacitor/core'

const feedback = registerPlugin('PlanFeedback')
const system = matchMedia('(prefers-reduced-motion: reduce)')
export const minimal = () =>
  system.matches || document.documentElement.dataset.motion === 'minimal'
export function pulse() {
  if (!minimal() && Capacitor.getPlatform() === 'ios')
    feedback.tap().catch(() => {})
}

export function applyMotion(mode) {
  document.documentElement.dataset.motion = [
    'minimal',
    'flow',
    'immersive',
  ].includes(mode)
    ? mode
    : 'flow'
  if (minimal()) document.getAnimations().forEach((a) => a.cancel())
}

// Only one scroll listener survives view changes. Sticky geometry is owned by CSS.
export function installEffects() {
  const root = document.documentElement
  let frame, timer
  function update() {
    frame = 0
    const week = document.querySelector('.week')
    if (week) {
      const top = parseFloat(getComputedStyle(week).top)
      week.classList.toggle(
        'pinned',
        week.getBoundingClientRect().top <= top + 0.5,
      )
    }
    root.toggleAttribute('data-pinned', !!week?.classList.contains('pinned'))
    if (!minimal() && root.dataset.motion === 'immersive') {
      root.style.setProperty(
        '--parallax',
        Math.min(16, Math.max(0, scrollY) * 0.09) + 'px',
      )
    }
  }
  function request() {
    if (!frame) frame = requestAnimationFrame(update)
  }
  window.addEventListener(
    'scroll',
    () => {
      request()
      if (minimal()) return
      root.classList.add('scrolling')
      clearTimeout(timer)
      timer = setTimeout(() => root.classList.remove('scrolling'), 210)
    },
    { passive: true },
  )
  window.addEventListener('resize', request)
  window.addEventListener('viewrendered', request)
  document.addEventListener('visibilitychange', () =>
    root.classList.toggle('paused', document.hidden),
  )
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.isPrimary) return
      if (!e.target.closest('.list'))
        document
          .querySelector('.revealed')
          ?.dispatchEvent(new Event('dismissActions', { bubbles: true }))
      if (minimal() || document.hidden || root.dataset.motion !== 'immersive')
        return
      const node = e.target.closest('header, .week, .tabs')
      if (!node || e.target.closest('#pilo') || root.dataset.style === 'paper')
        return
      const rect = node.getBoundingClientRect()
      node.querySelector('.touchLight')?.remove()
      const spot = document.createElement('i')
      spot.className = 'touchLight'
      spot.setAttribute('aria-hidden', 'true')
      spot.style.left = e.clientX - rect.left + 'px'
      spot.style.top = e.clientY - rect.top + 'px'
      node.append(spot)
      setTimeout(() => spot.remove(), 620)
    },
    { passive: true },
  )
  request()
}

export function bindCreate(openEditor) {
  const add = document.querySelector('#add')
  const menu = document.querySelector('#createMenu')
  const nav = add.closest('nav')
  const shield = document.querySelector('#dismissCreate')
  const close = () => {
    nav.classList.remove('creating')
    menu.hidden = shield.hidden = true
    add.setAttribute('aria-expanded', 'false')
    add.setAttribute('aria-label', '新建')
  }
  add.onclick = (event) => {
    if (!menu.hidden) return close()
    pulse()
    menu.hidden = shield.hidden = false
    nav.classList.add('creating')
    add.setAttribute('aria-expanded', 'true')
    add.setAttribute('aria-label', '收起新建菜单')
    if (!event.detail)
      menu.querySelector('button').focus({ preventScroll: true })
  }
  shield.onclick = close
  nav.onkeydown = (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      close()
      add.focus({ preventScroll: true })
    }
  }
  nav.onfocusout = (e) => {
    if (e.relatedTarget && !nav.contains(e.relatedTarget)) close()
  }
  for (const button of menu.querySelectorAll('button'))
    button.onclick = () => {
      close()
      openEditor(button.dataset.create)
    }
}

const boundLists = new WeakSet()
export function bindTaskGestures(list, action) {
  if (!list || boundLists.has(list)) return
  boundLists.add(list)
  let open,
    drag,
    timer,
    blockClick = false
  function reveal(row, value) {
    if (!row) return
    if (value && !row.style.getPropertyValue('--row-height'))
      row.style.setProperty('--row-height', row.offsetHeight + 'px')
    if (!value) row.style.removeProperty('--row-height')
    row.style.removeProperty('--shift')
    row.classList.remove('tracking', 'lifted')
    row.classList.toggle('revealed', value)
    row.querySelector('.rowActions').setAttribute('aria-hidden', String(!value))
    for (const b of row.querySelectorAll('[data-action]'))
      b.tabIndex = value ? 0 : -1
    open = value ? row : null
  }
  window.addEventListener('viewrendered', () => {
    if (open && !open.isConnected) open = null
    if (drag && !drag.row.isConnected) {
      clearTimeout(timer)
      drag = null
    }
  })
  list.addEventListener('dismissActions', () => reveal(open, false))
  function cancel() {
    clearTimeout(timer)
    if (drag) reveal(drag.row, drag.wasOpen)
    drag = null
  }
  list.addEventListener(
    'click',
    (e) => {
      if (blockClick && e.detail && e.target.closest('.item')) {
        blockClick = false
        e.stopPropagation()
        e.preventDefault()
      }
    },
    true,
  )
  list.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return
    blockClick = false
    const row = e.target.closest('.item')
    if (open && open !== row) reveal(open, false)
    if (!row || e.target.closest('.rowActions')) return
    const width = row.querySelector('.rowActions').offsetWidth
    drag = {
      row,
      width,
      wasOpen: row === open,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    }
    timer = setTimeout(() => {
      if (!drag || !row.isConnected) return
      drag.held = blockClick = true
      row.classList.add('lifted')
      pulse()
    }, 380)
  }
  list.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (!drag.tracking) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
      clearTimeout(timer)
      if (Math.abs(dy) >= Math.abs(dx) || (dx > 0 && !drag.wasOpen)) {
        blockClick = true
        return cancel()
      }
      drag.tracking = blockClick = true
      drag.row.classList.remove('lifted')
      drag.row.style.setProperty('--row-height', drag.row.offsetHeight + 'px')
      drag.row.classList.add('tracking')
      list.setPointerCapture(e.pointerId)
    }
    drag.shift = Math.min(
      0,
      Math.max(-drag.width, (drag.wasOpen ? -drag.width : 0) + dx),
    )
    drag.row.style.setProperty('--shift', drag.shift + 'px')
  }
  list.onpointercancel = cancel
  list.onpointerleave = (e) => {
    if (drag && !drag.tracking && drag.id === e.pointerId) cancel()
  }
  list.onlostpointercapture = (e) => {
    if (e.target === list) cancel()
  }
  list.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    clearTimeout(timer)
    const { row, tracking, held, shift, width, wasOpen } = drag
    drag = null
    if (tracking || held || wasOpen) {
      blockClick = true
      const expand = tracking ? -shift > width * 0.4 : !!held
      reveal(row, expand)
      if (expand && !held && !wasOpen) pulse()
    }
  }
  list.oncontextmenu = (e) => {
    const row = e.target.closest('.item')
    if (!row) return
    e.preventDefault()
    cancel()
    if (open) reveal(open, false)
    reveal(row, true)
  }
  list.onkeydown = (e) => {
    const row = e.target.closest('.item')
    if (e.key === 'Escape' && open) {
      open.querySelector('.details').focus({ preventScroll: true })
      reveal(open, false)
    } else if (row && e.key === 'ArrowLeft') {
      e.preventDefault()
      if (open) reveal(open, false)
      reveal(row, true)
      row.querySelector('[data-action]').focus({ preventScroll: true })
    }
  }
  list.addEventListener('click', (e) => {
    const button = e.target.closest('.rowActions [data-action]')
    if (!button) return
    const row = button.closest('.item')
    reveal(row, false)
    action(row.querySelector('[data-task]').dataset.task, button.dataset.action)
  })
}
