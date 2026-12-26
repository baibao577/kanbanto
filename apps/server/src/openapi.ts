import scalar from '@scalar/fastify-api-reference'
import { WEBHOOK_FORMATS } from '@kanbanto/model/api'
import { FIELD_TYPES } from '@kanbanto/model/fields'
import { STARTERS } from '@kanbanto/model/starters'
import { PlanCommandSchema } from '@kanbanto/model/planningSchema'
import { CommandSchema } from '@kanbanto/model/schema'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { ACTIVITY_DAYS } from './boards/activityLog'
import { ImportCardsBody } from './boards/importCards'
import { NewCardBody } from './boards/newCards'
import { siteUrl } from './http'

/**
 * The API's description (OpenAPI 3.1) at /api/openapi.json, and a reference page for it at /api/docs. It covers what
 * API tokens can use. Commands (the only way board data changes) are described from the same schema the server checks
 * them with, so that part can't drift.
 */

const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', properties, required })
const str = { type: 'string' }
const nullable = (s: object) => ({ anyOf: [s, { type: 'null' }] })
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (schema: object, description = 'OK') => ({ description, content: { 'application/json': { schema } } })
const id = (name: string, where = 'path') => ({ name, in: where, required: true, schema: str })
const ok = { 200: json(obj({ ok: { type: 'boolean' } })) }

const WHEN = 'A whole day (2026-10-15), or with a time an exact moment in UTC (2026-10-15T07:30:00Z), shown in each person’s own time zone.'

const schemas = {
  Task: obj(
    {
      id: str,
      number: {
        type: 'integer',
        description:
          'Its number on its board: with the board’s `code`, its name (WEB-12). Given by the server when the task is made, never used twice, never changed while it stays on the board. No command sets it.',
      },
      cover: {
        ...str,
        description:
          'Its cover: the id of one of its files, a picture, drawn across the top of the card on the Board (from `GET /api/attachments/{attId}/thumb`). Set with `PUT /api/boards/{id}/tasks/{taskId}/cover`. No command sets it.',
      },
      title: str,
      parentId: nullable(str),
      status: { ...str, description: 'The id of its list.' },
      order: { ...str, description: 'Its position among its siblings (a sortable key).' },
      assigneeId: str,
      start: { ...str, description: WHEN },
      due: { ...str, description: WHEN },
      labels: { type: 'array', items: str },
      blockedBy: { type: 'array', items: str, description: 'Tasks it waits on.' },
      description: str,
      priority: { enum: ['urgent', 'high', 'medium', 'low'], description: 'Unset: no priority.' },
      doneAt: { ...str, format: 'date-time', description: 'When it got done (entered a done list). Unset while it isn’t done.' },
      archivedAt: { ...str, format: 'date-time', description: 'When it was archived. Only on archived tasks.' },
      archivedList: { ...str, description: 'The list it was archived from, by name.' },
      archivedDone: { type: 'boolean', description: 'It was archived from a done list: archived as completed.' },
      custom: {
        type: 'object',
        additionalProperties: {},
        description:
          'Its values for the board’s own fields (see Fields), by field id: text, a number, a day or moment, `true` for a ticked checkbox, a list with the id of a choice’s option, or for a card link a list of links (`"<board id>:<task id>"`). No value: no key. Set with `task.update`, `fields: { custom: { "<field id>": value } }` (null clears one).',
      },
      createdAt: { ...str, format: 'date-time' },
      updatedAt: { ...str, format: 'date-time' },
      version: { type: 'integer' },
    },
    ['id', 'title', 'parentId', 'status', 'order', 'labels', 'blockedBy'],
  ),
  Field: obj(
    {
      id: str,
      name: str,
      type: { enum: [...FIELD_TYPES], description: 'Chosen once: it can’t be changed.' },
      format: { enum: ['plain', 'link', 'email', 'phone'], description: 'Text: how it’s shown.' },
      unit: { ...str, description: 'Number: ฿, h, %…' },
      decimals: { type: 'integer', description: 'Number: how many are shown.' },
      sum: { type: 'boolean', description: 'Number: one that makes sense added up.' },
      options: {
        type: 'array',
        description: 'Choice: what can be picked, in order. An archived option stays on the cards that have it.',
        items: obj({ id: str, name: str, color: str, archived: { type: 'boolean' } }, ['id', 'name', 'color']),
      },
      linkTo: {
        enum: ['board', 'space', 'same'],
        description: 'Card link: where its cards come from. One board (`board`), any board of the field’s space, or the board that uses the field.',
      },
      board: { ...str, description: 'Card link, `linkTo: board`: that board’s id.' },
      many: { type: 'boolean', description: 'Card link: it holds several cards, not one. Person: several people.' },
      back: { ...str, description: 'Card link: what the linked card calls the list of cards pointing at it.' },
      front: { type: 'boolean', description: 'On a board: shown on the card front too.' },
      total: { type: 'boolean', description: 'On a board: a number that adds up, totalled under each list’s name.' },
    },
    ['id', 'name', 'type'],
  ),
  List: obj({ id: str, name: str, category: { enum: ['backlog', 'todo', 'doing', 'done'] }, position: str, color: str }, ['id', 'name', 'category']),
  Label: obj({ id: str, name: str, color: str }),
  Person: obj({ id: str, name: str, picture: { ...nullable(str), description: 'Where their profile picture is (null: none).' } }, ['id', 'name']),
  BoardData: obj({
    board: obj(
      {
        id: str,
        name: str,
        description: { ...str, description: 'What the board is for.' },
        mode: { enum: ['manual', 'derived'], description: 'derived: a parent’s status follows its subtasks.' },
        code: { ...str, description: 'Its letters: what its tasks’ names start with (WEB in WEB-12). Changed with `PUT /api/boards/{id}/code`.' },
        pastCodes: { type: 'array', items: str, description: 'The letters it had before: a name written with them still means its task.' },
      },
      ['id', 'name'],
    ),
    columns: { type: 'array', items: ref('List'), description: 'The lists, in order.' },
    labels: { type: 'array', items: ref('Label') },
    fields: { type: 'array', items: ref('Field'), description: 'The fields this board uses, in its order.' },
    members: { type: 'array', items: ref('Person'), description: 'The people who can be assigned.' },
    rules: {
      type: 'array',
      items: { type: 'object' },
      description: 'The board’s rules: its limits and the rules that tell people (see `POST /api/boards/{id}/rules` for a rule’s shape).',
    },
    tasks: { type: 'object', additionalProperties: ref('Task'), description: 'By id.' },
  }),
  BoardSummary: obj({
    id: str,
    name: str,
    description: nullable(str),
    visibility: { enum: ['private', 'invited', 'workspace'] },
    publicLink: { type: 'boolean' },
    workspaceId: nullable(str),
    role: { enum: ['owner', 'editor', 'viewer'] },
    via: { enum: ['member', 'workspace'] },
    taskCount: { type: 'integer' },
    doneCount: { type: 'integer' },
    updatedAt: { ...str, format: 'date-time' },
    inbox: { type: 'boolean', description: 'Your Inbox (see `/api/inbox`).' },
    code: nullable({ ...str, description: 'Its letters (WEB in WEB-12).' }),
  }),
  Command: { ...z.toJSONSchema(CommandSchema, { unrepresentable: 'any' }), $schema: undefined },
  Change: obj({
    entity: { enum: ['board', 'task', 'column', 'label', 'member'] },
    id: str,
    before: { description: 'The record before (null: it was created).' },
    after: { description: 'The record after (null: it was deleted).' },
  }),
  Comment: obj(
    {
      id: str,
      taskId: str,
      author: nullable(obj({ id: str, name: str })),
      body: str,
      mentions: { type: 'array', items: str },
      attachments: { type: 'array', items: { $ref: '#/components/schemas/Attachment' }, description: 'The files posted with it.' },
      reactions: {
        type: 'array',
        description: 'The emoji people answered it with, each with who added it (in the order they did).',
        items: obj({ emoji: str, by: { type: 'array', items: obj({ id: str, name: str }) } }),
      },
      createdAt: str,
      editedAt: { ...nullable(str), description: 'When its author last changed it (null: never).' },
      passage: {
        ...nullable(obj({ quote: str, before: str, after: str })),
        description:
          'For a comment about some words of the task’s description: the words (`quote`), and a little of the text before and after them, by which they are found again when the text changes. Such a comment starts a thread.',
      },
      parentId: { ...str, description: 'For an answer to such a comment: that comment’s id.' },
      resolved: {
        ...nullable(obj({ at: { ...str, format: 'date-time' }, by: nullable(obj({ id: str, name: str })) })),
        description: 'For a comment about a passage: when it was resolved and by whom. Null: it is open.',
      },
    },
    ['id', 'taskId', 'author', 'body', 'mentions', 'attachments', 'reactions', 'createdAt'],
  ),
  Attachment: obj(
    {
      id: str,
      taskId: str,
      name: {
        ...str,
        description: 'Its name on the card, which no other file of the card has. `📎<name>` in a description or a comment points at it.',
      },
      size: { type: 'integer', description: 'In bytes.' },
      mime: str,
      uploader: nullable(str),
      createdAt: str,
      url: { ...str, description: 'Where it opens or downloads: `/api/attachments/<id>`.' },
      image: { type: 'boolean', description: 'Shown as a picture (the rest download).' },
      thumb: { type: 'boolean', description: 'It has a small copy (`GET /api/attachments/{attId}/thumb`), so it can be a card’s cover.' },
      commentId: nullable({ ...str, description: 'The comment it was posted with; null: attached to the card itself.' }),
    },
    ['id', 'taskId', 'name', 'size', 'mime', 'uploader', 'createdAt', 'url', 'image', 'commentId'],
  ),
  TimeEntry: obj({
    id: str,
    boardId: str,
    taskId: str,
    user: nullable(obj({ id: str, name: str })),
    day: { ...str, description: 'The day it counts for, YYYY-MM-DD.' },
    minutes: { type: 'integer', minimum: 1, maximum: 1440 },
    note: str,
    editedBy: { ...nullable(obj({ id: str, name: str })), description: 'Someone else who changed it (a board owner or workspace admin).' },
    canEdit: { type: 'boolean', description: 'You may change or delete it.' },
    createdAt: str,
    updatedAt: str,
  }),
  PlanCommand: { ...z.toJSONSchema(PlanCommandSchema, { unrepresentable: 'any' }), $schema: undefined },
  NewCard: { ...z.toJSONSchema(NewCardBody, { unrepresentable: 'any' }), $schema: undefined },
  ImportCards: { ...z.toJSONSchema(ImportCardsBody, { unrepresentable: 'any' }), $schema: undefined },
  ImportedCards: obj(
    {
      columns: { type: 'array', items: str, description: 'What each column was taken as.' },
      report: obj(
        {
          cards: { type: 'integer', description: 'Cards added (or that would be).' },
          subtasks: { type: 'integer', description: 'How many of them go under another card.' },
          lists: { type: 'array', items: str, description: 'Lists made.' },
          labels: { type: 'array', items: str, description: 'Labels made.' },
          options: {
            type: 'array',
            items: obj({ field: str, names: { type: 'array', items: str } }),
            description: 'Options added to choice fields.',
          },
          noTitle: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Rows left out: no title. (Rows are numbered as in the sheet, from 1.)',
          },
          duplicates: { type: 'array', items: { type: 'integer' }, description: 'Rows left out: their title is already a card on the board.' },
          problems: {
            type: 'array',
            description: 'Cells that couldn’t be read: their cards are added without that value.',
            items: obj({ column: str, kind: str, rows: { type: 'array', items: { type: 'integer' } }, samples: { type: 'array', items: str } }),
          },
          askDateOrder: {
            ...obj({ column: str, sample: str }),
            description: 'Dates that read two ways with nothing to say which: send `dateOrder`.',
          },
        },
        ['cards', 'problems'],
      ),
      added: { type: 'integer', description: '0 for a check.' },
      seq: { type: 'integer' },
      changes: { type: 'array', items: { type: 'object' }, description: 'The records that changed.' },
    },
    ['columns', 'report', 'added'],
  ),
  AddedCard: obj({
    board: obj({ id: str, name: str, inbox: { type: 'boolean', description: 'It went to your Inbox.' } }, ['id', 'name']),
    card: obj(
      {
        id: str,
        ref: { ...str, description: 'Its name on its board (WEB-12). A card in the Inbox has none.' },
        title: str,
        url: { ...nullable(str), description: 'The card’s address in the app.' },
        subtasks: { type: 'array', items: obj({ id: str, title: str }) },
      },
      ['id', 'title', 'url'],
    ),
  }),
  Error: obj(
    {
      error: str,
      code: {
        ...str,
        description:
          'With some refusals, what kind it is, for a program to act on: `being-written` (the description is being written by people right now), `moved` (the task is on another board now), `needs-thumb` (the picture has no small copy yet), `inbox`, `verify-email`.',
      },
    },
    ['error'],
  ),
}

