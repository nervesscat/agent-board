import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { MyGhPr } from './git'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-stage-history-'))
process.env.DATA_DIR = tmp

// gh answers from a fixture: the PR queue finds whatever `found` holds, and `gone` is GitHub's state of a PR
// that left the queue.
let found: MyGhPr[] = []
let gone: { state: 'OPEN' | 'CLOSED' | 'MERGED'; mergedAt: string | null } | null = null
// A PR's own state when it differs from `gone`, by number.
let goneBy: Record<number, { state: 'OPEN' | 'CLOSED' | 'MERGED'; mergedAt: string | null }> = {}
vi.mock('./git', async (original) => ({
  ...(await original<typeof import('./git')>()),
  listMyPrs: async () => found,
  currentGithubLogin: async () => 'enrique',
  prMerged: async () => false,
  prStateOf: async (_repo: string, number: number) => goneBy[number] ?? gone,
}))

const HUMAN = 'enrique'
const AGENT = 'claude'

let dbm: typeof import('#/db')
let features: typeof import('./features')
let stages: typeof import('./stages')
let history: typeof import('./stageHistory')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  stages = await import('./stages')
  history = await import('./stageHistory')
  ;(await import('./actors')).noteActor(HUMAN, 'human')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`. A bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? AGENT : HUMAN),
  )
  handle = (request) => guarded({ request })
})

let projects = 0
function newProject(name = `history-${++projects}`) {
  const id = dbm.db.insert(dbm.schema.projects).values({ name }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: id, name: 'app', repoPath: `/r/${name}`, githubRepo: 'acme/app' })
    .run()
  return id
}

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as === 'agent' ? { authorization: 'Bearer gate_test' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let rpcId = 0
/** An agent's MCP tool call: its parsed result, or `{error}` with the message of a refused call. */
async function tool(name: string, args: Record<string, unknown>) {
  const { handleMcp } = await import('./mcp')
  const res = await handleMcp(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer gate_test',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpcId,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    AGENT,
  )
  const result = ((await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result
  return result.isError ? { error: result.content[0]!.text } : JSON.parse(result.content[0]!.text)
}

const ghPr = (number: number, head: string, mergedAt: string | null): MyGhPr => ({
  number,
  title: `pr ${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  author: { login: 'enrique' },
  headRefName: head,
  baseRefName: 'main',
  headRefOid: 'a1b2c3',
  isDraft: false,
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  statusCheckRollup: [],
  updatedAt: '2026-10-01T10:00:00Z',
  mergedAt,
  reviews: [],
  comments: [],
  reviewRequests: [],
  requested: false,
  assigned: false,
  involvesMe: true,
})

const stageRows = (ticketId: number) =>
  dbm.db
    .select()
    .from(dbm.schema.ticketEvents)
    .where(eq(dbm.schema.ticketEvents.ticketId, ticketId))
    .orderBy(dbm.schema.ticketEvents.id)
    .all()
    .filter((e) => e.kind === 'stage')
/** Each move as [from, to, by, how]. */
const moves = (ticketId: number) => history.stageHistoryOf(ticketId).map((e) => [e.from, e.to, e.by, e.how])
const last = (ticketId: number) => moves(ticketId).at(-1)
const row = (ticketId: number) => features.getTicket(ticketId)

describe('every stage change is an event with who and how', () => {
  it('creation, the human’s and an agent’s moves and claims, the verdict and decision cards', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'moves' }, HUMAN)
    expect(last(t.id)).toEqual([null, 'todo', HUMAN, 'drag'])
    expect((await tool('claim_ticket', { ticketId: t.id })).status).toBe('in_progress')
    expect(last(t.id)).toEqual(['todo', 'in_progress', AGENT, 'agent'])
    expect((await tool('update_ticket', { ticketId: t.id, status: 'review' })).status).toBe('review')
    expect(last(t.id)).toEqual(['in_progress', 'review', AGENT, 'agent'])
    expect((await call('PATCH', `/api/tickets/${t.id}`, { status: 'blocked' })).status).toBe(200)
    expect(last(t.id)).toEqual(['review', 'blocked', HUMAN, 'drag'])
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    expect((await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: 'approved' })).status).toBe(200)
    expect(last(t.id)).toEqual(['review', 'approved', HUMAN, 'verdict'])
    await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: null })
    expect(last(t.id)).toEqual(['approved', 'review', HUMAN, 'verdict'])
    await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: 'disapproved' })
    expect(last(t.id)).toEqual(['review', 'cancelled', HUMAN, 'verdict'])
    await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: null, reopenTo: 'in_progress' })
    expect(last(t.id)).toEqual(['cancelled', 'in_progress', HUMAN, 'verdict'])
    const card = features.askDecision(
      t.id,
      { body: 'Which?', options: [{ label: 'A' }, { label: 'B' }] },
      AGENT,
    )
    expect(last(t.id)).toEqual(['in_progress', 'blocked', 'board', 'board'])
    features.decide(card.id, 0, '', HUMAN)
    expect(last(t.id)).toEqual(['blocked', 'in_progress', 'board', 'board'])
    // An agent's create is the agent's.
    const made = await tool('create_ticket', { projectId: pid, title: 'by an agent' })
    expect(moves(made.id)).toEqual([[null, 'todo', AGENT, 'agent']])
  })

  it('tells the four ways apart, and adds no event for a write that keeps the stage', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'kept', status: 'review' }, HUMAN)
    const before = stageRows(t.id).length
    await call('PATCH', `/api/tickets/${t.id}`, { title: 'renamed' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    await tool('update_ticket', { ticketId: t.id, tags: ['x'] })
    expect(stageRows(t.id)).toHaveLength(before)
    // The rows stay the board's: a move never reads as an agent's word on the timeline.
    for (const e of stageRows(t.id)) expect([e.agent, e.by]).toEqual(['board', 'board'])
    const { STAGE_HOWS } = await import('#/lib/constants')
    expect(new Set(STAGE_HOWS).size).toBe(4)
  })

  it('stores drag for a human’s move, verdict for an approval verdict, agent for an agent’s move and board for a board move', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'four ways' }, HUMAN)
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'in_progress' })
    expect(last(t.id)?.[3]).toBe('drag')
    await tool('update_ticket', { ticketId: t.id, status: 'review' })
    expect(last(t.id)?.[3]).toBe('agent')
    await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: 'approved' })
    expect(last(t.id)?.[3]).toBe('verdict')
    features.askDecision(t.id, { body: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }, AGENT)
    expect(last(t.id)?.[3]).toBe('board')
  })

  it('the board’s own moves: a PR’s own ticket, a superseded one, and a deleted stage’s tickets', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    found = [ghPr(8, 'feat/nobody', null)]
    await prs.refreshPrs(pid)
    const own = dbm.db
      .select()
      .from(dbm.schema.tickets)
      .where(eq(dbm.schema.tickets.projectId, pid))
      .all()
      .find((r) => r.prNumber === 8)!
    expect(moves(own.id)).toEqual([[null, own.status, 'board', 'board']])
    found = [ghPr(8, 'feat/nobody', new Date().toISOString())]
    await prs.refreshPrs(pid)
    expect(last(own.id)).toEqual([own.status, row(own.id).status, 'board', 'board'])
    found = []

    found = [ghPr(9, 'feat/taken', null)]
    await prs.refreshPrs(pid)
    const own9 = dbm.db
      .select()
      .from(dbm.schema.tickets)
      .where(eq(dbm.schema.tickets.projectId, pid))
      .all()
      .find((r) => r.prNumber === 9)!
    features.createTicket(pid, { title: 'takes it', branch: 'feat/taken' }, HUMAN)
    expect(last(own9.id)).toEqual([own9.status, 'cancelled', 'board', 'board'])
    found = []

    const parked = stages.createStage(pid, { name: 'Parked', kind: 'open' }, HUMAN)
    const t = features.createTicket(pid, { title: 'parked', status: parked.key }, HUMAN)
    stages.deleteStage(pid, parked.id, { moveTo: 'review' }, HUMAN)
    expect(last(t.id)).toEqual([parked.key, 'review', HUMAN, 'board'])
  })
})

