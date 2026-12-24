import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-mcp-limits-'))
process.env.DATA_DIR = tmp

let dbm: typeof import('#/db')
let features: typeof import('./features')
let handleMcp: (request: Request, actor: string) => Promise<Response>
let handle: (request: Request) => Promise<Response>
let projectId: number
let ticketId: number
let rpcId = 0

beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  handleMcp = (await import('./mcp')).handleMcp
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))
  handle = (request) => guarded({ request })
  projectId = dbm.db.insert(dbm.schema.projects).values({ name: 'limits' }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId, name: 'app', repoPath: '/r/limits', baseBranch: 'main' })
    .run()
  ticketId = features.createTicket(projectId, { title: 'kept', body: 'as it was' }, 'enrique').id
}, 300_000)

/** A tool call over MCP as the connection answers it: the reply, whether the call was refused and why. */
async function call(name: string, args: Record<string, unknown>) {
  const res = await handleMcp(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpcId,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    'claude',
  )
  const reply = (await res.json()) as {
    result?: { isError?: boolean; content?: { text: string }[] }
    error?: { message: string }
  }
  const refused = reply.error !== undefined || reply.result?.isError === true
  return { refused, text: JSON.stringify(reply) }
}

const updates = () =>
  dbm.db.select().from(dbm.schema.updates).where(eq(dbm.schema.updates.ticketId, ticketId)).all().length
const tickets = () => features.listTickets(projectId, { archived: 'include' }).length

describe('MCP tools hold a value to the bounds the REST route gives it', () => {
  it('refuses an empty or oversized value and stores nothing', async () => {
    const before = { updates: updates(), tickets: tickets(), ticket: features.getTicket(ticketId) }
    const refusals: [string, Record<string, unknown>][] = [
      ['create_ticket', { projectId, title: '' }],
      ['create_ticket', { projectId, title: 'x'.repeat(201) }],
      ['create_ticket', { projectId, title: 'ok', assignee: 'a'.repeat(81) }],
      ['create_ticket', { projectId, title: 'ok', body: 'b'.repeat(50_001) }],
      ['create_ticket', { projectId, title: 'ok', tasks: [''] }],
      ['update_ticket', { ticketId, title: '' }],
      ['update_ticket', { ticketId, prNumber: -5 }],
      ['update_ticket', { ticketId, body: 'b'.repeat(50_001) }],
      ['add_tasks', { ticketId, tasks: [''] }],
      ['post_update', { ticketId, body: '' }],
      ['comment', { parentType: 'ticket', parentId: ticketId, body: '' }],
      ['ask_decision', { ticketId, body: '', options: [{ label: 'yes' }, { label: 'no' }] }],
      ['ask_decision', { ticketId, body: 'why?', options: [{ label: '' }, { label: 'no' }] }],
      ['add_workspace', { ticketId, name: '' }],
      ['post_review_result', { projectId, prNumber: 0, sha: 'abcdef1', verdict: 'SHIP', summaryMd: 'ok' }],
      ['post_review_result', { projectId, prNumber: 7, sha: 'abc', verdict: 'SHIP', summaryMd: 'ok' }],
      ['merge_tickets', { projectId, ticketIds: [ticketId], title: 'x'.repeat(201) }],
    ]
    for (const [name, args] of refusals) {
      const got = await call(name, args)
      expect(got.refused, `${name} ${JSON.stringify(args).slice(0, 80)}`).toBe(true)
    }
    expect(updates()).toBe(before.updates)
    expect(tickets()).toBe(before.tickets)
    expect(features.getTicket(ticketId)).toMatchObject({ title: 'kept', prNumber: null })
  })

  it('still takes a value within the bounds, and an empty title on a rename is refused', async () => {
    const made = await call('create_ticket', { projectId, title: 'within bounds', body: 'ok' })
    expect(made.refused).toBe(false)
    const renamed = await call('update_ticket', { ticketId, title: 'a'.repeat(200) })
    expect(renamed.refused).toBe(false)
    expect(features.getTicket(ticketId).title).toBe('a'.repeat(200))
    expect((await call('update_ticket', { ticketId, title: '' })).refused).toBe(true)
    expect(features.getTicket(ticketId).title).toBe('a'.repeat(200))
  })

  it('refuses a new parent title over 200 characters on the merge route as on the MCP tool', async () => {
    const before = tickets()
    const res = await handle(
      new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'x'.repeat(201), ticketIds: [ticketId] }),
      }),
    )
    expect(res.status).toBe(400)
    expect(tickets()).toBe(before)
  })
})
