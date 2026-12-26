import { createHash } from 'node:crypto'
import { alarmItems } from '@kanbanto/model/alarms'
import type { AlarmsInfo } from '@kanbanto/model/api'
import { refOf } from '@kanbanto/model/refs'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { openBoards } from '../boards/access'
import { parse } from '../http'
import { requireUser } from './auth'

const HOUR = 3_600_000
/** Changes when what the answer holds changes shape, or which cards are in it, so a phone's saved answer isn't taken for a new one's. */
const ALARMS_VERSION = 3

export const alarmRoutes: FastifyPluginAsync = async (app) => {
  /**
   * What your phone should ring for in the next days (`days`, 7 unless said, up to 30), and in the last day: your
   * reminders and your cards' due dates, by the rule of your calendar link (the model's alarms.ts), on the boards you
   * can open that aren't archived. For an app that rings them itself, so they go off on time with or without a
   * connection: it asks again now and then, and an unchanged answer is a 304 (If-None-Match). The answer changes when
   * a board changes, and once an hour, as time moves on.
   */
  app.get('/alarms', async (req, reply) => {
    const me = requireUser(req.user)
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(30).default(7) }), req.query)
    const hour = Math.floor(Date.now() / HOUR) * HOUR
    const from = hour - 24 * HOUR
    const until = hour + days * 24 * HOUR

    const boards = (await openBoards(app.db, me.id)).filter((b) => !b.archivedAt)
    const etag = `"${createHash('sha256')
      .update(JSON.stringify([ALARMS_VERSION, me.id, days, hour, boards.map((b) => [b.id, b.seq, b.nobodys])]))
      .digest('base64url')
      .slice(0, 32)}"`
    reply.header('etag', etag).header('cache-control', 'private, no-cache')
    if (req.headers['if-none-match'] === etag) return reply.status(304).send()

    const answer: AlarmsInfo = { from: new Date(from).toISOString(), until: new Date(until).toISOString(), boards: [], alarms: [] }
    for (const b of boards) {
      const { data } = await app.engine.snapshot(b.id).catch(() => ({ data: null }))
      if (!data) continue
      const found = alarmItems(data, me.id, b.nobodys, from, until)
      if (!found.length) continue
      const done = [...data.columns].sort((x, y) => (x.position < y.position ? -1 : 1)).find((c) => c.category === 'done')
      answer.boards.push({ id: b.id, name: data.board.name, doneList: done?.id ?? null })
      for (const a of found) {
        const ref = refOf(data.board, data.tasks[a.taskId])
        answer.alarms.push({ ...a, boardId: b.id, ...(ref && { ref }) })
      }
    }
    answer.alarms.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
    return answer
  })
}