describe('the approval fields follow the stage', () => {
  it('a human’s move into Approved sets them, as the ticket found in Approved without them lacked', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'dragged', status: 'review' }, AGENT)
    const res = await call('PATCH', `/api/tickets/${t.id}`, { status: 'approved' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'approved', approvedBy: HUMAN, closedByApproval: false })
    expect(Date.parse(res.body.approvedAt)).not.toBeNaN()
    expect(last(t.id)).toEqual(['review', 'approved', HUMAN, 'drag'])
  })

  it('clears a disapproval when the human moves the ticket into Approved', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'rejected', status: 'review' }, AGENT)
    features.setVerdict(t.id, 'disapproved', HUMAN)
    const res = await call('PATCH', `/api/tickets/${t.id}`, { status: 'approved' })
    expect(res.body).toMatchObject({ approvedBy: HUMAN, disapprovedAt: null, disapprovedBy: '' })
  })

  it('the verdict still sets them, and so does the board: a ticket created there, a deleted stage moved there', () => {
    const pid = newProject()
    const judged = features.createTicket(pid, { title: 'judged', status: 'review' }, AGENT)
    expect(features.setVerdict(judged.id, 'approved', HUMAN)).toMatchObject({
      status: 'approved',
      approvedBy: HUMAN,
    })
    const created = features.createTicket(pid, { title: 'made there', status: 'approved' }, HUMAN)
    expect(created).toMatchObject({ status: 'approved', approvedBy: HUMAN })
    expect(created.approvedAt).not.toBeNull()

    const hold = stages.createStage(pid, { name: 'Hold', kind: 'review' }, HUMAN)
    const held = features.createTicket(pid, { title: 'held', status: hold.key }, AGENT)
    const lane = features.createTicket(pid, { title: 'lane', parentId: held.id, status: hold.key }, AGENT)
    stages.deleteStage(pid, hold.id, { moveTo: 'approved' }, HUMAN)
    expect(row(held.id)).toMatchObject({ status: 'approved', approvedBy: HUMAN })
    expect(row(held.id).approvedAt).not.toBeNull()
    expect(last(held.id)).toEqual([hold.key, 'approved', HUMAN, 'board'])
    // A lane has no call of its own: its stage is the call.
    expect(row(lane.id)).toMatchObject({ status: 'approved', approvedAt: null, approvedBy: '' })
  })

  it('clear when the approval is taken back: the verdict withdrawn, or a move out of Approved but to done', async () => {
    const pid = newProject()
    const withdrawn = features.createTicket(pid, { title: 'withdrawn', status: 'review' }, AGENT)
    features.setVerdict(withdrawn.id, 'approved', HUMAN)
    expect(features.setVerdict(withdrawn.id, null, HUMAN)).toMatchObject({ approvedAt: null, approvedBy: '' })

    // A disapproved ticket reopened into Approved by the take-back is approved by the human, as a move into Approved is.
    const reopened = features.createTicket(pid, { title: 'reopened', status: 'review' }, AGENT)
    features.setVerdict(reopened.id, 'approved', HUMAN)
    features.setVerdict(reopened.id, 'disapproved', HUMAN)
    const back = features.setVerdict(reopened.id, null, HUMAN, { reopenTo: 'approved' })
    expect(back).toMatchObject({
      status: 'approved',
      approvedBy: HUMAN,
      disapprovedAt: null,
      disapprovedBy: '',
    })
    expect(Date.parse(back.approvedAt!)).not.toBeNaN()

    for (const to of ['review', 'in_progress', 'todo', 'blocked']) {
      const t = features.createTicket(pid, { title: `back to ${to}`, status: 'review' }, AGENT)
      await call('PATCH', `/api/tickets/${t.id}`, { status: 'approved' })
      const res = await call('PATCH', `/api/tickets/${t.id}`, { status: to })
      expect(res.body).toMatchObject({
        status: to,
        approvedAt: null,
        approvedBy: '',
        closedByApproval: false,
      })
    }
    // An agent's move out of Approved (back to work on a conflict) takes it back too.
    const fixed = features.createTicket(pid, { title: 'conflict', status: 'review' }, AGENT)
    features.setVerdict(fixed.id, 'approved', HUMAN)
    expect(await tool('update_ticket', { ticketId: fixed.id, status: 'in_progress' })).toMatchObject({
      approvedAt: null,
      approvedBy: '',
    })

    const merged = features.createTicket(pid, { title: 'merged', status: 'review' }, AGENT)
    const approved = features.setVerdict(merged.id, 'approved', HUMAN)
    expect(await tool('update_ticket', { ticketId: merged.id, status: 'done' })).toMatchObject({
      status: 'done',
      approvedAt: approved.approvedAt,
      approvedBy: HUMAN,
    })
  })
})

