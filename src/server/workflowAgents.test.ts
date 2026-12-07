import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { and, eq, sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-workflow-agents-'))
process.env.BOARD_ENV = 'test'

// An orchestrator changes the project's workflow through REST and MCP, a worker is refused, every change is
// kept and waits in the human's Needs you until reviewed or reverted (workflowHistory.ts).

const HUMAN = 'enrique'
const ORCH = 'orch'
const WORKER = 'w'
const REFUSAL = (name: string) =>
  new RegExp(
    `only an orchestrator or the human changes the project's workflow: ask your orchestrator \\(you are ${name}, a worker\\)`,
  )

let dbm: typeof import('#/db')
let api: typeof import('./api')
let handleMcp: typeof import('./mcp').handleMcp
let callerOf: typeof import('./auth').callerOf
let getSummary: typeof import('./summary').getSummary
let skill: typeof import('./skill/rest')
let carryAgentDelete: typeof import('./workflowAgents').carryAgentDelete
let carryAgentRename: typeof import('./workflowAgents').carryAgentRename
/** The router as the server answers: an HttpError becomes its status with `{error}`. */
let answer: (request: Request) => Promise<Response>

beforeAll(async () => {
  dbm = await import('#/db')
  api = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(async ({ request }: { request: Request }) => {
    const caller = await callerOf(request)
    return api.api.handle(request, caller!.name)
  })
  answer = (request) => guarded({ request })
  ;({ handleMcp } = await import('./mcp'))
  ;({ callerOf } = await import('./auth'))
  ;({ getSummary } = await import('./summary'))
  skill = await import('./skill/rest')
  ;({ carryAgentDelete, carryAgentRename } = await import('./workflowAgents'))
  ;(await import('./actors')).noteActor(HUMAN, 'human')
})

interface Who {
  /** `human:<name>`, `agent:<name>` (a worker) or `orchestrator:<name>`, as X-Test-Actor names a caller. */
  as: string
  /** A sub-identity under the credential, as X-Agent-Name (REST) or agentName (MCP) names it. */
  agentName?: string
}
const HUM: Who = { as: `human:${HUMAN}` }
const ORCHESTRATOR: Who = { as: `orchestrator:${ORCH}` }
const WORKER_W: Who = { as: `agent:${WORKER}` }
const SUB: Who = { as: `orchestrator:${ORCH}`, agentName: `${ORCH}/builder` }

/** A REST call as the router answers it: `{status, body}`, the body parsed (its error on a refusal). */
async function rest(method: string, pathname: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = {
    'x-test-actor': who.as,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(who.agentName ? { 'x-agent-name': who.agentName } : {}),
  }
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const res = await answer(request)
  return { status: res.status, body: (await res.json()) as any }
}

let rpcId = 0
/** An MCP tool call: its parsed result, or `{error}` with the words of a refused call. */
async function tool(name: string, args: Record<string, unknown>, who: Who) {
  const request = new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-test-actor': who.as,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: { name, arguments: { ...args, ...(who.agentName ? { agentName: who.agentName } : {}) } },
    }),
  })
  const caller = await callerOf(request)
  const res = await handleMcp(request, caller!.name)
  const result = ((await res.json()) as { result: any }).result as {
    isError?: boolean
    content: { text: string }[]
  }
  return result.isError ? { error: result.content[0]!.text } : JSON.parse(result.content[0]!.text)
}

let made = 0
/** A software project, created by the human, with one repo. */
async function newProject() {
  const res = await rest('POST', '/api/projects', HUM, { name: `workflow agents ${++made}` })
  expect(res.status).toBe(201)
  const id = res.body.id as number
  // A ticket needs a repo; the path need not exist.
  dbm.db
    .insert(dbm.schema.repos)
    .values({
      projectId: id,
      name: 'app',
      repoPath: `/r/workflow-agents-${id}`,
      githubRepo: `acme/app-${id}`,
    })
    .run()
  return id
}

const changesOf = (projectId: number) =>
  dbm.db
    .select()
    .from(dbm.schema.workflowChanges)
    .where(eq(dbm.schema.workflowChanges.projectId, projectId))
    .all()
