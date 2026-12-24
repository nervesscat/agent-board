import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-complexity-'))
process.env.DATA_DIR = tmp

const LEVELS = ['low', 'mid', 'high', 'max']

let dbm: typeof import('#/db')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`. A bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? 'claude' : 'enrique'),
  )
  handle = (request) => guarded({ request })
})

function newProject(name: string) {
  const id = dbm.db.insert(dbm.schema.projects).values({ name }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: id, name: 'api', repoPath: `/r/${name}` })
    .run()
  return id
}

const ticketCount = () => dbm.db.select().from(dbm.schema.tickets).all().length

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let rpcId = 0
/** A JSON-RPC call to the MCP server, answered as the whole body (a result or an error). */
async function rpcBody(method: string, params: Record<string, unknown> = {}) {
  const { handleMcp } = await import('./mcp')
  const res = await handleMcp(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    }),
    'claude',
  )
  return (await res.json()) as { result?: any; error?: { message: string } }
}
async function rpc(method: string, params: Record<string, unknown> = {}) {
  return (await rpcBody(method, params)).result
}
async function tool(name: string, args: Record<string, unknown>) {
  const result = (await rpc('tools/call', { name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  expect(result.isError, result.content[0]!.text).toBeFalsy()
  return JSON.parse(result.content[0]!.text)
}
/** The text of an MCP call that was refused: its error result, or the JSON-RPC error when it did not parse. */
async function refused(name: string, args: Record<string, unknown>) {
  const body = await rpcBody('tools/call', { name, arguments: args })
  const failed = body.error !== undefined || body.result?.isError === true
  expect(failed, `${name} ${JSON.stringify(args)} was not refused`).toBe(true)
  return JSON.stringify(body.result ?? body.error)
}

describe("a ticket's complexity", () => {
  it('is stored by REST create and PATCH, and read back by GET one and by the list rows', async () => {
    const p = newProject('rest')
    const made = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'high at once',
      complexity: 'high',
    })
    expect(made.status).toBe(201)
    expect(made.body.complexity).toBe('high')
    const atMax = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'max at once',
      complexity: 'max',
    })
    expect(atMax.status).toBe(201)
    expect(atMax.body.complexity).toBe('max')
    const agent = await call(
      'POST',
      `/api/projects/${p}/tickets`,
      { title: 'by agent', complexity: 'low' },
      'agent',
    )
    expect(agent.status).toBe(201)
    expect(agent.body.complexity).toBe('low')
    // An agent token sets the top level too: nothing refuses it, and the level reads back.
    const agentMax = await call(
      'POST',
      `/api/projects/${p}/tickets`,
      { title: 'max by agent', complexity: 'max' },
      'agent',
    )
    expect(agentMax.status).toBe(201)
    expect(agentMax.body.complexity).toBe('max')

    const plain = await call('POST', `/api/projects/${p}/tickets`, { title: 'raised later' })
    expect(plain.body.complexity).toBe('mid')
    const patched = await call('PATCH', `/api/tickets/${plain.body.id}`, { complexity: 'high' })
    expect(patched.status).toBe(200)
    expect(patched.body.complexity).toBe('high')
    expect((await call('GET', `/api/tickets/${plain.body.id}`)).body.complexity).toBe('high')

    // mid to max, and high to max: both answer 200 and stay max, over a re-read and the list.
    const toMax = await call('PATCH', `/api/tickets/${plain.body.id}`, { complexity: 'max' })
    expect(toMax.status).toBe(200)
    expect(toMax.body.complexity).toBe('max')
    expect((await call('GET', `/api/tickets/${plain.body.id}`)).body.complexity).toBe('max')
    const raised = await call('PATCH', `/api/tickets/${made.body.id}`, { complexity: 'max' })
    expect(raised.status).toBe(200)
    expect(raised.body.complexity).toBe('max')
    expect((await call('GET', `/api/tickets/${made.body.id}`)).body.complexity).toBe('max')

    const rows = (await call('GET', `/api/projects/${p}/tickets`)).body as {
      id: number
      complexity: string
    }[]
    expect(rows.find((t) => t.id === made.body.id)?.complexity).toBe('max')
    expect(rows.find((t) => t.id === plain.body.id)?.complexity).toBe('max')
    expect(rows.find((t) => t.id === atMax.body.id)?.complexity).toBe('max')
    expect(rows.find((t) => t.id === agentMax.body.id)?.complexity).toBe('max')
    expect(rows.find((t) => t.id === agent.body.id)?.complexity).toBe('low')
  })

  it('is refused over REST unless it is exactly low, mid, high or max, naming the four, and nothing is stored', async () => {
    const p = newProject('refused rest')
    const kept = await call('POST', `/api/projects/${p}/tickets`, { title: 'kept as it is' })
    const before = ticketCount()
    for (const complexity of ['extreme', 'High', 'Max', 'maximum', '']) {
      const posted = await call('POST', `/api/projects/${p}/tickets`, { title: 'refused', complexity })
      expect(posted.status, complexity).toBe(400)
      const patched = await call('PATCH', `/api/tickets/${kept.body.id}`, { complexity })
      expect(patched.status, complexity).toBe(400)
      for (const level of LEVELS) {
        expect(posted.body.error).toContain(level)
        expect(patched.body.error).toContain(level)
      }
    }
    expect(ticketCount()).toBe(before)
    expect((await call('GET', `/api/tickets/${kept.body.id}`)).body.complexity).toBe('mid')
  })

  it('is refused over MCP with an error that names the four, and nothing is stored', async () => {
    const p = newProject('refused mcp')
    const kept = await tool('create_ticket', { projectId: p, title: 'kept as it is' })
    const before = ticketCount()
    for (const complexity of ['extreme', 'High', 'Max', 'maximum', '']) {
      const posted = await refused('create_ticket', { projectId: p, title: 'refused', complexity })
      const patched = await refused('update_ticket', { ticketId: kept.id, complexity })
      for (const level of LEVELS) {
        expect(posted).toContain(level)
        expect(patched).toContain(level)
      }
    }
    expect(ticketCount()).toBe(before)
    expect((await tool('get_ticket', { ticketId: kept.id })).complexity).toBe('mid')
  })

  it('is mid for a ticket created without one, over REST and MCP', async () => {
    const p = newProject('default')
    const rest = await call('POST', `/api/projects/${p}/tickets`, { title: 'plain over REST' })
    expect(rest.body.complexity).toBe('mid')
    const mcp = await tool('create_ticket', { projectId: p, title: 'plain over MCP' })
    expect(mcp.complexity).toBe('mid')
    expect((await tool('get_ticket', { ticketId: mcp.id })).complexity).toBe('mid')
  })

  it("a lane copies its parent's level when it is made, max included; a later change to the parent does not reach it", async () => {
    const p = newProject('lanes')
    const parent = await call('POST', `/api/projects/${p}/tickets`, { title: 'parent', complexity: 'high' })
    const lane = await call('POST', `/api/projects/${p}/tickets`, { title: 'lane', parentId: parent.body.id })
    expect(lane.body.complexity).toBe('high')
    const given = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'lane given low',
      parentId: parent.body.id,
      complexity: 'low',
    })
    expect(given.body.complexity).toBe('low')

    expect((await call('PATCH', `/api/tickets/${parent.body.id}`, { complexity: 'low' })).status).toBe(200)
    expect((await call('GET', `/api/tickets/${lane.body.id}`)).body.complexity).toBe('high')
    expect((await call('GET', `/api/tickets/${given.body.id}`)).body.complexity).toBe('low')
    // A lane made after the change copies the parent's level as it is then.
    const later = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'later',
      parentId: parent.body.id,
    })
    expect(later.body.complexity).toBe('low')
    // Over MCP too.
    const mcpLane = await tool('create_ticket', { projectId: p, title: 'mcp lane', parentId: parent.body.id })
    expect(mcpLane.complexity).toBe('low')
    expect((await tool('get_ticket', { ticketId: lane.body.id })).complexity).toBe('high')

    // A max parent hands its level down the same way, and changing it later does not reach its lanes.
    const top = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'max parent',
      complexity: 'max',
    })
    const maxLane = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'max lane',
      parentId: top.body.id,
    })
    expect(maxLane.body.complexity).toBe('max')
    const lowGivenMaxLane = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'max lane given low',
      parentId: top.body.id,
      complexity: 'low',
    })
    expect(lowGivenMaxLane.body.complexity).toBe('low')
    const mcpMaxLane = await tool('create_ticket', {
      projectId: p,
      title: 'mcp max lane',
      parentId: top.body.id,
    })
    expect(mcpMaxLane.complexity).toBe('max')

    expect((await call('PATCH', `/api/tickets/${top.body.id}`, { complexity: 'high' })).status).toBe(200)
    expect((await call('GET', `/api/tickets/${maxLane.body.id}`)).body.complexity).toBe('max')
    expect((await call('GET', `/api/tickets/${lowGivenMaxLane.body.id}`)).body.complexity).toBe('low')
    expect((await tool('get_ticket', { ticketId: mcpMaxLane.id })).complexity).toBe('max')
    // A lane made after the change copies the parent as it is then, over both surfaces.
    const afterChange = await call('POST', `/api/projects/${p}/tickets`, {
      title: 'lane after the change',
      parentId: top.body.id,
    })
    expect(afterChange.body.complexity).toBe('high')
    const mcpAfterChange = await tool('create_ticket', {
      projectId: p,
      title: 'mcp lane after the change',
      parentId: top.body.id,
    })
    expect(mcpAfterChange.complexity).toBe('high')
  })

  it('is returned by MCP get_ticket and list_tickets, with the same rows as REST', async () => {
    const p = newProject('mcp reads')
    const made = await tool('create_ticket', { projectId: p, title: 'high over MCP', complexity: 'high' })
    expect(made.complexity).toBe('high')
    expect((await tool('get_ticket', { ticketId: made.id })).complexity).toBe('high')
    const atMax = await tool('create_ticket', { projectId: p, title: 'max over MCP', complexity: 'max' })
    expect(atMax.complexity).toBe('max')
    expect((await tool('get_ticket', { ticketId: atMax.id })).complexity).toBe('max')

    const listed = (await tool('list_tickets', { projectId: p })) as { id: number; complexity: string }[]
    const rest = (await call('GET', `/api/projects/${p}/tickets`)).body as {
      id: number
      complexity: string
    }[]
    expect(listed.find((t) => t.id === made.id)?.complexity).toBe('high')
    expect(listed.find((t) => t.id === atMax.id)?.complexity).toBe('max')
    expect(listed.map((t) => [t.id, t.complexity])).toEqual(rest.map((t) => [t.id, t.complexity]))
  })

  it('is an optional enum of exactly low, mid, high and max on MCP create_ticket and update_ticket, with a description', async () => {
    const tools = (await rpc('tools/list')).tools as { name: string; description: string; inputSchema: any }[]
    for (const name of ['create_ticket', 'update_ticket']) {
      const tool = tools.find((t) => t.name === name)!
      const field = tool.inputSchema.properties.complexity
      expect(field.enum, name).toEqual(LEVELS)
      expect(tool.inputSchema.required ?? [], name).not.toContain('complexity')
      expect(field.description, name).toMatch(/\S/)
      expect(field.description, name).not.toContain('\n')
      expect(field.description, name).toContain("the review rounds its project's workflow sets")
      expect(field.description, name).toContain('low none')
      expect(field.description, name).toContain('max up to ten')
      expect(field.description, name).toContain('never max')
      expect(tool.description, name).toContain('complexity')
    }
  })
})

describe('the review texts the board ships', () => {
  const skills = path.join(import.meta.dirname, 'skill', 'review')
  const repo = path.join(import.meta.dirname, '..', '..')
  // Read as the repo holds them, with the line endings folded to \n.
  const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const todoReview = read(path.join(skills, 'skills', 'todo-review', 'SKILL.md'))
  const ticketAgent = read(path.join(skills, 'agents', 'todo-review-ticket.md'))
  const reviewQueue = read(path.join(skills, 'skills', 'review-queue', 'SKILL.md'))
  const featureReview = read(path.join(skills, 'skills', 'feature-review', 'SKILL.md'))
  const boardSkill = read(path.join(import.meta.dirname, 'skill', 'board.md'))
  const agentsDoc = read(path.join(repo, 'AGENTS.md'))
  const readme = read(path.join(repo, 'README.md'))
  // A sentence that a line break splits still matches: the whitespace is folded first.
  const flat = (text: string) => text.replace(/\s+/g, ' ')
  /** The text from `start` up to `end`, or to the end of the text when `end` is left out. */
  const between = (text: string, start: string, end?: string) => {
    const from = text.indexOf(start)
    expect(from, start).toBeGreaterThanOrEqual(0)
    if (end === undefined) return text.slice(from)
    const to = text.indexOf(end, from + start.length)
    expect(to, end).toBeGreaterThan(from)
    return text.slice(from, to)
  }
  /**
   * What `get_workflow` serves, as an agent reads it, whitespace folded: the project's `preset` workflow for a
   * ticket of `complexity` (none: the rounds of every level). The step procedures moved out of the ticket
   * agent into this text, so what a test pins about a step's procedure is read here, not in the agent file.
   */
  let workflowProject = 0
  async function workflowText(preset = 'standard', complexity: string | null = null) {
    workflowProject ||= newProject('workflow-text')
    const query = new URLSearchParams({ preset })
    if (complexity) query.set('complexity', complexity)
    const res = await call(
      'GET',
      `/api/projects/${workflowProject}/workflow/effective?${query}`,
      undefined,
      'agent',
    )
    expect(res.status).toBe(200)
    return flat(res.body.text as string)
  }
  /** The MCP instructions and tool descriptions, as a client gets them from the server. */
  async function served() {
    const init = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    })
    const tools = (await rpc('tools/list')).tools as { name: string; description: string }[]
    return { instructions: init.instructions as string, tools }
  }

  describe('the intent check and the full cycle', () => {
    const intentAgent = read(path.join(skills, 'agents', 'feature-review-intent.md'))
    const intentTemplate = read(path.join(skills, 'run-reports', 'intent.md'))
    const intentNotes = async () => {
      const { DEFAULT_AGENTS } = await import('./defaultAgents')
      return DEFAULT_AGENTS.find((a) => a.name === 'intent')!
    }

    it('the intent agent follows the complexity and reads only the human’s words and the result, never the plan, spec or findings', () => {
      const t = flat(intentAgent)
      expect(t).toContain(
        "Your effort is the intent step's effort in the project's workflow (`auto` by default in every preset, which follows the ticket's complexity: low for a low ticket, medium for mid and high, high for max)",
      )
      expect(t).toContain('you build and edit nothing')
      expect(t).toContain("The human's own words and attachments")
      expect(t).toContain('every post and reply by the human, newest last')
      expect(t).toContain(
        "and the human's own answer on each decision card (the option they picked and their words, as the human's own reply)",
      )
      expect(t).toContain('The latest comment that sent the ticket back weighs most')
      expect(t).toContain(
        'the running result and the ready browser script that drives it (`WORKDIR/intent-drive.mjs`), the screenshots or recordings, and the diff',
      )
      expect(t).toContain(
        "The running result's URL is the preview when there is one, or the app the ticket agent started from the worktree",
      )
      expect(t).toContain('A verdict without that drive is `not checked`, never `matches`')
      expect(t).toContain('## Likely push-backs')
      expect(t).toContain("You must NOT read the builder's plan, the spec, the review's findings")
      expect(t).toContain('never asks the human and never posts a decision card')
      expect(t).toContain('you build and edit nothing')
    })

    it('the intent agent answers one line per ask and a verdict, with the words beside what was built', () => {
      const t = flat(intentAgent)
      expect(t).toContain(
        'done as asked | done differently (<how>) | not done | cannot judge from the result',
      )
      expect(t).toContain('Evidence: <a screenshot region, or a line of the diff')
      expect(t).toContain('matches | does not match | not checked')
      expect(t).toContain('narrow reading | wrong at first sight | manual step in an automatic flow')
      expect(t).toContain("the human's words next to what was built")
      expect(intentTemplate).toContain('run-reports/intent.md')
      expect(intentTemplate).toContain('`asked`')
      expect(intentTemplate).toContain('`compared`')
      expect(intentTemplate).toContain('`pushbacks`')
      expect(intentTemplate).toContain('`cannotJudge`')
    })

    it('the default intent agent carries both triggers, the effort, the input rule and where the verdicts go', async () => {
      const { delegation, instructions } = await intentNotes()
      const d = flat(delegation)
      expect(instructions).toContain("Your effort is the intent step's effort in the project's workflow")
      expect(d).toContain(
        'after the last review round passes and before every hand-off, on every ticket of any complexity',
      )
      expect(d).toContain('a low ticket included')
      expect(d).toContain('again after any human comment that sent the ticket back')
      expect(d).toContain(
        "at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
      expect(d).toContain(
        "Never the builder's plan, the spec, the review's findings or the options an agent put on a card",
      )
      expect(d).toContain(
        'done as asked, done differently with how, not done or cannot judge from the result',
      )
      expect(d).toContain('`matches` hands off')
      expect(d).toContain(
        "`does not match` goes back to **builder** with the intent check's lines as the brief, then the gate, then one more review round of the workflow (numbering continues), then the intent check again",
      )
      expect(d).toContain(
        "A `does not match` is outside the workflow's round budget unless the workflow counts it as a round. The loop repeats until the check matches, with no card and no cap",
      )
      expect(d).toContain(
        'the result (the preview link, the ready browser script, its screenshots or recordings, the diff at the current head). The preview is started, and its screenshots taken, before this check when the workflow runs a preview before it; when it runs none before this check, on a UI ticket the ticket agent starts the app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the script, hands the check that URL, the script and its screenshots, keeps it running for the check and stops it by PID afterwards.',
      )
      expect(d).toContain(
        'up to three likely push-backs (narrow reading, wrong at first sight or manual step in an automatic flow, each with its evidence: a screenshot on a UI result run, a file line or excerpt on a non-UI result run, a spec line on a plan run)',
      )
      expect(d).toContain('fix the running result or browser-script handoff and run it again')
      expect(d).toContain(
        'A commit after a `matches` (a CI fix, a rebase or a merge of the base) changes the head, so it runs again on the new head',
      )
      expect(d).toContain('A two-readings point the build took is recorded under Readings I chose')
      expect(d).toContain('the check never asks and never posts a card')
    })

    it('feature-review, todo-review and the ticket agent each place the intent phase, its effort and its input rule', async () => {
      for (const [name, text] of [
        ['feature-review', featureReview],
        ['ticket agent', ticketAgent],
        ['todo-review', todoReview],
      ] as const) {
        const t = flat(text)
        expect(t, name).toContain('intent')
        expect(t, name).toContain(
          "the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity",
        )
        expect(t, name).toMatch(
          /builder's plan, the spec, the review's findings or the options an agent put on a card/i,
        )
        expect(t, name).toContain('`does not match`')
        expect(t, name).toContain('`matches`')
      }
      // The blind brief and the intent agent's effort stay in the ticket agent, as rules of every workflow.
      const rules = flat(between(ticketAgent, "### Rules the workflow's steps refer to", '## The contract'))
      expect(rules).toContain(
        'a low ticket skips the review, never the intent check, unless the human turned the step off for low tickets',
      )
      expect(rules).toContain(
        "it runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
      expect(rules).toContain(
        '`done as asked`, `done differently (how)`, `not done` or `cannot judge from the result`',
      )
      expect(rules).toContain(
        "and the human's own answer on each decision card (the option they picked and their words, as the human's own reply)",
      )
      expect(rules).toContain(
        "the spec, the review's findings or the options an agent put on a card: it must not inherit their reading",
      )
      expect(rules).toContain(
        'Any commit after a `matches` changes the head, so the check runs again on the new head before a hand-off stands',
      )
      expect(flat(ticketAgent)).toContain(
        "it runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
      // The intent step's procedure now lives in the workflow the board serves (`get_workflow`): read there.
      const wf = await workflowText('standard', 'mid')
      const intent = wf.slice(wf.indexOf('Intent check'))
      expect(intent).toContain('After the last review round passes and before every hand-off')
      expect(intent).toContain('again after any human comment that sent the ticket back')
      expect(intent).toContain(
        "started with the Agent tool at this step's effort (its workflow step's effort: `auto` by default in every preset, which follows the ticket's complexity — low for a low ticket, medium for mid and high, high for max; the human may set another)",
      )
      expect(intent).toContain(
        '`done as asked`, `done differently (<how>)`, `not done` or `cannot judge from the result`',
      )
      expect(intent).toContain(
        "`does not match`: back to the builder with the intent check's lines as the brief (that fix pass is run and posted by the agent the review's `Between rounds` line names), with the round's end time (`Round ended` in that `review.md`), and the reviewed commit (`Commit reviewed` in that `review.md`), then your gate, then ONE more full review round (the review's phases all run again; a ticket with no review has only the gate), then the intent check again",
      )
      expect(intent).toContain(
        'Either way the loop repeats until the check says `matches`: each `does not match` goes back again, with no card and no cap',
      )
      expect(intent).toContain(
        'the result: the preview link (from the preview step), the ready browser script that drives it',
      )
      expect(intent).toContain(
        'Any commit after a `matches` (a CI fix, a rebase or a merge of the base) changes the head, so the intent check runs again on the new head before the hand-off stands',
      )
      expect(wf).toContain(
        'Start the preview of this head here: it is the one build of this head for the preview',
      )
      expect(intent).toContain(
        "and the human's own answer on each decision card (the option they picked and their words, as the human's own reply)",
      )
      expect(intent).toContain(
        "the spec, the review's findings or the options an agent put on a card: it must not inherit their reading",
      )
      expect(intent).toContain(
        "The intent check always runs against a preview of the head it checks. Before the first intent run and before every re-run (after a `does not match` fix round or any new commit), see whether a preview runs for the head being handed off, whatever the preview step's place in the order: when none does (a commit since the preview was started changed the head), go through the preview step again at that head, so the preview for that head runs and fresh screenshots of the changed state are taken; brief the check with those, never an older head's",
      )
      expect(wf).toContain('reused wherever it is needed and not built again')
      expect(wf).toContain(
        'A fix commit changes the head, so the intent check runs again on the new head before the hand-off stands',
      )
      expect(wf).toContain(
        'An intent return (`does not match`, see the intent step) is not a gate return and is outside this budget',
      )
      expect(intent).toContain('this check accepts it and never asks.')
      expect(wf).toContain('Only after the intent check returned `matches`')
      expect(flat(featureReview)).toContain('again after any human comment that sent the ticket back')
      expect(flat(todoReview)).toContain(
        "including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
    })

    it('the board skill and AGENTS.md name the intent check in the hand-off and the cycle', () => {
      for (const [name, text] of [
        ['board skill', boardSkill],
        ['AGENTS.md', agentsDoc],
      ] as const) {
        const t = flat(text)
        expect(t, name).toContain(
          'The intent check comes first, on every ticket of any complexity (low included)',
        )
        expect(t, name).toContain(
          "at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
        )
        expect(t, name).toContain(
          "never the builder's plan, the spec, the review's findings or the options an agent put on a card",
        )
        expect(t, name).toContain('`matches` hands off; `does not match` goes back to the builder')
        expect(t, name).toContain(
          "then the gate, then one more review round of the project's workflow (the numbering continues), then the intent check again. A `does not match` is outside the workflow's round budget unless the workflow says it counts as a round; the loop repeats until the check matches, with no card and no cap",
        )
        expect(t, name).toContain(
          'the running result is handed to it first — the preview started with its screenshots, or on a ticket where no preview runs before the check, the app the ticket agent starts from the worktree and stops by PID afterwards — and the check reads it at the current head; a commit after a `matches`, such as a CI fix, changes the head, so the check runs again on it',
        )
        // The order of the cycle is the project's workflow now, not an arrow chain in the text.
        expect(t.replaceAll('**intent**', 'intent'), name).toContain(
          "the project's workflow** (`get_workflow` with the ticket's id: its steps in order",
        )
        expect(t.replaceAll('**intent**', 'intent'), name).toContain(
          "the **intent** agent runs at its workflow step's effort (`auto` by default in every preset, which follows the ticket's complexity) before the hand-off".replaceAll(
            '**intent**',
            'intent',
          ),
        )
      }
      expect(flat(readme)).toContain('hunt, refute, merge, intent)')
    })

    it('every copy of the intent handoff carries the running-result handoff and the evidence rule, and none promises screenshots for non-UI push-backs', async () => {
      for (const [name, text] of [
        ['board skill', boardSkill],
        ['AGENTS.md', agentsDoc],
      ] as const) {
        const t = flat(text)
        expect(t, name).toContain(
          'the running result is handed to it first — the preview started with its screenshots, or on a ticket where no preview runs before the check, the app the ticket agent starts from the worktree and stops by PID afterwards — and the check reads it at the current head',
        )
        expect(t, name).toContain(
          'each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise',
        )
        expect(t, name).toContain('fixes the running result or browser-script handoff and runs it again')
        expect(t, name).not.toMatch(/each with (?:a|its) screenshot\b/i)
      }
      for (const [name, text] of [
        ['feature-review', featureReview],
        ['ticket agent', ticketAgent],
      ] as const) {
        const t = flat(text)
        expect(t, name).toContain(
          'the running result — the preview, or the app the ticket agent starts from the worktree when no preview runs before the check — its ready browser script',
        )
        expect(t, name).toContain(
          'each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise',
        )
        expect(t, name).toContain('the running result or browser-script handoff')
      }
      const todo = flat(todoReview)
      expect(todo).toContain(
        'a UI check drives the running result at desktop and phone width, light and dark, and uses the feature once, and without that drive its verdict is `not checked`, which is never accepted (fix the running result or browser-script handoff and run it again)',
      )
      expect(todo).toContain(
        'it runs on the running result handed to it first (the preview started before it, or the app the ticket agent starts from the worktree when no preview runs before the check)',
      )
      const mid = await workflowText('standard', 'mid')
      expect(mid).toContain(
        "Check these first at the top (the intent check's likely push-backs, up to three, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise)",
      )
      for (const text of [boardSkill, agentsDoc, featureReview, ticketAgent, todoReview])
        expect(flat(text)).not.toMatch(/each with (?:a|its) screenshot\b/i)
    })

    it('the context rule and the builder note carry the intent exception, and the runner passes the round on', async () => {
      const ex =
        "except the intent agent: it gets only the human's own words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of the ticket's posts itself"
      for (const [name, text] of [
        ['board skill', boardSkill],
        ['AGENTS.md', agentsDoc],
        ['server instructions', (await served()).instructions],
      ] as const) {
        expect(flat(text), name).toContain(ex)
      }
      for (const [name, text] of [
        ['board skill', boardSkill],
        ['AGENTS.md', agentsDoc],
      ] as const) {
        expect(flat(text).split(ex).length - 1, name).toBeGreaterThanOrEqual(2)
      }
      const { DEFAULT_AGENTS } = await import('./defaultAgents')
      const builder = DEFAULT_AGENTS.find((a) => a.name === 'builder')!
      expect(flat(builder.delegation)).toContain(
        "(the Agent tool's `effort`); the intent agent too, at the effort its own step gives, `auto` by default in every preset, which follows the ticket's complexity.",
      )
      const runner = flat(read(path.join(skills, 'agents', 'feature-review-runner.md')))
      expect(runner).toContain('`round` (optional): the review round this run is')
      expect(runner).toContain('ticket=<TICKET> round=<round> <flags>')
    })

    it('the server instructions, the review-queue and the todo-review skills carry the intent check, its effort and the todo-review skill its input rule', async () => {
      const { instructions } = await served()
      const i = flat(instructions)
      expect(i).toContain('refute, merge, and the intent check)')
      expect(i).toContain("the project's workflow: get_workflow with the ticket's id serves it")
      expect(i).toContain(
        "the intent check runs at its workflow step's effort (auto by default in every preset, which follows the ticket's complexity) before the hand-off",
      )
      expect(i).toContain(
        "the builder and the review's phase agents; the intent agent too, at the effort its own step gives, auto by default in every preset, which follows the ticket's complexity)",
      )
      const queue = flat(between(reviewQueue, '**Building**', '## Notes'))
      expect(queue).toContain("the build cycle of the project's workflow (`get_workflow`")
      expect(queue).toContain(
        "including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
      const todo = flat(todoReview)
      expect(todo).toContain(
        "including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
      )
      expect(todo).toContain(
        "except the intent agent: it gets only the human's own words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of the ticket's posts itself",
      )
    })

    it("every phase the round's shape lists runs, in every text that describes a round, and the cycle is no longer copied into the skills", async () => {
      // The delegation order and the round counts moved out of the skills into the project's workflow
      // (`get_workflow`): the old copies of the cycle are gone, and what replaces them says no listed phase is skipped.
      const full =
        'every review round runs spec, env, verify, two independent hunts, refute and the merge check'
      for (const [name, text] of [
        ['feature-review', featureReview],
        ['ticket agent', ticketAgent],
        ['board skill', boardSkill],
        ['AGENTS.md', agentsDoc],
      ] as const)
        expect(flat(text).toLowerCase(), name).not.toContain(full)
      const wf = await workflowText('standard', 'mid')
      // The rule moved from "every phase in every round" to "every phase the round's shape lists": round 1 every
      // phase, a later round every phase but the spec, a delta round what the written rule gives.
      expect(wf).not.toContain('Every phase this workflow lists for a round runs in every round.')
      expect(wf).toContain(
        "Every phase the round's shape lists runs.** None is skipped because the findings look obvious, the change looks small or a finding was already reproduced, and each phase posts its result, so a skipped phase is visible",
      )
      expect(wf).toContain('you may not widen a round, narrow one or skip a phase on your own')
      const fr = flat(featureReview)
      expect(fr).not.toContain('Every phase the plan lists runs in every review round')
      expect(fr).toContain(
        "Every phase the round's plan lists runs (round 1 every phase, a later round every phase but the spec, a delta round only what **Rounds after the first** gives); none is skipped because the findings look obvious, the change looks small or a finding was already reproduced, no round is widened or narrowed beyond what that rule gives, and each phase posts its result, so a skipped phase is visible",
      )
      expect(flat(ticketAgent)).toContain(
        'No listed step or phase is skipped on your own judgement**, not because the findings look obvious, the change looks small, a finding was already reproduced',
      )
      expect(flat(todoReview)).toContain(
        "The depth never drops a phase: every round runs every phase the ticket's workflow lists for the round's shape, `light` included",
      )
      expect(flat(boardSkill)).toContain(
        'None is skipped because findings look obvious, the change looks small or a finding was already reproduced',
      )
      expect(flat(agentsDoc)).toContain(
        'None is skipped because findings look obvious, the change looks small or a finding was already reproduced',
      )
      expect(fr).toContain('When it has none, no refute agent is started')
      expect(fr).toContain('**Every hunt the plan lists runs.**')
      expect(fr).toContain(
        '`light` | a depth name only: it has no effect on the phases, every phase the plan lists runs (every hunt included)',
      )
    })

    it('no text lets a phase be skipped any more: no light second-hunt drop, no trust in a clean first hunt, no skipped refute', async () => {
      const report = read(path.join(skills, 'skills', 'feature-review', 'report-template.md'))
      const summary = read(path.join(skills, 'skills', 'feature-review', 'summary-template.md'))
      const { DEFAULT_AGENTS } = await import('./defaultAgents')
      const notes = flat(DEFAULT_AGENTS.map((a) => a.delegation).join('\n'))
      const gone = [
        'A clean first hunt is not trusted',
        'a clean first hunt gets no second hunt',
        'a clean first hunt gets a second hunt',
        '**Light mode**',
        'In light mode',
        'light mode: no second hunt',
        'One hunt ran (light mode)',
        'skip Phase 3',
        'Skip Phase 3',
        'The one thing dropped is the second hunt',
        'except in a light review',
        'when there is at least one candidate',
        'when there is at least one',
        'at least one candidate or FAIL',
        'one hunt, refute',
      ]
      const texts = [featureReview, ticketAgent, todoReview, report, summary, boardSkill, agentsDoc, notes]
      for (const phrase of gone) for (const text of texts) expect(flat(text), phrase).not.toContain(phrase)
      // The report names the hunts the plan ran (two for the standard plan, one for the single reviewer).
      expect(flat(report)).toContain('Hunts: <how many ran: two for the standard plan> (independent)')
      expect(notes).toContain('As many independent hunts run as the workflow lists')
      expect(notes).toContain('a hunt is never skipped because another found nothing')
      expect(notes).toContain('With no candidate it is not started: the round records the')
      const depths = flat(between(ticketAgent, '| Depth | When |', 'A `RETRY` run (it reads'))
      expect(depths).toContain('with `light`: the same phases the workflow lists, none dropped')
      expect(depths).not.toContain('one hunt')
    })

    it('a low ticket keeps its path: no rounds, no depth, and the intent check still runs', async () => {
      // The low path's text (no review, the gate's evidence) is the gate step's now: read from `get_workflow`.
      const wf = await workflowText('standard', 'low')
      expect(wf).toContain('Run no review.')
      expect(wf).not.toContain('depth.md')
      expect(wf).not.toContain('/feature-review')
      expect(wf).toMatch(/- Review - skipped/)
      expect(wf).toMatch(/Intent check \[locked above low\] - built-in `intent`, effort low/)
      expect(flat(ticketAgent)).toContain('DEPTH: <light | standard | deep>')
      expect(flat(ticketAgent)).toContain(
        'none (no review for this ticket: <low ticket | no rounds | review off>)',
      )
      expect(flat(ticketAgent)).toContain('a low ticket skips the review, never the intent check')
    })

    it('the hand-off reads missingReviewPhases: the workflow text, the board skill, AGENTS.md and the tool descriptions', async () => {
      // The hand-off step's procedure moved into the workflow the board serves (`get_workflow`): read there.
      const handoff = (await workflowText('standard', 'mid')).split('Hand-off [locked]').pop()!
      expect(handoff).toContain('read `missingReviewPhases`')
      expect(handoff).toContain(
        'Run each missing phase, with a fix round through the builder if it needs code',
      )
      expect(handoff).toContain('before the hand-off stands')
      expect(flat(boardSkill)).toContain('`missingReviewPhases`')
      expect(flat(boardSkill)).toContain('It is a flag, not a refusal: run each missing phase')
      expect(flat(agentsDoc)).toContain('`missingReviewPhases`')
      expect(flat(todoReview)).toContain('`missingReviewPhases` is empty')
      const { tools } = await served()
      for (const name of ['update_ticket', 'get_ticket'])
        expect(tools.find((x) => x.name === name)!.description, name).toContain('missingReviewPhases')
      // They say what the check accepts after round 1: no spec, a delta round, a merge skipped as base unchanged.
      const update = tools.find((x) => x.name === 'update_ticket')!.description
      expect(update).toContain('a later round every phase but the spec (written once, in round 1)')
      expect(update).toContain(
        'a later round recorded as a delta round (a `review` span of the round whose note is `delta round`) one verify and one hunt per review of the round',
      )
      expect(update).toContain(
        'a `merge` span of the round whose note is `base unchanged` counts as its merge check',
      )
      expect(tools.find((x) => x.name === 'get_ticket')!.description).toContain(
        'a later round has no spec, a delta round needs verify and one hunt, a merge recorded as base unchanged counts',
      )
    })

    it('every text that describes the flag says a move out of review restarts the count', async () => {
      const restart =
        'Moving the ticket out of a review stage, to any other stage but Approved, restarts the count (only runs after the move count, from round 1): run a missing phase while the ticket stays in review.'
      expect(flat(boardSkill)).toContain(restart)
      expect(flat(agentsDoc)).toContain(restart)
      expect(await workflowText('standard', 'mid')).toContain(
        'while the ticket stays in review: moving it out of a review stage',
      )
      const { tools } = await served()
      expect(tools.find((x) => x.name === 'update_ticket')!.description).toContain(restart)
    })
  })

  describe('the review round reaches the phases, and a reused review is not rerun', () => {
    it('feature-review takes round=<n>, puts it in every phase brief and on each report', () => {
      const f = flat(featureReview)
      expect(f).toContain('| `round=<n>` | the review round this run is')
      expect(f).toContain('every phase brief carries it in its brief block')
      expect(f).toContain('`write_run_report` with `round`')
      expect(f).toContain('rounds past 20 are accepted everywhere, so never cap a round at 20')
      expect(f).toContain('| `1` when a board ticket is given and no round is |')
      expect(f).toContain(
        'the review round (`ROUND`, from `round=`, 1 when not given), the `NOTES` path written above',
      )
      expect(f).toContain(
        "every phase reads the notes before it runs commands; they carry the repo's vitest output line",
      )
      expect(f).toContain(
        "the review orchestrator records the run's report and phase under the phase's name and round",
      )
    })

    it('every phase brief carries one block with the ids and the report template text inline', () => {
      const f = flat(featureReview)
      expect(f).toContain('**The brief block.**')
      for (const label of ['projectId:', 'ticketId:', 'runId:', 'round:', 'agentName:', 'reportTemplate:'])
        expect(f).toContain(label)
      expect(f).toContain('${CLAUDE_SKILL_DIR}/../../run-reports/<agent>.md')
      expect(f).toContain("Never put a template path in a phase's brief")
      expect(f).toContain('The phase agent starts no span of its own')
      expect(f).toContain('The hand-off opens the run')
      expect(f).toContain('A second write with the same `runId` replaces the first report')
      expect(f).toContain('a report with no non-empty section is refused')
    })

    it('the ticket agent passes round=<n>, and the runner delegation passes it on', async () => {
      // The review step's procedure (the /feature-review call) is the workflow's now: read from `get_workflow`.
      const wf = await workflowText('standard', 'mid')
      expect(wf).toContain('ticket=<TICKET> round=<n> ports=<PORTS>')
      expect(wf).toContain('continuing after an intent return)')
      const { DEFAULT_AGENTS } = await import('./defaultAgents')
      const runner = flat(DEFAULT_AGENTS.find((a) => a.name === 'runner')!.delegation)
      expect(runner).toContain('the review round (`round=<n>`')
      expect(runner).toContain('passes it on to /feature-review')
    })

    it('board.md and AGENTS.md say a phase counts only with the round and the phase agent name', () => {
      for (const text of [boardSkill, agentsDoc]) {
        const f = flat(text)
        expect(f).toContain('carries the round')
        expect(f).toContain('last segment of the agent name names the phase agent')
        expect(f).toContain('a run with no round is not counted')
      }
    })

    it('a review the review step skipped because its head SHA survived is not rerun when the flag names it', async () => {
      const handoff = (await workflowText('standard', 'mid')).split('Hand-off [locked]').pop()!
      expect(handoff).toContain(
        "a round that the review step skipped because the head SHA's review had already survived",
      )
      expect(handoff).toContain('do not run it again')
      expect(handoff).toContain('any other missing phase is run')
      expect(flat(todoReview)).toContain(
        'had already survived is reused, named in the summary, and not rerun',
      )
      for (const text of [boardSkill, agentsDoc]) expect(flat(text)).toContain('had already survived')
    })

    it('feature-review item 5 carries the bound of the does-not-match loop', () => {
      const item = flat(between(featureReview, '5. **The intent check**', '## Delegation'))
      expect(item).toContain("ONE more review round of the ticket's workflow")
      expect(item).toContain('a ticket whose workflow lists no review has only the gate')
      expect(item).toContain("outside the complexity's round budget")
      expect(item).toContain('The loop repeats until the check says `matches`')
      expect(item).toContain('with no card and no cap')
      expect(item).not.toContain('It never asks the human')
    })
  })

  it('todo-review takes no rounds setting, and its brief to each ticket agent passes COMPLEXITY', () => {
    expect(todoReview).not.toContain('rounds=')
    expect(todoReview).not.toContain('ROUNDS=<n>')
    expect(todoReview).toContain('COMPLEXITY=<low, mid, high or max>')
  })

  it("todo-review says the orchestrator never changes a ticket's complexity, and the ticket agent never changes its own", () => {
    expect(flat(todoReview)).toContain("The orchestrator never changes a ticket's complexity")
    expect(flat(ticketAgent)).toContain("You never change a ticket's complexity")
  })

  it('todo-review reads each ticket level from the board into plan.md, and skips the DEPTH measure when the workflow lists no review', () => {
    const text = flat(todoReview)
    expect(text).toContain(
      'plan.md`: every ticket with its repo, its complexity (the `complexity` field of its list row)',
    )
    expect(text).toContain(
      "Skip this measure when the ticket's workflow lists no review round for it (a low ticket, a level with no rounds, or the review turned off)",
    )
    expect(text).toContain(
      'When the workflow lists a review for the ticket, a low ticket included, a review ran and is required, and the measure applies.',
    )
  })

  it('todo-review-ticket takes COMPLEXITY as its input and no ROUNDS input, and the workflow names the budget of each level', async () => {
    const text = flat(ticketAgent)
    expect(text).toContain('`COMPLEXITY` (`low`, `mid`, `high` or `max`')
    expect(ticketAgent).not.toContain('`ROUNDS`')
    // The counts moved out of the agent file into the project's workflow (`get_workflow`), as the rounds of every level.
    expect(text).not.toContain('low none, mid one round, high three, max up to ten')
    const wf = await workflowText('standard')
    expect(wf).toContain('rounds by complexity: low 0, mid 1, high 3, max 10')
    expect(await workflowText('standard', 'mid')).toContain('Review: up to 1 round.')
    expect(await workflowText('standard', 'high')).toContain('Review: up to 3 rounds.')
    expect(await workflowText('standard', 'max')).toContain('Review: up to 10 rounds.')
    expect(await workflowText('standard', 'low')).toContain('Review: none for this ticket.')
    expect(wf).toContain(
      'Round 1 is the first build with its gate and its review; every later round is a fix pass, each followed by the gate and a review',
    )
  })

  it('todo-review-ticket ends the cycle at a round that survives, and loops on a round that does not until the stop rule ends it', async () => {
    const wf = await workflowText('standard', 'mid')
    expect(wf).toContain('A surviving round ends the cycle')
    expect(wf).toContain('until the stop rule ends the cycle')
    expect(wf).toContain('The count is the budget shown, and the ceiling is budget plus three rounds')
    // As a rule of every workflow, the ticket agent never asks for a review round, at any round.
    expect(flat(ticketAgent)).toContain('**Review never asks.**')
    expect(flat(ticketAgent)).toContain('`ask_decision`')
    expect(flat(ticketAgent)).toContain('the BLOCKER line of your result carries it')
  })

  it('a round that does not survive goes back to the builder until the stop rule ends the cycle: no budget card and no Unreviewed fix line', async () => {
    const budgetOf = (text: string) =>
      text.slice(text.indexOf('**The budget**'), text.indexOf('**Who runs each phase.**'))
    for (const [preset, level] of [
      ['standard', 'mid'],
      ['standard', 'high'],
      ['standard', 'max'],
      ['thorough', 'mid'],
      ['maximum', 'high'],
    ] as const) {
      const text = await workflowText(preset, level)
      const at = `${preset} ${level}`
      expect(budgetOf(text), at).toContain('the stop rule above ends the cycle, at the ceiling at the latest')
      expect(budgetOf(text), at).toContain(
        'The review never asks and never posts a decision card, at any round',
      )
      expect(budgetOf(text), at).toContain(
        'The count is the budget shown, and the ceiling is budget plus three rounds',
      )
      expect(budgetOf(text), at).toContain('A surviving round ends the cycle at every level.')
      expect(budgetOf(text), at).toContain('a `deep` review earns no extra round')
      expect(text, at).not.toContain('the budget asks the human nothing')
      expect(text, at).not.toContain('(keep going or drop)')
    }
  })

  it("a criterion a round failed needs the builder's execution evidence, checked at the gate", async () => {
    for (const [preset, level] of [
      ['standard', 'mid'],
      ['standard', 'high'],
      ['standard', 'max'],
      ['thorough', 'mid'],
      ['maximum', 'high'],
    ] as const) {
      const text = await workflowText(preset, level)
      expect(text, `${preset} ${level}`).toContain(
        "Each criterion a round failed needs the builder's execution evidence (a test that runs the real code, an HTTP call, a browser action), checked at your gate as the gate checks a ticket with no review: a criterion without it is a gate return.",
      )
    }
    // A low ticket has no review and no later round: none of this is served to it.
    expect(await workflowText('standard', 'low')).not.toContain('Each criterion a round failed')
    // The ticket agent's contract lets the builder's evidence stand in for the verify phase there.
    const contract = flat(between(ticketAgent, '## The contract', '## '))
    expect(contract).toContain(
      'So it does, checked at your gate, for a criterion that failed in a review round and was fixed in the fix pass after it.',
    )
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const builder = flat(DEFAULT_AGENTS.find((a) => a.name === 'builder')!.delegation)
    expect(builder).toContain(
      'That fix pass returns execution evidence for each criterion the round failed, as for a low ticket, and the gate checks it.',
    )
  })

  it('a RETRY or re-queued run keeps the skip rule: the review runs unless the head already has a surviving one', async () => {
    for (const [preset, level] of [
      ['standard', 'mid'],
      ['standard', 'high'],
      ['thorough', 'mid'],
    ] as const) {
      const text = await workflowText(preset, level)
      const at = `${preset} ${level}`
      expect(text, at).toContain('Skip the review, on a `RETRY` or re-queued run too, only when')
      expect(text, at).toContain('Otherwise run `/feature-review`')
    }
  })

  it('the summary carries Readings I chose and no unreviewed-fix line, at any level', async () => {
    const mid = await workflowText('standard', 'mid')
    expect(mid).toContain('**Readings I chose** is its first section, right after that line')
  })

  it('the hand-off stands on the gate and the intent check, with no card for the budget', async () => {
    const mid = await workflowText('standard', 'mid')
    expect(mid).toContain('Only after the intent check returned `matches` on the head being handed off.')
    expect(mid).toContain('Also read `missingReviewPhases`')
    expect(mid).toContain("When a review ran and the PR's head SHA is the SHA whose review survived")
  })

  it("todo-review's decision category is the spec and build cards only, and review rounds are never a decision", () => {
    const t = flat(todoReview)
    const decision = flat(between(todoReview, '- `decision`:', '- `credential`:'))
    expect(decision).toContain('a card the spec step or the build posted')
    expect(decision).toContain('is not a decision')
    expect(decision).not.toContain("the workflow's rounds used up")
    expect(decision).toContain('an unattended run never answers it (`answer_decision`)')
    expect(t).toContain(
      "A relaunch after the human's answer, or after a comment that moved the ticket back to In progress, is not a send-back and does not count toward that limit.",
    )
    expect(t).not.toContain('Unreviewed fix')
  })

  it('mid runs one build-and-review round: a round that does not survive goes back to the builder, and the count does not stop the loop', async () => {
    const text = await workflowText('standard', 'mid')
    expect(text).toContain('Review: up to 1 round.')
    expect(text).toContain('the stop rule above ends the cycle, at the ceiling at the latest')
    // No other sentence gives mid a second round.
    for (const phrase of [
      'mid two',
      'mid, two',
      'mid gets',
      'up to two rounds',
      'a second round',
      'another round',
    ]) {
      expect(text, phrase).not.toContain(phrase)
    }
    const { instructions } = await served()
    expect(flat(instructions)).toContain('a review round that does not survive goes back to the builder')
  })

  it('high runs up to three build-and-review rounds: a surviving round ends the cycle, and there is no fourth round', async () => {
    const text = await workflowText('standard', 'high')
    expect(text).toContain('Review: up to 3 rounds.')
    expect(text).toContain('rounds: 3. Each round runs these phases')
    expect(text).toContain(
      'Round 1 is the first build with its gate and its review; every later round is a fix pass, each followed by the gate and a review',
    )
    expect(text).toContain('A surviving round ends the cycle: go on to the next step.')
    expect(text).toContain('The count is the budget shown, and the ceiling is budget plus three rounds')
    expect(text).toContain('a `deep` review earns no extra round')
    expect(text).not.toContain('fourth')
    expect(text).not.toContain('round 4')
  })

  it('max runs up to ten rounds: round 1 the first build, later rounds fix passes, and the loop runs until the stop rule ends it', async () => {
    const text = await workflowText('standard', 'max')
    // The counts are the workflow's: the agent file's description no longer lists them.
    expect(ticketAgent).not.toMatch(/^description: .*max up to ten/m)
    expect(text).toContain('Review: up to 10 rounds.')
    expect(text).toContain('rounds: 10. Each round runs these phases')
    expect(text).toContain('the rounds are the count shown, not a quota')
    expect(text).toContain('A surviving round ends the cycle at every level.')
    // The ceiling ends the loop: the stop rule, not the count alone, decides.
    const budget = text.slice(text.indexOf('**The budget**'), text.indexOf('**The effort**'))
    expect(budget).toContain('the stop rule above ends the cycle, at the ceiling at the latest')
    expect(budget).toContain('The review never asks and never posts a decision card, at any round')
    expect(budget).toContain('The count is the budget shown, and the ceiling is budget plus three rounds')
    expect(budget).not.toContain('before round')
    expect(budget).not.toContain('check in with the human')
    // Max is for work built from scratch, and a feature is never max.
    expect(budget).toContain('built from scratch')
    expect(budget).toContain('a feature in an existing codebase is never max, however difficult')
    expect(budget).toContain('The complexity sets the budget at every review depth')
  })

  it('Review depth keeps the size rule for max, and nothing claims max forces a deeper review', () => {
    const depth = flat(between(ticketAgent, '## Review depth', '## Escalation'))
    expect(depth).toContain('When the workflow lists no review for the ticket there is no depth')
    // A later round's depth comes from its fix diff (the review step's rule), so it no longer only moves up.
    expect(depth).not.toContain('The depth only moves up')
    expect(depth).toContain("a later round takes the depth the review step's rule gives from its fix diff")
    expect(depth).toContain("The round budget is the workflow's rounds for the complexity, at every depth.")
    for (const claim of ['forces deep', 'always deep', 'deep on every round', 'max runs at deep']) {
      expect(depth, claim).not.toContain(claim)
      expect(flat(reviewQueue), claim).not.toContain(claim)
    }
    // The queue hands each ticket the rounds its workflow gives, at the depth the size rule picks.
    expect(flat(reviewQueue)).toContain("the rounds a ticket gets are the workflow's for its level")
    expect(flat(reviewQueue)).not.toContain('a max ticket up to ten')
  })

  it('todo-review-ticket runs a low ticket with no spec agent and no review, and the builder verifies it itself', async () => {
    // The low path's procedures moved into the workflow's steps: read from the text served for a low ticket.
    const text = await workflowText('standard', 'low')
    expect(text).toMatch(/- Spec - skipped/)
    expect(text).toContain('there is no spec and no spec agent')
    expect(text).toContain('When the workflow has no review for this ticket')
    expect(text).toContain('the builder codes and verifies itself')
    expect(text).toContain('Its return gives the evidence per criterion')
    expect(flat(ticketAgent)).toContain(
      'For a ticket the workflow gives no review (a ticket of low complexity)',
    )
  })

  it("low survives on the gate and the builder's evidence, a criterion without evidence is a gate return, and the preview and hand-off follow as for any ticket", async () => {
    const text = await workflowText('standard', 'low')
    expect(text).toContain(
      "the change survives when the gate passed and the builder's evidence covers every criterion",
    )
    expect(text).toContain(
      'A criterion without that evidence goes back to the builder as a gate return, again after each return',
    )
    // The no-review path reaches the preview only through a gate that passed with that evidence for every criterion.
    expect(text).toContain('until every criterion has evidence, below')
    expect(text).toContain('Only a gate that passed with that evidence for every criterion may go on.')
    expect(text).toContain('for a ticket with no review, until every criterion has evidence, below')
    // The preview (evidence) and the hand-off come next, in order; the preview names the no-review case.
    expect(text).toContain(
      'This workflow runs no review for the ticket, so its screenshots come from the preview.',
    )
    const at = (label: string) => text.search(new RegExp(`## \\d+\\. ${label}`))
    expect(at('Gate')).toBeGreaterThan(at('Build'))
    expect(at('Preview')).toBeGreaterThan(at('Gate'))
    expect(at('Intent check')).toBeGreaterThan(at('Preview'))
    expect(at('Hand-off')).toBeGreaterThan(at('Intent check'))
    expect(text).toContain("Every item, in order, as the board skill's hand-off checklist says")
  })

  it('todo-review-ticket sends a failed gate back on each return, with no card, and a gate return uses no review round', async () => {
    const text = await workflowText('standard', 'mid')
    expect(text).toContain('A gate return uses up no review round')
    expect(text).toContain(
      'Each return sends the builder back again, with no card and no cap, until the checks pass',
    )
    expect(flat(ticketAgent)).toContain('**Review never asks.**')
  })

  it('todo-review-ticket keeps the review depth rules for mid and high, and its Review depth section names no ROUNDS budget', () => {
    const depth = between(ticketAgent, '## Review depth', '## Escalation')
    expect(depth).not.toContain('ROUNDS')
    expect(depth).toContain('`light`')
    expect(depth).toContain('`standard`')
    expect(depth).toContain('`deep`')
  })

  it('todo-review-ticket keeps nine labelled output lines, with ROUNDS 0 and VERDICT and DEPTH none for a low ticket', () => {
    const lines = between(ticketAgent, '## Output').split('```')[1]!.trim().split('\n')
    expect(lines.map((line) => line.split(':')[0])).toEqual([
      'STATUS',
      'TICKET',
      'VERDICT',
      'ROUNDS',
      'DEPTH',
      'PR',
      'PREVIEW',
      'BLOCKER',
      'NOTES',
    ])
    const line = (label: string) => lines.find((l) => l.startsWith(`${label}:`))!
    expect(line('ROUNDS')).toContain('0 when the workflow lists no review for the ticket')
    expect(line('VERDICT')).toContain('(no review for this ticket: <low ticket | no rounds | review off>)')
    expect(line('DEPTH')).toContain('(no review for this ticket: <low ticket | no rounds | review off>)')
  })

  it("todo-review-ticket's hand-off names the level and what checked it, and records a review only when one ran", async () => {
    // The summary and PR steps' procedures are the workflow's now: read from the served text.
    const wf = await workflowText('standard', 'mid')
    expect(wf).toContain(
      '"How it was tested" names the level (`low`, `mid`, `high` or `max`) and the workflow\'s preset',
    )
    expect(wf).toContain("When a review ran and the PR's head SHA is the SHA whose review survived")
  })

  it('the default builder note sends the review rounds to the workflow; the spec note names the low exception', async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const byName = Object.fromEntries(DEFAULT_AGENTS.map((a) => [a.name, flat(a.delegation)]))
    // The rounds per level moved into the project's workflow: the note points at it and keeps the rules that hold in every one.
    expect(byName.builder).not.toContain('none for low, one for mid, three for high, up to ten for max')
    expect(byName.builder).toContain(
      "How many review rounds the ticket gets is its workflow's (`get_workflow`; the rounds follow its complexity), round 1 being the first build and its review",
    )
    expect(byName.builder).not.toContain('(ship as is, keep going, or drop)')
    expect(byName.builder).toContain(
      "until the review step's stop rule ends the cycle (a round whose reproduced findings are all minor (at least one reproduced finding: a round with only traced findings is not one), or the ceiling of budget plus three rounds, whatever the round found).",
    )
    expect(byName.builder).toContain(
      'With no review, its checks return the build, again after each return with no card and no cap',
    )
    expect(byName.builder).toContain('until the checks pass and every criterion has evidence.')
    expect(byName.builder).toContain(
      'after every review (**runner**) whose round goes back to the builder (it neither survives nor ends clean), whatever the round count.',
    )
    expect(byName.spec).toContain('Not on a low ticket')
  })

  it('the builder persona says a ticket with no spec step asks its two-readings points before it writes any code', async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const builder = flat(DEFAULT_AGENTS.find((a) => a.name === 'builder')!.instructions)
    expect(builder).toContain(
      'on a ticket with no spec step, the build itself asks, before it writes any code, its decisive questions',
    )
  })

  it("the builder's delegation names a round that goes back as one that neither survives nor ends clean", async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const builder = flat(DEFAULT_AGENTS.find((a) => a.name === 'builder')!.delegation)
    expect(builder).toContain('(it neither survives nor ends clean)')
  })

  it("the builder and runner delegation notes send a low ticket's build to hand-off with no runner, and no note says three fix rounds", async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const byName = Object.fromEntries(DEFAULT_AGENTS.map((a) => [a.name, flat(a.delegation)]))
    expect(byName.builder).toContain(
      "except for a ticket the workflow gives no review (a low ticket): its build goes to hand-off on the project's checks and the builder's evidence, with no runner",
    )
    expect(byName.runner).toContain(
      "except a low ticket's build, which goes to hand-off on the project's checks and the builder's evidence, with no runner",
    )
    // A round that does not survive goes back to the builder until the stop rule ends the cycle: the review never asks.
    expect(byName.runner).not.toContain('(ship as is, keep going, or drop)')
    expect(byName.runner).toContain('every other round goes back to **builder** with the findings')
    expect(byName.runner).toContain('a clean round (no reproduced or traced finding')
    expect(byName.runner).toContain(
      "until the review step's stop rule ends the cycle (a round whose reproduced findings are all minor (at least one reproduced finding: a round with only traced findings is not one), or the ceiling of budget plus three rounds): the review never asks.",
    )
    for (const [name, text] of Object.entries(byName)) expect(text, name).not.toContain('three fix rounds')
  })

  it('board.md, the MCP instructions and AGENTS.md give the rounds as the workflow sets them, never "at most three rounds"', async () => {
    const { instructions } = await served()
    for (const [name, text] of Object.entries({
      'board.md': boardSkill,
      'MCP instructions': instructions,
      'AGENTS.md': agentsDoc,
    })) {
      expect(flat(text), name).toContain(
        "how many review rounds a ticket gets and at what effort is the project's workflow",
      )
      expect(flat(text), name).toContain('get_workflow')
      expect(flat(text), name).not.toContain('none for low, one for mid, three for high, up to ten for max')
      expect(flat(text), name).not.toContain('at most three rounds')
    }
  })

  it('board.md, the MCP instructions and AGENTS.md say a review round that does not survive goes back to the builder, and max is for work built from scratch', async () => {
    const { instructions } = await served()
    for (const [name, text] of Object.entries({
      'board.md': boardSkill,
      'MCP instructions': instructions,
      'AGENTS.md': agentsDoc,
    })) {
      expect(flat(text), name).toContain('a review round that does not survive goes back to the builder')
      expect(flat(text), name).not.toContain('a mid ticket stops after its review')
      expect(flat(text), name).toContain(
        'a feature in an existing codebase is at most high, however difficult',
      )
    }
  })

  it('the MCP get_ticket and list_tickets descriptions say that complexity is returned, low, mid or high', async () => {
    const { tools } = await served()
    for (const name of ['get_ticket', 'list_tickets']) {
      expect(tools.find((t) => t.name === name)?.description, name).toContain(
        'complexity (low, mid, high or max',
      )
    }
  })

  it('README and board.md name complexity where the ticket fields are listed', () => {
    const row = readme
      .split('\n')
      .find((l) => l.includes('`/api/projects/:id/tickets`') && l.includes('`/api/tickets/:id`'))
    expect(row, 'the README row for tickets').toBeDefined()
    expect(row).toContain('`complexity` on create and PATCH')
    expect(row).toContain('`max`')
    expect(between(boardSkill, 'Creating a top-level ticket', '\n\n')).toContain('`complexity`')
  })

  it('every text that lists the levels lists all four, and no shipped text still gives only three', async () => {
    const { instructions, tools } = await served()
    const texts: Record<string, string> = {
      'board.md': boardSkill,
      'MCP instructions': instructions,
      'MCP tool descriptions': tools.map((t) => t.description).join('\n'),
      'AGENTS.md': agentsDoc,
      'README.md': readme,
      'todo-review': todoReview,
      'todo-review-ticket': ticketAgent,
      'review-queue': reviewQueue,
      'feature-review': featureReview,
      'defaultAgents.ts': read(path.join(import.meta.dirname, 'defaultAgents.ts')),
    }
    for (const [name, text] of Object.entries(texts)) {
      const flatText = flat(text)
      expect(flatText, name).not.toContain('low, mid or high')
      expect(flatText, name).not.toMatch(/none for low, one for mid, three for high(?!, up to ten for max)/)
    }
    // The rounds per level live in the project's workflow: the texts point at it instead of giving the counts.
    for (const [name, text] of Object.entries({
      'board.md': boardSkill,
      'AGENTS.md': agentsDoc,
      'todo-review': todoReview,
      'review-queue': reviewQueue,
      'todo-review-ticket': ticketAgent,
    }))
      expect(flat(text), name).not.toMatch(/up to ten|max up to/)
    expect(flat(instructions)).toContain(
      "how many review rounds a ticket gets and at what effort is the project's workflow",
    )
    expect(flat(reviewQueue)).toContain("the rounds a ticket gets are the workflow's for its level")
    expect(flat(readme)).toContain("the review rounds the ticket's workflow gives for the level")
    // Max is for work built from scratch, and a feature in an existing codebase is at most high.
    for (const [name, text] of Object.entries({
      'board.md': boardSkill,
      'MCP instructions': instructions,
      'AGENTS.md': agentsDoc,
      'review-queue': reviewQueue,
    }))
      expect(flat(text), name).toMatch(/at most high|never max/)
    expect(await workflowText('standard', 'max')).toContain('a feature in an existing codebase is never max')
  })

  it('no shipped text tells an agent to use a rounds setting', async () => {
    const { instructions, tools } = await served()
    const reviewFiles = fs
      .readdirSync(skills, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.md'))
    const texts: Record<string, string> = {
      ...Object.fromEntries(reviewFiles.map((f) => [f, read(path.join(skills, f))])),
      'skill/board.md': boardSkill,
      'AGENTS.md': agentsDoc,
      'README.md': readme,
      'defaultAgents.ts': read(path.join(import.meta.dirname, 'defaultAgents.ts')),
      'MCP instructions': instructions,
      'MCP tool descriptions': tools.map((t) => t.description).join('\n'),
    }
    const banned = /rounds=|ROUNDS=|at most three rounds|three fix rounds/
    expect(Object.keys(texts).filter((name) => banned.test(texts[name]!))).toEqual([])
  })

  it("the skill and agent descriptions, and the review-queue build paragraph, follow the project's workflow and promise no review for every ticket", () => {
    // The descriptions no longer list the order or the counts: they say the project's workflow sets them.
    expect(todoReview).toMatch(
      /^description: .*follows the project's workflow for it \(the board serves it: get_workflow\)/m,
    )
    expect(todoReview).not.toMatch(/^description: .*low none, mid one/m)
    expect(ticketAgent).toMatch(/^description: .*by following the project's workflow/m)
    expect(ticketAgent).not.toMatch(/^description: .*(max up to ten|low gets no review)/m)
    expect(featureReview).toMatch(/^description: .*the ticket's workflow \(get_workflow\)/m)
    const building = reviewQueue.slice(reviewQueue.indexOf('**Building**'))
    expect(flat(building)).toContain('no spec step and no review (a low ticket) has no spec agent')
  })
  it("sets the agents' effort from the complexity: low for low, medium for mid and high", async () => {
    const { COMPLEXITY_EFFORT } = await import('#/lib/constants')
    expect(COMPLEXITY_EFFORT).toEqual({ low: 'low', mid: 'medium', high: 'medium', max: 'high' })
    const rule =
      "low for a low ticket, medium for mid and high, high for max; the orchestrator passes it as the Agent tool's"
    const { instructions } = await served()
    for (const [name, text] of Object.entries({
      'board.md': boardSkill,
      'MCP instructions': instructions,
      'AGENTS.md': agentsDoc,
    }))
      expect(flat(text).replace(/`/g, ''), name).toContain(rule)
    expect(flat(readme)).toContain(
      "the agents' effort, `low` for low, `medium` for mid and high and `high` for max",
    )
    expect(flat(todoReview)).toContain(
      "Pass `effort` on the Agent call as the ticket's complexity sets it: `low` for low, `medium` for mid and high, `high` for max",
    )
    // The effort rule is the workflow's `auto`, read as a step's effort by the ticket agent; the call is the review step's.
    expect(flat(ticketAgent)).toContain(
      "The effort a step names (a level, or `auto`: low for a low ticket, medium for mid and high, high for max) is the Agent tool's `effort` on **every** agent you start for that step",
    )
    expect(await workflowText('standard', 'mid')).toContain("browser=<BROWSER> effort=<this step's effort>`")
    expect(featureReview).toContain(
      "high>` | the thinking effort of every phase agent, passed as the Agent tool's `effort`",
    )
    expect(featureReview).toContain("pass it as `effort` on every phase agent's Agent call")
    expect(flat(reviewQueue)).toContain(
      "pass `effort` on the Agent call and `effort=` to the runner as the ticket's complexity sets it (`low` for low, `medium` for mid and high, `high` for max)",
    )
    expect(flat(reviewQueue)).toContain('runs at the effort its workflow step names')
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const builder = DEFAULT_AGENTS.find((a) => a.name === 'builder')!
    expect(flat(builder.delegation)).toContain(
      'runs at the effort its workflow step names, `auto` being low for low, medium for mid and high, high for max',
    )
  })

  it('splits heavy runs from light ones: only a build, e2e or the full unit suite takes a test slot', () => {
    const text = flat(ticketAgent)
    expect(text).toContain(
      "**Heavy**: a build (your gate's end-to-end build, a preview build), the end-to-end tests, scoped or full, and the full unit suite.",
    )
    expect(text).toContain(
      '**Not heavy**: the typecheck, lint, the formatter (`prettier`), the migration check (`check:migrations`), the unit tests scoped to the changed files, and a targeted probe test.',
    )
    expect(text).toContain('The light ones take no slot, and nothing waits on one for them.')
    expect(text).not.toContain("Heavy runs are the project's checks")
    const review = flat(todoReview)
    expect(review).toContain('a heavy run holds one slot, a light one none')
    expect(review).toContain(
      'the typecheck, lint, formatter, migration check, scoped unit tests and probe tests take none',
    )
  })

  it('uses N = 2 slots, and caps parallel one above the slot count with that same number', () => {
    expect(flat(ticketAgent)).toContain('has N = 2 of them, and a light run holds none')
    const review = flat(todoReview)
    expect(review).toContain('`QUEUE/locks/tests-<repo id>-1` … `-N` (N = 2, the measured count)')
    expect(review).toContain(
      'maximum tickets in flight, 1 to N+1 (so 1 to 3 with N = 2; the cap is one more than the repo',
    )
    expect(review).toContain('With N = 2 that is 3 in flight.')
    // The measured number is named once; no other slot count or cap appears in the served bundle.
    for (const text of [flat(ticketAgent), review]) {
      expect(text).not.toContain('tests-<repo id>-3')
      expect(text).not.toContain('tests-<REPO_ID>-3')
    }
  })

  it('takes its slots with the slot script, never by hand: it claims, releases and never deletes another holder', () => {
    const text = flat(ticketAgent)
    expect(text).toContain(
      'node ~/.claude/board-slot.mjs run --locks SLOTS --repo REPO_ID --project PROJECT --ticket TICKET --step <name> -- <command>',
    )
    expect(text).toContain(
      'It takes the first free slot of `SLOTS` for this repo, waits in a queue while none is free',
    )
    expect(text).toContain('and frees the slot when the command ends, however it ends.')
    expect(text).toContain(
      'no `mkdir` of a slot folder, no holder file written by hand, no `rm -r` of a slot',
    )
    expect(text).toContain('**Never remove a slot another ticket holds**, however old it looks.')
    expect(text).toContain('The script reclaims a slot only when its holder')
    expect(flat(todoReview)).toContain(
      "You are the only one besides the holder who clears a dead run's slot, and only when its `holder.txt` names that ticket.",
    )
  })

  it('runs a full suite alone: run --full waits for every numbered slot, and a scoped claim backs off while it runs', () => {
    const text = flat(ticketAgent)
    expect(text).toContain('Pass `--full` to `run` for the full unit suite or the full')
    expect(text).toContain('It waits until every numbered slot is free, and new numbered claims wait while')
    expect(text).toContain(
      "A scoped run's claim backs off by itself when a full run starts, so the two never overlap.",
    )
    expect(flat(todoReview)).toContain('`QUEUE/locks/tests-<repo id>-full` for a full suite')
  })

  it('writes one build record for the head and reuses it in the review only at that same SHA', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const text = await workflowText('standard', 'mid')
    expect(text).toContain('write `WORKDIR/02-build.md` with the head SHA')
    expect(text).toContain('the artifact path (`<worktree>/.output-e2e`) and the ISO time')
    expect(text).toContain('build=<WORKDIR/02-build.md>')
    const review = flat(read(path.join(skills, 'skills', 'feature-review', 'SKILL.md')))
    expect(review).toContain('| `build=<path>` |')
    expect(review).toContain('| `slots=<dir>` |')
    expect(review).toContain('records `E2E_SKIP_BUILD=1`')
    expect(review).toContain(
      'A different SHA is stale: the record is ignored and the env agent builds once at this commit.',
    )
    expect(review).toContain('Nothing is reused across heads.')
    const env = flat(read(path.join(skills, 'agents', 'feature-review-env.md')))
    expect(env).toContain('record `E2E_SKIP_BUILD=1` in `00-env.md`')
    expect(env).toContain('a different SHA is stale, so ignore the record, build once here and record that')
    const verify = flat(read(path.join(skills, 'agents', 'feature-review-verify.md')))
    expect(verify).toContain('records a reused build (`E2E_SKIP_BUILD=1`), run the end-to-end command')
  })

  it('warms node_modules by hardlink copy, never a symlink or junction, and installs offline only on a lockfile difference', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const env = flat(read(path.join(skills, 'agents', 'feature-review-env.md')))
    expect(env).toContain('`cp -al MAIN/node_modules WORKTREE/node_modules`')
    expect(env).toContain('never a symlink or a junction')
    expect(env).toContain("breaks the board's preview install, which cannot purge through one")
    expect(env).toContain('only when a lockfile differs from the prepared copy')
    expect(env).toContain('Copy its `node_modules` with `cp -al` into a real directory')
    const text = await workflowText('standard', 'mid')
    expect(text).toContain('`cp -al <prepared>/node_modules <path>/node_modules`')
    expect(text).toContain('never a symlink or a junction')
    // Nothing served still offers the symlink it replaced.
    const reviewFiles = fs
      .readdirSync(skills, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.md'))
    for (const file of reviewFiles) {
      expect(read(path.join(skills, file)), file).not.toContain('junction or symlink')
    }
  })

  it('reruns only what a fix pass touches, and leaves the full suites to CI', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const text = await workflowText('standard', 'mid')
    expect(text).toContain(
      'A fix pass reruns only what its findings touch: the failed end-to-end spec file(s) and the unit files related to the changed files (`vitest related <changed files>`, or the project',
    )
    expect(text).toContain('never the whole gate')
    expect(text).toContain('the full unit and end-to-end suites stay in CI')
    expect(text).toContain(
      'A fix pass reruns the failed end-to-end spec file(s), the unit files related to the changed files (`vitest related <changed files>`, or the project',
    )
  })

  it('hands the context pack, 00-context.md, to every phase', () => {
    for (const file of [
      'feature-review-spec.md',
      'feature-review-env.md',
      'feature-review-verify.md',
      'feature-review-hunt.md',
      'feature-review-refute.md',
      'feature-review-merge.md',
    ]) {
      expect(flat(read(path.join(skills, 'agents', file))), file).toContain('00-context.md')
    }
    const review = flat(read(path.join(skills, 'skills', 'feature-review', 'SKILL.md')))
    expect(review).toContain(
      '`00-context.md` as the context pack (every phase reads it: spec, env, verify, hunt, refute and merge)',
    )
    expect(review).toContain(
      'the spec phase extends it with the changed files, their tests, their direct callers, the decisions and their answers, and the runbook',
    )
    const spec = flat(read(path.join(skills, 'agents', 'feature-review-spec.md')))
    expect(spec).toContain(
      'the changed files and their tests and callers, the decisions and their answers, and the runbook',
    )
    expect(spec).toContain('write into `00-context.md` what you established')
  })

  it('gives the next free slot to the ticket closest to hand-off, and never waits on a slot nothing needs', () => {
    const text = flat(ticketAgent)
    expect(text).toContain('The next free slot goes to the ticket closest to hand-off')
    expect(text).toContain('a ticket still in its first build')
    expect(text).toContain('never wait on one you do not need')
    const review = flat(todoReview)
    expect(review).toContain('the ticket closest to hand-off')
    expect(review).toContain('never waits on one it does not need')
    expect(review).toContain('Fill every free ticket slot with the pending ticket closest to hand-off')
  })

  it('gates a parent of five or more lanes behind a pilot of its first two and one question card', () => {
    const review = flat(todoReview)
    expect(review).toContain(
      'When a ticket has five or more lanes to run, start at most its first two as a pilot',
    )
    expect(review).toContain('leave the other N = total − 2 waiting')
    expect(review).toContain('with fewer than five, there is no pilot gate and its lanes start as before')
    expect(review).toContain('Is this what you meant, before I build the other N?')
    expect(review).toContain('"Yes — build the other N" recommended')
    expect(review).toContain('Change direction first')
    expect(review).toContain('with the answer in their briefs, its words as the human gave them')
    expect(review).toContain('so no lane rediscovers them')
    expect(review).toContain('or to move a parent with a pilot card to `blocked`')
    expect(review).toContain("lane's work is finished and moved to `done`")
    expect(review).toContain('Approving the parent closes its non-closed lanes into the done stage')
  })

  it('takes a slot only around a heavy run in each phase: verify and merge yes, hunt and refute never', () => {
    const phase = (file: string) => flat(read(path.join(skills, 'agents', file)))
    expect(phase('feature-review-verify.md')).toContain(
      'Only the heavy runs take a test slot, from the exact `Test slots:` folders in `00-env.md` (or the `SLOTS` folder and repo id the prompt gives)',
    )
    expect(phase('feature-review-merge.md')).toContain('Take a test slot only for a heavy run')
    for (const file of ['feature-review-hunt.md', 'feature-review-refute.md']) {
      expect(phase(file), file).toContain(
        'Targeted unit tests and probe tests are light and take no test slot',
      )
    }
    const review = flat(read(path.join(skills, 'skills', 'feature-review', 'SKILL.md')))
    expect(review).toContain(
      'Only the heavy runs take a test slot, from the exact `Test slots:` folders in `00-env.md`',
    )
    expect(review).toContain('Its heavy part')
    expect(review).toContain('and neither do the hunt')
  })

  it('builds on the merged tree for the merge check, and never labels an old artifact with a new head', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const merge = flat(read(path.join(skills, 'agents', 'feature-review-merge.md')))
    expect(merge).toContain(
      "Do not reuse the caller's build here, even when `00-env.md` records `E2E_SKIP_BUILD=1`",
    )
    expect(merge).toContain('Build the merged tree once in a test slot')
    expect(merge).toContain('`BOARD_BUILD_DIR=.output-e2e pnpm build`')
    expect(merge).toContain('running the recorded end-to-end command with `E2E_SKIP_BUILD=1` removed')
    expect(merge).toContain(
      'Never run it with the flag on the merged tree, and never build the merged tree twice',
    )
    expect(merge).toContain('releases its slot and waits for the full suite, as the gate does')
    expect(merge).toContain(
      'The recorded build is reused only when the base was already an ancestor (step 2)',
    )
    const review = flat(read(path.join(skills, 'skills', 'feature-review', 'SKILL.md')))
    expect(review).toContain(
      "Because it merged the base, it never reuses the caller's build record, `E2E_SKIP_BUILD=1` or not",
    )
    expect(review).toContain('It builds the merged tree once')
    expect(review).toContain('Never with the flag on the merged tree, and never two builds')
    expect(review).toContain('releases its slot and waits for the full suite, as the gate does')
    const text = await workflowText('standard', 'mid')
    expect(text).toContain(
      'a fix pass that built nothing deletes the record, and the next review builds once at the new head',
    )
    expect(text).toContain(
      'rewrites `WORKDIR/02-build.md` at the new head only when it ran the end-to-end run',
    )
  })

  it('takes a test slot for a targeted end-to-end run in the hunt and refute phases too', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const phase = (file: string) => flat(read(path.join(skills, 'agents', file)))
    for (const file of ['feature-review-hunt.md', 'feature-review-refute.md']) {
      const text = phase(file)
      expect(text, file).toContain('Targeted unit tests and probe tests are light and take no test slot')
      expect(text, file).toContain(
        'A targeted end-to-end spec is heavy like any end-to-end run and takes a test slot',
      )
      expect(text, file).toContain('releases its slot and waits for the full suite, as the gate does')
    }
    expect(phase('feature-review-hunt.md')).toContain('write `holder.txt` with `#<TICKET> hunt <ISO time>`')
    expect(phase('feature-review-refute.md')).toContain(
      'write `holder.txt` with `#<TICKET> refute <ISO time>`',
    )
    // The slot rule stays in the ticket agent (shared with the other tickets); the review call's wording is the workflow's.
    expect(flat(ticketAgent)).toContain(
      'its hunt and refute phases only for a targeted end-to-end run; their unit and probe tests take none',
    )
    expect(await workflowText('standard', 'mid')).toContain(
      "the hunt's and refute's targeted unit and probe tests take none",
    )
  })

  it('passes the slot folder to every phase, and verify and merge also read it from 00-env.md', async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const review = flat(read(path.join(skills, 'skills', 'feature-review', 'SKILL.md')))
    expect(review).toContain(
      'the `SLOTS` directory when `slots=` was given (its record is the `Test slots:` line in `00-env.md`)',
    )
    expect(review).toContain(
      'the ticket id (`TICKET`) when the review is on a ticket — every phase that takes a test slot writes it in its `holder.txt`',
    )
    for (const file of ['feature-review-verify.md', 'feature-review-merge.md']) {
      expect(flat(read(path.join(skills, 'agents', file))), file).toContain(
        'exact `Test slots:` folders in `00-env.md` (or the `SLOTS` folder and repo id',
      )
    }
    expect(review).toContain('| `repoId=<id>` |')
    expect(await workflowText('standard', 'mid')).toContain('repoId=<REPO_ID>')
    expect(flat(read(path.join(skills, 'agents', 'feature-review-env.md')))).toContain(
      '`REPO_ID` (only when the caller gave `repoId=`)',
    )
    expect(flat(read(path.join(skills, 'agents', 'feature-review-env.md')))).toContain(
      'the exact folders with the repo id filled in',
    )
  })

  it("serves the gate artifact through the board's preview run only where its base matches, and otherwise builds the preview's own", async () => {
    // This step's procedure moved into the workflow the board serves (`get_workflow`): read it there, not in the agent file.
    const text = await workflowText('standard', 'mid')
    expect(text).toContain('The preview, from at most one build of this head for the preview')
    expect(text).toContain("Prefer the board's own preview run")
    expect(text).toContain("Its build is the preview's one build for this head")
    expect(text).toContain('it lives on after your session')
    expect(text).toContain('When the artifact was built for the base the preview is served under')
    expect(text).toContain(
      "A checkout served under the board's preview base (the board's own case) builds its own",
    )
    expect(text).toContain('`test -d .output-e2e`')
    expect(text).toContain('put back the run')
    expect(text).toContain('a commit is built twice overall where the preview must build')
    expect(text).toContain('`BOARD_ENV=development`, `AUTH=off`, `STORAGE=local`')
    expect(text).toContain('`HOST=127.0.0.1`')
    expect(text).toContain('`DATA_DIR` a copy of the data (never the live one)')
    expect(text).toContain('That preview lives in your session, so it stops when the session ends')
    expect(text).toContain('Keep the preview running while the ticket is in review')
    expect(text).toContain('clear the link (`set_preview` with `""`)')
    expect(text).toContain('In the summary say which of the three ran (the artifact through the board')
    expect(text).toContain('how many times this head was built')
  })
})