describe('the human’s send-backs', () => {
  it('a human’s move from review or Approved back to work is one, with a stage event; an agent’s or the board’s is not', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'sent back', status: 'review' }, AGENT)
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'in_progress' })
    const [back] = history.sendBacksOf(t.id)
    expect(back).toMatchObject({ from: 'review', to: 'in_progress', by: HUMAN, reason: null })
    expect(back!.eventId).toBe(history.stageHistoryOf(t.id).at(-1)!.id)
    // From Approved to the start stage counts as well.
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'approved' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'todo' })
    expect(history.sendBacksOf(t.id).map((b) => [b.from, b.to])).toEqual([
      ['review', 'in_progress'],
      ['approved', 'todo'],
    ])
    // Review to blocked or cancelled is not one.
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'blocked' })
    expect(history.sendBacksOf(t.id)).toHaveLength(2)

    const agents = features.createTicket(pid, { title: 'agent moves', status: 'review' }, AGENT)
    await tool('update_ticket', { ticketId: agents.id, status: 'in_progress' })
    const boards = features.createTicket(pid, { title: 'board moves', status: 'review' }, AGENT)
    features.askDecision(boards.id, { body: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }, AGENT)
    expect(history.sendBacksOf(agents.id)).toEqual([])
    expect(history.sendBacksOf(boards.id)).toEqual([])
  })

  it('a human’s take-back of an approval into work is a send-back, as the same move by PATCH is', async () => {
    const pid = newProject()
    const viaPut = features.createTicket(pid, { title: 'taken back by PUT', status: 'review' }, AGENT)
    features.setVerdict(viaPut.id, 'approved', HUMAN)
    const put = await call('PUT', `/api/tickets/${viaPut.id}/approval`, { verdict: null, reopenTo: 'todo' })
    expect(put.status).toBe(200)
    expect(put.body).toMatchObject({ status: 'todo' })
    const viaPatch = features.createTicket(pid, { title: 'taken back by PATCH', status: 'review' }, AGENT)
    await call('PATCH', `/api/tickets/${viaPatch.id}`, { status: 'approved' })
    await call('PATCH', `/api/tickets/${viaPatch.id}`, { status: 'todo' })

    for (const [t, how] of [
      [viaPut, 'verdict'],
      [viaPatch, 'drag'],
    ] as const) {
      const view = await tool('get_ticket', { ticketId: t.id })
      expect(view.sendBackCount).toBe(1)
      expect(view.sendBacks.map((b: any) => [b.from, b.to, b.by])).toEqual([['approved', 'todo', HUMAN]])
      expect(last(t.id)).toEqual(['approved', 'todo', HUMAN, how])
    }
  })

  it('carries an optional reason, given with the move or set afterwards; any other value is a 400', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'reasons', status: 'review' }, AGENT)
    const moved = await call('PATCH', `/api/tickets/${t.id}`, {
      status: 'in_progress',
      sendBackReason: 'defect',
    })
    expect(moved.status).toBe(200)
    const [back] = history.sendBacksOf(t.id)
    expect(back).toMatchObject({ reason: 'defect', reasonBy: HUMAN })
    const changed = await call('PUT', `/api/tickets/${t.id}/send-backs/${back!.id}`, { reason: 'new-ask' })
    expect(changed).toMatchObject({ status: 200, body: { reason: 'new-ask' } })
    expect(
      (await call('PUT', `/api/tickets/${t.id}/send-backs/${back!.id}`, { reason: null })).body.reason,
    ).toBe(null)
    expect(
      (await call('PUT', `/api/tickets/${t.id}/send-backs/${back!.id}`, { reason: 'other' })).status,
    ).toBe(400)
    expect(
      (await call('PUT', `/api/tickets/${t.id}/send-backs/${back!.id}`, { reason: 'defect' }, 'agent'))
        .status,
    ).toBe(403)
    expect(history.sendBacksOf(t.id)[0]!.reason).toBe(null)

    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    const refused = await call('PATCH', `/api/tickets/${t.id}`, {
      status: 'in_progress',
      sendBackReason: 'other',
    })
    expect(refused.status).toBe(400)
    // A reason with a move that is not a send-back is refused, and nothing moves.
    const notBack = await call('PATCH', `/api/tickets/${t.id}`, {
      status: 'blocked',
      sendBackReason: 'defect',
    })
    expect(notBack.status).toBe(400)
    expect(row(t.id).status).toBe('review')
  })

  it('a human comment naming exactly one reason fills a reason-less latest send-back; a pick wins', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'commented', status: 'review' }, AGENT)
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'in_progress' })
    // Two values named, or an agent's words: nothing is taken.
    await call('POST', `/api/tickets/${t.id}/updates`, { body: 'a defect or a new-ask?', progress: false })
    await call('POST', `/api/tickets/${t.id}/updates`, { body: 'looks like a defect' }, 'agent')
    expect(history.sendBacksOf(t.id)[0]!.reason).toBe(null)
    // A word inside another one is not the value.
    await call('POST', '/api/comments', { parentType: 'ticket', parentId: t.id, body: 'no defects here' })
    expect(history.sendBacksOf(t.id)[0]!.reason).toBe(null)
    await call('POST', '/api/comments', {
      parentType: 'ticket',
      parentId: t.id,
      body: 'Misread: drop the toggle',
    })
    expect(history.sendBacksOf(t.id)[0]).toMatchObject({ reason: 'misread', reasonBy: HUMAN })
    // It has a reason now: a later comment does not replace it.
    await call('POST', '/api/comments', { parentType: 'ticket', parentId: t.id, body: 'well, a defect' })
    expect(history.sendBacksOf(t.id)[0]!.reason).toBe('misread')

    // The next send-back, picked with the move: a comment never replaces a pick.
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'in_progress', sendBackReason: 'new-ask' })
    const post = await call('POST', `/api/tickets/${t.id}/updates`, { body: 'context', progress: false })
    await call('POST', '/api/comments', { parentType: 'update', parentId: post.body.id, body: 'defect' })
    expect(history.sendBacksOf(t.id).map((b) => b.reason)).toEqual(['misread', 'new-ask'])
  })

  it('get_ticket lists them and counts them; a ticket with none reads 0 and an empty list', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'counted', status: 'review' }, HUMAN)
    const none = await tool('get_ticket', { ticketId: t.id })
    expect(none).toMatchObject({ sendBacks: [], sendBackCount: 0, mergedAt: null })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'in_progress', sendBackReason: 'defect' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'todo' })
    const view = await tool('get_ticket', { ticketId: t.id })
    expect(view.sendBackCount).toBe(2)
    expect(view.sendBacks.map((b: any) => [b.from, b.to, b.by, b.reason])).toEqual([
      ['review', 'in_progress', HUMAN, 'defect'],
      ['review', 'todo', HUMAN, null],
    ])
    expect(view.sendBacks[0]).toMatchObject({
      relayedBy: '',
      relayedText: '',
      intentCheck: null,
      intentRef: '',
      reviewCheck: null,
      reviewRef: '',
      checksBy: '',
      checksAt: null,
    })
    expect(view.stageHistory.map((e: any) => [e.from, e.to, e.by, e.how])).toEqual([
      [null, 'review', HUMAN, 'drag'],
      ['review', 'in_progress', HUMAN, 'drag'],
      ['in_progress', 'review', HUMAN, 'drag'],
      ['review', 'todo', HUMAN, 'drag'],
    ])
    for (const e of view.stageHistory) expect(Date.parse(e.at)).not.toBeNaN()
  })
})

