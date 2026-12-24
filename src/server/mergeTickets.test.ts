import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import type { MergeInput } from './features'
import { HttpError } from './http'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-merge-'))
process.env.DATA_DIR = tmp
process.env.BOARD_ENV = 'test'

const SHA = 'a1b2c3d4'.repeat(5)

let dbm: typeof import('#/db')
let features: typeof import('./features')
let needs: typeof import('./needs')
let work: typeof import('./workTimeline')
let reviews: typeof import('./reviews')
let uploads: typeof import('./uploads')
let projects: typeof import('./projects')
let stages: typeof import('./stages')
let handleMcp: typeof import('./mcp').handleMcp
let projectId: number
let other: number
let api: number
let web: number
let rpcId = 0

beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  needs = await import('./needs')
  work = await import('./workTimeline')
  reviews = await import('./reviews')
  uploads = await import('./uploads')
  projects = await import('./projects')
  stages = await import('./stages')
  handleMcp = (await import('./mcp')).handleMcp
  projectId = dbm.db.insert(dbm.schema.projects).values({ name: 'p' }).returning().get().id
  api = dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId, name: 'api', repoPath: '/r/api', baseBranch: 'main' })
    .returning()
    .get().id
  web = dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId, name: 'web', repoPath: '/r/web', baseBranch: 'develop' })
    .returning()
    .get().id
  other = dbm.db.insert(dbm.schema.projects).values({ name: 'q' }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: other, name: 'x', repoPath: '/r/x', baseBranch: 'main' })
    .run()
})

/** Every ticket of the project as the list reads it, with what a merge may change, to compare before and after. */
function ticketsOf(pid: number) {
  return features
    .listTickets(pid, { archived: 'include' })
    .map((t) => [t.id, t.parentId, t.title, t.status, t.rank, t.updatedAt, t.archivedAt])
}

/** A ticket's own reads as the ticket page gives them, minus what a merge is meant to change. */
function dataOf(id: number) {
  const { parentId: _p, rank: _r, ancestors: _a, ...rest } = features.getTicketFull(id)
  return {
    ...rest,
    events: dbm.db
      .select()
      .from(dbm.schema.ticketEvents)
      .where(eq(dbm.schema.ticketEvents.ticketId, id))
      .all(),
    needRows: dbm.db
      .select()
      .from(dbm.schema.ticketNeeds)
      .where(eq(dbm.schema.ticketNeeds.ticketId, id))
      .all(),
  }
}

/** Activity lines about a ticket, by the ticket they name. */
const activityOn = (id: number) =>
  dbm.db
    .select()
    .from(dbm.schema.activity)
    .where(eq(dbm.schema.activity.refId, id))
    .all()
    .filter((a) => a.refType === 'ticket')
    .map((a) => a.text)

