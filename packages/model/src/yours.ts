import type { BoardData, Task } from './types'

/**
 * Whose a board's cards assigned to nobody are: someone's when they are the only person on the board, or when they own
 * it and asked for them (`asked`: their own switch for this board, in its Share window: board_members.unassigned_mine).
 */
export const nobodysAre = (data: Pick<BoardData, 'members'>, userId: string, asked: boolean): boolean =>
  asked || (data.members.length === 1 && data.members[0].id === userId)

/**
 * Whether a card's due date is someone's: the one rule for what their phone rings for, their calendar, /today in
 * Telegram, and what is due and overdue in "my day". Assigned to them, or to nobody when those are theirs
 * (`nobodys`, from `nobodysAre`).
 */
export const isYours = (t: Pick<Task, 'assigneeId'>, userId: string, nobodys: boolean): boolean => (t.assigneeId ? t.assigneeId === userId : nobodys)