const linesOf = (projectId: number) =>
  dbm.db
    .select()
    .from(dbm.schema.activity)
    .where(
      and(eq(dbm.schema.activity.projectId, projectId), eq(dbm.schema.activity.refType, 'workflow-change')),
    )
    .all()
const ticketWorkflowOf = (ticketId: number) =>
  dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.id, ticketId)).get()!.workflowPreset
const projectWorkflowOf = (projectId: number) =>
  dbm.db.select().from(dbm.schema.projects).where(eq(dbm.schema.projects.id, projectId)).get()!.workflowPreset

/** A custom workflow the orchestrator made from a preset, and its id. */
async function madeByOrchestrator(projectId: number, name: string, from = 'light') {
  const res = await rest('POST', `/api/projects/${projectId}/workflow/custom`, ORCHESTRATOR, { name, from })
  expect(res.status).toBe(201)
  return res.body.created as string
}

describe('an orchestrator lists the workflows', () => {
  it('GET /workflow and list_workflows answer the same overview, a worker reads it too', async () => {
    const p = await newProject()
    const rest1 = await rest('GET', `/api/projects/${p}/workflow`, ORCHESTRATOR)
    expect(rest1.status).toBe(200)
    expect(rest1.body.presets.map((x: { id: string }) => x.id)).toEqual(
      expect.arrayContaining(['light', 'standard', 'thorough', 'maximum', 'content']),
    )
    expect(await tool('list_workflows', { projectId: p }, ORCHESTRATOR)).toEqual(rest1.body)
    expect((await rest('GET', `/api/projects/${p}/workflow`, WORKER_W)).status).toBe(200)
  })
})

