import { SquareCheckBig } from 'lucide'
import { icon, esc } from './planning.js'

export function journalEntries(
  notes,
  {
    theme,
    projects = {},
    detail = false,
    currentYear = new Date().getFullYear(),
  },
) {
  return notes
    .map((note, index) => {
      const goal = projects[note.goal]
      const project = !detail && goal?.kind === 'goal' ? goal.title : ''
      const date =
        note.date && /^\d{4}-\d{2}-\d{2}$/.test(note.date)
          ? new Date(note.date + 'T12:00:00')
          : null
      const year =
        date && date.getFullYear() !== currentYear
          ? date.getFullYear() + '年'
          : ''
      const stamp = date
        ? year + (date.getMonth() + 1) + '月' + date.getDate() + '日'
        : '未标日期'
      const rail =
        (theme === 'ink' || theme === 'mist') &&
        date &&
        !Number.isNaN(date.getTime())
      const badge = rail
        ? `<i class="dateRail"><small>${year}${date.getMonth() + 1}月</small><b>${date.getDate()}</b></i>`
        : theme === 'dots'
          ? `<i class="serial" aria-hidden="true">#${String(notes.length - index).padStart(2, '0')}</i>`
          : ''
      const meta = rail
        ? '星期' + '日一二三四五六'[date.getDay()]
        : theme === 'dots'
          ? esc(note.date || stamp)
          : stamp
      return `<div class="noteWrap ${rail ? 'withDate' : ''}">
      <button class="note" data-note="${esc(note.id)}">
        ${badge}
        <small class="noteMeta">${meta}${project ? '<em>' + esc(project) + '</em>' : ''}</small>
        <strong>${esc(note.title || '未命名记录')}</strong>
        ${note.body ? '<span>' + esc(note.body.slice(0, 180)) + '</span>' : ''}
      </button>
      <button data-from-note="${esc(note.id)}" aria-label="从记录「${esc(note.title)}」新建任务">${icon(SquareCheckBig)}建任务</button>
    </div>`
    })
    .join('')
}
