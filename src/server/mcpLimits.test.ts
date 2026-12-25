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

  it('holds the task, post, repo, branch and summary fields to the bounds the REST routes give them', async () => {
    const repoId = dbm.db
      .select()
      .from(dbm.schema.repos)
      .where(eq(dbm.schema.repos.projectId, projectId))
      .get()!.id
    expect((await call('add_tasks', { ticketId, tasks: ['keep me'] })).refused).toBe(false)
    const task = dbm.db.select().from(dbm.schema.tasks).where(eq(dbm.schema.tasks.ticketId, ticketId)).get()!
    expect((await call('post_update', { ticketId, body: 'kept post' })).refused).toBe(false)
    const post = dbm.db
      .select()
      .from(dbm.schema.updates)
      .where(eq(dbm.schema.updates.ticketId, ticketId))
      .all()
    const postId = post[post.length - 1]!.id
    const before = { ticket: features.getTicket(ticketId), tasks: tickets(), updates: updates() }
    const refusals: [string, Record<string, unknown>][] = [
      ['update_task', { taskId: task.id, text: 'x'.repeat(501) }],
      ['update_task', { taskId: task.id, text: '' }],
      ['edit_post', { kind: 'post', id: postId, body: 'b'.repeat(50_001) }],
      ['edit_post', { kind: 'post', id: postId, body: '' }],
      ['create_ticket', { projectId, title: 'ok', repos: [{ repoId, prNumber: -5 }] }],
      ['create_ticket', { projectId, title: 'ok', repos: [{ repoId, branch: 'b'.repeat(201) }] }],
      ['create_ticket', { projectId, title: 'ok', baseBranch: 'b'.repeat(201) }],
      ['update_ticket', { ticketId, repos: [{ repoId, prNumber: -5 }] }],
      ['update_ticket', { ticketId, repos: [{ repoId, baseBranch: 'b'.repeat(201) }] }],
      ['claim_ticket', { ticketId, branch: 'b'.repeat(201) }],
      ['claim_ticket', { ticketId, repos: [{ repoId, branch: 'b'.repeat(201) }] }],
      ['set_ticket_summary', { ticketId, body: 'x'.repeat(50_001) }],
      ['set_ticket_summary', { ticketId, body: '' }],
      ['merge_tickets', { projectId, title: 'ok', ticketIds: [ticketId], body: 'b'.repeat(50_001) }],
    ]
    for (const [name, args] of refusals) {
      const got = await call(name, args)
      expect(got.refused, `${name} ${JSON.stringify(args).slice(0, 80)}`).toBe(true)
    }
    expect(features.getTicket(ticketId)).toMatchObject({ title: before.ticket.title, prNumber: null })
    expect(tickets()).toBe(before.tasks)
    expect(updates()).toBe(before.updates)
    expect(dbm.db.select().from(dbm.schema.tasks).where(eq(dbm.schema.tasks.id, task.id)).get()!.text).toBe(
      'keep me',
    )

    // Values at the bounds are taken.
    expect((await call('update_task', { taskId: task.id, text: 'y'.repeat(500) })).refused).toBe(false)
    expect((await call('edit_post', { kind: 'post', id: postId, body: 'c'.repeat(50_000) })).refused).toBe(
      false,
    )
    expect(
      (await call('update_ticket', { ticketId, repos: [{ repoId, branch: 'b'.repeat(200) }] })).refused,
    ).toBe(false)
    expect((await call('set_ticket_summary', { ticketId, body: 'z'.repeat(50_000) })).refused).toBe(false)
  })

  it('refuses a body over 50,000 characters on the merge route as on the MCP tool', async () => {
    const lanes = ['one', 'two'].map((title) => features.createTicket(projectId, { title }, 'enrique').id)
    const before = tickets()
    const merge = (body: string) =>
      handle(
        new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'the new parent', body, ticketIds: lanes }),
        }),
      )
    const refused = await merge('b'.repeat(50_001))
    expect(refused.status).toBe(400)
    expect(((await refused.json()) as { error: string }).error).toContain('at body')
    expect(tickets()).toBe(before)
    expect(lanes.map((id) => features.getTicket(id).parentId)).toEqual([null, null])
    // The same request with a body at the bound is taken, so the length alone was refused.
    expect((await merge('b'.repeat(50_000))).status).toBe(201)
  })

  it("holds a reply's new body to the 20,000 characters the ticket page can save, a post's to 50,000", async () => {
    const post = features.postUpdate(ticketId, 'a post', [], 'claude')
    const made = await call('comment', { parentType: 'update', parentId: post.id, body: 'kept reply' })
    expect(made.refused).toBe(false)
    const reply = () => features.listComments('update', post.id)[0]!
    const { id } = reply()

    const over = await call('edit_post', { kind: 'reply', id, body: 'r'.repeat(20_001) })
    expect(over.refused).toBe(true)
    expect(over.text).toContain('20000')
    expect(reply().body).toBe('kept reply')

    expect((await call('edit_post', { kind: 'reply', id, body: 'r'.repeat(20_000) })).refused).toBe(false)
    expect(reply().body).toHaveLength(20_000)
    // The person can save an edit of what the agent stored.
    const saved = await handle(
      new Request(`http://localhost/api/comments/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: `${'r'.repeat(19_999)}s` }),
      }),
    )
    expect(saved.status).toBe(200)
    expect((await call('edit_post', { id: post.id, body: 'p'.repeat(20_001) })).refused).toBe(false)
  })

  it("holds a workspace's preview link to 500 characters, when it is added and when it is set", async () => {
    const url = (length: number) => 'http://localhost:47101/'.padEnd(length, 'a')
    const workspaces = () =>
      dbm.db.select().from(dbm.schema.workspaces).where(eq(dbm.schema.workspaces.ticketId, ticketId)).all()
    expect((await call('add_workspace', { ticketId, name: 'long', previewUrl: url(501) })).refused).toBe(true)
    expect(workspaces()).toHaveLength(0)
    expect((await call('add_workspace', { ticketId, name: 'fits', previewUrl: url(500) })).refused).toBe(
      false,
    )
    const [workspace] = workspaces()
    const set = (previewUrl: string) => call('set_preview', { workspaceId: workspace!.id, previewUrl })
    expect((await set(url(501))).refused).toBe(true)
    expect(workspaces()[0]!.previewUrl).toBe(url(500))
    expect((await set('')).refused).toBe(false)
  })

  it('holds the hold note, the reports and the lists of needs and repos to the bounds of their routes', async () => {
    const repoId = dbm.db
      .select()
      .from(dbm.schema.repos)
      .where(eq(dbm.schema.repos.projectId, projectId))
      .get()!.id
    const pr = dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId,
        number: 7,
        title: 'a change',
        url: 'https://github.com/acme/app/pull/7',
        author: 'ana',
        headRef: 'feat/7',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: '2026-10-01T10:00:00Z',
        fetchedAt: '2026-10-01T10:00:00Z',
      })
      .returning()
      .get()
    const needed = Array.from(
      { length: 51 },
      (_, i) => features.createTicket(projectId, { title: `needed ${i}` }, 'enrique').id,
    )
    const extra = Array.from(
      { length: 20 },
      (_, i) =>
        dbm.db
          .insert(dbm.schema.repos)
          .values({ projectId, name: `extra ${i}`, repoPath: `/r/extra-${i}`, baseBranch: 'main' })
          .returning()
          .get().id,
    )
    const spans = [repoId, ...extra].map((id) => ({ repoId: id }))
    const needs = () =>
      dbm.db.select().from(dbm.schema.ticketNeeds).where(eq(dbm.schema.ticketNeeds.ticketId, ticketId)).all()
        .length
    const reports = () => dbm.db.select().from(dbm.schema.reports).all().length
    // A project whose reports are off refuses any report, whatever its length.
    expect((await call('set_report_settings', { projectId, cadence: 'daily' })).refused).toBe(false)
    const before = { tickets: tickets(), reports: reports() }

    const refusals: [string, Record<string, unknown>][] = [
      ['set_pr_hold', { prId: pr.id, hold: true, note: 'n'.repeat(2_001) }],
      ['post_report', { projectId, body: 'r'.repeat(100_001) }],
      ['post_daily_summary', { projectId, body: 'r'.repeat(100_001) }],
      ['create_ticket', { projectId, title: 'ok', repoId, needs: needed }],
      ['update_ticket', { ticketId, needs: needed }],
      ['create_ticket', { projectId, title: 'ok', repos: spans }],
      ['update_ticket', { ticketId, repos: spans }],
    ]
    const stored: string[] = []
    for (const [name, args] of refusals) if (!(await call(name, args)).refused) stored.push(name)
    expect(stored).toEqual([])
    expect(tickets()).toBe(before.tickets)
    expect(reports()).toBe(before.reports)
    expect(needs()).toBe(0)
    expect(dbm.db.select().from(dbm.schema.prs).where(eq(dbm.schema.prs.id, pr.id)).get()!).toMatchObject({
      hold: false,
      holdNote: '',
    })

    // At the bounds they are taken.
    const taken: [string, Record<string, unknown>][] = [
      ['set_pr_hold', { prId: pr.id, hold: true, note: 'n'.repeat(2_000) }],
      ['post_report', { projectId, body: 'r'.repeat(100_000) }],
      ['update_ticket', { ticketId, needs: needed.slice(0, 50) }],
      ['update_ticket', { ticketId, repos: spans.slice(0, 20) }],
    ]
    for (const [name, args] of taken) {
      const got = await call(name, args)
      expect(got.refused, `${name} ${got.text.slice(0, 200)}`).toBe(false)
    }
  })
})