describe('an orchestrator creates, duplicates, edits and deletes the project’s own workflows', () => {
  it('create_workflow is a copy of a preset, kept as a pending change with the agent’s name', async () => {
    const p = await newProject()
    const res = await tool('create_workflow', { projectId: p, name: 'Lean', from: 'light' }, ORCHESTRATOR)
    expect(res.created).toBeTruthy()
    expect(res.presets.map((x: { id: string }) => x.id)).toContain(res.created)
    const [change] = changesOf(p)
    expect(change).toMatchObject({ changedBy: ORCH, role: 'orchestrator', state: 'pending', ticketId: null })
    expect(linesOf(p)).toMatchObject([{ actor: ORCH, refType: 'workflow-change', refId: change!.id }])
  })

  it('refuses a bad name, a taken one and an unknown source with the human’s 400 words, and saves nothing', async () => {
    const p = await newProject()
    await madeByOrchestrator(p, 'Taken')
    const before = changesOf(p).length
    const bodies: Record<string, unknown>[] = [
      { name: '', from: 'light' },
      { name: 'Taken', from: 'light' },
      { name: 'Fresh', from: 'nope' },
    ]
    for (const body of bodies) {
      const human = await rest('POST', `/api/projects/${p}/workflow/custom`, HUM, body)
      const orch = await rest('POST', `/api/projects/${p}/workflow/custom`, ORCHESTRATOR, body)
      const mcp = await tool(
        'create_workflow',
        { projectId: p, ...body } as Record<string, unknown>,
        ORCHESTRATOR,
      )
      expect(human.status, JSON.stringify(body)).toBe(400)
      expect(orch.status, JSON.stringify(body)).toBe(400)
      expect(orch.body.error).toBe(human.body.error)
      expect(mcp.error).toBe(human.body.error)
    }
    expect(changesOf(p)).toHaveLength(before)
  })

  it('duplicates a custom workflow: a new id, the same steps and agents as its source, its own name', async () => {
    const p = await newProject()
    const source = await madeByOrchestrator(p, 'Source')
    const copy = await tool('create_workflow', { projectId: p, name: 'Copy', from: source }, ORCHESTRATOR)
    expect(copy.created).not.toBe(source)
    const overview = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body
    const find = (id: string) => overview.presets.find((x: { id: string }) => x.id === id)
    expect(find(copy.created).steps).toEqual(find(source).steps)
    expect(find(copy.created).label).toBe('Copy')
  })

  it('edits a custom workflow: a rename and the steps; a rule the human’s page refuses is refused the same, nothing saved', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Before')
    expect(
      (await rest('PATCH', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR, { name: 'After' }))
        .status,
    ).toBe(200)
    expect(
      (await tool('edit_workflow', { projectId: p, workflowId: id, name: 'After again' }, ORCHESTRATOR))
        .presets,
    ).toBeTruthy()
    const named = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    )
    expect(named.label).toBe('After again')
    // A body the rules refuse: an unknown key, and a locked step taken out of the order.
    const unknownKey = { foo: 1 }
    const human = await rest('PUT', `/api/projects/${p}/workflow/${id}`, HUM, unknownKey)
    const orch = await rest('PUT', `/api/projects/${p}/workflow/${id}`, ORCHESTRATOR, unknownKey)
    expect(human.status).toBe(400)
    expect(orch.body.error).toBe(human.body.error)
    const order = named.order as string[]
    const locked = order.find((step) => step === 'build')
    expect(locked, 'the build step is in the order').toBeTruthy()
    const shorter = { order: order.filter((step) => step !== locked) }
    const humanLocked = await rest('PUT', `/api/projects/${p}/workflow/${id}`, HUM, shorter)
    const orchLocked = await rest('PUT', `/api/projects/${p}/workflow/${id}`, ORCHESTRATOR, shorter)
    expect(humanLocked.status).toBe(400)
    expect(orchLocked.status).toBe(400)
    expect(orchLocked.body.error).toBe(humanLocked.body.error)
    const mcp = await tool(
      'edit_workflow',
      { projectId: p, workflowId: id, order: shorter.order },
      ORCHESTRATOR,
    )
    expect(mcp.error).toBe(humanLocked.body.error)
    const after = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    )
    expect(after.label).toBe('After again')
    expect(after.order).toEqual(order)
  })

  it('an edit whose tweak the rules refuse saves no rename and no change, and answers the human’s 400', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Steady')
    const before = changesOf(p).length
    const order = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    ).order as string[]
    const shorter = order.filter((step) => step !== 'build')
    const human = await rest('PUT', `/api/projects/${p}/workflow/${id}`, HUM, { order: shorter })
    expect(human.status).toBe(400)
    const mcp = await tool(
      'edit_workflow',
      { projectId: p, workflowId: id, name: 'Renamed', order: shorter },
      ORCHESTRATOR,
    )
    expect(mcp.error).toBe(human.body.error)
    const label = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    ).label
    expect(label).toBe('Steady')
    expect(changesOf(p)).toHaveLength(before)
  })

  it('a preset’s steps stay the human’s: the orchestrator is refused the preset route with a 403', async () => {
    const p = await newProject()
    expect(
      (await rest('PUT', `/api/projects/${p}/workflow/standard`, ORCHESTRATOR, { rounds: { mid: 2 } }))
        .status,
    ).toBe(403)
    expect(
      (await rest('PUT', `/api/projects/${p}/workflow/standard`, HUM, { rounds: { mid: 2 } })).status,
    ).toBe(200)
  })

  it('deletes a custom workflow; a ticket that named it follows the project’s again, as for the human', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Doomed')
    const ticket = (
      await rest('POST', `/api/projects/${p}/tickets`, HUM, { title: 'named', workflowPreset: id })
    ).body
    expect(ticket.workflowPreset).toBe(id)
    const gone = await tool('delete_workflow', { projectId: p, workflowId: id }, ORCHESTRATOR)
    expect(gone.error).toBeUndefined()
    const effective = (await rest('GET', `/api/projects/${p}/workflow/effective?ticketId=${ticket.id}`, HUM))
      .body
    expect(JSON.stringify(effective.fellBack)).toContain(id)
    expect((await rest('DELETE', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR)).status).toBe(404)
  })
})