describe('a send-back relayed from the chat', () => {
  it('records the human’s reason and words, moves the ticket as the agent and posts the words', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'relayed back', status: 'review' }, AGENT)
    const back = await tool('relay_send_back', {
      ticketId: t.id,
      reason: 'misread',
      words: 'the toggle was not what I asked for',
    })
    expect(back).toMatchObject({
      from: 'review',
      to: 'in_progress',
      by: HUMAN,
      reason: 'misread',
      reasonBy: HUMAN,
      relayedBy: AGENT,
      relayedText: 'the toggle was not what I asked for',
      intentCheck: null,
      intentRef: '',
      reviewCheck: null,
      checksBy: '',
      checksAt: null,
    })
    expect(row(t.id).status).toBe('in_progress')
    // The move is the orchestrator's; the send-back is the human's.
    expect(last(t.id)).toEqual(['review', 'in_progress', AGENT, 'agent'])
    const view = await tool('get_ticket', { ticketId: t.id })
    const post = view.updates.find((u: any) => u.body.includes('the toggle was not what I asked for'))
    expect(post).toMatchObject({ author: AGENT })
    // The target may be another active or open stage; the work stage when left out.
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    const toTodo = await tool('relay_send_back', {
      ticketId: t.id,
      status: 'todo',
      reason: 'new-ask',
      words: 'and the footer too',
    })
    expect(toTodo).toMatchObject({ from: 'review', to: 'todo' })
  })

  it('refuses a human, a sub-identity, an as, empty words, a ticket not in review and a stage that is not work', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'guard rails', status: 'review' }, AGENT)
    expect(
      (await call('POST', `/api/tickets/${t.id}/send-backs/relay`, { reason: 'defect', words: 'broken' }))
        .status,
    ).toBe(403)
    expect(
      (
        await call(
          'POST',
          `/api/tickets/${t.id}/send-backs/relay`,
          { reason: 'defect', words: 'broken', as: 'builder' },
          'agent',
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await tool('relay_send_back', {
          ticketId: t.id,
          reason: 'defect',
          words: 'broken',
          agentName: `${AGENT}/builder`,
        })
      ).error,
    ).toMatch(/session/)
    expect((await tool('relay_send_back', { ticketId: t.id, reason: 'defect', words: '  ' })).error).toMatch(
      /words/,
    )
    expect(
      (
        await tool('relay_send_back', {
          ticketId: t.id,
          reason: 'defect',
          words: 'x',
          status: 'blocked',
        })
      ).error,
    ).toMatch(/active or open/)
    const open = features.createTicket(pid, { title: 'not in review', status: 'in_progress' }, AGENT)
    expect(
      (await tool('relay_send_back', { ticketId: open.id, reason: 'defect', words: 'x' })).error,
    ).toMatch(/review or approved/)
    expect(row(t.id).status).toBe('review')
    expect(history.sendBacksOf(t.id)).toEqual([])
  })

  it('takes a reason with the take-back of an approval, and only with a send-back', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'taken back with a reason', status: 'review' }, AGENT)
    await call('PUT', `/api/tickets/${t.id}/approval`, { verdict: 'approved' })
    const back = await call('PUT', `/api/tickets/${t.id}/approval`, {
      verdict: null,
      reopenTo: 'in_progress',
      sendBackReason: 'new-ask',
    })
    expect(back.status).toBe(200)
    expect(back.body).toMatchObject({ status: 'in_progress' })
    expect(history.sendBacksOf(t.id).at(-1)).toMatchObject({
      from: 'approved',
      to: 'in_progress',
      reason: 'new-ask',
      reasonBy: HUMAN,
    })
    // The same call with no send-back behind it is refused, and nothing moves.
    await call('PATCH', `/api/tickets/${t.id}`, { status: 'review' })
    const refused = await call('PUT', `/api/tickets/${t.id}/approval`, {
      verdict: 'disapproved',
      sendBackReason: 'defect',
    })
    expect(refused.status).toBe(400)
    expect(row(t.id).status).toBe('review')
  })
})

describe('the checks recorded next to a send-back', () => {
  it('records the intent check and the review with a reference when flagged, and clears them', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'checks', status: 'review' }, AGENT)
    const back = (await tool('relay_send_back', {
      ticketId: t.id,
      reason: 'misread',
      words: 'not the ask',
    })) as any
    const set = await tool('set_send_back_checks', {
      ticketId: t.id,
      sendBackId: back.id,
      intent: 'flagged',
      intentRef: 'review run 12, finding 3',
      review: 'not-flagged',
    })
    expect(set).toMatchObject({
      intentCheck: 'flagged',
      intentRef: 'review run 12, finding 3',
      reviewCheck: 'not-flagged',
      reviewRef: '',
      checksBy: AGENT,
    })
    expect(Date.parse(set.checksAt)).not.toBeNaN()
    // A field left out keeps its value; null clears one.
    const review = await tool('set_send_back_checks', {
      ticketId: t.id,
      sendBackId: back.id,
      review: 'flagged',
      reviewRef: 'https://example.test/f/9',
    })
    expect(review).toMatchObject({
      intentCheck: 'flagged',
      intentRef: 'review run 12, finding 3',
      reviewCheck: 'flagged',
      reviewRef: 'https://example.test/f/9',
    })
    const cleared = await tool('set_send_back_checks', {
      ticketId: t.id,
      sendBackId: back.id,
      intent: null,
    })
    expect(cleared).toMatchObject({ intentCheck: null, intentRef: '', reviewCheck: 'flagged' })
    // A flagged check with no reference is refused, and so is a call with nothing to record.
    expect(
      (await tool('set_send_back_checks', { ticketId: t.id, sendBackId: back.id, intent: 'flagged' })).error,
    ).toMatch(/reference/)
    expect(
      (await tool('set_send_back_checks', { ticketId: t.id, sendBackId: back.id, review: 'flagged' })).error,
    ).toMatch(/reference/)
    expect((await tool('set_send_back_checks', { ticketId: t.id, sendBackId: back.id })).error).toMatch(
      /give/,
    )
    // A sub-identity is refused; the human records them over REST.
    expect(
      (
        await tool('set_send_back_checks', {
          ticketId: t.id,
          sendBackId: back.id,
          review: 'not-flagged',
          agentName: `${AGENT}/builder`,
        })
      ).error,
    ).toMatch(/session/)
    const human = await call('PUT', `/api/tickets/${t.id}/send-backs/${back.id}/checks`, {
      review: 'not-flagged',
    })
    expect(human.status).toBe(200)
    expect(human.body).toMatchObject({ reviewCheck: 'not-flagged', checksBy: HUMAN })
    const view = await tool('get_ticket', { ticketId: t.id })
    expect(view.sendBacks.at(-1)).toMatchObject({
      intentCheck: null,
      reviewCheck: 'not-flagged',
      checksBy: HUMAN,
    })
    // An unknown send-back is a 404.
    expect(
      (await tool('set_send_back_checks', { ticketId: t.id, sendBackId: 999, review: 'not-flagged' })).error,
    ).toMatch(/send-back not found/)
  })
})

