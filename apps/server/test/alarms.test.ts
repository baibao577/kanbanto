import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mid, Person, reset, setPlatformAdmin, setup } from './helpers'

let t: Awaited<ReturnType<typeof setup>>
beforeAll(async () => (t = await setup()))
beforeEach(async () => reset(t.db))
afterAll(async () => t.close())

const run = (p: Person, board: string, command: object) => p.ok('POST', `/api/boards/${board}/mutations`, { mutationId: mid(), command })
const card = (p: Person, board: string, id: string, fields: object) => run(p, board, { type: 'task.create', id, parentId: null, fields })

/** Someone new, without the example board every new account gets (its cards have dates). */
async function signUp(name: string) {
  const p = await Person.signUp(t.app, name)
  for (const b of (await p.ok('GET', '/api/boards')).boards) await p.ok('DELETE', `/api/boards/${b.id}`)
  return p
}

const HOUR = 3_600_000
/** A moment as the server keeps it: to the minute. */
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + ':00Z'
/** The same, as a reminder's moment is said. */
const at = (ms: number) => new Date(Date.parse(iso(ms))).toISOString()
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const keys = (answer: { alarms: { key: string }[] }) => answer.alarms.map((a) => a.key).sort()

describe('GET /api/alarms', () => {
  it('your reminders and your cards’ due dates in the next days, on every board you can open', async () => {
    const ann = await signUp('Ann')
    const now = Date.now()
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Plans' })
    await ann.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })
    await card(ann, id, 'day', { title: 'Pay rent', due: day(now + 48 * HOUR) })
    await card(ann, id, 'call', {
      title: 'Call the bank',
      due: iso(now + 5 * HOUR),
      reminders: [{ id: 'r1', beforeDue: 60, by: ann.user.id }],
    })
    await card(ann, id, 'undated', { title: 'Someday' })
    await card(ann, id, 'later', { title: 'Renew the domain', due: day(now + 20 * 24 * HOUR) })
    await card(ann, id, 'finished', { title: 'Done already', due: iso(now + 3 * HOUR) })
    await run(ann, id, { type: 'task.move', id: 'finished', status: 'done' })

    const answer = await ann.ok('GET', '/api/alarms')
    expect(keys(answer)).toEqual([`call/due@${iso(now + 5 * HOUR)}`, `call/r:r1@${at(now + 4 * HOUR)}`, `day/due@${day(now + 48 * HOUR)}`].sort())
    expect(answer.boards).toEqual([{ id, name: 'Plans', doneList: 'done' }])
    const call = answer.alarms.find((a: { kind: string; taskId: string }) => a.kind === 'reminder')
    expect(call).toMatchObject({ boardId: id, taskId: 'call', title: 'Call the bank', due: iso(now + 5 * HOUR) })
    expect(call.ref).toMatch(/^[A-Z]+-\d+$/)
    // Soonest first, and the time it covers: from a day back to a week ahead.
    expect(answer.alarms.map((a: { at: string }) => a.at)).toEqual(answer.alarms.map((a: { at: string }) => a.at).sort())
    expect(Date.parse(answer.until) - Date.parse(answer.from)).toBe(8 * 24 * HOUR)

    // Further ahead when asked; no further than a month.
    expect(keys(await ann.ok('GET', '/api/alarms?days=30'))).toContain(`later/due@${day(now + 20 * 24 * HOUR)}`)
    expect((await ann.request('GET', '/api/alarms?days=31')).status).toBe(400)
    expect((await new Person(t.app).request('GET', '/api/alarms')).status).toBe(401)

    // Ticked off (to the list the answer names), it rings no more.
    await run(ann, id, { type: 'task.move', id: 'call', status: answer.boards[0].doneList })
    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([`day/due@${day(now + 48 * HOUR)}`])
  })

  it('a card with nobody assigned: by the board’s switch, off to start, also alone on it; always in your Inbox', async () => {
    const ann = await signUp('Ann')
    const due = iso(Date.now() + 3 * HOUR)
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Plans' })
    await card(ann, id, 'nobodys', { title: 'Nobody’s', due })
    await card(ann, id, 'hers', { title: 'Hers', due, assigneeId: ann.user.id })
    const { boardId: inbox } = await ann.ok('POST', '/api/inbox')
    await card(ann, inbox, 'note', { title: 'A note', due })
    const [hers, nobodys, note] = ['hers', 'nobodys', 'note'].map((x) => `${x}/due@${due}`)
    const overdue = async () => (await ann.ok('GET', `/api/cards?state=active&yours=true`)).cards.map((c: { id: string }) => c.id).sort()

    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([hers, note])
    expect(await overdue()).toEqual(['hers', 'note'])
    await ann.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })
    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([hers, nobodys, note])
    expect(await overdue()).toEqual(['hers', 'nobodys', 'note'])
    await ann.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: false })
    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([hers, note])
    // The Inbox has no switch.
    expect((await ann.request('PUT', `/api/boards/${inbox}/unassigned-mine`, { on: false })).status).toBe(400)
    const summaries = (await ann.ok('GET', '/api/boards')).boards as { id: string; unassignedMine: boolean }[]
    expect(summaries.find((b) => b.id === inbox)!.unassignedMine).toBe(true)
  })

  it('on a shared board, only what would reach you', async () => {
    const ann = await signUp('Ann')
    const bob = await signUp('Bob')
    const now = Date.now()
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Team' })
    await ann.ok('POST', `/api/boards/${id}/invitations`, { email: 'bob@example.com', role: 'editor' })
    await card(ann, id, 'bobs', { title: 'Bob’s card', assigneeId: bob.user.id, due: iso(now + 3 * HOUR) })
    await card(ann, id, 'nobodys', { title: 'Nobody’s card', due: iso(now + 3 * HOUR) })
    await card(ann, id, 'set', { title: 'Ann’s note', reminders: [{ id: 'r', at: iso(now + 2 * HOUR), by: ann.user.id }] })

    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([`set/r:r@${at(now + 2 * HOUR)}`])
    expect(keys(await bob.ok('GET', '/api/alarms'))).toEqual([`bobs/due@${iso(now + 3 * HOUR)}`])

    // Nobody's card is the owner's too, once she asks; Bob can't, until he is made an owner, and it's his own choice then.
    // (The boards haven't changed, and still a phone that asks again gets the new answer.)
    const { etag } = (await ann.request('GET', '/api/alarms')).headers
    const nobodys = `nobodys/due@${iso(now + 3 * HOUR)}`
    await ann.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })
    expect((await ann.request('GET', '/api/alarms', undefined, { 'if-none-match': String(etag) })).status).toBe(200)
    expect(keys(await ann.ok('GET', '/api/alarms'))).toEqual([nobodys, `set/r:r@${at(now + 2 * HOUR)}`])
    expect((await bob.request('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })).status).toBe(403)
    await ann.ok('PATCH', `/api/boards/${id}/members/${bob.user.id}`, { role: 'owner' })
    expect(keys(await bob.ok('GET', '/api/alarms'))).toEqual([`bobs/due@${iso(now + 3 * HOUR)}`])
    expect((await bob.ok('GET', `/api/boards/${id}/sharing`)).unassignedMine).toBe(false)
    await bob.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })
    expect((await bob.ok('GET', '/api/boards')).boards[0].unassignedMine).toBe(true)
    expect(keys(await bob.ok('GET', '/api/alarms'))).toEqual([`bobs/due@${iso(now + 3 * HOUR)}`, nobodys])

    // An archived board rings for nothing.
    await ann.ok('POST', `/api/boards/${id}/archive`, { archived: true })
    expect(await bob.ok('GET', '/api/alarms')).toMatchObject({ boards: [], alarms: [] })
  })

  it('answers “nothing changed” until a board changes, and works with an API token', async () => {
    const ann = await signUp('Ann')
    await setPlatformAdmin(t.db, 'ann@example.com', true)
    await ann.ok('PATCH', '/api/admin/settings', { apiTokens: true })
    const { token } = await ann.ok('POST', '/api/account/tokens', { name: 'phone', scope: 'read', expiresInDays: null })
    const phone = (headers: Record<string, string> = {}) =>
      new Person(t.app).request('GET', '/api/alarms', undefined, { authorization: `Bearer ${token}`, ...headers })
    const { id } = await ann.ok('POST', '/api/boards', { name: 'Plans' })
    await ann.ok('PUT', `/api/boards/${id}/unassigned-mine`, { on: true })

    const first = await phone()
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ alarms: [] })
    const etag = String(first.headers.etag)
    expect((await phone({ 'if-none-match': etag })).status).toBe(304)

    await card(ann, id, 'soon', { title: 'Soon', due: iso(Date.now() + 2 * HOUR) })
    const changed = await phone({ 'if-none-match': etag })
    expect(changed.status).toBe(200)
    expect(changed.headers.etag).not.toBe(etag)
    expect(keys(changed.body as never)).toHaveLength(1)
  })
})