describe('an orchestrator sets the project’s default and a ticket’s workflow', () => {
  it('set_project_workflow and PUT /workflow take a preset or a custom id; an unknown one is a 400', async () => {
    const p = await newProject()
    const custom = await madeByOrchestrator(p, 'Default')
    expect(
      (await rest('PUT', `/api/projects/${p}/workflow`, ORCHESTRATOR, { preset: 'thorough' })).status,
    ).toBe(200)
    expect(projectWorkflowOf(p)).toBe('thorough')
    expect(
      (await tool('set_project_workflow', { projectId: p, preset: custom }, ORCHESTRATOR)).error,
    ).toBeUndefined()
    expect(projectWorkflowOf(p)).toBe(custom)
    const bad = await rest('PUT', `/api/projects/${p}/workflow`, ORCHESTRATOR, { preset: 'mega' })
    expect(bad.status).toBe(400)
    expect((await tool('set_project_workflow', { projectId: p, preset: 'mega' }, ORCHESTRATOR)).error).toBe(
      bad.body.error,
    )
  })

  it('sets a ticket’s workflowPreset by update_ticket, create_ticket and the routes; get_workflow shows it', async () => {
    const p = await newProject()
    const custom = await madeByOrchestrator(p, 'Ticket')
    const made = await tool(
      'create_ticket',
      { projectId: p, title: 'by orch', workflowPreset: 'light' },
      ORCHESTRATOR,
    )
    expect(made.workflowPreset).toBe('light')
    const patched = await rest('PATCH', `/api/tickets/${made.id}`, ORCHESTRATOR, { workflowPreset: custom })
    expect(patched.status).toBe(200)
    expect(ticketWorkflowOf(made.id)).toBe(custom)
    const shown = await tool('get_workflow', { projectId: p, ticketId: made.id }, ORCHESTRATOR)
    expect(shown.preset).toBe(custom)
    const viaTool = await tool(
      'update_ticket',
      { ticketId: made.id, workflowPreset: 'content' },
      ORCHESTRATOR,
    )
    expect(viaTool.workflowPreset).toBe('content')
    const bad = await rest('PATCH', `/api/tickets/${made.id}`, ORCHESTRATOR, { workflowPreset: 'mega' })
    expect(bad.status).toBe(400)
    const badCreate = await rest('POST', `/api/projects/${p}/tickets`, ORCHESTRATOR, {
      title: 'x',
      workflowPreset: 'mega',
    })
    expect(badCreate.status).toBe(400)
    const changes = changesOf(p).filter((c) => c.ticketId === made.id)
    expect(changes.length).toBeGreaterThan(0)
    expect(changes.every((c) => c.role === 'orchestrator' && c.state === 'pending')).toBe(true)
  })
})