const webhookHeaders = `Each delivery is a POST with a JSON body and these headers:

- \`X-Kanbanto-Event\`: the event (\`board.changed\`, \`comment.added\`, \`reminder.due\`, \`ping\`)
- \`X-Kanbanto-Delivery\`: the delivery's id (the same on retries)
- \`X-Kanbanto-Signature\`: \`t=<unix seconds>,v1=<hex>\`, where \`<hex>\` is HMAC-SHA256 of \`<t>.<raw body>\` with the webhook's secret.
  Recompute it, compare in constant time, and reject old timestamps.

Answer with any 2xx within 10 seconds. Anything else is retried after 1, 5, 30, 120 and 360 minutes.`

const event = (name: string, extra: Record<string, unknown>) => ({
  post: {
    summary: name,
    description: webhookHeaders,
    requestBody: {
      content: {
        'application/json': {
          schema: obj({ event: { const: name }, delivery: str, at: { ...str, format: 'date-time' }, board: obj({ id: str, name: str }), ...extra }),
        },
      },
    },
    responses: { 200: { description: 'Received' } },
  },
})

function spec(server: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Kanbanto API',
      version: '1',
      description: `Read and change boards from scripts, integrations and AI assistants.

**Signing in:** make an API token in Account settings → API & apps (a platform admin has to turn tokens on first), and
send it with every request: \`Authorization: Bearer kbt_…\`. It acts as you, with your access to boards. Read-only
tokens can only use GET.

**Changing boards:** every change is a *command* sent to \`POST /api/boards/{id}/mutations\`, the same way the app does it.
The answer lists the records that changed.

**AI assistants:** connect them to \`${server}/api/mcp\` (MCP) with a token instead: see Account settings → API & apps.`,
    },
    servers: [{ url: server }],
    security: [{ token: [] }],
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer', description: 'An API token (kbt_…).' } },
      schemas,
    },
    tags: [
      { name: 'Boards' },
      { name: 'Comments' },
      {
        name: 'Files',
        description:
          'A card has files of its own, and a comment can carry files. A file is sent as its bytes, with its name in a header. Pictures open in the page; everything else downloads; programs and scripts are refused. Where files are kept, the largest file and the space each owner or workspace has are the site’s settings.',
      },
      {
        name: 'Fields',
        description:
          'Custom fields. A field is defined once, in a library: a workspace’s (its admins manage it) or your own (for your Personal boards). A board’s owners pick which of them it uses; a card then holds a value per field, in `custom`. Taking a field off a board, or archiving it, hides its values and keeps them; deleting an archived field for good removes them.',
      },
      {
        name: 'Webhook settings',
        description:
          'A board’s webhooks, for its owners (when a platform admin allows webhooks). What they send is under Webhooks. One with a chat app as its `format` (Slack, Google Chat, Microsoft Teams, Discord) is sent the same events as a short text the channel shows, unsigned.',
      },
      { name: 'Workspaces' },
      {
        name: 'Time',
        description:
          'Time people log on cards: editors and owners log; everyone on the board sees it. You change your own entries; a board owner, or an admin of its workspace, can fix anyone’s.',
      },
      {
        name: 'Planning',
        description:
          'A workspace’s resource plan: projects with planned man-days, people, and blocks of their time (25–100%) between two days. Everyone in the workspace can read it; its admins and planners change it with plan commands, checked like board commands.',
      },
      { name: 'You' },
    ],
    paths: {
      '/api/auth/me': {
        get: {
          tags: ['You'],
          summary: 'Who the token belongs to, and which Kanbanto the site runs',
          responses: {
            200: json(
              obj({
                user: obj({ id: str, name: str, email: str }),
                version: obj({
                  number: { ...str, description: 'The release, like 0.1.0.' },
                  built: { ...nullable(str), description: 'The day this copy was built (2026-10-07). Null when it runs straight from the source.' },
                }),
              }),
            ),
          },
        },
      },
      '/api/notifications': {
        get: {
          tags: ['You'],
          summary: 'Your notifications (the bell, and the page of them all)',
          description:
            'Newest first. Without parameters: the newest 30, as the bell shows. `limit` and `before` page back through all of them (`before` is the `next` of the page before; `next` is null on the last). `unread` in the answer counts every unread one, whatever is asked for. Each notification says `read`, and `kept` when you turned it back to unread yourself. Read ones are removed three months after they came; unread ones stay.',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 30 } },
            { name: 'before', in: 'query', schema: { ...str, description: 'Where to go on from: the `next` of the page before.' } },
            { name: 'unread', in: 'query', schema: { type: 'string', enum: ['1'], description: 'Only the unread ones.' } },
            { name: 'mentions', in: 'query', schema: { type: 'string', enum: ['1'], description: 'Only @mentions of you.' } },
            { name: 'board', in: 'query', schema: { ...str, description: 'Only from this board.' } },
          ],
          responses: {
            200: json(obj({ notifications: { type: 'array' }, unread: { type: 'integer' }, next: { type: 'string', nullable: true } })),
          },
        },
      },
      '/api/alarms': {
        get: {
          tags: ['You'],
          summary: 'What your phone should ring for',
          description:
            'For an app that rings your reminders and due dates itself, so they go off on time with or without a connection: your reminders, and the due dates of your cards (assigned to you, or to nobody on a board only you are on, or on one you own with “Unassigned cards here are mine” on), on the boards you can open that aren’t archived, from a day back to `days` ahead. The same cards and reminders as your calendar link. Done cards ring for nothing. A reminder’s `at` is when it goes off; a due date’s is the card’s due date, a whole day or a moment, and when it rings is the app’s to decide. `key` stays the same while what rings and when doesn’t change. Ask again now and then with If-None-Match: an unchanged answer is a 304.',
          parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30, default: 7 } }],
          responses: {
            200: json(
              obj({
                from: str,
                until: str,
                boards: {
                  type: 'array',
                  items: obj({
                    id: str,
                    name: str,
                    doneList: {
                      ...nullable(str),
                      description: 'The list a card goes to when it’s ticked off (move it there with a task.move command).',
                    },
                  }),
                },
                alarms: {
                  type: 'array',
                  description: 'Soonest first.',
                  items: obj(
                    {
                      key: str,
                      kind: { type: 'string', enum: ['due', 'reminder'] },
                      boardId: str,
                      taskId: str,
                      ref: { ...str, description: 'The card’s name, like WEB-12.' },
                      title: str,
                      at: { ...str, description: 'A reminder: the moment it goes off. A due date: a whole day (2026-10-15) or a moment.' },
                      due: { ...str, description: 'A reminder’s card’s due date, when it has one.' },
                    },
                    ['key', 'kind', 'boardId', 'taskId', 'title', 'at'],
                  ),
                },
              }),
            ),
            304: { description: 'Nothing changed since the answer with that ETag.' },
          },
        },
      },
      '/api/notifications/read': {
        post: {
          tags: ['You'],
          summary: 'Mark notifications read',
          description:
            'With `ids`: those. Without: all that are new. The ones you turned back to unread yourself (`kept`) stay: mark those read one by one.',
          requestBody: { content: { 'application/json': { schema: obj({ ids: { type: 'array', items: str, maxItems: 100 } }) } } },
          responses: { 200: json(obj({ ok: { type: 'boolean' } })) },
        },
      },
      '/api/notifications/{notificationId}/read': {
        put: {
          tags: ['You'],
          summary: 'Turn a notification back to unread, or mark it read',
          description:
            '`read: false` turns it back to unread, to come back to: it counts as unread again, nothing more is added to it, and the morning summary leaves it out. `read: true` marks it read.',
          parameters: [id('notificationId')],
          requestBody: { content: { 'application/json': { schema: obj({ read: { type: 'boolean' } }) } } },
          responses: { 200: json(obj({ ok: { type: 'boolean' } })), 404: { description: 'Not one of yours, or no longer there' } },
        },
      },
      '/api/boards': {
        get: {
          tags: ['Boards'],
          summary: 'Boards you can open',
          responses: { 200: json(obj({ boards: { type: 'array', items: ref('BoardSummary') } })) },
        },
        post: {
          tags: ['Boards'],
          summary: 'Create a board',
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    name: str,
                    template: {
                      enum: ['empty', 'example', ...STARTERS],
                      description:
                        'sales, support, store, bookings: a starter board, with its lists, fields, saved filters and a few example cards. Its fields come from the library of where it’s made: the ones it lacks are added (in a workspace, only by its admins: otherwise the answer is a 403 that names them), and the answer lists what was `added` and what was `leftOut` (fields that library has archived). Its cards have a Client field, a link to a card of a board of clients: `clients` in the answer is that board’s `id`, and `made` says whether it was made now (the first starter in a space) or was there already.',
                    },
                    workspaceId: { ...nullable(str), description: 'Put it in a workspace you’re in.' },
                    templateId: {
                      ...str,
                      description:
                        'Start it from a saved board template (`GET /api/board-templates`): its lists, labels, fields, rules and card templates, never cards or people. Instead of `template`. The answer then also says `added` (fields added to the library it is made in) and `leftOut` (what couldn’t be brought).',
                    },
                    background: { description: 'Its background, as `PATCH /api/boards/{id}` takes it.' },
                  },
                  ['name'],
                ),
              },
            },
          },
          responses: { 200: json(obj({ id: str })) },
        },
      },
      '/api/boards/{id}': {
        get: {
          tags: ['Boards'],
          summary: 'A board, with everything on it',
          description:
            'Its lists, labels, people and every card on it. Archived cards aren’t on a board, and aren’t sent with it: `GET /api/boards/{id}/archived` gives them (by date, a page at a time), or `archived=all` sends everything at once.',
          parameters: [
            id('id'),
            {
              name: 'archived',
              in: 'query',
              schema: { enum: ['all'], description: 'Also every archived card, in `data.archived` (for an export or a backup).' },
            },
          ],
          responses: {
            200: json(
              obj({ data: ref('BoardData'), seq: { type: 'integer', description: 'Goes up by one with every change.' }, access: { type: 'object' } }),
            ),
            404: json(ref('Error'), 'No such board, or no access'),
          },
        },
      },
      '/api/boards/{id}/archived': {
        get: {
          tags: ['Boards'],
          summary: 'A board’s archived cards, by date',
          description:
            'Archived cards as the board keeps them (each with `archivedAt`, the list it was in as `archivedList`, and `archivedDone`: whether that meant finished). Give a stretch of time with `from` and `to` to get the ones archived then (or, with `when`, done or made then), newest first; without one, all of them. For more, pass `nextOffset` back as `offset`. To search archived cards by words, people or labels, across boards, use `GET /api/cards`.',
          parameters: [
            id('id'),
            {
              name: 'when',
              in: 'query',
              schema: {
                enum: ['archived', 'done', 'created', 'any'],
                default: 'archived',
                description: 'Which date `from` and `to` are about. `done`: only cards archived as completed. `any`: whichever falls in the range.',
              },
            },
            {
              name: 'from',
              in: 'query',
              schema: { ...str, description: 'On or after this: a day or a moment (ISO), or a time back from now like `24h`, `3d` or `2w`.' },
            },
            { name: 'to', in: 'query', schema: { ...str, description: 'Before this (the same forms).' } },
            {
              name: 'task',
              in: 'query',
              schema: {
                ...str,
                description: 'One archived card instead: it, the archived cards above it, and the ones under it (none if it isn’t archived).',
              },
            },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } },
          ],
          responses: {
            200: json(obj({ tasks: { type: 'array', items: ref('Task') }, total: { type: 'integer' }, nextOffset: nullable({ type: 'integer' }) })),
            404: json(ref('Error'), 'No such board, or no access'),
          },
        },
      },
      '/api/boards/{id}/mutations': {
        post: {
          tags: ['Boards'],
          summary: 'Change a board (run a command)',
          description:
            'Send one command. `mutationId` is any unique string: sending the same one again returns the first answer, so retries are safe. Editors and owners only.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ mutationId: str, command: ref('Command') }) } } },
          responses: {
            200: json(obj({ seq: { type: 'integer' }, changes: { type: 'array', items: ref('Change') } })),
            403: json(ref('Error'), 'You can view but not change it'),
            422: json(ref('Error'), 'The command isn’t allowed (the message says why)'),
          },
        },
      },
      '/api/inbox': {
        get: {
          tags: ['Boards'],
          summary: 'Your Inbox',
          description:
            'Everyone has an Inbox: a private board of their own for cards that have no board yet. It is a board like the others (read it and add to it with the board endpoints, file a card with “Move a task to another board”), except that it can’t be shared, moved to a workspace, archived or deleted. It is made the first time it’s needed: until then `boardId` is null.',
          responses: {
            200: json(
              obj({
                boardId: { ...nullable(str), description: 'Your Inbox’s board id (null: not made yet).' },
                open: { type: 'integer', description: 'Its cards that aren’t done.' },
              }),
            ),
          },
        },
        post: {
          tags: ['Boards'],
          summary: 'Your Inbox, made if you have none yet',
          responses: {
            200: json(
              obj({
                boardId: { ...nullable(str), description: 'Your Inbox’s board id (null: not made yet).' },
                open: { type: 'integer', description: 'Its cards that aren’t done.' },
              }),
            ),
          },
        },
      },
      '/api/inbox/cards': {
        post: {
          tags: ['Boards'],
          summary: 'Add a card to your Inbox, in one call',
          description:
            'For a script, an automation tool or a shortcut: a card with plain names instead of a command. Your Inbox is made first, if you have none. A name that isn’t there adds nothing and says what there is.',
          requestBody: { content: { 'application/json': { schema: ref('NewCard') } } },
          responses: { 200: json(ref('AddedCard')) },
        },
      },
      '/api/boards/{id}/cards': {
        post: {
          tags: ['Boards'],
          summary: 'Add a card to a board, in one call',
          description:
            'The same for a board you can edit: its list, labels and assignee by name, the board’s own fields by theirs, under `parentId` if given.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: ref('NewCard') } } },
          responses: { 200: json(ref('AddedCard')) },
        },
      },
      '/api/boards/import': {
        post: {
          tags: ['Boards'],
          summary: 'Import a board from a file',
          description:
            'Makes a new board in Personal from a file: one of Kanbanto’s own exports, or the JSON Trello gives ("Export as JSON"). One of Kanbanto’s own may hold `comments` and `time` beside `data` (what `GET /api/boards/{id}/extras` gives): the comments come in your name, each saying who wrote it, with their dates; logged time is yours where it was yours and nobody’s otherwise, with who logged it in the note. A Trello board brings its lists, cards, checklists (as subtasks), comments (with their dates, in your name) and custom fields; people and uploaded files stay behind, and the answer’s `trello` says what came over.',
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    file: { description: 'The file’s contents, as JSON.' },
                    lists: {
                      type: 'object',
                      additionalProperties: { enum: ['backlog', 'todo', 'doing', 'done'] },
                      description: 'For a Trello board: what a list counts as, by its Trello id, where the guess from its name isn’t wanted.',
                    },
                  },
                  ['file'],
                ),
              },
            },
          },
          responses: {
            200: json(
              obj(
                {
                  id: { ...str, description: 'The new board.' },
                  lost: { type: 'array', items: str, description: 'Fields that couldn’t come along (your library is full).' },
                  trello: { type: 'object', description: 'For a Trello board: what came over, and what stayed behind.' },
                },
                ['id', 'lost'],
              ),
            ),
          },
        },
      },
      '/api/boards/{id}/tasks/import': {
        post: {
          tags: ['Boards'],
          summary: 'Add cards from a spreadsheet',
          description:
            'Rows pasted from Excel or Google Sheets, or a .csv file’s text, as cards on a board you can edit. With `dryRun` nothing changes and the answer is the check: how many cards would be added, which lists and labels would be made, which rows are left out, which cells couldn’t be read. Without it the cards are added as one change (one line in the activity, one webhook event, each assignee told once).',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: ref('ImportCards') } } },
          responses: { 200: json(ref('ImportedCards')) },
        },
      },
      '/api/cards': {
        get: {
          tags: ['Boards'],
          summary: 'Search cards, across your boards',
          description:
            'Cards on every board you can open, as one list: the ones on their boards (`active`), the archived ones, or both. Every filter is optional and they combine. Each card says where it lives, and which of its dates the search was about (`at`, `atKind`). For more, pass `nextOffset` back as `offset`.',
          parameters: [
            { name: 'state', in: 'query', schema: { enum: ['archived', 'active', 'all'], default: 'archived' } },
            { name: 'board', in: 'query', schema: { ...str, description: 'One board; leave out for all of them.' } },
            {
              name: 'place',
              in: 'query',
              schema: { ...str, description: 'A workspace’s id, `personal` (your own boards) or `shared` (shared with you).' },
            },
            {
              name: 'q',
              in: 'query',
              schema: { ...str, description: 'Words in the title, the description or a comment, or a card’s name (WEB-12).' },
            },
            {
              name: 'in',
              in: 'query',
              schema: {
                enum: ['titles'],
                description: '`titles`: `q` looks at names and titles only. Quicker, for a list that answers while someone types.',
              },
            },
            {
              name: 'completed',
              in: 'query',
              schema: { enum: ['true', 'false'], description: 'Done (in a done list, or archived as completed) or not.' },
            },
            { name: 'kind', in: 'query', schema: { ...str, description: 'Kinds of list, with commas: `backlog`, `todo`, `doing`, `done`.' } },
            { name: 'assignee', in: 'query', schema: { ...str, description: '`me`, `none` (no one), or a person’s id.' } },
            {
              name: 'yours',
              in: 'query',
              schema: {
                enum: ['true'],
                description:
                  'Only the cards whose due dates are yours: assigned to you, or to nobody on a board only you are on, or on one you own with “Unassigned cards here are mine” on.',
              },
            },
            { name: 'following', in: 'query', schema: { enum: ['true'], description: 'Only the cards you follow.' } },
            { name: 'priority', in: 'query', schema: { ...str, description: 'With commas: `urgent`, `high`, `medium`, `low`, `none`.' } },
            { name: 'label', in: 'query', schema: { ...str, description: 'A label’s name.' } },
            {
              name: 'due',
              in: 'query',
              schema: {
                ...str,
                description:
                  'A test of the due date: `overdue`, `week` (the next 7 days), `none`; a word: `today`, `tomorrow`, `yesterday`, `this-week`, `next-week`, `last-week` (Monday to Sunday), `this-month`, `next-month`, `last-month`, `past`, `future`, `any`; `next-30` or `last-7` (any number of days, today included); or days, both included: `2026-10-01..2026-10-31`, `2026-10-01..`, `..2026-10-31`.',
              },
            },
            {
              name: 'timeZone',
              in: 'query',
              schema: {
                ...str,
                description:
                  'The time zone “today” is in, and the day a date that has a time falls on (for `due` and for a date field’s `fv`): `Asia/Bangkok`. The one on your account when left out, or UTC.',
              },
            },
            {
              name: 'when',
              in: 'query',
              schema: {
                enum: ['any', 'done', 'created', 'changed', 'archived'],
                default: 'any',
                description: 'Which of a card’s dates `from` and `to` are about. Only the latest change of a card is kept.',
              },
            },
            { name: 'from', in: 'query', schema: { ...str, description: 'A moment (ISO): on or after this.' } },
            { name: 'to', in: 'query', schema: { ...str, description: 'A moment (ISO): before this.' } },
            { name: 'parents', in: 'query', schema: { enum: ['hide'], description: 'Only cards without subtasks.' } },
            {
              name: 'field',
              in: 'query',
              schema: {
                ...str,
                description:
                  'One of the boards’ own fields, by id: each card then says what it has for it (`field`: its name and the value in words).',
              },
            },
            {
              name: 'fv',
              in: 'query',
              schema: {
                ...str,
                description:
                  'With `field`: only cards whose value passes, on the boards that use the field. A choice: its options’ ids with commas (`-` for none picked). A checkbox: `yes` or `no`. The rest: `any` (has a value) or `none`. Text also with its test in front: `~word` (contains), `=word` (is exactly), `!~word` (doesn’t contain), `!=word` (isn’t). A date also `past`, `week` (the next 7 days), and everything `due` takes (`today`, `this-month`, `next-30`, `2026-10-01..2026-10-31`). A number also a range: `10..200`, `10..` or `..200`. A card link: links with commas; a person field: people’s ids, or `me`. For a choice, a card link and a person field, a `!` in front means none of them: `!id1,id2`.',
              },
            },
            { name: 'sort', in: 'query', schema: { enum: ['recent', 'created', 'due', 'priority'], default: 'recent' } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          ],
          responses: { 200: json({ type: 'object' }) },
        },
      },
      '/api/boards/{id}/unassigned-mine': {
        put: {
          tags: ['Boards'],
          summary: 'Count a board’s unassigned cards as yours',
          description:
            'Owners only, and each owner’s own choice. On: the board’s cards assigned to nobody are yours when they’re due, also with other people on the board: for your phone (`/api/alarms`), your calendar, Telegram’s /today, `my_day` and `yours=true`. Off (as it starts): only while you’re the board’s only person. `unassignedMine` in `GET /api/boards` says how it is.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ on: { type: 'boolean' } }, ['on']) } } },
          responses: { 200: json(obj({ on: { type: 'boolean' } })) },
        },
      },
      '/api/boards/{id}/archive': {
        post: {
          tags: ['Boards'],
          summary: 'Archive or restore a board',
          description:
            'Owners only. An archived board is left out of `/api/boards` lists in the app (it has `archivedAt`), and is read-only for everyone until restored. Its cards, comments and files are kept.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ archived: { type: 'boolean' } }) } } },
          responses: ok,
        },
      },
      '/api/boards/{id}/whereis': {
        get: {
          tags: ['Boards'],
          summary: 'Where a task is now',
          description:
            'For a task’s number on this board (`n`), or the id it had here (`task`): one or the other. Answers with the board and the id it has now: still on this board (`moved: false`, with `archived` when it’s archived), or on the board it was moved to (`moved: true`, with that board’s name and the task’s name there), following a task that was moved more than once. 404 when there is no such task; 404 with `code: "moved"` when it went to a board you can’t open, or was deleted there. Anyone who can open the board may ask.',
          parameters: [
            id('id'),
            { name: 'n', in: 'query', schema: { type: 'integer', minimum: 1, description: 'Its number on this board: 12 for WEB-12.' } },
            { name: 'task', in: 'query', schema: { ...str, description: 'The id it had on this board.' } },
          ],
          responses: {
            200: json(
              obj(
                {
                  boardId: str,
                  taskId: str,
                  moved: { type: 'boolean' },
                  board: { ...str, description: 'When it was ever moved: the name of the board it’s on.' },
                  ref: { ...str, description: 'When it was ever moved: its name now (SHOP-3).' },
                  archived: { type: 'boolean' },
                },
                ['boardId', 'taskId', 'moved'],
              ),
            ),
          },
        },
      },
      '/api/boards/{id}/templates': {
        get: {
          tags: ['Boards'],
          summary: 'A board’s card templates',
          description:
            'A card template is a card with its subtasks, saved to start the next one from: `cards` (the first is the top card; each has `key`, `parent`, `title` and what it keeps: `description`, `labels`, `priority`, `custom`, `waits`). It keeps nobody and no dates. For everyone who can open the board. To start a card from one, send a `tasks.import` command with `template` set to its name and the cards under new ids.',
          parameters: [id('id')],
          responses: { 200: json(obj({ templates: { type: 'array', items: { type: 'object' } } })) },
        },
        post: {
          tags: ['Boards'],
          summary: 'Save a card as a template',
          description:
            'Editors and owners. Takes a copy of the task `taskId` and everything under it, as the board has it now, under `name` (left out: the card’s title); `replace` (a template’s id) saves over that one instead. Up to 30 to a board, 200 cards in one.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ taskId: str, name: str, replace: str }, ['taskId']) } } },
          responses: { 200: json(obj({ template: { type: 'object' } })) },
        },
      },
      '/api/boards/{id}/templates/{templateId}': {
        patch: {
          tags: ['Boards'],
          summary: 'Rename a card template',
          parameters: [id('id'), id('templateId')],
          requestBody: { content: { 'application/json': { schema: obj({ name: str }, ['name']) } } },
          responses: ok,
        },
        delete: {
          tags: ['Boards'],
          summary: 'Remove a card template',
          description: 'The cards made from it stay.',
          parameters: [id('id'), id('templateId')],
          responses: ok,
        },
      },
      '/api/boards/{id}/template': {
        post: {
          tags: ['Boards'],
          summary: 'Save a board as a board template',
          description:
            'Owners only. Keeps the board’s shape: its lists, labels, fields, rules and card templates; never its cards or its people. It goes where the board lives: its workspace’s templates (for everyone in it), or your own. `replace` saves over one of that place you may change. Make a board from one with `POST /api/boards` and `templateId`.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ name: str, replace: str }) } } },
          responses: { 200: json(obj({ template: { type: 'object' } })) },
        },
      },
      '/api/board-templates': {
        get: {
          tags: ['Boards'],
          summary: 'The board templates to start a board from',
          description: 'Your own, or with `?workspace=<id>` that workspace’s (for its members). `canChange`: you may rename, replace and remove it.',
          parameters: [{ name: 'workspace', in: 'query', schema: str }],
          responses: { 200: json(obj({ templates: { type: 'array', items: { type: 'object' } } })) },
        },
      },
      '/api/board-templates/{id}': {
        patch: {
          tags: ['Boards'],
          summary: 'Rename a board template',
          description: 'Whoever saved it, or one of the workspace’s admins.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ name: str }, ['name']) } } },
          responses: ok,
        },
        delete: {
          tags: ['Boards'],
          summary: 'Remove a board template',
          description: 'The boards made from it stay.',
          parameters: [id('id')],
          responses: ok,
        },
      },
      '/api/boards/{id}/extras': {
        get: {
          tags: ['Boards'],
          summary: 'A board’s comments and logged time, for its file',
          description:
            'What was said and logged on the board’s cards, archived ones too: `comments` (`taskId`, `by`, `body`, `at`) and `time` (`taskId`, `by`, `day`, `minutes`, `note`, `at`), each naming who it was by (`{id, name}`, or null). Put beside `data` in an export file, `POST /api/boards/import` brings them back with the board. For the board’s people, viewers too; not for visitors with the public link (403). Files and reactions aren’t in it.',
          parameters: [id('id')],
          responses: {
            200: json(obj({ comments: { type: 'array', items: { type: 'object' } }, time: { type: 'array', items: { type: 'object' } } })),
          },
        },
      },
      '/api/boards/{id}/rules': {
        post: {
          tags: ['Boards'],
          summary: 'Make a rule (a limit, or one that tells people)',
          description:
            'Owners only. A board’s rules come with the board (`rules` in `GET /api/boards/{id}`), and where each stands is worked out from the board itself. Two kinds. A limit (`kind: "limit"`): `cards` says which cards (`statuses`: list ids, `assignees`, `labels`, `priorities`, `fields`: by field id, as a saved filter says them; not “me”, dates or days without activity, which would say something different to different people), `counts` which of them count where cards nest (`leaves`: the cards without subtasks, `topLevel`, `all`), `measure` what is added up (`{"by":"cards"}` or `{"by":"field","field":"<a number field’s id>"}`), `per: "person"` holds each person by what is assigned to them, `max` is the number, `name` is a few words of its owner’s for it (optional), and `then` is `[{"do":"show"}]`. A rule that tells people (`kind: "when"`): `on` is `enters` or `leaves`, `cards` and `counts` are as for a limit, and `then` is `[{"do":"tell","who":[…]}]` with the ids of people on the board and/or `"@assignee"` (whoever the card is assigned to: as it arrives, or as it was when it left). A card “enters” when it starts to meet `cards`, however that happens (moved in, made there, restored, changed so that it fits, arriving from another board), and “leaves” when it stops (also archived, deleted, moved to another board); the people named get a notification (`kind: "rule"` in `GET /api/notifications`), never the person who made the change. A rule that names a list, label, person or field the board doesn’t have is refused with the reason (422). Up to 20 to a board, of both kinds together.',
          parameters: [id('id')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj({ rule: { type: 'object' } }, ['rule']),
                example: {
                  rule: { kind: 'limit', cards: { statuses: ['doing'] }, counts: 'leaves', measure: { by: 'cards' }, max: 3, then: [{ do: 'show' }] },
                },
              },
            },
          },
          responses: { 200: json(obj({ rule: { type: 'object' } })) },
        },
      },
      '/api/boards/{id}/rules/{ruleId}': {
        patch: {
          tags: ['Boards'],
          summary: 'Change a rule',
          description: 'Owners only. The whole rule, as for making one.',
          parameters: [id('id'), id('ruleId')],
          requestBody: { content: { 'application/json': { schema: obj({ rule: { type: 'object' } }, ['rule']) } } },
          responses: { 200: json(obj({ rule: { type: 'object' } })) },
        },
        delete: {
          tags: ['Boards'],
          summary: 'Remove a rule',
          description: 'Owners only.',
          parameters: [id('id'), id('ruleId')],
          responses: ok,
        },
      },
      '/api/boards/{id}/rules/mutes': {
        get: {
          tags: ['Boards'],
          summary: 'The rules you switched off for yourself',
          description:
            'A rule that tells people can be switched off by each person for themselves. `mine`: the ids of the rules you switched off. For the board’s owners, `all` says who switched off which, by rule id. Not part of the board itself.',
          parameters: [id('id')],
          responses: {
            200: json(
              obj(
                {
                  mine: { type: 'array', items: str },
                  all: { type: 'object', additionalProperties: { type: 'array', items: obj({ id: str, name: str }) } },
                },
                ['mine'],
              ),
            ),
          },
        },
      },
      '/api/boards/{id}/rules/{ruleId}/mute': {
        put: {
          tags: ['Boards'],
          summary: 'Stop a rule telling you, or let it again',
          description:
            'Everyone on the board can, viewers too: it is about their own notifications, and nothing about the board changes. Not for visitors with the public link (403), and only for a rule that tells people (422 for a limit).',
          parameters: [id('id'), id('ruleId')],
          requestBody: { content: { 'application/json': { schema: obj({ muted: { type: 'boolean' } }, ['muted']) } } },
          responses: { 200: json(obj({ muted: { type: 'boolean' } })) },
        },
      },
      '/api/boards/{id}/code': {
        put: {
          tags: ['Boards'],
          summary: 'Change a board’s letters',
          description:
            'Owners only. A board’s letters are what its tasks’ names start with: WEB in WEB-12. 2 to 5 capitals or digits, starting with a letter. Every task is called by the new ones at once, and the old ones are remembered (`pastCodes`), so a name written with them still finds its task. Refused (409) when another board in the same workspace, or among the same person’s own, has them or had them. The Inbox keeps IN.',
          parameters: [id('id')],
          requestBody: { content: { 'application/json': { schema: obj({ code: { ...str, example: 'WEB' } }, ['code']) } } },
          responses: { 200: json(obj({ code: str, pastCodes: { type: 'array', items: str } })) },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/move': {
        post: {
          tags: ['Boards'],
          summary: 'Move a task to another board',
          description:
            'Moves the task, with its subtasks, comments and files, to another board you can edit. It gets a new id there (in the answer). Lists and labels are matched by name (missing labels are added); people who aren’t on that board are unassigned; “waiting on” links to tasks that stay behind are dropped. Editors and owners of both boards.',
          parameters: [id('id'), id('taskId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    boardId: { ...str, description: 'The board to move it to.' },
                    list: { ...str, description: 'A list there for what isn’t done yet. Default: lists with the same name, else the same kind.' },
                    parentId: { ...nullable(str), description: 'A task there to put it under. Default: the top level.' },
                    order: {
                      ...obj({ ids: { type: 'array', items: str }, at: { type: 'integer' } }),
                      description:
                        'With `list`: its place in that list. `ids` are the list’s cards in the order the board shows them, `at` where it goes among them (0: first). Then the task goes in exactly that list, even a finished one. Default: the end of the list.',
                    },
                  },
                  ['boardId'],
                ),
              },
            },
          },
          responses: {
            200: json(
              obj({
                id: { ...str, description: 'Its id on the other board.' },
                board: obj({ id: str, name: str }),
                summary: obj({
                  title: str,
                  subtasks: { type: 'integer' },
                  unassigned: { type: 'array', items: str, description: 'People who aren’t on that board.' },
                  newLabels: { type: 'array', items: str },
                  droppedLinks: { type: 'integer' },
                }),
              }),
            ),
            422: json(ref('Error'), 'It can’t be moved there (the message says why)'),
          },
        },
      },
      '/api/boards/{id}/activity': {
        get: {
          tags: ['Boards'],
          summary: 'What happened on a board, in a stretch of time',
          description: `Newest first: its changes, in words ("moved “Deploy” to Done"), and comments. Changes are kept for ${ACTIVITY_DAYS} days. For more, ask again with \`until\` set to \`nextUntil\`.`,
          parameters: [
            id('id'),
            { name: 'since', in: 'query', schema: { ...str, description: 'An ISO date or date-time, or back from now: 24h, 3d, 2w. Default: 24h.' } },
            { name: 'until', in: 'query', schema: { ...str, description: 'Up to when (not including it), in the same forms. Default: now.' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: {
            200: json(
              obj({
                activity: {
                  type: 'array',
                  items: obj(
                    {
                      at: { ...str, format: 'date-time' },
                      kind: { enum: ['change', 'comment'] },
                      actor: nullable(obj({ id: str, name: str })),
                      command: str,
                      via: { ...nullable(str), description: 'The app it was made through ("Claude", "API"); null: the website.' },
                      items: {
                        type: 'array',
                        items: obj(
                          {
                            taskId: str,
                            text: str,
                            own: {
                              ...str,
                              description:
                                'The same line as the card’s own history says it ("moved it from To Do to Done"); {date} in it stands for `date`.',
                            },
                            date: str,
                          },
                          ['text'],
                        ),
                        description: 'Changes: what it did, in words.',
                      },
                      taskId: str,
                      task: nullable(str),
                      body: str,
                      mentions: { type: 'array', items: str },
                    },
                    ['at', 'kind', 'actor'],
                  ),
                },
                nextUntil: nullable({ ...str, format: 'date-time' }),
              }),
            ),
          },
        },
      },
      '/api/boards/{id}/tasks/{taskId}': {
        get: {
          tags: ['Boards'],
          summary: 'One card',
          description:
            'A card as its board has it (title, dates, reminders, list), with its name (`ref`), its list, its subtasks (the level under it), and what an app needs to change it: the board’s lists, people and labels, and whether you may. For an app that shows or changes one card without reading the whole board. Who can read the board can read it. An archived card answers 404: `GET /api/boards/{id}/archived?task=` has it.',
          parameters: [id('id'), id('taskId')],
          responses: {
            200: json(
              obj(
                {
                  task: ref('Task'),
                  ref: { ...str, description: 'Its name on its board (WEB-12).' },
                  list: nullable(obj({ id: str, name: str, category: { type: 'string', enum: ['backlog', 'todo', 'doing', 'done'] } })),
                  subtasks: {
                    type: 'array',
                    description: 'The level under it, in its order.',
                    items: obj({ id: str, title: str, done: { type: 'boolean' } }),
                  },
                  board: obj({
                    id: str,
                    name: str,
                    doneList: { ...nullable(str), description: 'The list a card goes to when it’s ticked off.' },
                    inbox: { type: 'boolean', description: 'It is your Inbox.' },
                    lists: {
                      type: 'array',
                      description: 'Its lists, in order.',
                      items: obj({
                        id: str,
                        name: str,
                        category: { type: 'string', enum: ['backlog', 'todo', 'doing', 'done'] },
                        color: nullable(str),
                      }),
                    },
                    people: { type: 'array', items: obj({ id: str, name: str, picture: nullable(str) }) },
                    labels: { type: 'array', items: obj({ id: str, name: str, color: str }) },
                    canEdit: { type: 'boolean', description: 'You may change its cards (not only read them).' },
                  }),
                },
                ['task', 'list', 'subtasks', 'board'],
              ),
            ),
          },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/activity': {
        get: {
          tags: ['Boards'],
          summary: 'What happened to one task',
          description: `Newest first: what was done to it, in words to follow the person's name ("moved it from To Do to Doing"), from the board's activity (kept for ${ACTIVITY_DAYS} days): changes to the task, its files (attached, removed, restored) and its logged time (logged, changed, removed). Its comments aren't in it. For the board's people. For more, ask again with \`until\` set to \`nextUntil\`.`,
          parameters: [
            id('id'),
            id('taskId'),
            { name: 'until', in: 'query', schema: { ...str, description: 'Up to when (not including it): an ISO date or date-time. Default: now.' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: {
            200: json(
              obj({
                entries: {
                  type: 'array',
                  items: obj(
                    {
                      at: { ...str, format: 'date-time' },
                      actor: nullable(obj({ id: str, name: str, picture: nullable(str) })),
                      via: { ...nullable(str), description: 'The app it was made through ("Claude", "API"); null: the website.' },
                      lines: {
                        type: 'array',
                        items: obj({ text: str, date: { ...str, description: 'What {date} in the text stands for: a day or a moment.' } }, ['text']),
                      },
                    },
                    ['at', 'actor', 'via', 'lines'],
                  ),
                },
                nextUntil: nullable({ ...str, format: 'date-time' }),
              }),
            ),
            403: json(ref('Error'), 'Visitors with the public link don’t see a board’s activity'),
          },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/versions': {
        get: {
          tags: ['Boards'],
          summary: 'Earlier versions of a task’s description',
          description:
            'Newest first: each time the description was changed, the text it became, with when and by whom. A person’s saves within ten minutes are one version (the last of them), and a task keeps its newest 100. The text itself comes from `…/versions/{versionId}`. To bring one back, set the description to that text with `task.update`.',
          parameters: [id('id'), id('taskId')],
          responses: {
            200: json(
              obj({
                versions: {
                  type: 'array',
                  items: obj(
                    {
                      id: str,
                      at: { ...str, format: 'date-time' },
                      by: {
                        ...nullable(obj({ id: str, name: str, picture: nullable(str) })),
                        description: 'Who saved it. Null: their account is gone, or it is the text there was before versions were kept.',
                      },
                      via: { ...nullable(str), description: 'The app it was saved through ("Claude", "API"); null: the website.' },
                      length: { type: 'integer', description: 'How long the text is, in characters.' },
                    },
                    ['id', 'at', 'by', 'via', 'length'],
                  ),
                },
              }),
            ),
            403: json(ref('Error'), 'Visitors with the public link don’t see earlier versions'),
          },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/versions/{versionId}': {
        get: {
          tags: ['Boards'],
          summary: 'One earlier version, with its text',
          parameters: [id('id'), id('taskId'), id('versionId')],
          responses: {
            200: json(
              obj({
                version: obj({
                  id: str,
                  at: { ...str, format: 'date-time' },
                  by: nullable(obj({ id: str, name: str, picture: nullable(str) })),
                  via: nullable(str),
                  length: { type: 'integer' },
                  text: { ...str, description: 'The description as it was, in Markdown.' },
                }),
              }),
            ),
            404: json(ref('Error'), 'That version is no longer kept'),
          },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/comments': {
        get: {
          tags: ['Comments'],
          summary: 'A task’s comments',
          parameters: [id('id'), id('taskId')],
          responses: { 200: json(obj({ comments: { type: 'array', items: ref('Comment') } })) },
        },
        post: {
          tags: ['Comments'],
          summary: 'Comment on a task',
          parameters: [id('id'), id('taskId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    body: str,
                    mentions: { type: 'array', items: str, description: 'Ids of people on the board to tell.' },
                    attachments: {
                      type: 'array',
                      items: str,
                      description: 'Ids of files you uploaded for this comment (with `X-Attach-To: comment`) to post with it.',
                    },
                    passage: {
                      ...obj({ quote: str, before: str, after: str }, ['quote']),
                      description:
                        'Makes it a comment about some words of the task’s description: `quote` is the words as they read (up to 1,000 characters), `before` and `after` up to 80 characters of the text on each side (to tell the place apart when the words are there twice). People see it beside those words, answer it and resolve it.',
                    },
                    parentId: {
                      ...str,
                      description: 'Makes it an answer to a comment about a passage (its id). Answering a resolved one opens it again.',
                    },
                  },
                  ['body'],
                ),
              },
            },
          },
          responses: { 200: json(obj({ comment: ref('Comment') })) },
        },
      },
      '/api/boards/{id}/comments/{commentId}/resolved': {
        put: {
          tags: ['Comments'],
          summary: 'Resolve a comment about a passage, or open it again',
          description:
            'Everyone who can comment can, viewers too; visitors with the public link can’t (403). Only a comment that is about words of the description (it has a `passage`) is resolved (400 otherwise). Its author gets one notification when someone else resolves it (`kind: "resolved"`), and no email. Answers with the comment as it is now.',
          parameters: [id('id'), id('commentId')],
          requestBody: {
            content: { 'application/json': { schema: obj({ resolved: { type: 'boolean' } }, ['resolved']), example: { resolved: true } } },
          },
          responses: { 200: json(obj({ comment: ref('Comment') })) },
        },
      },
      '/api/boards/{id}/comments/{commentId}/reactions': {
        put: {
          tags: ['Comments'],
          summary: 'Answer a comment with an emoji, or take yours back',
          description:
            'Everyone who can comment can react, viewers too; visitors with the public link can’t (403). `emoji` is one of 👍 ❤️ 🎉 😄 👀 ✅; `on: false` takes yours back. One of each to a person on a comment. The comment’s author gets one notification for it (`kind: "reaction"` in `GET /api/notifications`), never for their own, and no email. Answers with the comment as it is now.',
          parameters: [id('id'), id('commentId')],
          requestBody: {
            content: {
              'application/json': { schema: obj({ emoji: str, on: { type: 'boolean' } }, ['emoji', 'on']), example: { emoji: '👍', on: true } },
            },
          },
          responses: { 200: json(obj({ comment: ref('Comment') })) },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/attachments': {
        get: {
          tags: ['Files'],
          summary: 'A task’s files',
          description: 'Its own and the ones in its comments (`commentId` says which).',
          parameters: [id('id'), id('taskId')],
          responses: { 200: json(obj({ attachments: { type: 'array', items: ref('Attachment') } })) },
        },
        post: {
          tags: ['Files'],
          summary: 'Upload a file to a task, or for a comment',
          description:
            'The body is the file’s bytes; its size has to be said (`Content-Length`, which `curl --data-binary @file` sends). Editors and owners attach to a task. With `X-Attach-To: comment` the file waits, yours only, for a comment you then post with its id in `attachments` (anyone who can comment). A name the task already has gets a number: use the `name` that comes back.',
          parameters: [
            id('id'),
            id('taskId'),
            {
              name: 'X-File-Name',
              in: 'header',
              required: true,
              schema: { ...str, description: 'The file’s name, percent-encoded if it has anything but plain letters.' },
            },
            { name: 'X-File-Type', in: 'header', schema: { ...str, description: 'Its kind, like `image/png`. Left out: a download.' } },
            { name: 'X-Attach-To', in: 'header', schema: { enum: ['comment'], description: 'For a comment you’re about to post.' } },
          ],
          requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          responses: {
            200: json(obj({ attachment: ref('Attachment') })),
            411: json(ref('Error'), 'The upload didn’t say its size.'),
            413: json(ref('Error'), 'Bigger than the largest file allowed, or no file space left.'),
          },
        },
      },
      '/api/attachments/{attId}': {
        get: {
          tags: ['Files'],
          summary: 'Open or download a file',
          description:
            'For anyone who can view its board. The bytes, or a redirect to a short-lived link when the file is kept in a bucket (follow it: `curl -L`).',
          parameters: [id('attId')],
          responses: { 200: { description: 'The file.' }, 302: { description: 'Where the file is, for five minutes.' } },
        },
      },
      '/api/boards/{id}/attachments/{attId}': {
        delete: {
          tags: ['Files'],
          summary: 'Delete a file',
          description:
            'Editors and owners. It goes to a trash for 30 days: `…/restore` brings it back. A file that was its card’s cover takes the cover with it (the answer then has `wasCover: true`).',
          parameters: [id('id'), id('attId')],
          responses: ok,
        },
      },
      '/api/attachments/{attId}/thumb': {
        get: {
          tags: ['Files'],
          summary: 'A picture’s small copy',
          description:
            'What the Board draws when the picture is a card’s cover. For anyone who can view its board, like the file itself. It never changes once made, so it can be kept. 404 when the picture has none yet.',
          parameters: [id('attId')],
          responses: { 200: { description: 'The small picture (WebP, JPEG or PNG).' } },
        },
      },
      '/api/boards/{id}/attachments/{attId}/thumb': {
        put: {
          tags: ['Files'],
          summary: 'Give a picture its small copy',
          description:
            'Editors and owners. The body is the small picture itself (a PNG, JPEG or WebP, by its first bytes, at most 300 KB; the app makes it 640 pixels wide). The server does not make it: it never opens a picture. Kept once: a second one for the same file changes nothing.',
          parameters: [id('id'), id('attId')],
          requestBody: { content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } } },
          responses: { 200: json(obj({ thumb: str })), 413: json(ref('Error'), 'Bigger than 300 KB.'), 415: json(ref('Error'), 'Not a picture.') },
        },
      },
      '/api/boards/{id}/attachments/{attId}/original': {
        get: {
          tags: ['Files'],
          summary: 'A picture as it was attached, through the server',
          description:
            'Editors and owners, pictures only. The same bytes as `GET /api/attachments/{attId}`, but always from this server (never a redirect to a bucket): for a page that has to read the picture to make its small copy.',
          parameters: [id('id'), id('attId')],
          responses: { 200: { description: 'The picture.' } },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/cover': {
        put: {
          tags: ['Files'],
          summary: 'Make a picture the card’s cover',
          description:
            'Editors and owners. `attachmentId`: one of this card’s files, a picture, that has its small copy (else 409 with the code `needs-thumb`: send it first). Answers like a command, with the change to the card. Not a command: it is not undone with the board’s undo, and the card does not count as edited.',
          parameters: [id('id'), id('taskId')],
          requestBody: { content: { 'application/json': { schema: obj({ attachmentId: str }, ['attachmentId']) } } },
          responses: { 200: json(obj({ seq: { type: 'integer' }, changes: { type: 'array', items: ref('Change') } })) },
        },
        delete: {
          tags: ['Files'],
          summary: 'Take a card’s cover away',
          description: 'Editors and owners. The picture stays among the card’s files.',
          parameters: [id('id'), id('taskId')],
          responses: { 200: json(obj({ seq: { type: 'integer' }, changes: { type: 'array', items: ref('Change') } })) },
        },
      },
      '/api/boards/{id}/attachments/{attId}/restore': {
        post: {
          tags: ['Files'],
          summary: 'Bring a deleted file back',
          parameters: [id('id'), id('attId')],
          responses: { 200: json(obj({ attachment: ref('Attachment') })) },
        },
      },
      '/api/boards/{id}/linked': {
        get: {
          tags: ['Fields'],
          summary: 'What links point at, for you',
          description:
            'For links held by this board’s cards (card link fields): each card’s title, board and list, `gone` for a deleted card, or `hidden` for one on a board you can’t open (which says nothing about whether it exists). A board’s own answer carries the first 2,000 as `linked`; this is for the rest.',
          parameters: [
            id('id'),
            {
              name: 'refs',
              in: 'query',
              required: true,
              schema: { ...str, description: 'Links, with commas (each written for an address). Up to 60.' },
            },
          ],
          responses: { 200: json(obj({ linked: { type: 'object', additionalProperties: { type: 'object' } } })) },
        },
      },
      '/api/boards/{id}/fields/{fieldId}/cards': {
        get: {
          tags: ['Fields'],
          summary: 'Cards a link field can link',
          description:
            'For one of the board’s card link fields: cards by words in their titles (the latest ones, without `q`), from the board the field names, this board, or the boards of its space, as far as you can open them. Up to 30. Each comes with `ref`, the link to store. For editors.',
          parameters: [
            id('id'),
            id('fieldId'),
            { name: 'q', in: 'query', schema: str },
            { name: 'task', in: 'query', schema: { ...str, description: 'The card being edited: it isn’t offered to itself.' } },
          ],
          responses: { 200: json(obj({ cards: { type: 'array', items: { type: 'object' } }, problem: str })) },
        },
      },
      '/api/boards/{id}/tasks/{taskId}/linked-from': {
        get: {
          tags: ['Fields'],
          summary: 'The cards that link to a card',
          description:
            'Grouped by the board and field they link from, each group with what its cards’ numbers add up to. Cards on boards you can’t open are only counted (`hidden`). `subtasks=1`: links to the card or to any card under it.',
          parameters: [id('id'), id('taskId'), { name: 'subtasks', in: 'query', schema: { enum: ['1'] } }],
          responses: { 200: json(obj({ groups: { type: 'array', items: { type: 'object' } }, hidden: { type: 'integer' } })) },
        },
      },
      '/api/boards/{id}/fields': {
        get: {
          tags: ['Fields'],
          summary: 'A board’s fields',
          description: 'The fields it uses, in order. Its owners also get `available`: the fields of its library that could be added.',
          parameters: [id('id')],
          responses: {
            200: json(
              obj({
                fields: { type: 'array', items: ref('Field') },
                available: { type: 'array', items: ref('Field') },
                canPick: { type: 'boolean' },
                canManage: { type: 'boolean', description: 'You may change the library itself.' },
                workspace: nullable(obj({ id: str, name: str })),
              }),
            ),
          },
        },
        put: {
          tags: ['Fields'],
          summary: 'Choose a board’s fields (its owners)',
          description:
            'The whole list, in order: up to 20, up to 3 with `front`, up to 3 with `total` (numbers that add up only). From the board’s library: its workspace’s, or for a Personal board your own. A field left out is taken off the board: its values are kept, unseen, and are back if it’s added again.',
          parameters: [id('id')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj({ fields: { type: 'array', items: obj({ id: str, front: { type: 'boolean' }, total: { type: 'boolean' } }, ['id']) } }, [
                  'fields',
                ]),
              },
            },
          },
          responses: { 200: json(obj({ fields: { type: 'array', items: ref('Field') } })) },
        },
      },
      ...Object.fromEntries(
        (
          [
            ['/api/workspaces/{id}/fields', 'a workspace’s fields (everyone in it reads them; its admins change them)', [id('id')]],
            ['/api/fields', 'your own fields, for your Personal boards', []],
          ] as const
        ).flatMap(([path, whose, params]) => {
          const library = json(
            obj({
              fields: {
                type: 'array',
                items: {
                  allOf: [
                    ref('Field'),
                    obj({
                      archivedAt: nullable({ ...str, format: 'date-time' }),
                      boards: { type: 'integer', description: 'How many boards use it.' },
                    }),
                  ],
                },
              },
              canManage: { type: 'boolean' },
            }),
          )
          const settings = {
            format: { enum: ['plain', 'link', 'email', 'phone'] },
            unit: str,
            decimals: nullable({ type: 'integer' }),
            sum: { type: 'boolean' },
            options: {
              type: 'array',
              description:
                'The whole list, in order. Leave `id` out for a new option. An option left out is deleted for good (cleared from the cards that have it), which is only for archived ones.',
              items: obj({ id: str, name: str, color: str, archived: { type: 'boolean' } }, ['name', 'color']),
            },
          }
          return [
            [
              path,
              {
                get: { tags: ['Fields'], summary: `A library: ${whose}`, parameters: [...params], responses: { 200: library } },
                post: {
                  tags: ['Fields'],
                  summary: 'Add a field',
                  description: 'Up to 50 in a library. A name is used once (whatever the case) and can’t be something every card has, like Due.',
                  parameters: [...params],
                  requestBody: {
                    content: {
                      'application/json': {
                        schema: obj({ name: str, type: { enum: [...FIELD_TYPES] }, ...settings }, ['name', 'type']),
                      },
                    },
                  },
                  responses: { 200: library },
                },
              },
            ],
            [
              `${path}/{fieldId}`,
              {
                patch: {
                  tags: ['Fields'],
                  summary: 'Change, archive or restore a field',
                  description: 'Every board that uses it gets the change. `archived: true` hides it on every board and keeps its values.',
                  parameters: [...params, id('fieldId')],
                  requestBody: { content: { 'application/json': { schema: obj({ name: str, archived: { type: 'boolean' }, ...settings }) } } },
                  responses: { 200: library },
                },
                delete: {
                  tags: ['Fields'],
                  summary: 'Delete an archived field for good',
                  description: 'Its values are removed from every card on every board. This can’t be undone.',
                  parameters: [...params, id('fieldId')],
                  responses: { 200: library },
                },
              },
            ],
            [
              `${path}/{fieldId}/usage`,
              {
                get: {
                  tags: ['Fields'],
                  summary: 'What deleting a field would take away',
                  parameters: [...params, id('fieldId')],
                  responses: { 200: json(obj({ boards: { type: 'integer' }, cards: { type: 'integer' } })) },
                },
              },
            ],
            [
              `${path}/{fieldId}/merge`,
              {
                get: {
                  tags: ['Fields'],
                  summary: 'What merging a field into another would do',
                  description: 'In numbers only. Nothing is changed.',
                  parameters: [
                    ...params,
                    id('fieldId'),
                    { name: 'into', in: 'query', required: true, schema: str, description: 'The field to keep.' },
                  ],
                  responses: {
                    200: json(
                      obj({
                        cards: { type: 'integer', description: 'Cards that hold a value for the field that goes.' },
                        boards: { type: 'integer', description: 'The boards those cards are on.' },
                        both: {
                          type: 'integer',
                          description: 'Of those cards, the ones that also have a value for the kept field: they keep one of the two.',
                        },
                        options: { type: 'array', items: str, description: 'Options the kept field would get (a choice).' },
                        differs: {
                          type: 'array',
                          items: str,
                          description: 'Settings the two fields differ in (unit, decimals, sum, format, many): the kept field’s stand.',
                        },
                        problem: { ...str, description: 'Why it can’t be done, when it can’t.' },
                      }),
                    ),
                  },
                },
                post: {
                  tags: ['Fields'],
                  summary: 'Merge a field into another of the same kind',
                  description:
                    'Every card’s value for this field becomes its value for `into`. A card that has both keeps the one its board shows (the kept field’s, unless the board only shows this one); lists that hold several (cards, people) are joined, and a checkbox is ticked if either was. A choice’s options are matched by name, and the rest are added to `into`. Boards and saved filters that used this field use `into`, and this field is gone. It can’t be undone. Refused for fields of different kinds, an archived field, and two card links whose cards come from different places.',
                  parameters: [...params, id('fieldId')],
                  requestBody: {
                    content: { 'application/json': { schema: obj({ into: { ...str, description: 'The field to keep.' } }, ['into']) } },
                  },
                  responses: { 200: library },
                },
              },
            ],
          ]
        }),
      ),
      '/api/boards/{id}/tasks/{taskId}/follow': {
        get: {
          tags: ['Comments'],
          summary: 'Whether you follow a task (you’re told about its comments and changes)',
          parameters: [id('id'), id('taskId')],
          responses: { 200: json(obj({ following: { type: 'boolean' } })) },
        },
        put: {
          tags: ['Comments'],
          summary: 'Follow a task, or stop',
          parameters: [id('id'), id('taskId')],
          requestBody: { content: { 'application/json': { schema: obj({ following: { type: 'boolean' } }, ['following']) } } },
          responses: { 200: json(obj({ following: { type: 'boolean' } })) },
        },
      },
      '/api/boards/{id}/webhooks': {
        get: {
          tags: ['Webhook settings'],
          summary: 'The board’s webhooks, with their latest deliveries',
          parameters: [id('id')],
          responses: { 200: json({ type: 'object' }) },
        },
        post: {
          tags: ['Webhook settings'],
          summary: 'Add a webhook',
          description:
            'The answer includes its signing secret. With a chat app as the `format`, `url` is a channel’s address in that app: the channel is sent a first message, which has to be taken for the webhook to be saved, and there is no secret. With `telegram`, give the `token` of a bot of the board’s own instead of `url`: the answer has `connect`, the code a chat sends the bot to become the board’s.',
          parameters: [id('id')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    url: { ...str, format: 'uri' },
                    token: {
                      ...str,
                      description: 'For `telegram`, in place of `url`: the token @BotFather gave for the bot. Kept encrypted, never returned.',
                    },
                    format: {
                      enum: [...WEBHOOK_FORMATS],
                      description:
                        'How its messages are written. `json` (the default): Kanbanto’s own data, signed. The others: text for a channel in that chat app. It can’t be changed afterwards.',
                    },
                    events: {
                      type: 'array',
                      items: { enum: ['board.changed', 'comment.added', 'reminder.due'] },
                      description: 'What it’s sent. Default: all (including events added later).',
                    },
                  },
                  [],
                ),
              },
            },
          },
          responses: {
            200: json(
              obj(
                {
                  id: str,
                  secret: { ...str, description: 'Only for the `json` format.' },
                  connect: {
                    ...obj({ code: str, privateLink: str, groupLink: str, minutes: { type: 'integer' } }),
                    description: 'Only for `telegram`: send the bot `/start <code>` from the chat that should be the board’s (the links do that).',
                  },
                },
                ['id'],
              ),
            ),
          },
        },
      },
      '/api/boards/{id}/webhooks/{hookId}': {
        patch: {
          tags: ['Webhook settings'],
          summary: 'Pause, resume or change the address',
          parameters: [id('id'), id('hookId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    active: { type: 'boolean' },
                    url: str,
                    events: { type: 'array', items: { enum: ['board.changed', 'comment.added', 'reminder.due'] } },
                  },
                  [],
                ),
              },
            },
          },
          responses: ok,
        },
        delete: { tags: ['Webhook settings'], summary: 'Delete a webhook', parameters: [id('id'), id('hookId')], responses: ok },
      },
      '/api/boards/{id}/webhooks/{hookId}/telegram': {
        patch: {
          tags: ['Webhook settings'],
          summary: 'A Telegram bot: whether messages in its chat become cards, in which list; or a new token for the same bot',
          parameters: [id('id'), id('hookId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    takesCards: { type: 'boolean' },
                    cardsTo: nullable({ ...str, description: 'A list’s id; null: the first list of not-started work.' }),
                    token: str,
                  },
                  [],
                ),
              },
            },
          },
          responses: ok,
        },
      },
      '/api/boards/{id}/webhooks/{hookId}/telegram/code': {
        post: {
          tags: ['Webhook settings'],
          summary: 'A Telegram bot: a new code, for another chat to become the board’s',
          parameters: [id('id'), id('hookId')],
          responses: { 200: json(obj({ connect: obj({ code: str, privateLink: str, groupLink: str, minutes: { type: 'integer' } }) })) },
        },
      },
      '/api/boards/{id}/webhooks/{hookId}/test': {
        post: {
          tags: ['Webhook settings'],
          summary: 'Send a test delivery (ping) now',
          parameters: [id('id'), id('hookId')],
          responses: { 200: json(obj({ ok: { type: 'boolean' }, status: nullable({ type: 'integer' }), error: nullable(str) })) },
        },
      },
      '/api/boards/{id}/webhooks/{hookId}/secret': {
        get: {
          tags: ['Webhook settings'],
          summary: 'Show the signing secret (a webhook that sends to a chat app has none: 400)',
          parameters: [id('id'), id('hookId')],
          responses: { 200: json(obj({ secret: str })) },
        },
        post: {
          tags: ['Webhook settings'],
          summary: 'Replace the signing secret',
          parameters: [id('id'), id('hookId')],
          responses: { 200: json(obj({ secret: str })) },
        },
      },
      '/api/workspaces': { get: { tags: ['Workspaces'], summary: 'Workspaces you’re in', responses: { 200: json({ type: 'object' }) } } },
      '/api/workspaces/{id}': {
        get: { tags: ['Workspaces'], summary: 'A workspace and its people', parameters: [id('id')], responses: { 200: json({ type: 'object' }) } },
      },
      '/api/boards/{id}/tasks/{taskId}/time': {
        get: {
          tags: ['Time'],
          summary: 'The time logged on a card',
          parameters: [id('id'), id('taskId')],
          responses: { 200: json(obj({ entries: { type: 'array', items: ref('TimeEntry') }, canLog: { type: 'boolean' } })) },
        },
        post: {
          tags: ['Time'],
          summary: 'Log time on a card',
          parameters: [id('id'), id('taskId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj(
                  {
                    minutes: { type: 'integer', minimum: 1, maximum: 1440 },
                    day: { ...str, description: 'The day it counts for, YYYY-MM-DD.' },
                    note: { ...str, maxLength: 200 },
                  },
                  ['minutes', 'day'],
                ),
              },
            },
          },
          responses: { 200: json(obj({ entry: ref('TimeEntry') })) },
        },
      },
      '/api/boards/{id}/time/{entryId}': {
        patch: {
          tags: ['Time'],
          summary: 'Change an entry’s time, day or note',
          parameters: [id('id'), id('entryId')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj({ minutes: { type: 'integer', minimum: 1, maximum: 1440 }, day: str, note: { ...str, maxLength: 200 } }, []),
              },
            },
          },
          responses: { 200: json(obj({ entry: ref('TimeEntry') })) },
        },
        delete: { tags: ['Time'], summary: 'Delete an entry', parameters: [id('id'), id('entryId')], responses: ok },
      },
      '/api/boards/{id}/time/mine': {
        get: {
          tags: ['Time'],
          summary: 'For logging on a board: the cards you worked on that day and logged on lately, and your day so far',
          parameters: [
            id('id'),
            id('day', 'query'),
            { name: 'timeZone', in: 'query', schema: { ...str, description: 'Yours, e.g. Asia/Bangkok. Default UTC.' } },
          ],
          responses: {
            200: json(
              obj({
                day: str,
                touched: { type: 'array', items: str, description: 'Card ids, latest first.' },
                recent: { type: 'array', items: str },
                logged: { type: 'integer', description: 'Minutes you logged that day, on all your boards.' },
                hoursPerDay: { type: 'number' },
              }),
            ),
          },
        },
      },
      '/api/time/week': {
        get: {
          tags: ['Time'],
          summary: 'Your week across boards (My week)',
          parameters: [
            { name: 'from', in: 'query', required: true, schema: { ...str, description: 'The Monday it starts on, YYYY-MM-DD.' } },
            { name: 'timeZone', in: 'query', schema: { ...str, description: 'Yours, e.g. Asia/Bangkok. Default UTC.' } },
          ],
          responses: {
            200: json(
              obj({
                from: str,
                hoursPerDay: { type: 'number' },
                entries: { type: 'array', items: ref('TimeEntry') },
                cards: { type: 'array', items: { type: 'object' }, description: 'The rows: cards you logged on, worked on, or are assigned to.' },
                touched: {
                  type: 'object',
                  additionalProperties: { type: 'array', items: str },
                  description: 'Days you worked on each card, by `boardId:taskId`.',
                },
              }),
            ),
          },
        },
      },
      '/api/workspaces/{id}/planning': {
        get: {
          tags: ['Planning'],
          summary: 'A workspace’s plan',
          description:
            'The plan (roles, people, projects, lines, blocks), its change counter (`seq`), whether you can change it, and the minutes logged on linked boards (`actuals`, by board then by person).',
          parameters: [id('id')],
          responses: { 200: json({ type: 'object' }) },
        },
      },
      '/api/workspaces/{id}/planning/mutations': {
        post: {
          tags: ['Planning'],
          summary: 'Change the plan (admins and planners)',
          description: 'One plan command; refused (409) with a reason if it breaks a rule, like two blocks overlapping on one person’s line.',
          parameters: [id('id')],
          requestBody: {
            content: {
              'application/json': {
                schema: obj({
                  mutationId: { ...str, description: 'Your id for this change: sending it again does it once.' },
                  command: ref('PlanCommand'),
                }),
              },
            },
          },
          responses: { 200: json(obj({ seq: { type: 'integer' }, changes: { type: 'array', items: { type: 'object' } } })) },
        },
      },
      '/api/boards/{id}/plan': {
        get: {
          tags: ['Planning'],
          summary: 'The plan of the project linked to a board',
          description:
            'Who is booked on it, at what share and until when; `plan` is null when the board isn’t linked or you aren’t in its workspace.',
          parameters: [id('id')],
          responses: { 200: json(obj({ plan: nullable({ type: 'object' }) })) },
        },
      },
    },
    webhooks: {
      'board.changed': event('board.changed', {
        actor: nullable(obj({ id: str, name: str })),
        command: { ...str, description: 'The command’s type, e.g. task.move.' },
        seq: { type: 'integer' },
        changes: { type: 'array', items: ref('Change'), description: 'Up to 200; `truncated` is true when there were more.' },
      }),
      'reminder.due': event('reminder.due', {
        task: obj({ id: str, title: str, due: nullable(str), list: nullable(str) }),
        reminder: obj({ id: str, at: { ...str, format: 'date-time' } }),
        for: obj({ id: str, name: str }),
      }),
      'comment.added': event('comment.added', {
        actor: obj({ id: str, name: str }),
        task: obj({ id: str, title: str }),
        comment: obj(
          {
            id: str,
            body: str,
            mentions: { type: 'array', items: str },
            files: { type: 'array', items: obj({ id: str, name: str, size: { type: 'integer' } }), description: 'The files posted with it.' },
            about: { ...str, description: 'The words of the task’s description it is about, or the comment it answers is. Only on such a comment.' },
            replyTo: { ...str, description: 'The comment it answers (one about a passage). Only on an answer.' },
          },
          ['id', 'body', 'mentions', 'files'],
        ),
      }),
      ping: event('ping', {}),
    },
  }
}

export const openApiRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/openapi.json', async (req) => spec(siteUrl(req)))
  await app.register(scalar, {
    routePrefix: '/api/docs',
    configuration: {
      url: '/api/openapi.json',
      title: 'Kanbanto API',
      hideClientButton: true,
      // Just the reference: no Scalar toolbar, AI chat or MCP generator (those talk to Scalar's services), no telemetry,
      // and a token typed into "Try it" isn't kept in the browser.
      showDeveloperTools: 'never',
      agent: { disabled: true },
      mcp: { disabled: true },
      telemetry: false,
      persistAuth: false,
      // The system's fonts, not Scalar's: the page reaches no other site (it works on a network without internet).
      withDefaultFonts: false,
    },
  })
}
