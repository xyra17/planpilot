// Compare source fragments, not innerHTML. Live clocks, text selections,
// gesture state and the position of the sticky week belong to the mounted UI.
let previous = {}
function element(html) {
  const fragment = document.createElement('template')
  fragment.innerHTML = html.trim()
  return fragment.content.firstElementChild
}

function updateWeek(list, markup) {
  const rail = list.querySelector('.week')
  const next = element(markup)
  if (!rail) return list.prepend(next)
  if (
    rail.querySelector('[data-date]').dataset.date !==
    next.firstElementChild.dataset.date
  ) {
    rail.replaceWith(next)
    return
  }
  rail.querySelectorAll('[data-date]').forEach((day, i) => {
    const updated = next.children[i]
    day.setAttribute('aria-pressed', updated.getAttribute('aria-pressed'))
    day.classList.toggle('marked', updated.classList.contains('marked'))
  })
}

export function mountView(view) {
  const root = document.getElementById('app')
  let shell = root.querySelector('.app')
  if (!shell) {
    shell = element(`<div class="app">
      <header><div class="scenery" aria-hidden="true"></div>${view.top}${view.hero}</header>
      <main><div class="conflicts"></div><div class="list"></div></main>
      ${view.nav}</div>`)
    root.replaceChildren(shell)
    previous = {}
  } else {
    if (view.top !== previous.top)
      shell.querySelector('.top').replaceWith(element(view.top))
    if (view.hero !== previous.hero)
      shell.querySelector('.hero').replaceWith(element(view.hero))
  }
  if (
    view.top !== previous.top ||
    view.syncLabel !== previous.syncLabel ||
    view.syncContent !== previous.syncContent
  ) {
    const status = shell.querySelector('#status')
    status.setAttribute('aria-label', view.syncDescription)
    status.title = view.syncLabel
    status.innerHTML = view.syncContent
  }
  if (view.classes !== previous.classes) shell.className = view.classes
  const main = shell.querySelector('main')
  main.className = view.week ? 'agenda' : ''
  if (previous.conflicts !== view.conflicts)
    main.querySelector('.conflicts').innerHTML = view.conflicts
  if (
    view.week !== previous.week ||
    view.content !== previous.content ||
    view.theme !== previous.theme
  ) {
    const list = main.querySelector('.list')
    if (view.week) {
      if (!previous.week) list.innerHTML = '<div class="schedule"></div>'
      if (previous.week !== view.week) updateWeek(list, view.week)
      if (
        previous.content !== view.content ||
        !previous.week ||
        previous.theme !== view.theme
      )
        list.querySelector('.schedule').innerHTML = view.content
    } else list.innerHTML = view.content
  }
  if (view.ask !== previous.ask) {
    main.querySelector('.askPilo')?.remove()
    if (view.ask) main.insertAdjacentHTML('beforeend', view.ask)
  }
  if (view.tab !== previous.tab) {
    for (const button of shell.querySelectorAll('[data-tab]'))
      button.setAttribute(
        'aria-current',
        String(button.dataset.tab === view.tab),
      )
  }
  previous = view
}