describe('a worker is refused every write of the workflow', () => {
  it('each route and tool answers 403 with the refusal, and no change row or activity line is written', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Mine')
    const ticket = (await rest('POST', `/api/projects/${p}/tickets`, HUM, { title: 'w' })).body
    const beforeRows = changesOf(p).length
    const beforeLines = linesOf(p).length
    const routes: [string, string, unknown][] = [
      ['POST', `/api/projects/${p}/workflow/custom`, { name: 'Worker', from: 'light' }],
      ['PATCH', `/api/projects/${p}/workflow/custom/${id}`, { name: 'Worker' }],
      ['PUT', `/api/projects/${p}/workflow/${id}`, { rounds: { mid: 2 } }],
      ['DELETE', `/api/projects/${p}/workflow/custom/${id}`, undefined],
      ['PUT', `/api/projects/${p}/workflow`, { preset: 'light' }],
      ['PUT', `/api/projects/${p}/workflow-tags`, { tags: { Brand: 'light' } }],
      ['PATCH', `/api/tickets/${ticket.id}`, { workflowPreset: 'light' }],
      ['POST', `/api/projects/${p}/tickets`, { title: 'x', workflowPreset: 'light' }],
    ]
    for (const [method, url, body] of routes) {
      const res = await rest(method, url, WORKER_W, body)
      expect(res.status, `${method} ${url}`).toBe(403)
      expect(res.body.error, `${method} ${url}`).toMatch(REFUSAL(WORKER))
    }
    const calls: [string, Record<string, unknown>][] = [
      ['create_workflow', { projectId: p, name: 'Worker', from: 'light' }],
      ['edit_workflow', { projectId: p, workflowId: id, name: 'Worker' }],
      ['delete_workflow', { projectId: p, workflowId: id }],
      ['set_project_workflow', { projectId: p, preset: 'light' }],
      ['set_workflow_tags', { projectId: p, tags: { Brand: 'light' } }],
      ['update_ticket', { ticketId: ticket.id, workflowPreset: 'light' }],
      ['create_ticket', { projectId: p, title: 'y', workflowPreset: 'light' }],
    ]
    for (const [name, args] of calls) {
      const res = await tool(name, args, WORKER_W)
      expect(res.error, name).toMatch(REFUSAL(WORKER))
    }
    expect(changesOf(p)).toHaveLength(beforeRows)
    expect(linesOf(p)).toHaveLength(beforeLines)
    expect(
      (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find((x: any) => x.id === id)
        .label,
    ).toBe('Mine')
  })

  it('refuses an unknown workflow id from a worker with the 403 refusal, before the id is looked up', async () => {
    const p = await newProject()
    const ticket = (await rest('POST', `/api/projects/${p}/tickets`, HUM, { title: 'w' })).body
    const ticketsBefore = dbm.db
      .select()
      .from(dbm.schema.tickets)
      .where(eq(dbm.schema.tickets.projectId, p))
      .all().length
    for (const who of [WORKER_W, SUB]) {
      const name = who.agentName ?? WORKER
      const created = await rest('POST', `/api/projects/${p}/tickets`, who, {
        title: 'x',
        workflowPreset: 'nosuch-id',
      })
      expect(created.status, `create ${name}`).toBe(403)
      expect(created.body.error, `create ${name}`).toMatch(REFUSAL(name))
      const updated = await rest('PATCH', `/api/tickets/${ticket.id}`, who, { workflowPreset: 'nosuch-id' })
      expect(updated.status, `update ${name}`).toBe(403)
      expect(updated.body.error, `update ${name}`).toMatch(REFUSAL(name))
      const mcpCreate = await tool(
        'create_ticket',
        { projectId: p, title: 'y', workflowPreset: 'nosuch-id' },
        who,
      )
      expect(mcpCreate.error, `create_ticket ${name}`).toMatch(REFUSAL(name))
      const mcpUpdate = await tool('update_ticket', { ticketId: ticket.id, workflowPreset: 'nosuch-id' }, who)
      expect(mcpUpdate.error, `update_ticket ${name}`).toMatch(REFUSAL(name))
    }
    expect(
      dbm.db.select().from(dbm.schema.tickets).where(eq(dbm.schema.tickets.projectId, p)).all().length,
    ).toBe(ticketsBefore)
    expect(ticketWorkflowOf(ticket.id)).toBeNull()
  })

  it('refuses a sub-identity under an orchestrator too: it is a worker, parent the orchestrator', async () => {
    const p = await newProject()
    const res = await rest('POST', `/api/projects/${p}/workflow/custom`, SUB, { name: 'Sub', from: 'light' })
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(REFUSAL(`${ORCH}/builder`))
    const mcp = await tool('create_workflow', { projectId: p, name: 'Sub', from: 'light' }, SUB)
    expect(mcp.error).toMatch(REFUSAL(`${ORCH}/builder`))
    expect(changesOf(p)).toHaveLength(0)
  })
})

