import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { desc, eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { ChartView } from './decisionCharts'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-charts-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'

let dbm: typeof import('#/db')
let features: typeof import('./features')
let resume: typeof import('./resume')
let serve: (request: Request) => Promise<Response>
let projectId: number
let filesProject: number

beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  resume = await import('./resume')
  const { admit, rememberActor } = await import('./auth')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
    api.handle(request, actor),
  )
  serve = async (request) => {
    const admission = await admit(request, new URL(request.url).pathname)
    if (admission.kind !== 'actor') throw new Error(`not let in: ${admission.kind}`)
    rememberActor(request, admission.caller)
    return handle({ request, actor: admission.actor })
  }
  const { createProject } = await import('./projects')
  projectId = createProject({ name: 'Shop' } as never, 'me').id
  addRepo(projectId)
  filesProject = createProject({ name: 'Book', kinds: ['writing'] } as never, 'me').id
}, 60_000)

/** A software project's tickets are on a repo of it. */
const addRepo = (id: number) =>
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: id, name: 'shop', repoPath: path.join(tmp, `repo-${id}`), githubRepo: '' })
    .run()

type As = 'human' | 'agent' | 'orchestrator'
async function call(method: string, url: string, body?: unknown, as: As = 'human', name = 'me') {
  const res = await serve(
    new Request(`http://localhost:47101${url}`, {
      method,
      headers: {
        host: 'localhost:47101',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        'x-test-actor': `${as}:${name}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  const text = await res.text()
  let parsed: any = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // Markdown, not JSON.
  }
  return { status: res.status, body: parsed }
}
const agent = (method: string, url: string, body?: unknown, name = 'claude') =>
  call(method, url, body, 'agent', name)

async function tool(name: string, args: Record<string, unknown>, actor = 'claude', url = '/api/mcp') {
  const res = await serve(
    new Request(`http://localhost:47101${url}`, {
      method: 'POST',
      headers: {
        host: 'localhost:47101',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-test-actor': `orchestrator:${actor}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
  )
  const { result } = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
  const text = result.content[0]!.text
  return { error: result.isError ? text : null, data: result.isError ? null : JSON.parse(text) }
}

let ticket: number
const newTicket = (status = 'todo', project = projectId, parentId?: number) =>
  features.createTicket(project, { title: 'Export a report', body: 'As a PDF.', status, parentId }, 'claude')
    .id
beforeEach(() => {
  ticket = newTicket()
})
afterEach(() => resume.setResumeRunner(null))

const BOXES = ['Press Export', { title: 'Is it right?', no: 'Correct it' }, 'The file is there']
const chartUrl = (id = ticket) => `/api/tickets/${id}/chart`
const read = async (id = ticket) => (await call('GET', chartUrl(id))).body.chart as ChartView
const plain = (c: ChartView) =>
  c.boxes.map((b) => ({
    id: b.id,
    title: b.title,
    ...(b.no ? { no: { id: b.no.id, title: b.no.title } } : {}),
  }))
const draw = (id = ticket, more: Record<string, unknown> = {}) =>
  agent('PUT', chartUrl(id), { boxes: BOXES, ...more })
const rename = (c: ChartView, at: number, title: string) =>
  plain(c).map((b, i) => (i === at ? { ...b, title } : b))
const statusOf = (id = ticket) => features.getTicket(id).status
const posts = (id = ticket) =>
  dbm.db
    .select()
    .from(dbm.schema.updates)
    .where(eq(dbm.schema.updates.ticketId, id))
    .orderBy(desc(dbm.schema.updates.id))
    .all()
const preview = (id = ticket) =>
  features.addWorkspace(id, { name: 'wt', path: tmp, previewUrl: 'http://localhost:47999' }, 'claude')
const approve = async (id = ticket) => {
  const c = await read(id)
  return call('PUT', `${chartUrl(id)}/approval`, { approved: true, version: c.version, draftAt: c.draft.at })
}
/** A ticket with a chart whose UI draft is ready. */
async function ready(id = ticket) {
  await draw(id)
  preview(id)
  await agent('POST', `/api/tickets/${id}/ui-draft/start`)
  const done = await agent('PUT', `/api/tickets/${id}/ui-draft`, {
    state: 'ready',
    version: 1,
    page: '/export',
  })
  expect(done.status, JSON.stringify(done.body)).toBe(200)
}
const needs = async () => (await call('GET', `/api/summary?projectId=${projectId}`)).body.projects[0].needsYou
const event = (body: Record<string, unknown>, id = ticket) =>
  agent('POST', `/api/projects/${projectId}/tickets/${id}/events`, body)

describe('a chart, written and changed', () => {
  it('is saved in one call, with the next step said, and is on the ticket', async () => {
    const { status, body } = await draw()
    expect(status).toBe(200)
    expect(body.next).toContain(
      `Call start_ui_draft on the board for ticket ${ticket} (project ${projectId})`,
    )
    const c = (await call('GET', `/api/tickets/${ticket}`)).body.chart as ChartView
    expect(c).toMatchObject({ version: 1, screen: true, approval: { state: 'open' }, held: true })
    expect(c.boxes.map((b) => [b.title, b.no?.title ?? null, b.mark])).toEqual([
      ['Press Export', null, null],
      ['Is it right?', 'Correct it', null],
      ['The file is there', null, null],
    ])
  })

  it('is refused past its limits, in words that tell the agent to say it more simply', async () => {
    const many = await tool('set_chart', {
      ticketId: ticket,
      boxes: Array.from({ length: 11 }, (_, i) => `Step ${i}`),
    })
    expect(many.error).toMatch(/at most 10 boxes.*more simply/)
    const long = await tool('set_chart', { ticketId: ticket, boxes: ['Go', 'x'.repeat(51)] })
    expect(long.error).toMatch(/at most 50 characters.*more simply/)
    expect(await read()).toBeNull()
  })

  it('keeps the boxes an agent sends back by title alone, and marks the rest once the person has looked', async () => {
    await draw()
    const before = await read()
    await call('POST', `${chartUrl()}/seen`, { version: 1 })
    await agent('PUT', chartUrl(), {
      version: 1,
      boxes: ['Press Export', 'Pick a format', BOXES[1], 'The file is there'],
    })
    const c = await read()
    expect(c.boxes.map((b) => b.id)).toEqual([
      before.boxes[0]!.id,
      c.boxes[1]!.id,
      before.boxes[1]!.id,
      before.boxes[2]!.id,
    ])
    expect(c.boxes.map((b) => b.mark?.kind ?? null)).toEqual([null, 'new', null, null])
    await call('POST', `${chartUrl()}/seen`, { version: 2 })
    expect((await read()).boxes.every((b) => b.mark === null)).toBe(true)
  })

  it('loses nothing when the person and an agent change it at once', async () => {
    await draw()
    const c = await read()
    await call('PUT', chartUrl(), { version: 1, boxes: rename(c, 0, 'Click Export') })
    const theirs = await agent('PUT', chartUrl(), { version: 1, boxes: rename(c, 2, 'The PDF is there') })
    expect(theirs.status).toBe(200)
    expect((await read()).boxes.map((b) => b.title)).toEqual([
      'Click Export',
      'Is it right?',
      'The PDF is there',
    ])
  })

  it('refuses a change that would undo the other one, and says what is there now', async () => {
    await draw()
    const c = await read()
    await call('PUT', chartUrl(), { version: 1, boxes: rename(c, 0, 'Click Export') })
    const clash = await agent('PUT', chartUrl(), { version: 1, boxes: rename(c, 0, 'Tap Export') })
    expect(clash).toMatchObject({ status: 409, body: { code: 'changed-meanwhile' } })
    expect(clash.body.error).toMatch(/me changed the chart meanwhile.*Click Export/)
    const blind = await agent('PUT', chartUrl(), { boxes: BOXES })
    expect(blind).toMatchObject({ status: 409, body: { code: 'changed-meanwhile' } })
    expect((await read()).boxes[0]!.title).toBe('Click Export')
  })

  it("takes back the person's own last changes, one by one, and leaves an agent's in place", async () => {
    await draw()
    expect((await read()).canUndo).toBe(false)
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    await call('PUT', chartUrl(), { version: 2, boxes: rename(await read(), 0, 'Tap Export') })
    await agent('PUT', chartUrl(), { version: 3, boxes: rename(await read(), 2, 'The PDF is there') })
    const once = (await call('POST', `${chartUrl()}/undo`)).body.chart as ChartView
    expect(once.boxes.map((b) => b.title)).toEqual(['Click Export', 'Is it right?', 'The PDF is there'])
    const twice = (await call('POST', `${chartUrl()}/undo`)).body.chart as ChartView
    expect(twice.boxes[0]!.title).toBe('Press Export')
    expect(twice.canUndo).toBe(false)
    expect((await call('POST', `${chartUrl()}/undo`)).status).toBe(409)
  })

  it('keeps the boxes two agents add at once under one id of their own', async () => {
    await draw()
    const c = plain(await read())
    const more = (title: string) => [c[0]!, { id: 'new', title }, ...c.slice(1)]
    expect((await agent('PUT', chartUrl(), { version: 1, boxes: more('Pick a format') })).status).toBe(200)
    expect(
      (await agent('PUT', chartUrl(), { version: 1, boxes: more('Pick the dates') }, 'other')).status,
    ).toBe(200)
    expect((await read()).boxes.map((b) => b.title)).toEqual(
      expect.arrayContaining(['Pick a format', 'Pick the dates']),
    )
  })

  it('says who changed what', async () => {
    await draw()
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    const { data } = await tool('get_chart', { ticketId: ticket })
    expect(data.changes.map((c: any) => [c.version, c.by, c.kind, c.what])).toEqual([
      [2, 'me', 'changed', '- Changed: Press Export → Click Export'],
      [1, 'claude', 'made', ''],
    ])
    expect(data.text).toContain('2. Is it right? No: Correct it')
  })

  it("is the ticket's, not a lane's, and stays as it is once the ticket is finished", async () => {
    const lane = newTicket('todo', projectId, ticket)
    expect((await draw(lane)).body.error).toMatch(`its chart is the one of #${ticket}`)
    await draw()
    expect((await tool('get_chart', { ticketId: lane })).data.ticketId).toBe(ticket)
    features.updateTicket(ticket, { status: 'done' }, 'me')
    expect((await agent('PUT', chartUrl(), { version: 1, boxes: ['A', 'B'] })).status).toBe(409)
    expect((await read()).boxes).toHaveLength(3)
  })
})

describe('the UI draft', () => {
  it('gives the agent all it needs in one answer, and is being made from then on', async () => {
    await draw()
    await tool('set_project_map', { projectId, body: 'Pages: src/routes' })
    const { data } = await tool('start_ui_draft', { ticketId: ticket }, 'drafter')
    for (const part of ['# UI draft: the steps', 'As a PDF.', '1. Press Export', 'Pages: src/routes'])
      expect(data.text).toContain(part)
    expect(data.chart.draft).toMatchObject({ state: 'making', by: 'drafter', silent: false })
    expect((await tool('start_ui_draft', { ticketId: ticket }, 'other')).error).toMatch(/drafter is making/)
  })

  it('is not ready without a preview, nor before it follows a chart that changed meanwhile', async () => {
    await draw()
    await tool('start_ui_draft', { ticketId: ticket })
    const report = (version: number) => tool('report_ui_draft', { ticketId: ticket, state: 'ready', version })
    expect((await report(1)).error).toMatch(/no preview/)
    preview()
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    expect((await report(1)).error).toMatch(/Press Export → Click Export/)
    expect((await read()).draft.state).toBe('making')
    expect((await report(2)).error).toBeNull()
    expect((await read()).draft).toMatchObject({ state: 'ready', version: 2 })
  })

  it('says why it failed, and takes no address that is not one', async () => {
    await ready()
    const bad = await tool('report_ui_draft', {
      ticketId: ticket,
      state: 'ready',
      version: 1,
      page: 'javascript:alert(1)',
    })
    expect(bad.error).toMatch(/page is a path/)
    const broken = await tool('report_ui_draft', {
      ticketId: ticket,
      state: 'ready',
      version: 1,
      page: 'http://localhost:<port>/projects/1',
    })
    expect(broken.error).toMatch(/page is a path/)
    expect((await tool('report_ui_draft', { ticketId: ticket, state: 'failed' })).error).toMatch(/say why/)
    await tool('report_ui_draft', { ticketId: ticket, state: 'failed', reason: 'The preview did not start.' })
    expect((await read()).draft).toMatchObject({ state: 'failed', reason: 'The preview did not start.' })
  })

  it('is not there on a ticket that changes no screen, nor in a project without software', async () => {
    const none = await draw(ticket, { screen: false })
    expect(none.body.next).toMatch(/the person reads the chart/)
    expect((await approve()).status).toBe(200)
    const book = newTicket('todo', filesProject)
    await draw(book)
    expect((await read(book)).screen).toBe(false)
    expect((await agent('POST', `/api/tickets/${book}/ui-draft/start`)).status).toBe(400)
  })

  it('can be left out by the person, and asked for again', async () => {
    await draw()
    expect((await approve()).body.code).toBe('draft-not-ready')
    expect((await agent('POST', `${chartUrl()}/skip-draft`)).status).toBe(403)
    await call('POST', `${chartUrl()}/skip-draft`)
    expect((await approve()).status).toBe(200)
    await call('POST', `${chartUrl()}/ask`, { for: 'draft' })
    expect(await read()).toMatchObject({
      screen: true,
      asked: { for: 'draft' },
      approval: { state: 'again' },
    })
  })
})

/** Puts a time of the ticket's chart an hour back. */
const old = (field: 'draftAt' | 'askedAt') =>
  dbm.db
    .update(dbm.schema.ticketCharts)
    .set({ [field]: new Date(Date.now() - 3_600_000).toISOString() })
    .where(eq(dbm.schema.ticketCharts.ticketId, ticket))
    .run()

describe('an agent that says nothing any more', () => {
  it('is told apart from one at work, for a draft being made and for an ask', async () => {
    await call('POST', `${chartUrl()}/ask`, { for: 'chart' })
    expect((await read()).asked!.silent).toBe(false)
    old('askedAt')
    expect((await read()).asked!.silent).toBe(true)
    await draw()
    await agent('POST', `/api/tickets/${ticket}/ui-draft/start`)
    old('draftAt')
    expect((await read()).draft.silent).toBe(true)
    await event({ kind: 'heartbeat' })
    expect((await read()).draft.silent).toBe(false)
  })
})

describe('the approval', () => {
  it('is never an agent’s, over REST or MCP', async () => {
    await ready()
    const c = await read()
    const body = { approved: true, version: c.version, draftAt: c.draft.at }
    expect((await agent('PUT', `${chartUrl()}/approval`, body)).status).toBe(403)
    expect((await call('PUT', `${chartUrl()}/approval`, body, 'orchestrator')).status).toBe(403)
    expect((await agent('POST', `${chartUrl()}/seen`, { version: 1 })).status).toBe(403)
    expect((await agent('POST', `${chartUrl()}/ask`, { for: 'draft' })).status).toBe(403)
    expect((await read()).approval.state).toBe('open')
  })

  it('is of what the person had on the screen, not of what came since', async () => {
    await ready()
    const c = await read()
    await agent('PUT', chartUrl(), { version: 1, boxes: rename(c, 0, 'Tap Export') })
    const late = await call('PUT', `${chartUrl()}/approval`, {
      approved: true,
      version: 1,
      draftAt: c.draft.at,
    })
    expect(late).toMatchObject({ status: 409, body: { code: 'changed-meanwhile' } })
  })

  it('is asked again after any change, which the agent is told once', async () => {
    await ready()
    await approve()
    expect((await read()).approval).toMatchObject({ state: 'approved', by: 'me' })
    expect(posts()[0]).toMatchObject({ author: 'me', tab: 'agents' })
    expect(posts()[0]!.body).toMatch(/^Approved the decision chart and its UI draft/)
    const before = posts().length
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    await call('PUT', chartUrl(), { version: 2, boxes: rename(await read(), 0, 'Tap Export') })
    expect((await read()).approval.state).toBe('again')
    expect(posts()).toHaveLength(before + 1)
    expect((await tool('get_chart', { ticketId: ticket })).data.sinceApproval).toBe(
      '- Changed: Press Export → Tap Export',
    )
    await approve()
    expect(posts()[0]!.body).toContain('- Changed: Press Export → Tap Export')
  })

  it('reaches the inbox of the agent that holds the ticket, whoever changed the chart', async () => {
    await ready()
    features.claimTicket(ticket, 'builder-b')
    await approve()
    const inbox = async () =>
      (await agent('GET', `/api/projects/${projectId}/inbox`, undefined, 'builder-b')).body
    expect((await inbox()).threads.map((t: any) => t.ticketId)).toContain(ticket)
    await agent('POST', `/api/tickets/${ticket}/updates`, { body: 'On it.' }, 'builder-b')
    await agent('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Tap Export') }, 'claude')
    expect((await inbox()).threads.map((t: any) => t.ticketId)).toContain(ticket)
  })

  it('can be taken back', async () => {
    await ready()
    await approve()
    await call('PUT', `${chartUrl()}/approval`, { approved: false })
    expect(await read()).toMatchObject({ approval: { state: 'open' }, held: true })
  })

  it('shows under Needs you until it is there, and again after a change, but not on a finished ticket', async () => {
    await draw()
    const mine = async () => (await needs()).charts.find((c: any) => c.ticketId === ticket)
    expect(await mine()).toMatchObject({ again: false, ready: false, draft: 'none' })
    const { total } = await needs()
    preview()
    await tool('start_ui_draft', { ticketId: ticket })
    await tool('report_ui_draft', { ticketId: ticket, state: 'ready', version: 1 })
    expect(await mine()).toMatchObject({ ready: true })
    await approve()
    expect(await mine()).toBeUndefined()
    expect((await needs()).total).toBe(total - 1)
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    expect(await mine()).toMatchObject({ again: true })
    features.updateTicket(ticket, { status: 'cancelled' }, 'me')
    expect(await mine()).toBeUndefined()
  })
})

describe('the build waits for the approval', () => {
  const workflow = async (id = ticket) =>
    (await call('GET', `/api/projects/${projectId}/workflow/effective?ticketId=${id}`)).body.text as string

  it('is not started before it, by a span or a hand-off, on the ticket or a lane, and is after it', async () => {
    const lane = newTicket('todo', projectId, ticket)
    await ready()
    for (const id of [ticket, lane]) {
      expect(await event({ kind: 'span_start', phase: 'Build' }, id)).toMatchObject({
        status: 409,
        body: { code: 'chart-not-approved' },
      })
      expect((await event({ kind: 'handoff', to: 'claude/builder-2' }, id)).status).toBe(409)
    }
    expect((await event({ kind: 'span_start', phase: 'draft' })).status).toBeLessThan(300)
    expect(await workflow()).toMatch(/Run no step after Read and claim\. Move the ticket to blocked/)
    await approve()
    expect((await event({ kind: 'span_start', phase: 'build' }, lane)).status).toBeLessThan(300)
    const text = await workflow()
    expect(text).toMatch(/approved by the person/)
    expect(text).toContain('1. Press Export')
    expect(text).toMatch(/from the UI draft/)
  })

  it('names the UI draft while nobody has made it', async () => {
    await draw()
    expect(await workflow()).toMatch(/Its UI draft is still to be made: `start_ui_draft`/)
  })

  it('never holds a ticket without a chart, only asked for one, or being built already', async () => {
    const bare = await workflow()
    expect(bare).not.toMatch(/decision chart waits|approved by the person/)
    await call('POST', `${chartUrl()}/ask`, { for: 'chart' })
    expect(await workflow()).toBe(bare)
    expect((await event({ kind: 'span_start', phase: 'build' })).status).toBeLessThan(300)
    await draw()
    expect((await read()).held).toBe(false)
    expect((await event({ kind: 'handoff', to: 'builder' })).status).toBeLessThan(300)
    expect(await workflow()).toMatch(/already being built/)
  })

  it('is not held again once it began, when an approved chart changes', async () => {
    await ready()
    await approve()
    await event({ kind: 'span_start', phase: 'build' })
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    expect(await read()).toMatchObject({ approval: { state: 'again' }, held: false })
    expect((await event({ kind: 'span_start', phase: 'build', round: 2 })).status).toBeLessThan(300)
  })

  it('is held again when the person takes the approval back, also while it is being built', async () => {
    ticket = newTicket('in_progress')
    await ready()
    await approve()
    await event({ kind: 'span_start', phase: 'build' })
    await call('PUT', `${chartUrl()}/approval`, { approved: false })
    expect(await read()).toMatchObject({ approval: { state: 'open' }, held: true })
    expect(statusOf()).toBe('blocked')
    expect((await event({ kind: 'span_start', phase: 'build', round: 2 })).status).toBe(409)
    expect(await workflow()).toMatch(/Run no step after Read and claim/)
    await approve()
    expect((await read()).held).toBe(false)
  })

  it('is held on a ticket that was finished, reopened and given another chart', async () => {
    await ready()
    await approve()
    await event({ kind: 'span_start', phase: 'build' })
    await call('PATCH', `/api/tickets/${ticket}`, { status: 'done' })
    await call('PATCH', `/api/tickets/${ticket}`, { status: 'todo' })
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    expect((await read()).held).toBe(true)
    await approve()
    await event({ kind: 'span_start', phase: 'build' })
    await call('PUT', chartUrl(), { version: 2, boxes: rename(await read(), 0, 'Tap Export') })
    expect((await read()).held).toBe(false)
  })

  it('is not lost by making the ticket a lane of another', async () => {
    await ready()
    const other = newTicket()
    const merge = () =>
      agent('POST', `/api/projects/${projectId}/tickets/merge`, { ticketIds: [ticket], parentId: other })
    expect(await merge()).toMatchObject({ status: 409, body: { code: 'chart-not-approved' } })
    expect(features.getTicket(ticket).parentId).toBeNull()
    await approve()
    expect((await merge()).status).toBeLessThan(300)
    expect((await needs()).charts.map((c: any) => c.ticketId)).not.toContain(ticket)
  })

  it('puts a ticket in work into blocked while it waits, and back once approved', async () => {
    ticket = newTicket('in_progress')
    await ready()
    expect(statusOf()).toBe('blocked')
    await approve()
    expect(statusOf()).toBe('in_progress')
  })
})

describe('an agent started by the board', () => {
  const runs: { prompt: string }[] = []
  const runner = (pid: number | undefined, exited: Promise<number> = Promise.resolve(0)) =>
    resume.setResumeRunner({
      spawn: (s: { stdin: string }) => {
        runs.push({ prompt: s.stdin })
        return { pid, exited }
      },
      alive: () => false,
      identity: () => null,
      kill: () => {},
    } as never)
  const command = (resumeCommand: string) =>
    dbm.db
      .update(dbm.schema.projects)
      .set({ resumeCommand })
      .where(eq(dbm.schema.projects.id, projectId))
      .run()
  beforeEach(() => {
    runs.length = 0
    command('run-agent')
  })
  afterEach(() => command(''))

  it('is said to come only where the board starts one', async () => {
    await draw()
    // No folder on this machine to run it in, then one, then resuming off.
    expect((await read()).starts).toBe(false)
    preview()
    expect(await read()).toMatchObject({ starts: true, building: false })
    command('')
    expect((await read()).starts).toBe(false)
    ticket = newTicket()
    await event({ kind: 'span_start', phase: 'build' })
    await draw()
    expect((await read()).building).toBe(true)
  })

  it('draws a chart that was asked for, and does nothing else', async () => {
    preview()
    runner(4242)
    await call('POST', `${chartUrl()}/ask`, { for: 'chart' })
    expect(runs).toHaveLength(1)
    expect(runs[0]!.prompt).toMatch(/get_job_steps with job "chart"/)
    expect(runs[0]!.prompt).not.toMatch(/continuing work/)
    expect(statusOf()).toBe('todo')
    expect((await read()).asked).toMatchObject({ for: 'chart', by: 'me', silent: false })
    await draw()
    expect((await read()).asked).toBeNull()
  })

  it('that could not start is said on the chart, and the ticket stays where it was', async () => {
    preview()
    runner(undefined)
    await call('POST', `${chartUrl()}/ask`, { for: 'chart' })
    expect(await read()).toMatchObject({ asked: null, askError: 'the command could not be started' })
    expect(statusOf()).toBe('todo')
  })

  it('builds an approved ticket that was lined up, from the chart', async () => {
    await ready()
    runner(4242)
    await approve()
    expect(runs).toHaveLength(1)
    expect(runs[0]!.prompt).toMatch(/approved the decision chart and its UI draft/)
    expect(runs[0]!.prompt).toContain('1. Press Export')
    expect(statusOf()).toBe('in_progress')
  })

  it('is not started beside one that builds, when the person changed the chart and approved it again', async () => {
    await ready()
    // The draft was made a while ago; the builder's word is newer than it.
    old('draftAt')
    runner(4242)
    await approve()
    const ended = () => dbm.db.select().from(dbm.schema.ticketResumes).all().at(-1)!.state === 'succeeded'
    await expect.poll(ended).toBe(true)
    runs.length = 0
    await event({ kind: 'span_start', phase: 'build' })
    await call('PUT', chartUrl(), { version: 1, boxes: rename(await read(), 0, 'Click Export') })
    // As the agent that builds, not the one ending its turn as the question was asked.
    dbm.db
      .update(dbm.schema.ticketEvents)
      .set({ at: new Date(Date.now() - 60_000).toISOString() })
      .where(eq(dbm.schema.ticketEvents.ticketId, ticket))
      .run()
    await approve()
    expect(runs).toHaveLength(0)
  })

  it('goes on with a build the person had stopped, though its agent was heard from shortly before', async () => {
    ticket = newTicket('in_progress')
    await ready()
    command('')
    await approve()
    await event({ kind: 'span_start', phase: 'build' })
    await call('PUT', `${chartUrl()}/approval`, { approved: false })
    command('run-agent')
    runner(4242)
    await approve()
    expect(runs).toHaveLength(1)
  })

  it('builds what was approved while the run that made its draft was still ending', async () => {
    await draw()
    preview()
    let ended = (_code: number) => {}
    runner(4242, new Promise((done) => (ended = done)))
    await call('POST', `${chartUrl()}/ask`, { for: 'draft' })
    await agent('POST', `/api/tickets/${ticket}/ui-draft/start`)
    await agent('PUT', `/api/tickets/${ticket}/ui-draft`, { state: 'ready', version: 1 })
    await approve()
    expect(runs).toHaveLength(1)
    ended(0)
    await expect.poll(() => runs.length).toBe(2)
    expect(runs[1]!.prompt).toMatch(/approved the decision chart/)
    expect(statusOf()).toBe('in_progress')
  })

  it('is started again for the same thing by Retry', async () => {
    preview()
    runner(undefined)
    await call('POST', `${chartUrl()}/ask`, { for: 'chart' })
    runner(4242)
    resume.retryResume(ticket)
    expect(runs.at(-1)!.prompt).toMatch(/get_job_steps with job "chart"/)
    expect(statusOf()).toBe('todo')

    ticket = newTicket()
    await ready()
    runner(undefined)
    await approve()
    runner(4242)
    resume.retryResume(ticket)
    expect(runs.at(-1)!.prompt).toMatch(/approved the decision chart/)
    expect(statusOf()).toBe('in_progress')
  })
})

describe("the steps and the project's map", () => {
  it('serves the fixed steps of each job, with the limits filled in', async () => {
    for (const job of ['chart', 'ui-draft', 'project-map']) {
      const { status, body } = await agent('GET', `/api/agent-setup/steps/${job}`)
      expect(status).toBe(200)
      expect(body).toMatch(/^# .*steps\n/)
      expect(body).not.toContain('{{')
      expect((await tool('get_job_steps', { job })).data.steps).toBe(body.trim())
      // Short is the point: an agent reads it in one go.
      expect(body.length).toBeLessThan(2_000)
    }
    expect((await agent('GET', '/api/agent-setup/steps/other')).status).toBe(404)
  })

  it('has the agent make the map when there is none', async () => {
    const other = (await import('./projects')).createProject({ name: 'New shop' } as never, 'me').id
    addRepo(other)
    const id = newTicket('todo', other)
    await draw(id)
    const { body } = await agent('POST', `/api/tickets/${id}/ui-draft/start`)
    expect(body.text).toMatch(/has no map yet: make it first/)
  })

  it('is kept, corrected from the one that was read, and never replaced unseen', async () => {
    const map = `/api/projects/${filesProject}/map`
    expect((await agent('GET', map)).body).toEqual({ body: '', updatedBy: '', updatedAt: null })
    const first = (await agent('PUT', map, { body: 'Texts: chapters/' })).body
    expect(first).toMatchObject({ body: 'Texts: chapters/', updatedBy: 'claude' })
    expect(await agent('PUT', map, { body: 'x' })).toMatchObject({
      status: 409,
      body: { code: 'changed-meanwhile' },
    })
    const second = await call('PUT', map, { body: 'Texts: book/', was: first.updatedAt })
    expect(second.body.updatedBy).toBe('me')
    expect((await agent('PUT', map, { body: 'y', was: first.updatedAt })).status).toBe(409)
    expect((await agent('PUT', map, { body: 'z'.repeat(4001), was: second.body.updatedAt })).status).toBe(400)
  })
})
