import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mid, Person, reset, setPlatformAdmin, setup } from './helpers'

let t: Awaited<ReturnType<typeof setup>>
beforeAll(async () => (t = await setup()))
beforeEach(async () => reset(t.db))
afterAll(async () => t.close())

const run = (p: Person, board: string, command: object) => p.ok('POST', `/api/boards/${board}/mutations`, { mutationId: mid(), command })

describe('GET /api/boards/:id/tasks/:taskId', () => {
  it('one card as its board has it, with its name, its list and its board', async () => {
    const ann = await Person.signUp(t.app, 'Ann')
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Plans' })
    await run(ann, id, {
      type: 'task.create',
      id: 'call',
      parentId: null,
      fields: { title: 'Call the bank', due: '2026-10-16T07:30:00Z', reminders: [{ id: 'r1', beforeDue: 60, by: ann.user.id }] },
    })
    await run(ann, id, { type: 'task.create', id: 'step', parentId: 'call', fields: { title: 'Find the account number' } })

    const one = await ann.ok('GET', `/api/boards/${id}/tasks/call`)
    expect(one.task).toMatchObject({
      id: 'call',
      title: 'Call the bank',
      due: '2026-10-16T07:30:00Z',
      reminders: [{ id: 'r1', beforeDue: 60, by: ann.user.id }],
      parentId: null,
    })
    expect(one.ref).toMatch(/^[A-Z]+-\d+$/)
    expect(one.list).toMatchObject({ category: 'todo' })
    expect(one.board).toMatchObject({ id, name: 'Plans', doneList: 'done', inbox: false, canEdit: true })
    // What an app needs to change it: the board's lists in order, its people and labels, and the level under it.
    expect(one.board.lists.map((l: { id: string; category: string }) => [l.id, l.category])).toEqual([
      ['backlog', 'backlog'],
      ['todo', 'todo'],
      ['doing', 'doing'],
      ['done', 'done'],
    ])
    expect(one.board.people).toEqual([{ id: ann.user.id, name: 'Ann', picture: null }])
    expect(one.board.labels).toEqual(expect.any(Array))
    expect(one.subtasks).toEqual([{ id: 'step', title: 'Find the account number', done: false }])
    await run(ann, id, { type: 'task.move', id: 'step', status: 'done' })
    expect((await ann.ok('GET', `/api/boards/${id}/tasks/call`)).subtasks).toEqual([{ id: 'step', title: 'Find the account number', done: true }])
    // The same card as the whole board has it.
    expect(one.task).toEqual((await ann.ok('GET', `/api/boards/${id}`)).data.tasks.call)
    // A subtask too.
    expect((await ann.ok('GET', `/api/boards/${id}/tasks/step`)).task).toMatchObject({ title: 'Find the account number', parentId: 'call' })
    // Someone who can only read the board is told so.
    const vic = await Person.signUp(t.app, 'Vic')
    await ann.ok('POST', `/api/boards/${id}/invitations`, { email: 'vic@example.com', role: 'viewer' })
    expect((await vic.ok('GET', `/api/boards/${id}/tasks/call`)).board.canEdit).toBe(false)

    // An Inbox card says so.
    const { boardId: inbox } = await ann.ok('POST', '/api/inbox')
    await run(ann, inbox, { type: 'task.create', id: 'note', parentId: null, fields: { title: 'A note' } })
    expect((await ann.ok('GET', `/api/boards/${inbox}/tasks/note`)).board).toMatchObject({ id: inbox, inbox: true })
  })

  it('for whoever can read the board, by an API token too; not a card that isn’t there or was put away', async () => {
    const ann = await Person.signUp(t.app, 'Ann')
    const bob = await Person.signUp(t.app, 'Bob')
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Plans' })
    await run(ann, id, { type: 'task.create', id: 'a', parentId: null, fields: { title: 'Kept' } })
    await run(ann, id, { type: 'task.create', id: 'b', parentId: null, fields: { title: 'Put away' } })
    await run(ann, id, { type: 'task.archive', id: 'b' })

    expect((await bob.request('GET', `/api/boards/${id}/tasks/a`)).status).toBe(404)
    expect((await new Person(t.app).request('GET', `/api/boards/${id}/tasks/a`)).status).toBe(401)
    const missing = await ann.request('GET', `/api/boards/${id}/tasks/nope`)
    expect(missing.status).toBe(404)
    expect((missing.body as { error: string }).error).toContain('no such card')
    const archived = await ann.request('GET', `/api/boards/${id}/tasks/b`)
    expect(archived.status).toBe(404)
    expect((archived.body as { error: string }).error).toContain('archived')

    await setPlatformAdmin(t.db, 'ann@example.com', true)
    await ann.ok('PATCH', '/api/admin/settings', { apiTokens: true })
    const { token } = await ann.ok('POST', '/api/account/tokens', { name: 'phone', scope: 'read', expiresInDays: null })
    const r = await new Person(t.app).request('GET', `/api/boards/${id}/tasks/a`, undefined, { authorization: `Bearer ${token}` })
    expect(r.status).toBe(200)
    expect((r.body as { task: { title: string } }).task.title).toBe('Kept')
  })
})