describe('a Team agent removed or renamed leaves the project’s records', () => {
  it('carryAgentDelete drops the holder record of the deleted agent and keeps the other holders', async () => {
    const p = await newProject()
    const tweaksOf = () =>
      dbm.db.select().from(dbm.schema.projects).where(eq(dbm.schema.projects.id, p)).get()!.workflowTweaks
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { holders: { builder: 'builder-x', intent: 'sec-intent' } } })
      .where(eq(dbm.schema.projects.id, p))
      .run()
    carryAgentDelete(p, 'Builder-X')
    expect(tweaksOf()).toEqual({ holders: { intent: 'sec-intent' } })
    carryAgentDelete(p, 'sec-intent')
    expect(tweaksOf()).toBeNull()
  })

  it('carryAgentRename moves the picks and the holder of the old name and writes every other stored entry back as it was', async () => {
    const p = await newProject()
    const tweaksOf = () =>
      dbm.db.select().from(dbm.schema.projects).where(eq(dbm.schema.projects.id, p)).get()!.workflowTweaks
    // A retired kind's entry is not in the typed column, so the stored JSON is written as it is.
    const stored: Record<string, unknown> = {
      standard: { agents: { 'review-hunt': 'Old-Name', build: 'other' }, rounds: { high: 2 } },
      writing: { agents: { build: 'Old-Name' } },
      holders: { builder: 'Old-Name' },
    }
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: stored as never })
      .where(eq(dbm.schema.projects.id, p))
      .run()
    carryAgentRename(p, 'Old-Name', 'New-Name')
    expect(tweaksOf()).toEqual({
      standard: { agents: { 'review-hunt': 'New-Name', build: 'other' }, rounds: { high: 2 } },
      writing: { agents: { build: 'New-Name' } },
      holders: { builder: 'New-Name' },
    })
  })
})

describe('a change whose Team agent was renamed by the human', () => {
  it('a Team agent renamed after the change, with no later change, refuses the revert and says the workflow changed since it', async () => {
    const p = await newProject()
    const created = await rest('POST', `/api/projects/${p}/agents`, HUM, {
      name: 'acme-dev',
      instructions: 'x',
    })
    expect(created.status).toBe(201)
    expect(
      (await rest('PUT', `/api/projects/${p}/workflow/standard`, HUM, { agents: { build: 'acme-dev' } }))
        .status,
    ).toBe(200)
    expect(
      (await rest('PUT', `/api/projects/${p}/workflow`, ORCHESTRATOR, { preset: 'thorough' })).status,
    ).toBe(200)
    const [change] = changesOf(p)
    expect(change).toMatchObject({ role: 'orchestrator', state: 'pending' })
    expect((await rest('PATCH', `/api/agents/${created.body.id}`, HUM, { name: 'acme-prime' })).status).toBe(
      200,
    )
    const revert = await rest('POST', `/api/workflow/changes/${change!.id}/revert`, HUM)
    expect(revert.status).toBe(409)
    expect(revert.body.error).toMatch(/^the workflow changed since this change/)
    expect(revert.body.error).toMatch(/revert it by hand on the Workflow page/)
    expect(revert.body.error).not.toMatch(/later change/)
  })
})

