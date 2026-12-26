import { hasTime } from './dates'
import { indexFor } from './indexer'
import { fireTime } from './reminders'
import type { BoardData } from './types'
import { isYours, nobodysAre } from './yours'

/**
 * What a person's phone rings for, from one board, by the rule of their calendar (calendar.ts), so the two agree:
 *
 * - A card's due date is theirs when the card is assigned to them, or it's assigned to nobody and they are the only
 *   person on the board, or own it and asked for those (yours.ts).
 * - A reminder is theirs when it would reach them (the assignee, or whoever set it when nobody is assigned: the rule
 *   the server sends them by).
 * - A done card rings for nothing. Archived cards aren't in `data.tasks`.
 *
 * A reminder says when it goes off. A due date says only when the card is due: when that rings (the morning of a whole
 * day, some minutes before a moment) is the phone's to decide, as its owner set it there.
 */
export interface Alarm {
  /**
   * The same while what rings and when doesn't change, and new when either does: `<task id>/due@<due>` or
   * `<task id>/r:<reminder id>@<moment>`. A phone keeps what it has rung by it, so nothing rings twice.
   */
  key: string
  kind: 'due' | 'reminder'
  taskId: string
  title: string
  /** A reminder: the moment it goes off (UTC). A due date: as the card has it, a whole day ("2026-10-15") or a moment. */
  at: string
  /** A reminder's card's due date, when it has one. */
  due?: string
}

const HOUR = 3_600_000

/**
 * The alarms of a board from `from` to `until` (ms). A whole day counts when it is that day anywhere on Earth in
 * that time (UTC+14 to UTC−12), since the phone, not the server, knows where its owner is. `asked`: whether
 * they own the board and count its cards assigned to nobody as theirs.
 */
export function alarmItems(data: BoardData, userId: string, asked: boolean, from: number, until: number): Alarm[] {
  const idx = indexFor(data)
  const nobodys = nobodysAre(data, userId, asked)
  const within = (ms: number) => ms > from && ms <= until
  const out: Alarm[] = []
  for (const t of Object.values(data.tasks)) {
    if (idx.category.get(t.id) === 'done') continue
    if (isYours(t, userId, nobodys) && t.due) {
      const day = hasTime(t.due) ? null : Date.parse(`${t.due.slice(0, 10)}T00:00:00Z`)
      const counts = day === null ? within(Date.parse(t.due)) : day + 36 * HOUR > from && day - 14 * HOUR <= until
      if (counts) out.push({ key: `${t.id}/due@${t.due}`, kind: 'due', taskId: t.id, title: t.title, at: t.due })
    }
    for (const r of t.reminders ?? []) {
      if ((t.assigneeId ?? r.by) !== userId) continue
      const at = fireTime(r, t)
      if (!at || !within(at.getTime())) continue
      const moment = at.toISOString()
      out.push({
        key: `${t.id}/r:${r.id}@${moment}`,
        kind: 'reminder',
        taskId: t.id,
        title: t.title,
        at: moment,
        ...(t.due && { due: t.due }),
      })
    }
  }
  return out
}
