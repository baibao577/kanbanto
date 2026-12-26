import type { Task } from './types'

/**
 * Whether a card's due date is someone's: the one rule for what their phone rings for, their calendar, /today in
 * Telegram, and what is due and overdue in "my day". Assigned to them, or to nobody when they count this board's
 * cards assigned to nobody as theirs (`nobodys`): always in their Inbox, and on a board they own when they turned
 * that on for it (their own switch, in Board settings: board_members.unassigned_mine), whoever else is on it.
 */
export const isYours = (t: Pick<Task, 'assigneeId'>, userId: string, nobodys: boolean): boolean => (t.assigneeId ? t.assigneeId === userId : nobodys)