describe('the human sees and reverts an orchestrator’s change', () => {
  it('Needs you lists each pending change; Review marks it accepted; Revert restores the snapshot before it', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Kept')
    const renamed = await rest('PATCH', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR, {
      name: 'Renamed',
    })
    expect(renamed.status).toBe(200)
    const [second, first] = changesOf(p).sort((a, b) => b.id - a.id)
    const pending = getSummary(p).projects[0]!.needsYou.workflowChanges
    expect(pending.map((c) => c.changeId)).toEqual([second!.id, first!.id])
    expect(getSummary(p).projects[0]!.needsYou.total).toBeGreaterThanOrEqual(2)

    // The first change cannot be reverted while the later one stands.
    const early = await rest('POST', `/api/workflow/changes/${first!.id}/revert`, HUM)
    expect(early.status).toBe(409)
    expect(early.body.error).toMatch(/the workflow changed again since/)

    // Newest first: the rename goes back, then the creation (the workflow goes away).
    const back = await rest('POST', `/api/workflow/changes/${second!.id}/revert`, HUM)
    expect(back.status).toBe(200)
    expect(back.body.change.state).toBe('reverted')
    expect(back.body.revert).toMatchObject({
      changedBy: HUMAN,
      role: 'human',
      state: 'accepted',
      revertOf: second!.id,
    })
    const named = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    )
    expect(named.label).toBe('Kept')
    const reviewed = await rest('POST', `/api/workflow/changes/${first!.id}/review`, HUM)
    expect(reviewed.status).toBe(200)
    expect(reviewed.body.state).toBe('accepted')
    expect(getSummary(p).projects[0]!.needsYou.workflowChanges.map((c) => c.changeId)).toEqual([])
    const undone = await rest('POST', `/api/workflow/changes/${first!.id}/revert`, HUM)
    expect(undone.status).toBe(200)
    expect(
      (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.some((x: any) => x.id === id),
    ).toBe(false)
  })

  it('a revert of a delete brings the workflow back with its steps; a human edit after the change refuses a revert', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Restored')
    const before = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    )
    expect((await rest('DELETE', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR)).status).toBe(200)
    const deletion = changesOf(p).find((c) => c.oldValue.includes(id) && !c.newValue.includes(id))!
    const revert = await rest('POST', `/api/workflow/changes/${deletion.id}/revert`, HUM)
    expect(revert.status).toBe(200)
    const restored = (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.find(
      (x: any) => x.id === id,
    )
    expect(restored).toEqual(before)

    // The human edits the workflow after the orchestrator's change: that change can no longer be reverted.
    const renamed = await rest('PATCH', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR, {
      name: 'Again',
    })
    expect(renamed.status).toBe(200)
    const again = changesOf(p).sort((a, b) => b.id - a.id)[0]!
    await rest('PATCH', `/api/projects/${p}/workflow/custom/${id}`, HUM, { name: 'By hand' })
    const refused = await rest('POST', `/api/workflow/changes/${again.id}/revert`, HUM)
    expect(refused.status).toBe(409)
  })

  it('only the human reviews or reverts: an orchestrator and a worker are both refused, and nothing changes', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Settled')
    const [change] = changesOf(p)
    for (const who of [ORCHESTRATOR, WORKER_W]) {
      const review = await rest('POST', `/api/workflow/changes/${change!.id}/review`, who)
      const revert = await rest('POST', `/api/workflow/changes/${change!.id}/revert`, who)
      expect(review.status).toBe(403)
      expect(revert.status).toBe(403)
    }
    expect(changesOf(p)[0]!.state).toBe('pending')
    expect(
      (await rest('GET', `/api/projects/${p}/workflow`, HUM)).body.presets.some((x: any) => x.id === id),
    ).toBe(true)
  })

  it('a change of a ticket’s workflow is reverted to the ticket’s own preset', async () => {
    const p = await newProject()
    const made = (await rest('POST', `/api/projects/${p}/tickets`, HUM, { title: 'scoped' })).body
    expect(ticketWorkflowOf(made.id)).toBeNull()
    const set = await rest('PATCH', `/api/tickets/${made.id}`, ORCHESTRATOR, { workflowPreset: 'thorough' })
    expect(set.status).toBe(200)
    const [change] = changesOf(p)
    expect(change).toMatchObject({ ticketId: made.id, role: 'orchestrator', state: 'pending' })
    expect(getSummary(p).projects[0]!.needsYou.workflowChanges.map((c) => c.ticketId)).toEqual([made.id])
    expect((await rest('POST', `/api/workflow/changes/${change!.id}/revert`, HUM)).status).toBe(200)
    expect(ticketWorkflowOf(made.id)).toBeNull()
  })

  it('a reviewed change that still blocks an older pending one stays in Needs you, revertable, newest first', async () => {
    const p = await newProject()
    const id = await madeByOrchestrator(p, 'Chained')
    expect(
      (
        await rest('PATCH', `/api/projects/${p}/workflow/custom/${id}`, ORCHESTRATOR, {
          name: 'Chained again',
        })
      ).status,
    ).toBe(200)
    const [second, first] = changesOf(p).sort((a, b) => b.id - a.id)
    expect((await rest('POST', `/api/workflow/changes/${second!.id}/review`, HUM)).status).toBe(200)

    // The reviewed rename still blocks the older creation: Needs you keeps it, with its Revert.
    const listed = getSummary(p).projects[0]!.needsYou.workflowChanges
    expect(listed.map((c) => c.changeId)).toEqual([second!.id, first!.id])
    expect(listed.find((c) => c.changeId === second!.id)).toMatchObject({ revertable: true, reviewed: true })
    expect(listed.find((c) => c.changeId === first!.id)).toMatchObject({ revertable: false, reviewed: false })

    // Reverting it from there succeeds, and then the older change can be reverted too.
    expect((await rest('POST', `/api/workflow/changes/${second!.id}/revert`, HUM)).status).toBe(200)
    const after = getSummary(p).projects[0]!.needsYou.workflowChanges
    expect(after.map((c) => c.changeId)).toEqual([first!.id])
    expect(after[0]).toMatchObject({ revertable: true, reviewed: false })
    expect((await rest('POST', `/api/workflow/changes/${first!.id}/revert`, HUM)).status).toBe(200)
    expect(getSummary(p).projects[0]!.needsYou.workflowChanges).toEqual([])
  })
})

