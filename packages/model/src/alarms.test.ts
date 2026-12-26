import { describe, expect, it } from 'vitest'
import { alarmItems } from './alarms'
import { makeTask } from './records'
import { builtIn, EXAMPLE_COLUMNS, type BoardData, type Member, type Task } from './types'

const person = (id: string): Member => ({ id, name: id, ...builtIn() })
const task = (id: string, extra: Partial<Task> = {}) => makeTask({ id, title: `Task ${id}`, status: 'todo', order: 'a1', ...extra })
const board = (members: string[], tasks: Task[]): BoardData => ({
  board: { id: 'b', name: 'Board', mode: 'manual', ...builtIn() },
  members: members.map(person),
  columns: EXAMPLE_COLUMNS,
  labels: [],
  fields: [],
  tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
})

const NOW = Date.parse('2026-10-15T03:00:00Z')
const WEEK = 7 * 86_400_000
const keys = (data: BoardData, who: string, asked = false, from = NOW, until = NOW + WEEK) =>
  alarmItems(data, who, asked, from, until).map((a) => a.key)

describe('what a phone rings for', () => {
  it('the due dates of cards assigned to you, and of nobody’s cards on a board only you are on, or that you own and asked for', () => {
    const tasks = [
      task('mine', { assigneeId: 'ann', due: '2026-10-16' }),
      task('theirs', { assigneeId: 'bob', due: '2026-10-16' }),
      task('nobodys', { due: '2026-10-16' }),
      task('undated', { assigneeId: 'ann' }),
    ]
    expect(keys(board(['ann', 'bob'], tasks), 'ann')).toEqual(['mine/due@2026-10-16'])
    expect(keys(board(['ann', 'bob'], tasks), 'ann', true)).toEqual(['mine/due@2026-10-16', 'nobodys/due@2026-10-16'])
    expect(keys(board(['ann'], tasks), 'ann')).toEqual(['mine/due@2026-10-16', 'nobodys/due@2026-10-16'])
    expect(keys(board(['ann', 'bob'], tasks), 'bob')).toEqual(['theirs/due@2026-10-16'])
  })

  it('reminders that would reach you: on your cards, or ones you set on nobody’s', () => {
    const data = board(
      ['ann', 'bob'],
      [
        task('yours', { assigneeId: 'ann', reminders: [{ id: 'r1', at: '2026-10-15T08:00:00Z', by: 'bob' }] }),
        task('set', { reminders: [{ id: 'r2', at: '2026-10-15T09:00:00Z', by: 'ann' }] }),
        task('bobs', { assigneeId: 'bob', reminders: [{ id: 'r3', at: '2026-10-15T09:00:00Z', by: 'ann' }] }),
      ],
    )
    expect(alarmItems(data, 'ann', false, NOW, NOW + WEEK)).toEqual([
      { key: 'yours/r:r1@2026-10-15T08:00:00.000Z', kind: 'reminder', taskId: 'yours', title: 'Task yours', at: '2026-10-15T08:00:00.000Z' },
      { key: 'set/r:r2@2026-10-15T09:00:00.000Z', kind: 'reminder', taskId: 'set', title: 'Task set', at: '2026-10-15T09:00:00.000Z' },
    ])
  })

  it('a reminder before the due date goes off then, and says when the card is due', () => {
    const data = board(['ann'], [task('t', { due: '2026-10-16T07:30:00Z', reminders: [{ id: 'r', beforeDue: 60, by: 'ann' }] })])
    expect(alarmItems(data, 'ann', false, NOW, NOW + WEEK)).toEqual([
      { key: 't/due@2026-10-16T07:30:00Z', kind: 'due', taskId: 't', title: 'Task t', at: '2026-10-16T07:30:00Z' },
      {
        key: 't/r:r@2026-10-16T06:30:00.000Z',
        kind: 'reminder',
        taskId: 't',
        title: 'Task t',
        at: '2026-10-16T06:30:00.000Z',
        due: '2026-10-16T07:30:00Z',
      },
    ])
  })

  it('a done card rings for nothing', () => {
    const data = board(
      ['ann'],
      [task('t', { status: 'done', due: '2026-10-16T07:30:00Z', reminders: [{ id: 'r', at: '2026-10-15T08:00:00Z', by: 'ann' }] })],
    )
    expect(keys(data, 'ann')).toEqual([])
  })

  it('only what falls in the time asked for; a whole day when it is that day anywhere then', () => {
    const data = board(
      ['ann'],
      [
        task('past', { due: '2026-10-15T02:00:00Z' }),
        task('soon', { due: '2026-10-15T04:00:00Z' }),
        task('far', { due: '2026-10-30T04:00:00Z' }),
        // 15 October has begun nearly everywhere, 14 October is still on in the west, 13 October is over everywhere.
        task('today', { due: '2026-10-15' }),
        task('yesterday', { due: '2026-10-14' }),
        task('before', { due: '2026-10-13' }),
        task('gone', { reminders: [{ id: 'r', at: '2026-10-15T02:59:00Z', by: 'ann' }] }),
      ],
    )
    expect(keys(data, 'ann')).toEqual(['soon/due@2026-10-15T04:00:00Z', 'today/due@2026-10-15', 'yesterday/due@2026-10-14'])
    // At the far end, a day counts once it has begun somewhere (UTC+14): 23 October at 10:00 UTC on the 22nd.
    const day = (until: string) => keys(board(['ann'], [task('d', { due: '2026-10-23' })]), 'ann', false, NOW, Date.parse(until))
    expect(day('2026-10-22T10:00:00Z')).toEqual(['d/due@2026-10-23'])
    expect(day('2026-10-22T09:59:00Z')).toEqual([])
  })

  it('a key changes when what rings or when does, and only then', () => {
    const at = (r: Task['reminders']) => keys(board(['ann'], [task('t', { reminders: r })]), 'ann')
    const first = at([{ id: 'r', at: '2026-10-15T08:00:00Z', by: 'ann' }])
    expect(first).toHaveLength(1)
    expect(at([{ id: 'r', at: '2026-10-15T08:00:00.000Z', by: 'ann' }])).toEqual(first)
    expect(at([{ id: 'r', at: '2026-10-15T08:10:00Z', by: 'ann' }])).not.toEqual(first)
  })
})