describe('the merge time', () => {
  it('is GitHub’s mergedAt, stored on the tickets naming the PR when the board first sees the merge', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'merging', status: 'review', branch: 'feat/m' }, HUMAN)
    const prs = await import('./prs')
    found = [ghPr(7, 'feat/m', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    const mergedAt = '2026-10-02T08:30:00Z'
    found = [ghPr(7, 'feat/m', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    expect((await tool('get_ticket', { ticketId: t.id })).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is stored when the board first sees the PR already merged', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'merged before the board looked', status: 'review', branch: 'feat/early' },
      HUMAN,
    )
    const prs = await import('./prs')
    const mergedAt = '2026-10-03T09:15:00Z'
    found = [ghPr(8, 'feat/early', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is not stored on a branch-only ticket while an open PR is on its branch, and is stored when that PR merges', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'reused branch', status: 'review', branch: 'feat/reused' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(12, 'feat/reused', null)]
    await prs.refreshPrs(pid)
    found = [ghPr(3, 'feat/reused', '2026-10-05T10:00:00Z'), ghPr(12, 'feat/reused', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    const mergedAt = '2026-10-06T11:00:00Z'
    found = [ghPr(12, 'feat/reused', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is not stored when a merged PR is listed before the open PR on its branch, in the same refresh', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'reused branch, listed in order', status: 'review', branch: 'feat/listed' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/listed', '2026-10-05T10:00:00Z'), ghPr(12, 'feat/listed', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is not stored when the open PR on its branch is new in the refresh that merges the older PR', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'reused branch, new PR in the same refresh', status: 'review', branch: 'feat/update' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(51, 'feat/update', null)]
    await prs.refreshPrs(pid)
    found = [ghPr(51, 'feat/update', '2026-10-08T08:00:00Z'), ghPr(52, 'feat/update', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is stored once the open PR on its branch leaves the queue unmerged, from the merged PR that it held', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'held, then released unmerged', status: 'review', branch: 'feat/released' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/released', '2026-10-05T10:00:00Z'), ghPr(12, 'feat/released', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = [ghPr(3, 'feat/released', '2026-10-05T10:00:00Z')]
    goneBy = { 12: { state: 'CLOSED', mergedAt: null } }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe('2026-10-05T10:00:00Z')
    found = []
    goneBy = {}
  })

  it('is not stored while GitHub still reports the open PR on its branch open, after it left the queue', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'held, open PR outside the lists', status: 'review', branch: 'feat/outside' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/outside', '2026-11-20T10:00:00Z'), ghPr(12, 'feat/outside', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = [ghPr(3, 'feat/outside', '2026-11-20T10:00:00Z')]
    goneBy = { 12: { state: 'OPEN', mergedAt: null } }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
    goneBy = {}
  })

  it('is not stored when a merged PR is seen in the refresh where the open PR on its branch left the queue, still open', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'merged while the held PR is outside the lists', status: 'review', branch: 'feat/beside' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/beside', null), ghPr(12, 'feat/beside', null)]
    await prs.refreshPrs(pid)
    found = [ghPr(3, 'feat/beside', '2026-11-20T10:00:00Z')]
    goneBy = { 12: { state: 'OPEN', mergedAt: null } }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
    goneBy = {}
  })

  it.each([
    [5, 6],
    [6, 5],
  ])(
    'is the latest merge time when two PRs on its branch merge in one refresh (listed %i then %i)',
    async (first, second) => {
      const pid = newProject()
      const t = features.createTicket(
        pid,
        { title: 'two PRs on one branch', status: 'review', branch: 'feat/twice' },
        HUMAN,
      )
      const prs = await import('./prs')
      found = [ghPr(5, 'feat/twice', null), ghPr(6, 'feat/twice', null)]
      await prs.refreshPrs(pid)
      const mergedAt: Record<number, string> = { 5: '2026-10-06T10:00:00Z', 6: '2026-10-05T10:00:00Z' }
      found = [first, second].map((number) => ghPr(number, 'feat/twice', mergedAt[number]))
      await prs.refreshPrs(pid)
      expect(row(t.id).mergedAt).toBe('2026-10-06T10:00:00Z')
      found = []
    },
  )

  it('is the latest merge time when two PRs on its branch leave the queue merged in one refresh', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'two PRs on one branch, both gone', status: 'review', branch: 'feat/gone-twice' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(5, 'feat/gone-twice', null), ghPr(6, 'feat/gone-twice', null)]
    await prs.refreshPrs(pid)
    found = []
    goneBy = {
      5: { state: 'MERGED', mergedAt: '2026-10-06T10:00:00Z' },
      6: { state: 'MERGED', mergedAt: '2026-10-05T10:00:00Z' },
    }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe('2026-10-06T10:00:00Z')
    goneBy = {}
  })

  it('is stored on a ticket whose PR is in its second repo', async () => {
    const pid = newProject()
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const api = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: `/r/${pid}-api`, githubRepo: 'acme/api' })
      .returning()
      .get()
    const t = features.createTicket(
      pid,
      {
        title: 'spans two repos',
        status: 'review',
        repoId: app.id,
        branch: 'feat/app',
        repos: [
          { repoId: app.id, branch: 'feat/app' },
          { repoId: api.id, branch: 'feat/api', prNumber: 12 },
        ],
      },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(12, 'feat/api', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    const mergedAt = '2026-10-04T10:00:00Z'
    found = [ghPr(12, 'feat/api', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is stored on a ticket linked to a PR the board saw merged before the link', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-03T09:15:00Z'
    found = [ghPr(21, 'feat/other', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'linked late', status: 'review', branch: 'feat/late' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBeNull()
    features.updateTicket(t.id, { prNumber: 21 }, HUMAN)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is stored on a ticket given, by branch alone, a branch that names a PR the board saw merged', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-05T00:00:00Z'
    found = [ghPr(31, 'feat/p1', mergedAt)]
    await prs.refreshPrs(pid)
    const created = features.createTicket(
      pid,
      { title: 'named by branch at creation', status: 'review', branch: 'feat/p1' },
      HUMAN,
    )
    expect(row(created.id).mergedAt).toBe(mergedAt)
    const t = features.createTicket(pid, { title: 'named by branch later', status: 'review' }, HUMAN)
    features.updateTicket(t.id, { branch: 'feat/p1' }, HUMAN)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is stored on a ticket claimed with a branch that names a PR the board saw merged', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-06T00:00:00Z'
    found = [ghPr(32, 'feat/p2', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(pid, { title: 'claimed with a branch' }, HUMAN)
    features.claimTicket(t.id, HUMAN, { branch: 'feat/p2', agent: false })
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('is stored on a ticket naming a PR that left the queue merged, from GitHub’s merge time', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'merged after it left the queue', status: 'review', prNumber: 41 },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(41, 'feat/left', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    // The PR leaves every list (merged, so the open list no longer has it) and GitHub says it merged.
    const mergedAt = '2026-10-07T12:00:00Z'
    found = []
    gone = { state: 'MERGED', mergedAt }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    gone = null
  })

  it('is not stored from an older merged PR on a branch that has an open PR: the open one merges later', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const oldMerged = '2026-10-08T08:00:00Z'
    const newMerged = '2026-10-09T08:00:00Z'
    found = [ghPr(51, 'feat/reused', oldMerged), ghPr(52, 'feat/reused', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'branch with an open PR', status: 'review', branch: 'feat/reused' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBeNull()
    found = [ghPr(51, 'feat/reused', oldMerged), ghPr(52, 'feat/reused', newMerged)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(newMerged)
    found = []
  })

  it('is cleared when a PR number relinks from a merged PR to an open one', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-05T10:00:00Z'
    found = [ghPr(3, 'feat/swap', mergedAt), ghPr(12, 'feat/swap', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'relinked to an open PR', status: 'review', prNumber: 3 },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    features.updateTicket(t.id, { prNumber: 12 }, HUMAN)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when a branch relinks from a merged branch to one with an open PR', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-05T10:00:00Z'
    found = [ghPr(3, 'feat/merged-b', mergedAt), ghPr(12, 'feat/open-b', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'relinked by branch', status: 'review', branch: 'feat/merged-b' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    features.updateTicket(t.id, { branch: 'feat/open-b' }, HUMAN)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when a claim moves the ticket from a merged branch to one with no PR', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-07T12:00:00Z'
    found = [ghPr(3, 'feat/merged-c', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'claimed onto a new branch', status: 'review', branch: 'feat/merged-c' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    features.updateTicket(t.id, { status: 'todo' }, HUMAN)
    features.claimTicket(t.id, HUMAN, { branch: 'feat/new-c', agent: false })
    expect(row(t.id).branch).toBe('feat/new-c')
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when the primary repo is removed and the next repo’s open PR becomes the link', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const api = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: `/r/${pid}-api`, githubRepo: 'acme/api' })
      .returning()
      .get()
    const mergedAt = '2026-10-07T12:00:00Z'
    found = [ghPr(5, 'feat/app', mergedAt), ghPr(9, 'feat/api', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      {
        title: 'primary repo removed',
        status: 'review',
        repoId: app.id,
        branch: 'feat/app',
        prNumber: 5,
        repos: [
          { repoId: app.id, branch: 'feat/app', prNumber: 5 },
          { repoId: api.id, branch: 'feat/api', prNumber: 9 },
        ],
      },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.deleteRepo(app.id, HUMAN)
    expect(row(t.id).repoId).toBe(api.id)
    expect(row(t.id).prNumber).toBe(9)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when a secondary repo whose PR is merged is removed', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const api = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: `/r/${pid}-api`, githubRepo: 'acme/api' })
      .returning()
      .get()
    const mergedAt = '2026-10-07T12:00:00Z'
    found = [ghPr(5, 'feat/api', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      {
        title: 'secondary repo removed',
        status: 'review',
        repoId: app.id,
        branch: 'feat/app',
        repos: [
          { repoId: app.id, branch: 'feat/app' },
          { repoId: api.id, branch: 'feat/api', prNumber: 5 },
        ],
      },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.deleteRepo(api.id, HUMAN)
    expect(row(t.id).repoId).toBe(app.id)
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when a secondary repo whose PR is merged moves to another project', async () => {
    const pid = newProject()
    const other = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const api = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: `/r/${pid}-api`, githubRepo: 'acme/api' })
      .returning()
      .get()
    const mergedAt = '2026-10-07T12:00:00Z'
    found = [ghPr(5, 'feat/api', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      {
        title: 'secondary repo moved',
        status: 'review',
        repoId: app.id,
        branch: 'feat/app',
        repos: [
          { repoId: app.id, branch: 'feat/app' },
          { repoId: api.id, branch: 'feat/api', prNumber: 5 },
        ],
      },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.updateRepo(api.id, { projectId: other }, HUMAN)
    expect(row(t.id).repoId).toBe(app.id)
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })
})

describe('the merge time of a repo-less ticket when its first repo leaves', () => {
  // A ticket with no repo of its own is on the project's first repo (by name), so that repo's PRs are its
  // links, and it must be relinked when that repo is removed or moved.
  const mergedPr = (repoId: number, projectId: number, number: number, headRef: string, mergedAt: string) =>
    dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId,
        repoId,
        number,
        title: `pr ${number}`,
        url: `https://github.com/acme/app/pull/${number}`,
        author: HUMAN,
        headRef,
        baseRef: 'main',
        headSha: 'a1b2c3',
        updatedAt: mergedAt,
        fetchedAt: mergedAt,
        open: false,
        mergedAt,
      })
      .run()

  // A ticket with no repo: the state a removed repo leaves behind (its link goes with the repo, and so does
  // the ticket's repo id).
  const repoLess = (pid: number, title: string, branch: string) => {
    const t = features.createTicket(pid, { title, status: 'review', branch }, HUMAN)
    dbm.db.delete(dbm.schema.ticketRepos).where(eq(dbm.schema.ticketRepos.ticketId, t.id)).run()
    dbm.db.update(dbm.schema.tickets).set({ repoId: null }).where(eq(dbm.schema.tickets.id, t.id)).run()
    return t
  }

  it('is cleared when the removed repo is the first repo the ticket has no repo of its own on', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const mergedAt = '2026-10-07T12:00:00Z'
    const t = repoLess(pid, 'repo-less on the first repo', 'feat/x')
    found = [ghPr(5, 'feat/x', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.deleteRepo(app.id, HUMAN)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when the first repo the ticket has no repo of its own on moves to another project', async () => {
    const pid = newProject()
    const other = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const mergedAt = '2026-10-07T12:00:00Z'
    const t = repoLess(pid, 'repo-less, its repo moved', 'feat/x')
    found = [ghPr(5, 'feat/x', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.updateRepo(app.id, { projectId: other }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared when the repo it fell back to is removed after the ticket lost its own repo', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    // `app` sorts first, so it is the project's first repo; `web` is the one it falls back to.
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const web = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'web', repoPath: `/r/${pid}-web`, githubRepo: 'acme/web' })
      .returning()
      .get()
    const mergedAt = '2026-10-08T12:00:00Z'
    found = [ghPr(9, 'feat/z', mergedAt)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'chained removals', status: 'review', repoId: app.id, branch: 'feat/z' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.deleteRepo(app.id, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).mergedAt).toBe(mergedAt)
    await repos.deleteRepo(web.id, HUMAN)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('is cleared with its PR number when its only repo is removed and a same-numbered PR is merged on the fallback repo', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const api = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: `/r/${pid}-api`, githubRepo: 'acme/api' })
      .returning()
      .get()
    const mergedAt = '2026-10-07T12:00:00Z'
    const t = features.createTicket(
      pid,
      { title: 'only repo removed', status: 'review', repoId: app.id, branch: 'feat/app', prNumber: 5 },
      HUMAN,
    )
    mergedPr(app.id, pid, 5, 'feat/app', mergedAt)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    // The fallback repo's own PR 5 was merged later: it would stamp the ticket if the number were kept.
    mergedPr(api.id, pid, 5, 'feat/api', '2026-10-20T12:00:00Z')
    await repos.deleteRepo(app.id, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  it('loses its PR number when the first repo it has no repo of its own on is removed', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    // `app` sorts first, so it is the project's first repo; `web` holds an unrelated PR 5 merged later.
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const mergedAt = '2026-10-07T12:00:00Z'
    const t = repoLess(pid, 'repo-less, PR number on the removed repo', 'feat/x')
    const web = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'web', repoPath: `/r/${pid}-web`, githubRepo: 'acme/web' })
      .returning()
      .get()
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 5 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    mergedPr(app.id, pid, 5, 'feat/x', mergedAt)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    mergedPr(web.id, pid, 5, 'feat/web', '2026-10-20T12:00:00Z')
    await repos.deleteRepo(app.id, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  it('loses its PR number when the first repo it has no repo of its own on moves to another project', async () => {
    const pid = newProject()
    const other = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    // `app` sorts first, so it is the project's first repo; `web` holds an unrelated PR 5 merged later.
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const mergedAt = '2026-10-07T12:00:00Z'
    const t = repoLess(pid, 'repo-less, its repo moved with PR number', 'feat/x')
    const web = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'web', repoPath: `/r/${pid}-web`, githubRepo: 'acme/web' })
      .returning()
      .get()
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 5 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    mergedPr(app.id, pid, 5, 'feat/x', mergedAt)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe(mergedAt)
    mergedPr(web.id, pid, 5, 'feat/web', '2026-10-20T12:00:00Z')
    await repos.updateRepo(app.id, { projectId: other }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  // A repo-less ticket on PR 5 of the project's first repo, `app`, merged on its branch.
  const repoLessOnPr5 = (pid: number) => {
    const app = dbm.db.select().from(dbm.schema.repos).where(eq(dbm.schema.repos.projectId, pid)).get()!
    const t = repoLess(pid, 'repo-less, the first repo changes', 'feat/x')
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 5 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    mergedPr(app.id, pid, 5, 'feat/x', '2026-10-07T12:00:00Z')
    return { app, t }
  }

  it('is cleared with its PR number when a rename makes another repo the first, whose PR 5 is merged on another branch', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const { app, t } = repoLessOnPr5(pid)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe('2026-10-07T12:00:00Z')
    const web = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'web', repoPath: `/r/${pid}-web`, githubRepo: 'acme/web' })
      .returning()
      .get()
    mergedPr(web.id, pid, 5, 'feat/web', '2026-10-20T12:00:00Z')
    // `web` sorts before `zz-app`: the ticket follows it.
    await repos.updateRepo(app.id, { name: 'zz-app' }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  it('is cleared with its PR number when an added repo sorts first, and a PR 5 merged there later does not stamp it', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const { t } = repoLessOnPr5(pid)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe('2026-10-07T12:00:00Z')
    const checkout = fs.mkdtempSync(path.join(tmp, 'checkout-'))
    fs.mkdirSync(path.join(checkout, '.git'))
    // `aa` sorts before `app`: the ticket follows it.
    const aa = await repos.createRepo({ projectId: pid, name: 'aa', repoPath: checkout }, HUMAN)
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
    mergedPr(aa.id, pid, 5, 'feat/aa', '2026-10-20T12:00:00Z')
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  it('keeps its PR number when a rename keeps the order of the first repo', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    const { app, t } = repoLessOnPr5(pid)
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe('2026-10-07T12:00:00Z')
    const web = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: pid, name: 'web', repoPath: `/r/${pid}-web`, githubRepo: 'acme/web' })
      .returning()
      .get()
    mergedPr(web.id, pid, 5, 'feat/web', '2026-10-20T12:00:00Z')
    // `apps` still sorts before `web`: the first repo is the same.
    await repos.updateRepo(app.id, { name: 'apps' }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBe(5)
    expect(row(t.id).mergedAt).toBe('2026-10-07T12:00:00Z')
  })

  it('is cleared with its PR number when a repo moved in from another project sorts first there, and the PR 5 it brings does not stamp it', async () => {
    const source = newProject()
    const prs = await import('./prs')
    const repos = await import('./repos')
    // The destination holds only `zz`: its repo-less ticket is on it, with PR 5 merged on its branch.
    const dest = dbm.db
      .insert(dbm.schema.projects)
      .values({ name: `history-${++projects}` })
      .returning()
      .get().id
    const zz = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: dest, name: 'zz', repoPath: `/r/${dest}-zz`, githubRepo: 'acme/zz' })
      .returning()
      .get()
    const t = repoLess(dest, 'repo-less, a repo moves in and sorts first', 'feat/x')
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 5 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    mergedPr(zz.id, dest, 5, 'feat/x', '2026-10-07T12:00:00Z')
    prs.relinkMergeTime(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, t.id)).get()!,
    )
    expect(row(t.id).mergedAt).toBe('2026-10-07T12:00:00Z')
    // `aa` sorts before `zz`: its PR 5 is merged on another branch, later.
    const aa = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: source, name: 'aa', repoPath: `/r/${source}-aa`, githubRepo: 'acme/aa' })
      .returning()
      .get()
    mergedPr(aa.id, source, 5, 'feat/aa', '2026-10-20T12:00:00Z')
    await repos.updateRepo(aa.id, { projectId: dest }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
    expect(row(t.id).mergedAt).toBeNull()
  })

  it('is cleared when a project with no git side gets a git side, where its repo-less ticket is on the first repo', async () => {
    const pid = newProject()
    const proj = await import('./projects')
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['research'] })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const t = repoLess(pid, 'repo-less, the project gains software', 'feat/x')
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 7 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    proj.updateProject(pid, { kinds: ['software'] }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
  })

  it('keeps its PR number when a project keeps its git side through a kinds change', async () => {
    const pid = newProject()
    const proj = await import('./projects')
    const t = repoLess(pid, 'repo-less, the project keeps software', 'feat/x')
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 7 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    proj.updateProject(pid, { kinds: ['software', 'music'] }, HUMAN)
    expect(row(t.id).prNumber).toBe(7)
  })

  it('is cleared when a repo that sorts first is added to a project with no git side, where it is on no repo', async () => {
    const pid = newProject()
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['research'] })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const repos = await import('./repos')
    const t = repoLess(pid, 'repo-less, no git side', 'feat/x')
    dbm.db.update(dbm.schema.tickets).set({ prNumber: 7 }).where(eq(dbm.schema.tickets.id, t.id)).run()
    const checkout = fs.mkdtempSync(path.join(tmp, 'checkout-'))
    fs.mkdirSync(path.join(checkout, '.git'))
    // `aa` sorts before `app`: the ticket would follow it if the project had a git side.
    await repos.createRepo({ projectId: pid, name: 'aa', repoPath: checkout }, HUMAN)
    expect(row(t.id).repoId).toBeNull()
    expect(row(t.id).prNumber).toBeNull()
  })
})

describe('the branch link: every case of the rule', () => {
  // A branch-only ticket (no PR number) takes a merged PR's time unless an open PR on its branch holds it.
  // A ticket with a PR number takes that PR's time whatever else is on its branch.

  it('an open PR alone holds its branch-only ticket until it merges, then the merge time is stored', async () => {
    const pid = newProject()
    const t = features.createTicket(pid, { title: 'alone', status: 'review', branch: 'feat/alone' }, HUMAN)
    const prs = await import('./prs')
    found = [ghPr(60, 'feat/alone', null)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    const mergedAt = '2026-10-11T10:00:00Z'
    found = [ghPr(60, 'feat/alone', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it.each([
    ['merged first', 'merged', 'open'],
    ['open first', 'open', 'merged'],
  ])(
    'an open and a merged PR on its branch, in one refresh, hold the ticket (%s), and the later merge then stamps it',
    async (_label, first, second) => {
      const pid = newProject()
      const t = features.createTicket(
        pid,
        { title: 'open and merged in one refresh', status: 'review', branch: 'feat/both' },
        HUMAN,
      )
      const prs = await import('./prs')
      const pr = (kind: string) =>
        kind === 'merged' ? ghPr(3, 'feat/both', '2026-10-05T10:00:00Z') : ghPr(12, 'feat/both', null)
      found = [pr(first), pr(second)]
      await prs.refreshPrs(pid)
      expect(row(t.id).mergedAt).toBeNull()
      // The open PR merges later: both are merged now, and the ticket takes the later of the two.
      found = [ghPr(3, 'feat/both', '2026-10-05T10:00:00Z'), ghPr(12, 'feat/both', '2026-10-12T10:00:00Z')]
      await prs.refreshPrs(pid)
      expect(row(t.id).mergedAt).toBe('2026-10-12T10:00:00Z')
      found = []
    },
  )

  it('a merged PR that leaves the queue while another PR on its branch is still listed open does not stamp', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'left while held', status: 'review', branch: 'feat/held' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/held', null), ghPr(12, 'feat/held', null)]
    await prs.refreshPrs(pid)
    found = [ghPr(12, 'feat/held', null)]
    goneBy = { 3: { state: 'MERGED', mergedAt: '2026-10-05T10:00:00Z' } }
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
    goneBy = {}
  })

  it.each([
    ['the listed one is the later', '2026-10-06T10:00:00Z', '2026-10-05T10:00:00Z'],
    ['the one that left the queue is the later', '2026-10-05T10:00:00Z', '2026-10-06T10:00:00Z'],
  ])(
    'one PR on its branch merged and listed, one that left the queue merged, in one refresh: %s',
    async (_label, listedAt, goneAt) => {
      const pid = newProject()
      const t = features.createTicket(
        pid,
        { title: 'listed and gone in one refresh', status: 'review', branch: 'feat/split' },
        HUMAN,
      )
      const prs = await import('./prs')
      found = [ghPr(5, 'feat/split', null), ghPr(6, 'feat/split', null)]
      await prs.refreshPrs(pid)
      found = [ghPr(5, 'feat/split', listedAt)]
      goneBy = { 6: { state: 'MERGED', mergedAt: goneAt } }
      await prs.refreshPrs(pid)
      expect(row(t.id).mergedAt).toBe(Date.parse(listedAt) > Date.parse(goneAt) ? listedAt : goneAt)
      found = []
      goneBy = {}
    },
  )

  it('a PR number linked later takes the merge time of its merged PR, while an open PR holds the branch', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    const mergedAt = '2026-10-05T10:00:00Z'
    found = [ghPr(3, 'feat/later', mergedAt), ghPr(12, 'feat/later', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'linked by number later', status: 'review', branch: 'feat/later' },
      HUMAN,
    )
    expect(row(t.id).mergedAt).toBeNull()
    features.updateTicket(t.id, { prNumber: 3 }, HUMAN)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('a PR number linked later to the open PR on its branch takes its merge time when it merges', async () => {
    const pid = newProject()
    const prs = await import('./prs')
    found = [ghPr(12, 'feat/open-link', null)]
    await prs.refreshPrs(pid)
    const t = features.createTicket(
      pid,
      { title: 'linked to the open PR', status: 'review', branch: 'feat/open-link' },
      HUMAN,
    )
    features.updateTicket(t.id, { prNumber: 12 }, HUMAN)
    expect(row(t.id).mergedAt).toBeNull()
    const mergedAt = '2026-10-12T10:00:00Z'
    found = [ghPr(12, 'feat/open-link', mergedAt)]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe(mergedAt)
    found = []
  })

  it('a PR GitHub cannot read, left the queue while open, keeps its branch held: no merge time for the sibling', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'unreadable open PR', status: 'review', branch: 'feat/unread' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(3, 'feat/unread', '2026-10-05T10:00:00Z'), ghPr(12, 'feat/unread', null)]
    await prs.refreshPrs(pid)
    found = [ghPr(3, 'feat/unread', '2026-10-05T10:00:00Z')]
    goneBy = {}
    gone = null
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBeNull()
    found = []
  })

  it('a held PR that GitHub later reports closed releases its branch, so a merge on it stamps the ticket', async () => {
    const pid = newProject()
    const t = features.createTicket(
      pid,
      { title: 'held, then closed, then the branch merges', status: 'review', branch: 'feat/c3' },
      HUMAN,
    )
    const prs = await import('./prs')
    found = [ghPr(12, 'feat/c3', null)]
    await prs.refreshPrs(pid)
    // Dropped from the lists while GitHub still reports it open: it holds the branch.
    found = []
    goneBy = { 12: { state: 'OPEN', mergedAt: null } }
    await prs.refreshPrs(pid)
    // Later GitHub says it was closed unmerged: the held row is asked again, so the branch is released.
    goneBy = { 12: { state: 'CLOSED', mergedAt: null } }
    await prs.refreshPrs(pid)
    // Another PR on the branch merges: the ticket takes its merge time.
    goneBy = {}
    found = [ghPr(3, 'feat/c3', '2026-10-05T10:00:00Z')]
    await prs.refreshPrs(pid)
    expect(row(t.id).mergedAt).toBe('2026-10-05T10:00:00Z')
    found = []
    goneBy = {}
  })
})

describe('a ticket with no history', () => {
  it('reads everywhere: no events at all, or only stage rows from before who and how were kept', async () => {
    const pid = newProject()
    const bare = features.createTicket(pid, { title: 'bare' }, HUMAN)
    dbm.db.delete(dbm.schema.ticketEvents).where(eq(dbm.schema.ticketEvents.ticketId, bare.id)).run()
    const old = features.createTicket(pid, { title: 'old' }, HUMAN)
    dbm.db.delete(dbm.schema.ticketEvents).where(eq(dbm.schema.ticketEvents.ticketId, old.id)).run()
    // The shape a stage row had before: the board's, with no who and no how.
    dbm.db
      .insert(dbm.schema.ticketEvents)
      .values({
        ticketId: old.id,
        projectId: pid,
        kind: 'stage',
        agent: 'board',
        by: 'board',
        toStage: 'todo',
      })
      .run()
    for (const t of [bare, old]) {
      const view = await tool('get_ticket', { ticketId: t.id })
      expect(view).toMatchObject({ sendBacks: [], sendBackCount: 0, mergedAt: null })
      expect((await call('GET', `/api/tickets/${t.id}`)).status).toBe(200)
      expect((await call('GET', `/api/tickets/${t.id}/events`)).status).toBe(200)
    }
    expect((await tool('get_ticket', { ticketId: bare.id })).stageHistory).toEqual([])
    expect((await tool('get_ticket', { ticketId: old.id })).stageHistory).toMatchObject([
      { from: null, to: 'todo', by: null, how: null },
    ])
    expect((await call('GET', `/api/projects/${pid}/tickets`)).status).toBe(200)
    expect(Array.isArray(await tool('list_tickets', { projectId: pid }))).toBe(true)
  })
})

describe('the texts agents read', () => {
  it('name the history, the send-backs, the merge time and when the approval fields change', async () => {
    const { handleMcp } = await import('./mcp')
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer gate_test',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/list', params: {} }),
      }),
      AGENT,
    )
    const tools = ((await res.json()) as { result: { tools: { name: string; description: string }[] } })
      .result.tools
    const text = (name: string) => tools.find((t) => t.name === name)!.description
    for (const word of [
      'stageHistory',
      'sendBacks',
      'sendBackCount',
      'mergedAt',
      'misread',
      'relayedBy',
      'intentCheck',
      'reviewCheck',
      'how',
    ])
      expect(text('get_ticket')).toContain(word)
    expect(text('relay_send_back')).toContain("the human's words verbatim")
    expect(text('set_send_back_checks')).toContain('not-flagged')
    expect(text('get_ticket')).toMatch(/set whenever the ticket reaches an approved stage/)
    expect(text('get_ticket')).toMatch(/cleared when the approval is taken back/)
    // A human's move is stored, and named to agents, as drag: never as human.
    expect(text('get_ticket')).toMatch(/how: drag \(the human's move\)/)
    expect(text('get_ticket')).not.toMatch(/how: human/)
    expect(fs.readFileSync(path.join(import.meta.dirname, 'kindText.ts'), 'utf8')).toMatch(
      /how: drag, verdict, agent or board/,
    )
    expect(text('list_tickets')).toContain('mergedAt')
    expect(text('update_ticket')).toContain('stageHistory')
    const agentsMd = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'AGENTS.md'), 'utf8')
    expect(agentsMd.replace(/\s+/g, ' ')).toContain(
      '`approvedBy` are set whenever a ticket reaches an approved stage',
    )
  })
})