describe('a change kept under a retired preset id', () => {
  it('is revertable once the migration has rewritten its column, while the workflow is what it set (C7)', async () => {
    const p = await newProject()
    expect((await rest('PATCH', `/api/projects/${p}`, HUM, { kinds: ['music'] })).status).toBe(200)
    // Before the migration the project followed music, and the orchestrator's change was kept under it.
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowPreset: 'music' })
      .where(eq(dbm.schema.projects.id, p))
      .run()
    await madeByOrchestrator(p, 'Kept')
    const [change] = changesOf(p)
    // The migration's UPDATE (drizzle/20261205085605_retired_kind_presets.sql) runs on the row.
    dbm.db.run(sql`UPDATE projects SET workflow_preset = 'standard' WHERE workflow_preset IN ('music')`)
    const listed = (await rest('GET', `/api/projects/${p}/workflow/changes`, HUM)).body
    expect(listed.find((c: { id: number }) => c.id === change!.id)).toMatchObject({ revertable: true })
    const back = await rest('POST', `/api/workflow/changes/${change!.id}/revert`, HUM)
    expect([back.status, back.body.error]).toEqual([200, undefined])
    expect(back.body.change.state).toBe('reverted')
  })

  it("restores a ticket's column to Standard, not the retired id, when a revert brings the kept value back (C5)", async () => {
    const p = await newProject()
    const t = (await rest('POST', `/api/projects/${p}/tickets`, HUM, { title: 'Kept under music' })).body
      .id as number
    // Before the migration the ticket followed music, and the orchestrator's change to it was kept under that.
    dbm.db
      .update(dbm.schema.tickets)
      .set({ workflowPreset: 'music' })
      .where(eq(dbm.schema.tickets.id, t))
      .run()
    expect((await rest('PATCH', `/api/tickets/${t}`, ORCHESTRATOR, { workflowPreset: 'light' })).status).toBe(
      200,
    )
    const change = changesOf(p).find((c) => c.ticketId === t)!
    const back = await rest('POST', `/api/workflow/changes/${change.id}/revert`, HUM)
    expect([back.status, back.body.error]).toEqual([200, undefined])
    // The column holds the id the ticket reads as now, and the ticket follows Standard, its own.
    expect(ticketWorkflowOf(t)).toBe('standard')
    expect((await rest('GET', `/api/tickets/${t}`, HUM)).body.workflowPreset).toBe('standard')
  })
})

describe('the board skill documents the new tools', () => {
  const NEW_TOOLS = [
    'list_workflows',
    'create_workflow',
    'edit_workflow',
    'delete_workflow',
    'set_project_workflow',
  ]

  it('every new tool has a REST row, and the served skill names the tools and the refusal (REST and plain)', async () => {
    for (const tool of NEW_TOOLS) expect(skill.TOOL_ROUTES[tool], tool).toBeTruthy()
    const rest = await answer(
      new Request('http://localhost/api/agent-setup/skill?client=claude&transport=rest', {
        headers: { 'x-test-actor': `human:${HUMAN}`, host: 'localhost' },
      }),
    )
    expect(rest.status).toBe(200)
    const restText = await rest.text()
    const plain = await answer(
      new Request('http://localhost/api/agent-setup/skill?client=claude', {
        headers: { 'x-test-actor': `human:${HUMAN}`, host: 'localhost' },
      }),
    )
    expect(plain.status).toBe(200)
    const plainText = await plain.text()
    for (const text of [restText, plainText]) {
      for (const name of NEW_TOOLS) expect(text).toContain(name)
      expect(text).toMatch(/a `worker` is refused|worker is refused/)
      expect(text).toContain('ask your orchestrator')
    }
  })
})