describe('merging tickets as lanes', () => {
  it('makes tickets the lanes of an existing parent, keeping their ids, and records it', () => {
    const parent = features.createTicket(projectId, { title: 'checkout', repoId: api }, 'me')
    const a = features.createTicket(projectId, { title: 'cart', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'pay', repoId: web }, 'me')

    const row = features.mergeTickets({ projectId, parentId: parent.id, ticketIds: [a.id, b.id] }, 'claude')

    // The parent comes back, and each merged ticket's parentId is the parent.
    expect(row.id).toBe(parent.id)
    expect(features.getTicket(a.id).parentId).toBe(parent.id)
    expect(features.getTicket(b.id).parentId).toBe(parent.id)
    // The parent lists each merged ticket as a lane, and each lane knows its ancestors.
    const lanes = features.getTicketFull(parent.id).lanes.map((l) => l.id)
    expect(lanes.sort()).toEqual([a.id, b.id].sort())
    expect(features.getTicketFull(a.id).ancestors).toEqual([{ id: parent.id, title: 'checkout' }])
    // Same ids and titles, the rows were moved, not copied.
    expect(features.getTicket(a.id).title).toBe('cart')
    expect(features.getTicket(b.id).title).toBe('pay')
    // Each merged ticket has a history line naming the parent.
    expect(activityOn(a.id).some((text) => text.includes(`#${parent.id}`) && text.includes('lane'))).toBe(
      true,
    )
    expect(activityOn(b.id).some((text) => text.includes(`#${parent.id}`) && text.includes('lane'))).toBe(
      true,
    )
    // A discussion post on the parent under the caller's name, naming the merged tickets.
    const post = features.getTicketFull(parent.id).updates[0]!
    expect(post.author).toBe('claude')
    expect(post.progress).toBe(false)
    expect(post.body).toContain(`#${a.id}`)
    expect(post.body).toContain(`#${b.id}`)
  })

  it('creates a new parent in the same call, with the defaults', () => {
    const a = features.createTicket(projectId, { title: 'login', repoId: web, tags: ['Auth'] }, 'me')
    const b = features.createTicket(projectId, { title: 'signup', repoId: api }, 'me')
    const before = features.listTickets(projectId, { parentId: null }).length

    const parent = features.mergeTickets(
      { projectId, title: 'accounts', body: 'Ship accounts.', ticketIds: [a.id, b.id] },
      'claude',
    )

    // The new parent is in the project, with the title and body given.
    expect(parent.projectId).toBe(projectId)
    expect(parent.title).toBe('accounts')
    expect(parent.body).toBe('Ship accounts.')
    // Defaults: the first merged ticket's repo, the last open stage, mid complexity, no tags.
    expect(parent.repoId).toBe(web)
    expect(parent.status).toBe(stages.startStage(stages.listStages(projectId)).key)
    expect(parent.complexity).toBe('mid')
    expect(parent.tags).toEqual([])
    // The parent is listed with its two lanes, one new top-level ticket and nothing else.
    const top = features.listTickets(projectId, { parentId: null })
    // a and b left the top level, the parent joined it.
    expect(top.length).toBe(before - 1)
    expect(top.find((t) => t.id === parent.id)!.lanes.total).toBe(2)
    expect(
      features
        .getTicketFull(parent.id)
        .lanes.map((l) => l.id)
        .sort(),
    ).toEqual([a.id, b.id].sort())
    // The new parent carries the project's default phases, as a top-level ticket does.
    expect(features.getTicketFull(parent.id).tasks.map((t) => t.text)).toEqual(
      projects.getProject(projectId).defaultPhases,
    )
  })

  it('gives a new parent the first repo by name when the first merged ticket has none', () => {
    // The project starts with one repo, so its tickets get that repo; then they lose it and a
    // second repo, first by name though added last, makes two repos in the project.
    const pid = dbm.db.insert(dbm.schema.projects).values({ name: 'two repos' }).returning().get().id
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'zulu', repoPath: '/r/zulu', baseBranch: 'main' })
      .run()
    const a = features.createTicket(pid, { title: 'no-repo-a' }, 'me')
    const b = features.createTicket(pid, { title: 'no-repo-b' }, 'me')
    dbm.db
      .update(dbm.schema.tickets)
      .set({ repoId: null })
      .where(sql`${dbm.schema.tickets.id} in (${a.id}, ${b.id})`)
      .run()
    const alpha = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'alpha', repoPath: '/r/alpha', baseBranch: 'main' })
      .returning()
      .get().id
    expect(features.getTicket(a.id).repoId).toBe(null)

    const parent = features.mergeTickets(
      { projectId: pid, title: 'no repo parent', ticketIds: [a.id, b.id] },
      'claude',
    )

    expect(parent.repoId).toBe(alpha)
    expect(features.getTicket(a.id).parentId).toBe(parent.id)
    expect(features.getTicket(b.id).parentId).toBe(parent.id)
  })

  it('loses nothing from the merged ticket: its reads are the same after the move', async () => {
    const file = await uploads.saveBase64('notes.txt', Buffer.from('hello').toString('base64'), 'me')
    const parent = features.createTicket(projectId, { title: 'home', repoId: api }, 'me')
    const need = features.createTicket(projectId, { title: 'prerequisite', repoId: api }, 'me')
    const x = features.createTicket(
      projectId,
      {
        title: 'rich',
        body: 'Build the **thing**',
        repoId: api,
        prNumber: 88,
        branch: 'feat/rich',
        tags: ['Auth', 'High'],
        complexity: 'high',
        tasks: ['plan', { text: 'build', subtasks: ['api', 'ui'] }],
        attachmentIds: [file.id],
      },
      'me',
    )
    features.addWorkspace(x.id, { name: 'main-wt' }, 'me')
    needs.setNeeds(x.id, [need.id], 'me')
    features.setSummary(x.id, { body: 'What it does', change: 'first version' }, 'me')
    const post = features.postUpdate(x.id, 'Progress note', [], 'me')
    features.addComment({ parentType: 'update', parentId: post.id, body: 'a reply' }, 'enrique')
    work.startSpan(projectId, x.id, { phase: 'build', agent: 'claude' }, 'claude')
    work.startWait(projectId, x.id, { reason: 'human' }, 'claude')
    work.endWait(projectId, x.id, {}, 'claude')
    work.heartbeat(projectId, x.id, { agent: 'claude', note: 'still building' }, 'claude')
    features.updateTicket(x.id, { status: 'in_progress' }, 'me')
    const card = features.askDecision(
      x.id,
      { body: 'Which?', options: [{ label: 'A' }, { label: 'B' }] },
      'claude',
    )
    features.decide(card.id, 0, 'go with A', 'enrique')
    features.placeTicket(x.id, 1, 'me')
    reviews.postResult(
      projectId,
      { prNumber: 88, sha: SHA, verdict: 'SHIP', summaryMd: 'Looks right.', repoId: api },
      'claude',
    )
    const report = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-test-actor': 'agent:claude',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcId,
          method: 'tools/call',
          params: {
            name: 'write_run_report',
            arguments: {
              projectId,
              ticketId: x.id,
              agent: 'hunt',
              round: 2,
              branch: 'feat/rich',
              headSha: SHA,
              difficulty: 4,
              unverified: ['the flaky test was not rerun'],
              steps: [{ name: 'read the diff', done: true, note: '' }],
              counts: {
                candidates: 3,
                dropped: 0,
                kept: 3,
                patchesWritten: 3,
                patchNone: 0,
                reproduced: 0,
                traced: 0,
                browserProbesDone: 0,
                browserProbesNotDone: 0,
              },
              sections: { brief: 'The brief had the spec.', problems: 'one flaky test' },
            },
          },
        }),
      }),
      'claude',
    )
    expect(((await report.json()) as { result: { isError?: boolean } }).result.isError).toBeFalsy()

    const before = dataOf(x.id)
    const rankBefore = features.getTicket(x.id).rank
    expect(rankBefore).not.toBeNull()
    expect(before.updates.length).toBeGreaterThan(0)
    expect(before.events.length).toBeGreaterThan(0)
    expect(before.attachments.length).toBe(1)
    expect(before.updates.some((u) => u.body.startsWith('Review of PR #88'))).toBe(true)

    features.mergeTickets({ projectId, parentId: parent.id, ticketIds: [x.id] }, 'claude')

    // The same reads, except the parent, the lane chain and the rank the merge clears.
    expect(dataOf(x.id)).toEqual(before)
    expect(features.getTicket(x.id).parentId).toBe(parent.id)
    expect(features.getTicket(x.id).rank).toBeNull()
    expect(features.getTicketFull(x.id).ancestors).toEqual([{ id: parent.id, title: 'home' }])
  })

  it('leaves no leftovers: no merged id disappears and no duplicate is made', () => {
    const a = features.createTicket(projectId, { title: 'dup-check', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'dup-check-2', repoId: api }, 'me')
    const idsBefore = features.listTickets(projectId, { archived: 'include' }).map((t) => t.id)
    const parent = features.mergeTickets({ projectId, title: 'umbrella', ticketIds: [a.id, b.id] }, 'claude')
    const idsAfter = features.listTickets(projectId, { archived: 'include' }).map((t) => t.id)
    // The merged ids are all still there, and the only new ticket is the parent.
    expect(idsAfter.sort()).toEqual([...idsBefore, parent.id].sort())
    expect(
      features.listTickets(projectId, { archived: 'include' }).filter((t) => t.title === 'umbrella'),
    ).toHaveLength(1)
  })

  it('changes nothing when a write fails part way', () => {
    const a = features.createTicket(projectId, { title: 'atomic-a', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'atomic-b', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'atomic-parent', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    const posts = features.getTicketFull(parent.id).updates.length
    const logs = activityOn(a.id).length
    // A database error on the second ticket's move, after the first one was moved in the same call.
    dbm.db.run(
      sql.raw(
        `CREATE TRIGGER fail_merge BEFORE UPDATE OF parent_id ON tickets WHEN NEW.id = ${b.id} BEGIN SELECT RAISE(ABORT, 'forced failure'); END`,
      ),
    )
    try {
      expect(() =>
        features.mergeTickets({ projectId, parentId: parent.id, ticketIds: [a.id, b.id] }, 'claude'),
      ).toThrow(/forced failure/)
      expect(() =>
        features.mergeTickets({ projectId, title: 'never-made', ticketIds: [a.id, b.id] }, 'claude'),
      ).toThrow(/forced failure/)
    } finally {
      dbm.db.run(sql.raw('DROP TRIGGER fail_merge'))
    }
    // The tickets, their parents and stages, the parent's posts and the history are as they were.
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBeNull()
    expect(features.getTicket(b.id).parentId).toBeNull()
    expect(features.getTicketFull(parent.id).updates.length).toBe(posts)
    expect(activityOn(a.id).length).toBe(logs)
    expect(features.listTickets(projectId).some((t) => t.title === 'never-made')).toBe(false)
  })

  it('refuses a ticket or a parent from another project, changing nothing', () => {
    const foreign = features.createTicket(other, { title: 'elsewhere' }, 'me')
    const mine = features.createTicket(projectId, { title: 'mine', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'home-2', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    expect(() =>
      features.mergeTickets({ projectId, parentId: parent.id, ticketIds: [mine.id, foreign.id] }, 'claude'),
    ).toThrow(/is not in project/)
    expect(() =>
      features.mergeTickets({ projectId, parentId: foreign.id, ticketIds: [mine.id] }, 'claude'),
    ).toThrow(/is not in project/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(foreign.id).parentId).toBeNull()
  })

  it('refuses a cycle: the parent among the tickets, or above one of them', () => {
    const top = features.createTicket(projectId, { title: 'top', repoId: api }, 'me')
    const lane = features.createTicket(projectId, { title: 'lane', parentId: top.id, repoId: api }, 'me')
    const free = features.createTicket(projectId, { title: 'free', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    expect(() =>
      features.mergeTickets({ projectId, parentId: free.id, ticketIds: [free.id, lane.id] }, 'claude'),
    ).toThrow(/cannot be a lane of its own lane/)
    // The parent is a lane (at any depth) of a merged ticket: `top` holds `lane`, so `top` cannot go under `lane`.
    expect(() =>
      features.mergeTickets({ projectId, parentId: lane.id, ticketIds: [top.id] }, 'claude'),
    ).toThrow(/cannot be a lane of its own lane/)
    expect(ticketsOf(projectId)).toEqual(before)
  })

  it('refuses an archived ticket or an archived parent', () => {
    const old = features.createTicket(projectId, { title: 'old', repoId: api }, 'me')
    const gone = features.createTicket(projectId, { title: 'gone-parent', repoId: api }, 'me')
    const live = features.createTicket(projectId, { title: 'live', repoId: api }, 'me')
    dbm.db
      .update(dbm.schema.tickets)
      .set({ archivedAt: new Date().toISOString() })
      .where(eq(dbm.schema.tickets.id, old.id))
      .run()
    dbm.db
      .update(dbm.schema.tickets)
      .set({ archivedAt: new Date().toISOString() })
      .where(eq(dbm.schema.tickets.id, gone.id))
      .run()
    const before = ticketsOf(projectId)
    expect(() =>
      features.mergeTickets({ projectId, parentId: live.id, ticketIds: [old.id] }, 'claude'),
    ).toThrow(/is archived/)
    expect(() =>
      features.mergeTickets({ projectId, parentId: gone.id, ticketIds: [live.id] }, 'claude'),
    ).toThrow(/is archived/)
    expect(ticketsOf(projectId)).toEqual(before)
  })

  it('refuses a merged ticket that has lanes, or is already a lane of another parent', () => {
    const p1 = features.createTicket(projectId, { title: 'p1', repoId: api }, 'me')
    const withLanes = features.createTicket(projectId, { title: 'has-lanes', repoId: api }, 'me')
    features.createTicket(projectId, { title: 'its-lane', parentId: withLanes.id }, 'me')
    const owned = features.createTicket(projectId, { title: 'owned', parentId: p1.id, repoId: api }, 'me')
    const target = features.createTicket(projectId, { title: 'target', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    expect(() =>
      features.mergeTickets({ projectId, parentId: target.id, ticketIds: [withLanes.id] }, 'claude'),
    ).toThrow(/has lanes of its own/)
    expect(() =>
      features.mergeTickets({ projectId, parentId: target.id, ticketIds: [owned.id] }, 'claude'),
    ).toThrow(/already a lane of ticket/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(owned.id).parentId).toBe(p1.id)
  })

  it('refuses a PR ticket, a bad or repeated id, an empty list, and a parent that is not one', () => {
    const pr = dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId: api,
        number: 900,
        title: 'a pr',
        url: '',
        author: '',
        headRef: 'pr-900',
        baseRef: 'main',
        headSha: SHA,
        updatedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      })
      .returning()
      .get()
    const prTicket = features.createTicket(projectId, { title: 'pr ticket', repoId: api }, 'me')
    dbm.db.update(dbm.schema.tickets).set({ prId: pr.id }).where(eq(dbm.schema.tickets.id, prTicket.id)).run()
    const a = features.createTicket(projectId, { title: 'valid-a', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'valid-parent', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    const merge = (input: Partial<MergeInput>) =>
      features.mergeTickets({ projectId, parentId: parent.id, ticketIds: [a.id], ...input }, 'claude')
    expect(() => merge({ ticketIds: [prTicket.id] })).toThrow(/is a PR's own ticket: it cannot be a lane/)
    expect(() => merge({ ticketIds: [a.id, 999999] })).toThrow(/ticket 999999 does not exist/)
    expect(() => merge({ ticketIds: [a.id, a.id] })).toThrow(/given once/)
    expect(() => merge({ ticketIds: [] })).toThrow(/give one or more tickets/)
    expect(() => merge({ ticketIds: [a.id], parentId: undefined })).toThrow(/not both and not neither/)
    expect(() => merge({ ticketIds: [a.id], title: 'both' })).toThrow(/not both and not neither/)
    expect(() => merge({ ticketIds: [a.id], parentId: undefined, title: '  ' })).toThrow(/needs a title/)
    expect(() => merge({ ticketIds: [parent.id] })).toThrow(/cannot be a lane of its own lane/)
    expect(() =>
      needs.mergeTickets({ projectId, title: 'never', status: 'approved', ticketIds: [a.id] }, 'claude'),
    ).toThrow(/only the human puts a ticket in Approved/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBe(null)
  })

  it('refuses a parent that is a PR ticket, changing nothing', () => {
    const pr = dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId: api,
        number: 901,
        title: 'a parent pr',
        url: '',
        author: '',
        headRef: 'pr-901',
        baseRef: 'main',
        headSha: SHA,
        updatedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      })
      .returning()
      .get()
    const prParent = features.createTicket(projectId, { title: 'pr parent', repoId: api }, 'me')
    dbm.db.update(dbm.schema.tickets).set({ prId: pr.id }).where(eq(dbm.schema.tickets.id, prParent.id)).run()
    const a = features.createTicket(projectId, { title: 'pr-parent-lane', repoId: api }, 'me')
    const before = ticketsOf(projectId)

    expect(() =>
      features.mergeTickets({ projectId, parentId: prParent.id, ticketIds: [a.id] }, 'claude'),
    ).toThrow(/is a PR's: it has no lanes/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBe(null)
  })

  it('refuses a list longer than the per-request bound with a 400, changing nothing', () => {
    const a = features.createTicket(projectId, { title: 'bound-a', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'bound-parent', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    // One id past the bound: the ids need not exist, the list is refused before any read.
    const ids = [a.id, ...Array.from({ length: features.MAX_ARCHIVE_REQUEST }, (_, i) => 1_000_000 + i)]
    expect(ids.length).toBe(features.MAX_ARCHIVE_REQUEST + 1)
    let caught: unknown
    try {
      features.mergeTickets({ projectId, parentId: parent.id, ticketIds: ids }, 'claude')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HttpError)
    expect((caught as HttpError).status).toBe(400)
    expect((caught as Error).message).toContain(`at most ${features.MAX_ARCHIVE_REQUEST} tickets`)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBe(null)
  })
})

describe('the merge tool on the MCP server', () => {
  async function call(name: string, args: Record<string, unknown>) {
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-test-actor': 'agent:claude',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcId,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
      'claude',
    )
    return (await res.json()) as {
      result?: { isError?: boolean; content: { text: string }[] }
      error?: { message: string }
    }
  }

  async function tool(name: string, args: Record<string, unknown>) {
    const body = await call(name, args)
    if (body.error) return { error: body.error.message }
    const text = body.result!.content[0]!.text
    return body.result!.isError ? { error: text } : JSON.parse(text)
  }

  /** A merge the tool refuses: an error result (isError) whose text names the refusal. */
  async function expectRefused(args: Record<string, unknown>, message: RegExp) {
    const body = await call('merge_tickets', { projectId, ...args })
    expect(body.error).toBeUndefined()
    expect(body.result?.isError).toBe(true)
    expect(body.result!.content[0]!.text).toMatch(message)
  }

  /** A ticket's view over the tool, without what a merge is meant to change. */
  const withoutParentFields = (view: Record<string, unknown>) => {
    const { parentId: _p, rank: _r, ancestors: _a, ...rest } = view
    return rest
  }

  it('is listed with its schema, and merges through a call', async () => {
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/list', params: {} }),
      }),
      'claude',
    )
    const listed = (
      (await res.json()) as {
        result: {
          tools: { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[]
        }
      }
    ).result.tools.find((t) => t.name === 'merge_tickets')!
    expect(listed.description).toMatch(/lanes/)
    expect(Object.keys(listed.inputSchema.properties).sort()).toEqual(
      [
        'body',
        'complexity',
        'parentId',
        'projectId',
        'status',
        'tags',
        'ticketIds',
        'title',
        'agentName',
      ].sort(),
    )

    const a = features.createTicket(projectId, { title: 'mcp-a', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'mcp-b', repoId: api }, 'me')
    const created = await tool('merge_tickets', { projectId, title: 'mcp parent', ticketIds: [a.id, b.id] })
    expect(created).toMatchObject({ title: 'mcp parent', projectId })
    expect(features.getTicket(a.id).parentId).toBe(created.id)
    expect(features.getTicket(b.id).parentId).toBe(created.id)

    // A refused call: the same tickets again are no longer top-level, so they are refused, and nothing changes.
    const refused = await tool('merge_tickets', { projectId, parentId: created.id, ticketIds: [a.id] })
    expect(refused.error).toMatch(/already a lane of ticket/)
    expect(features.getTicket(a.id).parentId).toBe(created.id)
  })

  it('makes tickets the lanes of an existing parent, and the parent lists them', async () => {
    const parent = features.createTicket(projectId, { title: 'existing parent', repoId: api }, 'me')
    const a = features.createTicket(projectId, { title: 'existing-a', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'existing-b', repoId: web }, 'me')

    const reply = await tool('merge_tickets', { projectId, parentId: parent.id, ticketIds: [a.id, b.id] })

    expect(reply.id).toBe(parent.id)
    expect(features.getTicket(a.id).parentId).toBe(parent.id)
    expect(features.getTicket(b.id).parentId).toBe(parent.id)
    const view = await tool('get_ticket', { ticketId: parent.id })
    expect(view.lanes.map((l: { id: number }) => l.id).sort()).toEqual([a.id, b.id].sort())
  })

  it('moves a ticket that carries data without changing what get_ticket shows for it', async () => {
    const parent = features.createTicket(projectId, { title: 'carrier parent', repoId: api }, 'me')
    const x = features.createTicket(
      projectId,
      {
        title: 'carrying',
        body: 'Build the **thing**',
        repoId: api,
        prNumber: 88,
        branch: 'feat/carrying',
        tasks: ['plan', { text: 'build', subtasks: ['api', 'ui'] }],
      },
      'me',
    )
    const post = features.postUpdate(x.id, 'Progress note', [], 'me')
    features.addComment({ parentType: 'update', parentId: post.id, body: 'a reply' }, 'enrique')
    dbm.db
      .insert(dbm.schema.attachments)
      .values({
        ticketId: x.id,
        name: 'shot.png',
        mime: 'image/png',
        size: 4,
        storedAs: 'shot.png',
        uploadedBy: 'me',
      })
      .run()
    work.startSpan(projectId, x.id, { phase: 'build', agent: 'claude' }, 'claude')
    const before = await tool('get_ticket', { ticketId: x.id })
    expect(before.updates.map((u: { body: string }) => u.body)).toContain('Progress note')
    expect(before.attachments.map((f: { name: string }) => f.name)).toEqual(['shot.png'])
    expect(JSON.stringify(before.work)).toContain('"phase":"build"')

    const merged = await tool('merge_tickets', { projectId, parentId: parent.id, ticketIds: [x.id] })

    expect(merged.id).toBe(parent.id)
    const after = await tool('get_ticket', { ticketId: x.id })
    expect(after.parentId).toBe(parent.id)
    expect(after.ancestors).toEqual([{ id: parent.id, title: 'carrier parent' }])
    expect(withoutParentFields(after)).toEqual(withoutParentFields(before))
  })

  it('refuses a ticket from another project, changing nothing', async () => {
    const foreign = features.createTicket(other, { title: 'mcp elsewhere' }, 'me')
    const mine = features.createTicket(projectId, { title: 'mcp mine', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'mcp home', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: parent.id, ticketIds: [mine.id, foreign.id] }, /is not in project/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(foreign.id).parentId).toBeNull()
  })

  it('refuses a cycle, the parent among the tickets or above one, changing nothing', async () => {
    const top = features.createTicket(projectId, { title: 'mcp top', repoId: api }, 'me')
    const lane = features.createTicket(projectId, { title: 'mcp lane', parentId: top.id, repoId: api }, 'me')
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: lane.id, ticketIds: [lane.id] }, /cannot be a lane of its own lane/)
    await expectRefused({ parentId: lane.id, ticketIds: [top.id] }, /cannot be a lane of its own lane/)
    expect(ticketsOf(projectId)).toEqual(before)
  })

  it('refuses an archived ticket or an archived parent, changing nothing', async () => {
    const old = features.createTicket(projectId, { title: 'mcp old', repoId: api }, 'me')
    const gone = features.createTicket(projectId, { title: 'mcp gone', repoId: api }, 'me')
    const live = features.createTicket(projectId, { title: 'mcp live', repoId: api }, 'me')
    for (const t of [old, gone]) {
      dbm.db
        .update(dbm.schema.tickets)
        .set({ archivedAt: new Date().toISOString() })
        .where(eq(dbm.schema.tickets.id, t.id))
        .run()
    }
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: live.id, ticketIds: [old.id] }, /is archived/)
    await expectRefused({ parentId: gone.id, ticketIds: [live.id] }, /is archived/)
    expect(ticketsOf(projectId)).toEqual(before)
  })

  it('refuses a PR ticket, changing nothing', async () => {
    const pr = dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId: api,
        number: 901,
        title: 'mcp pr',
        url: '',
        author: '',
        headRef: 'pr-901',
        baseRef: 'main',
        headSha: SHA,
        updatedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      })
      .returning()
      .get()
    const prTicket = features.createTicket(projectId, { title: 'mcp pr ticket', repoId: api }, 'me')
    dbm.db.update(dbm.schema.tickets).set({ prId: pr.id }).where(eq(dbm.schema.tickets.id, prTicket.id)).run()
    const parent = features.createTicket(projectId, { title: 'mcp pr home', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: parent.id, ticketIds: [prTicket.id] }, /is a PR's own ticket/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(prTicket.id).parentId).toBeNull()
  })

  it('refuses a merged ticket that has lanes, or is already a lane of another parent, changing nothing', async () => {
    const p1 = features.createTicket(projectId, { title: 'mcp p1', repoId: api }, 'me')
    const withLanes = features.createTicket(projectId, { title: 'mcp has-lanes', repoId: api }, 'me')
    features.createTicket(projectId, { title: 'mcp its-lane', parentId: withLanes.id }, 'me')
    const owned = features.createTicket(projectId, { title: 'mcp owned', parentId: p1.id, repoId: api }, 'me')
    const target = features.createTicket(projectId, { title: 'mcp target', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: target.id, ticketIds: [withLanes.id] }, /has lanes of its own/)
    await expectRefused({ parentId: target.id, ticketIds: [owned.id] }, /already a lane of ticket/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(owned.id).parentId).toBe(p1.id)
  })

  it('refuses an empty list at the tool schema, changing nothing', async () => {
    const parent = features.createTicket(projectId, { title: 'mcp empty-parent', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    // The tool's schema wants one or more ids, so the call is refused before the merge runs.
    await expectRefused({ parentId: parent.id, ticketIds: [] }, /ticketIds/)
    expect(ticketsOf(projectId)).toEqual(before)
  })

  it('refuses a repeated id, an unknown id, and a bad parent or title choice, changing nothing', async () => {
    const a = features.createTicket(projectId, { title: 'mcp valid-a', repoId: api }, 'me')
    const parent = features.createTicket(projectId, { title: 'mcp valid-parent', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    await expectRefused({ parentId: parent.id, ticketIds: [a.id, a.id] }, /given once/)
    await expectRefused({ parentId: parent.id, ticketIds: [a.id, 999999] }, /ticket 999999 does not exist/)
    await expectRefused({ ticketIds: [a.id] }, /not both and not neither/)
    await expectRefused({ parentId: parent.id, title: 'both', ticketIds: [a.id] }, /not both and not neither/)
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBeNull()
  })
})

describe('the merge over REST', () => {
  it('POST /api/projects/:id/tickets/merge makes the tickets lanes of an existing parent', async () => {
    const { api: router } = await import('./api')
    const { api: guard } = await import('./http')
    const serve = guard(({ request }: { request: Request }) => router.handle(request, 'enrique'))
    const parent = features.createTicket(projectId, { title: 'rest parent', repoId: api }, 'me')
    const a = features.createTicket(projectId, { title: 'rest lane a', repoId: api }, 'me')
    const b = features.createTicket(projectId, { title: 'rest lane b', repoId: api }, 'me')
    const res = await serve({
      request: new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ parentId: parent.id, ticketIds: [a.id, b.id] }),
      }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe(parent.id)
    expect(features.getTicket(a.id).parentId).toBe(parent.id)
    expect(features.getTicket(b.id).parentId).toBe(parent.id)
  })

  it('lets the human merge into a new parent in Approved over REST', async () => {
    const { api: router } = await import('./api')
    const { api: guard } = await import('./http')
    const serve = guard(({ request }: { request: Request }) => router.handle(request, 'enrique'))
    const a = features.createTicket(projectId, { title: 'rest human approved lane', repoId: api }, 'me')
    const res = await serve({
      request: new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-actor': 'human:enrique' },
        body: JSON.stringify({ title: 'rest human approved parent', status: 'approved', ticketIds: [a.id] }),
      }),
    })
    expect(res.status).toBe(201)
    const parent = features.getTicket((await res.json()).id)
    expect(parent.status).toBe('approved')
    expect(features.getTicket(a.id).parentId).toBe(parent.id)
  })

  it('refuses an agent a new parent in Approved over REST, changing nothing', async () => {
    const { api: router } = await import('./api')
    const { api: guard } = await import('./http')
    const serve = guard(({ request }: { request: Request }) => router.handle(request, 'claude'))
    const a = features.createTicket(projectId, { title: 'rest agent approved lane', repoId: api }, 'me')
    const before = ticketsOf(projectId)
    const res = await serve({
      request: new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-actor': 'agent:claude' },
        body: JSON.stringify({ title: 'rest agent approved parent', status: 'approved', ticketIds: [a.id] }),
      }),
    })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('only the human puts a ticket in Approved')
    expect(ticketsOf(projectId)).toEqual(before)
    expect(features.getTicket(a.id).parentId).toBeNull()
  })

  it('records a new parent made by a human merge over REST as the human drag, not an agent move', async () => {
    const { api: router } = await import('./api')
    const { api: guard } = await import('./http')
    const { stageHistoryOf } = await import('./stageHistory')
    const serve = guard(({ request }: { request: Request }) => router.handle(request, 'enrique'))
    const a = features.createTicket(projectId, { title: 'rest human history lane', repoId: api }, 'me')
    const res = await serve({
      request: new Request(`http://localhost/api/projects/${projectId}/tickets/merge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-actor': 'human:enrique' },
        body: JSON.stringify({ title: 'rest human history parent', ticketIds: [a.id] }),
      }),
    })
    expect(res.status).toBe(201)
    const parent = features.getTicket((await res.json()).id)
    expect(stageHistoryOf(parent.id).at(-1)).toMatchObject({
      to: parent.status,
      by: 'enrique',
      how: 'drag',
    })
  })
})
