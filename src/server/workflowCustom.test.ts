import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import { plainText } from '#/lib/markdownPlain'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-workflow-custom-'))
process.env.BOARD_ENV = 'test'

const HUMAN = 'tester'
const AGENT = 'claude'

const flat = (text: string) => text.replace(/\s+/g, ' ')

let dbm: typeof import('#/db')
let features: typeof import('./features')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  ;(await import('./actors')).noteActor(HUMAN, 'human')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const { callerOf } = await import('./auth')
  // Who calls is X-Test-Actor, as the middleware reads it: the human, a worker or an orchestrator.
  const guarded = guard(async ({ request }: { request: Request }) => {
    const caller = await callerOf(request)
    return api.handle(request, caller!.name)
  })
  handle = (request) => guarded({ request })
})

type Who = 'human' | 'agent' | 'orchestrator'
const whoHeader = (as: Who) =>
  as === 'human' ? `human:${HUMAN}` : as === 'agent' ? `agent:${AGENT}` : `orchestrator:${AGENT}`

async function call(method: string, pathname: string, body?: unknown, as: Who = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        'x-test-actor': whoHeader(as),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let rpcId = 0
async function tool(name: string, args: Record<string, unknown>, as: 'agent' | 'orchestrator' = 'agent') {
  const { handleMcp } = await import('./mcp')
  const { callerOf } = await import('./auth')
  const request = new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-test-actor': whoHeader(as),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  await callerOf(request)
  const res = await handleMcp(request, AGENT)
  const result = ((await res.json()) as { result: any }).result as {
    isError?: boolean
    content: { text: string }[]
  }
  return result.isError ? { error: result.content[0]!.text } : JSON.parse(result.content[0]!.text)
}

let projects = 0
const newProject = async (kinds?: string[]) => {
  const id = (await call('POST', '/api/projects', { name: `wc${++projects}`, ...(kinds ? { kinds } : {}) }))
    .body.id as number
  if (!kinds)
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: id, name: 'app', repoPath: `/r/wc${projects}`, githubRepo: 'acme/app' })
      .run()
  return id
}
const ticket = (projectId: number, complexity: 'low' | 'mid' | 'high' | 'max' = 'mid', extra = {}) =>
  features.createTicket(projectId, { title: 'work', complexity, ...extra }, HUMAN)

const STANDARD = [
  'claim',
  'spec',
  'build',
  'gate',
  'review',
  'preview',
  'intent',
  'push',
  'pr',
  'ci',
  'summary',
  'handoff',
]
const ids = (steps: { id: string; skipped: unknown }[]) => steps.filter((s) => !s.skipped).map((s) => s.id)
const entry = (overview: any, id: string) => overview.presets.find((p: { id: string }) => p.id === id)

/** Duplicates a workflow into a new custom one over REST; its id. */
async function duplicate(pid: number, name: string, from = 'standard') {
  const res = await call('POST', `/api/projects/${pid}/workflow/custom`, { name, from })
  expect(res.status).toBe(201)
  return res.body.created as string
}
/** The custom workflow's saved step list. */
const orderOf = async (pid: number, id: string) =>
  entry((await call('GET', `/api/projects/${pid}/workflow`)).body, id).order as string[]
const effective = async (pid: string | number, query = '') =>
  (await call('GET', `/api/projects/${pid}/workflow/effective${query}`)).body

describe('making, renaming and deleting a custom workflow', () => {
  it('duplicates a preset into a new workflow listed after the presets, and the human only', async () => {
    const pid = await newProject()
    const before = (await call('GET', `/api/projects/${pid}/workflow`)).body
    expect(before.presets.map((p: { id: string }) => p.id)).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
      'content',
    ])
    expect(before.presets.every((p: { custom: unknown }) => p.custom === null)).toBe(true)

    const made = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: '  Ours  ',
      from: 'light',
    })
    expect(made.status).toBe(201)
    expect(made.body.presets.map((p: { id: string }) => p.id).slice(0, 5)).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
      'content',
    ])
    expect(made.body.presets).toHaveLength(6)
    const mine = made.body.presets[5]
    expect(mine.id).toBe(made.body.created)
    expect(mine.id).toMatch(/^custom-[a-z0-9]{10}$/)
    expect([mine.label, mine.custom, mine.tweaked]).toEqual([
      'Ours',
      { base: 'light', mergeCheck: false },
      false,
    ])
    expect(mine.order).toEqual(entry(before, 'light').order)
    expect(mine.rounds).toEqual(entry(before, 'light').rounds)
    expect(mine.steps.map((s: { id: string }) => s.id)).toEqual(
      entry(before, 'light').steps.map((s: { id: string }) => s.id),
    )
    // Another project has none of it.
    const other = await newProject()
    expect((await call('GET', `/api/projects/${other}/workflow`)).body.presets).toHaveLength(5)
    // A worker reads but does not write.
    for (const [method, url, body] of [
      ['POST', `/api/projects/${pid}/workflow/custom`, { name: 'Agent', from: 'light' }],
      ['PATCH', `/api/projects/${pid}/workflow/custom/${mine.id}`, { name: 'Agent' }],
      ['DELETE', `/api/projects/${pid}/workflow/custom/${mine.id}`, undefined],
    ] as const)
      expect((await call(method, url, body, 'agent')).status).toBe(403)
    expect((await call('GET', `/api/projects/${pid}/workflow`, undefined, 'agent')).status).toBe(200)
    // An orchestrator makes, renames and deletes the project's own workflows, as the human does.
    expect(
      (
        await call(
          'POST',
          `/api/projects/${pid}/workflow/custom`,
          { name: 'Orch', from: 'light' },
          'orchestrator',
        )
      ).status,
    ).toBe(201)
    expect(
      (
        await call(
          'PATCH',
          `/api/projects/${pid}/workflow/custom/${mine.id}`,
          { name: 'Renamed' },
          'orchestrator',
        )
      ).status,
    ).toBe(200)
    expect(
      (await call('DELETE', `/api/projects/${pid}/workflow/custom/${mine.id}`, undefined, 'orchestrator'))
        .status,
    ).toBe(200)
  })

  it('copies what the page shows: a preset with the project’s tweaks on it, and another custom workflow', async () => {
    const pid = await newProject()
    await call('PUT', `/api/projects/${pid}/workflow/standard`, {
      steps: { preview: { enabled: false }, build: { effort: 'high' } },
      rounds: { mid: 4 },
    })
    const a = await duplicate(pid, 'A', 'standard')
    const overview = (await call('GET', `/api/projects/${pid}/workflow`)).body
    const copy = entry(overview, a)
    expect(copy.rounds.mid).toBe(4)
    expect(copy.defaultRounds.mid).toBe(1)
    expect(copy.steps.find((s: { id: string }) => s.id === 'preview').enabled).toBe(false)
    expect(copy.steps.find((s: { id: string }) => s.id === 'build').effort).toBe('high')
    expect(copy.tweaked).toBe(false)
    // Changing the copy leaves the preset and a later copy of the copy independent of both.
    await call('PUT', `/api/projects/${pid}/workflow/${a}`, { rounds: { mid: 2 } })
    const b = await duplicate(pid, 'B', a)
    await call('PUT', `/api/projects/${pid}/workflow/${b}`, { rounds: { mid: 3 } })
    const after = (await call('GET', `/api/projects/${pid}/workflow`)).body
    expect([
      entry(after, 'standard').rounds.mid,
      entry(after, a).rounds.mid,
      entry(after, b).rounds.mid,
    ]).toEqual([4, 2, 3])
    expect(entry(after, b).custom).toEqual({ base: 'standard', mergeCheck: false })
  })

  it('refuses a bad name, a taken one in any casing, a preset’s and an unknown source, saving nothing', async () => {
    const pid = await newProject()
    await duplicate(pid, 'Ours')
    for (const name of [
      '',
      '   ',
      'x'.repeat(61),
      'ours',
      'OURS ',
      'Light',
      'standard',
      7,
      // Names that draw nothing, or a preset's name with a mark that draws nothing.
      '\u200b',
      '\u202e\u2060',
      'standard\u200b',
      'Li\u0000ght',
    ]) {
      const res = await call('POST', `/api/projects/${pid}/workflow/custom`, { name, from: 'light' })
      expect(res.status, String(name)).toBe(400)
      expect(res.body.error).toContain('name')
    }
    const bad = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Fine',
      from: 'custom-zzzzzzzzzz',
    })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('from: one of light, standard, thorough, maximum, content, custom-')
    expect((await call('POST', `/api/projects/${pid}/workflow/custom`, { name: 'Fine' })).status).toBe(400)
    expect((await call('GET', `/api/projects/${pid}/workflow`)).body.presets).toHaveLength(6)
    // The joiners of a Persian word stay as typed, while the marks that draw nothing go.
    const persian = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'گردش\u200cکار\u200b',
      from: 'light',
    })
    expect(persian.status).toBe(201)
    expect(persian.body.presets.map((p: { label: string }) => p.label)).toContain('گردش\u200cکار')
    // Joiners alone are no name, and they do not make a taken name another one.
    for (const name of ['\u200d', '\u200c\u200d', 'گردش\u200dکار', 'Standard\u200d', 'LIGHT\u200c']) {
      const refused = await call('POST', `/api/projects/${pid}/workflow/custom`, { name, from: 'light' })
      expect(refused.status, name).toBe(400)
    }
  })

  it('renames a custom workflow, refuses a taken name, and leaves the presets as they are', async () => {
    const pid = await newProject()
    const a = await duplicate(pid, 'Ours')
    const b = await duplicate(pid, 'Theirs')
    const renamed = await call('PATCH', `/api/projects/${pid}/workflow/custom/${a}`, {
      name: ' Ours, renamed ',
    })
    expect(renamed.status).toBe(200)
    expect(entry(renamed.body, a).label).toBe('Ours, renamed')
    // Its own name again (another casing) is allowed; another workflow's is not.
    expect(
      (await call('PATCH', `/api/projects/${pid}/workflow/custom/${a}`, { name: 'OURS, RENAMED' })).status,
    ).toBe(200)
    expect(
      (await call('PATCH', `/api/projects/${pid}/workflow/custom/${a}`, { name: 'theirs' })).status,
    ).toBe(400)
    expect((await call('PATCH', `/api/projects/${pid}/workflow/custom/${a}`, { name: '' })).status).toBe(400)
    expect((await call('PATCH', `/api/projects/${pid}/workflow/custom/${b}`, { name: 'Light' })).status).toBe(
      400,
    )
    for (const preset of ['light', 'standard', 'thorough', 'maximum']) {
      const res = await call('PATCH', `/api/projects/${pid}/workflow/custom/${preset}`, { name: 'Mine' })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(`${preset} is one of the presets: it cannot be renamed`)
    }
    expect(
      (await call('PATCH', `/api/projects/${pid}/workflow/custom/custom-zzzzzzzzzz`, { name: 'x' })).status,
    ).toBe(404)
  })

  it('deletes a custom workflow and never a preset; a project’s other workflows stay', async () => {
    const pid = await newProject()
    const a = await duplicate(pid, 'Ours')
    const b = await duplicate(pid, 'Theirs')
    for (const preset of ['light', 'standard', 'thorough', 'maximum']) {
      const res = await call('DELETE', `/api/projects/${pid}/workflow/custom/${preset}`)
      expect(res.status).toBe(400)
      expect(res.body.error).toBe(`${preset} is one of the presets: it cannot be deleted`)
    }
    const gone = await call('DELETE', `/api/projects/${pid}/workflow/custom/${a}`)
    expect(gone.status).toBe(200)
    expect(gone.body.presets.map((p: { id: string }) => p.id)).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
      'content',
      b,
    ])
    expect((await call('DELETE', `/api/projects/${pid}/workflow/custom/${a}`)).status).toBe(404)
    // An id is never given out again.
    const c = await duplicate(pid, 'Ours')
    expect([a, b]).not.toContain(c)
  })

  it('creates, renames, tweaks and deletes a custom workflow for a project with no software kind', async () => {
    const pid = await newProject(['research'])
    const created = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Ours',
      from: 'standard',
    })
    expect(created.status).toBe(201)
    const w = created.body.created as string
    expect(
      (await call('PATCH', `/api/projects/${pid}/workflow/custom/${w}`, { name: 'Renamed' })).status,
    ).toBe(200)
    const tweaked = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      steps: { build: { effort: 'high' } },
    })
    expect(tweaked.status).toBe(200)
    expect(entry(tweaked.body, w).tweaked).toBe(true)
    const deleted = await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    expect(deleted.status).toBe(200)
    expect(deleted.body.presets.map((p: { id: string }) => p.id)).not.toContain(w)
  })
})

describe('the steps of a custom workflow', () => {
  it('adds a kind of step it lacks where it belongs, and the graph, the text and the checks follow', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'light')
    const order = await orderOf(pid, w)
    expect(order).not.toContain('tests')
    const added = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: ['claim', 'build', 'tests', ...order.slice(2)],
    })
    expect(added.status).toBe(200)
    expect(entry(added.body, w).order).toEqual(['claim', 'build', 'tests', 'gate', ...order.slice(3)])
    expect(entry(added.body, w).tweaked).toBe(true)
    expect(entry(added.body, 'light').order).not.toContain('tests')
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    expect(text).toContain('## 3. Test-writing pass')
    expect(text).toContain('# Workflow: Ours (a custom workflow of the project, based on Light')
    // A kind that is not one of the 14 is refused with its name.
    const bad = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: [...order.slice(0, -1), 'deploy', 'handoff'],
    })
    expect([bad.status, bad.body.error]).toEqual([
      400,
      'order: "deploy" is not a kind of step the workflow has',
    ])
  })

  it('removes a step with no lock, drops its settings, and refuses a locked one naming it', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: STANDARD,
      steps: { preview: { enabled: false }, spec: { effort: 'high' } },
    })
    const without = STANDARD.filter((id) => id !== 'preview' && id !== 'spec')
    const ok = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: without, steps: {} })
    expect(ok.status).toBe(200)
    expect(entry(ok.body, w).order).toEqual(without)
    expect(entry(ok.body, w).tweaks.steps).toBeUndefined()
    for (const locked of ['claim', 'build', 'gate', 'intent', 'push', 'pr', 'summary', 'handoff']) {
      const res = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
        order: without.filter((id) => id !== locked),
      })
      expect(res.status, locked).toBe(400)
      expect(entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).order).toEqual(without)
    }
    expect(
      (
        await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
          order: without.filter((id) => id !== 'build'),
        })
      ).body.error,
    ).toBe('build is locked: it cannot be removed')
    // A switch on a step it does not have is refused; a body with no order keeps the list.
    const off = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      steps: { preview: { enabled: false } },
    })
    expect([off.status, off.body.error]).toEqual([400, 'steps: preview is not a step of the Ours workflow'])
    const rounds = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { rounds: { mid: 2 } })
    expect(entry(rounds.body, w).order).toEqual(without)
  })

  it('takes every tweak of the presets: order, switch, effort, Team agent per node, rounds', async () => {
    const pid = await newProject()
    const { body } = await call('POST', `/api/projects/${pid}/agents`, {
      name: 'Maker',
      instructions: 'Make.',
    })
    expect(body.id).toBeTruthy()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'Sharp', instructions: 'Hunt.' })
    const w = await duplicate(pid, 'Ours', 'thorough')
    const order = await orderOf(pid, w)
    const moved = [...order]
    ;[moved[moved.indexOf('preview')], moved[moved.indexOf('review')]] = [
      moved[moved.indexOf('review')]!,
      moved[moved.indexOf('preview')]!,
    ]
    const saved = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: moved,
      steps: { build: { effort: 'low' }, ci: { enabled: false } },
      agents: { build: 'maker', 'review.hunt-a': 'Sharp' },
      rounds: { mid: 5, low: 1 },
    })
    expect(saved.status).toBe(200)
    const e = entry(saved.body, w)
    expect(e.order).toEqual(moved)
    expect(e.rounds.mid).toBe(5)
    expect(e.tweaks.agents).toEqual({ build: 'Maker', 'review.hunt-a': 'Sharp' })
    expect(e.steps.find((s: { id: string }) => s.id === 'ci').enabled).toBe(false)
    // The page's own rules apply: an unknown Team agent, a locked step off, a move the order refuses, rounds out of range.
    for (const body of [
      { agents: { build: 'Nobody' } },
      { steps: { build: { enabled: false } } },
      { order: [order[0], order[2], order[1], ...order.slice(3)] },
      { rounds: { mid: 13 } },
      { agents: { review: 'Maker' } },
    ])
      expect(
        (await call('PUT', `/api/projects/${pid}/workflow/${w}`, body)).status,
        JSON.stringify(body),
      ).toBe(400)
    // The presets are not touched by any of it.
    expect(entry(saved.body, 'thorough').tweaked).toBe(false)
  })

  it('removes a step through the body the page builds, whatever was saved for it', async () => {
    const { removeStep } = await import('#/lib/workflow')
    const { tweakBody, withoutStep } = await import('#/lib/workflowEdit')
    const pid = await newProject()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'Quick', instructions: 'Spec.' })
    await call('POST', `/api/projects/${pid}/agents`, { name: 'Sharp', instructions: 'Hunt.' })
    const w = await duplicate(pid, 'Ours', 'thorough')
    const order = await orderOf(pid, w)
    const saved = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order,
      steps: { preview: { enabled: false }, tests: { effort: 'high' }, spec: { effort: 'low' } },
      agents: { spec: 'Quick', 'review.hunt-a': 'Sharp' },
    })
    expect(saved.status).toBe(200)
    for (const id of ['preview', 'tests', 'review'] as const) {
      const current = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
      const next = removeStep(current.order, id)
      if (!next.ok) throw new Error(next.reason)
      const res = await call(
        'PUT',
        `/api/projects/${pid}/workflow/${w}`,
        tweakBody(withoutStep(current.tweaks, id, next.order)),
      )
      expect([id, res.status]).toEqual([id, 200])
      expect(entry(res.body, w).order).not.toContain(id)
    }
    const left = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    expect(left.tweaks.steps).toEqual({ spec: { effort: 'low' } })
    expect(left.tweaks.agents).toEqual({ spec: 'Quick' })
    // The board itself stays strict: a body that still carries a setting for a step it removes is refused.
    const stale = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: left.order.filter((id: string) => id !== 'spec'),
      steps: { spec: { effort: 'low' } },
    })
    expect([stale.status, stale.body.error]).toEqual([400, 'steps: spec is not a step of the Ours workflow'])
  })

  it('does not read a workflow as changed because its settings were saved in another key order', async () => {
    const pid = await newProject()
    const preset = await call('PUT', `/api/projects/${pid}/workflow/thorough`, {
      steps: { preview: { enabled: false }, ci: { enabled: false } },
    })
    expect(preset.status).toBe(200)
    const w = await duplicate(pid, 'Ours', 'thorough')
    const order = await orderOf(pid, w)
    expect(entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).tweaked).toBe(false)
    const swapped = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order,
      steps: { ci: { enabled: false }, preview: { enabled: false } },
    })
    expect(swapped.status).toBe(200)
    expect(entry(swapped.body, w).tweaked).toBe(false)
  })

  it("makes Standard the project's workflow again after the one it followed was deleted", async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: w })
    const gone = await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    expect([gone.body.active, gone.body.fellBack]).toEqual(['standard', { id: w }])
    const kept = await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'standard' })
    expect([kept.body.active, kept.body.fellBack]).toEqual(['standard', null])
  })

  it('tells a deleted workflow from one the kinds no longer offer, so the notice can say which (C7)', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: w })
    const deleted = await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    expect([deleted.body.fellBack, deleted.body.followedDeleted]).toEqual([{ id: w }, true])
    // A kinds change takes away the level the project followed (Content, which only software offers): nothing was deleted.
    const other = await newProject()
    await call('PUT', `/api/projects/${other}/workflow`, { preset: 'content' })
    expect((await call('PATCH', `/api/projects/${other}`, { kinds: ['music'] })).status).toBe(200)
    const moved = await call('GET', `/api/projects/${other}/workflow`)
    expect([moved.body.active, moved.body.fellBack, moved.body.followedDeleted]).toEqual([
      'standard',
      { id: 'content' },
      false,
    ])
  })

  it('refuses a custom workflow named as a kind preset, and names the clash (C2)', async () => {
    const pid = await newProject(['music'])
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const clash = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Music',
      from: 'standard',
    })
    expect(clash.status).toBe(400)
    // A retired kind's label is reserved whatever the project has: the message says so, not that a workflow of it is named so.
    expect(clash.body.error).toContain('"Music" is reserved for a retired kind\'s label')
    const preset = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Standard',
      from: 'standard',
    })
    expect(preset.status).toBe(400)
    expect(preset.body.error).toContain('"Standard" is already the name of a workflow of this project')
    await duplicate(pid, 'Ours', 'standard')
  })

  it('refuses a software custom workflow whose intent check comes before its preview, (C2)', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    const order = [
      'claim',
      'spec',
      'build',
      'gate',
      'review',
      'intent',
      'preview',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ]
    const refused = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('intent must come after preview')
  })

  it('refuses a custom workflow of a kind whose intent check comes before its gate, and serves every level with intent after gate (C4, round 11)', async () => {
    const pid = await newProject(['research'])
    const w = await duplicate(pid, 'Ours', 'standard')
    const order = await orderOf(pid, w)
    const swapped = [...order]
    const gate = swapped.indexOf('gate')
    const intent = swapped.indexOf('intent')
    expect(gate).toBeLessThan(intent)
    ;[swapped[gate], swapped[intent]] = [swapped[intent]!, swapped[gate]!]
    const refused = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: swapped })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('intent must come after gate')
    const served = (await call('GET', `/api/projects/${pid}/workflow`)).body
    for (const id of ['light', 'standard', 'thorough', 'maximum']) {
      const levelOrder = entry(served, id).order as string[]
      expect(levelOrder.indexOf('intent')).toBeGreaterThan(levelOrder.indexOf('gate'))
    }
  })

  it('copies a mixed default with the git steps a software secondary brings, and copies a project with no software kind too (C4)', async () => {
    const pid = await newProject(['music'])
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const copy = await duplicate(pid, 'Mixed copy', 'standard')
    const made = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, copy)
    // Standard's steps, and the git steps after the rounds: no spec and no review step.
    expect(made.defaultOrder).toEqual([
      'claim',
      'brief',
      'build',
      'gate',
      'intent',
      'deliver',
      'rounds',
      'preview',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ])
    expect([made.rounds.mid, made.rounds.high]).toEqual([1, 3])
    // The order it serves is a valid save.
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${copy}`, { order: made.defaultOrder })).status,
    ).toBe(200)
    // A save without a locked step is refused, as the standard level refuses it.
    const without = made.defaultOrder.filter((id: string) => id !== 'deliver')
    const copyRefusal = await call('PUT', `/api/projects/${pid}/workflow/${copy}`, { order: without })
    const presetRefusal = await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: without })
    expect(copyRefusal.status).toBe(400)
    expect(presetRefusal.status).toBe(400)
    expect(copyRefusal.body.error).toContain('deliver')
    // A project with no software kind has copies of its levels too.
    const music = await newProject(['music'])
    const copied = await call('POST', `/api/projects/${music}/workflow/custom`, {
      name: 'Copy',
      from: 'standard',
    })
    expect(copied.status).toBe(201)
  })

  it('seeds a copy of a mixed default with the order the project serves, so the copy reads back as that default (C1)', async () => {
    const pid = await newProject(['music'])
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const order = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, 'standard').steps.map(
      (s: { id: string }) => s.id,
    ) as string[]
    // Push above the preview: both come after the rounds, and their own rules hold in either order.
    const push = order.indexOf('push')
    const preview = order.indexOf('preview')
    ;[order[push], order[preview]] = [order[preview]!, order[push]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order })).status).toBe(200)
    const copy = await duplicate(pid, 'Mixed copy', 'standard')
    const made = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, copy)
    expect(made.defaultOrder).toEqual(order)
    expect(made.defaultOrder.length).toBe(13)
    expect([made.rounds.mid, made.rounds.high]).toEqual([1, 3])
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${copy}`, { order: made.defaultOrder })).status,
    ).toBe(200)
  })

  it('refuses a software custom a step it was not made with, naming the step (C2)', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    const own = await orderOf(pid, w)
    for (const step of ['rounds', 'brief']) {
      const refused = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
        order: [...own.slice(0, -1), step, 'handoff'],
      })
      expect(refused.status, step).toBe(400)
      expect(refused.body.error, step).toContain(`${step} is not a step of this workflow`)
    }
  })

  it('refuses a git step in a custom of a project with no software kind, naming it, and gives a copy with git steps the software wording (C1, C4)', async () => {
    const { WORKFLOW_STEPS } = await import('#/lib/workflow')
    const music = await newProject(['music'])
    const plain = await duplicate(music, 'Plain copy', 'standard')
    const order = await orderOf(music, plain)
    const at = order.indexOf('summary')
    const pushed = [...order.slice(0, at), 'push', ...order.slice(at)]
    const refused = await call('PUT', `/api/projects/${music}/workflow/${plain}`, { order: pushed })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('"push" is a git step')
    expect(await orderOf(music, plain)).toEqual(order)
    const textOf = async (pid: number, id: string) =>
      (await effective(pid, `?preset=${id}&complexity=mid`)).text as string
    const plainText = await textOf(music, plain)
    expect(plainText).toContain('files the ticket names')
    expect(plainText).not.toContain(`Does: ${WORKFLOW_STEPS.claim.what}`)
    // A project with software among its kinds takes the git steps, and its copy of Standard reads the software wording.
    expect((await call('PATCH', `/api/projects/${music}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const mixed = await duplicate(music, 'Mixed copy', 'standard')
    const mixedText = await textOf(music, mixed)
    for (const id of ['claim', 'build'] as const) {
      expect(mixedText, id).toContain(`Does: ${WORKFLOW_STEPS[id].what}`)
    }
    // A copy with no review reads the software gate its flow gives: its checks, not the no-build wording of a kind.
    expect(mixedText).toContain('searched for what breaks the proof contract')
    expect(mixedText).not.toContain('It runs no build and no test suite')
  })

  it('refuses a spec or review step in a custom of a project with no software kind, and serves a stored one without it (C4)', async () => {
    const music = await newProject(['music'])
    const plain = await duplicate(music, 'Music only', 'standard')
    const order = await orderOf(music, plain)
    const withSpec = [order[0]!, 'spec', ...order.slice(1)]
    const specRefused = await call('PUT', `/api/projects/${music}/workflow/${plain}`, { order: withSpec })
    expect(specRefused.status).toBe(400)
    expect(specRefused.body.error).toContain('"spec" is a software step')
    const at = order.indexOf('intent')
    const withReview = [...order.slice(0, at), 'review', ...order.slice(at)]
    const reviewRefused = await call('PUT', `/api/projects/${music}/workflow/${plain}`, { order: withReview })
    expect(reviewRefused.status).toBe(400)
    expect(reviewRefused.body.error).toContain('"review" is a software step')
    expect(await orderOf(music, plain)).toEqual(order)
    // Made while software was listed, a custom stores spec and review; a project with no software kind is served it without.
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })).status).toBe(200)
    const w = await duplicate(pid, 'Stored', 'standard')
    expect(await orderOf(pid, w)).toEqual(expect.arrayContaining(['spec', 'review']))
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const served = await orderOf(pid, w)
    expect(served).not.toContain('spec')
    expect(served).not.toContain('review')
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    expect(text).not.toContain('/feature-review')
    // The page sends back the order it was served, and that is accepted; a spec it adds is refused, naming it.
    expect((await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: served })).status).toBe(200)
    const added = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: [served[0]!, 'spec', ...served.slice(1)],
    })
    expect(added.status).toBe(400)
    expect(added.body.error).toContain('"spec" is a software step')
  })

  it('refuses a rounds count where the workflow has no review step, and saves nothing (C2)', async () => {
    const music = await newProject(['music'])
    const light = await call('PUT', `/api/projects/${music}/workflow/light`, { rounds: { mid: 4 } })
    expect(light.status).toBe(400)
    expect(light.body.error).toContain('rounds: this workflow has no review step')
    const custom = await duplicate(music, 'Ours', 'standard')
    const own = await orderOf(music, custom)
    const refused = await call('PUT', `/api/projects/${music}/workflow/${custom}`, {
      order: own,
      rounds: { mid: 4 },
    })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('rounds: this workflow has no review step')
    expect(entry((await call('GET', `/api/projects/${music}/workflow`)).body, 'light').tweaked).toBe(false)
    // A software custom with its review kept takes a count, which is then served.
    const pid = await newProject()
    const w = await duplicate(pid, 'Software', 'standard')
    const saved = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { rounds: { mid: 4 } })
    expect(saved.status).toBe(200)
    expect(entry(saved.body, w).rounds.mid).toBe(4)
  })

  it('serves a custom with git steps stored in a project that lost software without them, and takes an edit (C1, C4, C5)', async () => {
    const GIT = ['preview', 'push', 'pr', 'ci']
    // Made under a music principal with software as a secondary: its Standard has the git steps after the rounds.
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Stale', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    // Stored with its git steps, as it was made while software was listed; the stored JSON keeps them.
    const row = dbm.db
      .select()
      .from(dbm.schema.projects)
      .all()
      .find((p) => p.id === pid)!
    const stored = (row.workflowCustom as { id: string; tweak: { order: string[] } }[]).find(
      (c) => c.id === w,
    )!
    expect(stored.tweak.order).toEqual(expect.arrayContaining(GIT))
    // The overview and the text serve it without them, and carry no software wording.
    const served = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    expect(served.order.filter((id: string) => GIT.includes(id))).toEqual([])
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    for (const words of ['installs', 'never pushes', 'worktree', 'pull request'])
      expect(text).not.toContain(words)
    // The page's edits are accepted: a steps-only body, and an empty one.
    const tweaked = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      steps: { build: { effort: 'high' } },
    })
    expect(tweaked.status).toBe(200)
    expect(entry(tweaked.body, w).order.filter((id: string) => GIT.includes(id))).toEqual([])
    expect((await call('PUT', `/api/projects/${pid}/workflow/${w}`, {})).status).toBe(200)
    // A git step a body adds is still refused, naming it.
    const pushed = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: [...served.order.slice(0, -1), 'push', served.order.at(-1)],
    })
    expect(pushed.status).toBe(400)
    expect(pushed.body.error).toContain('"push" is a git step')
  })

  it('keeps the stored git steps when an edit sends back the order it was served without them (C1)', async () => {
    const GIT = ['preview', 'push', 'pr', 'ci']
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Stale', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const storedOrder = () =>
      (
        dbm.db
          .select()
          .from(dbm.schema.projects)
          .all()
          .find((p) => p.id === pid)!.workflowCustom as { id: string; tweak: { order: string[] } }[]
      ).find((c) => c.id === w)!.tweak.order
    // The page saves an effort and sends back the order it was served, which has no git step.
    const served = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).order as string[]
    expect(served.some((id) => GIT.includes(id))).toBe(false)
    const tweaked = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: served,
      steps: { build: { effort: 'high' } },
    })
    expect(tweaked.status).toBe(200)
    expect(storedOrder()).toEqual(expect.arrayContaining(GIT))
    // With software listed again, the workflow is served with its git steps, as it was made.
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const shown = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).order as string[]
    expect(shown).toEqual(expect.arrayContaining(GIT))
  })

  it('serves a copy of Content made while software was listed with the files wording once the project has no software kind (round 4, C5)', async () => {
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Content copy', 'content')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    for (const words of ['worktree', 'its own branch', 'add_workspace', 'pull request'])
      expect(text, words).not.toContain(words)
    expect(text).toContain('files the ticket names')
  })

  it('serves a copy of Content made while software was listed with no git word in its text, and the kind’s maker as its build (round 5, C4, C5)', async () => {
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Content copy', 'content')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const text = flat((await effective(pid, `?preset=${w}&complexity=mid`)).text as string)
    // The files wording says there is no repository to set up, as a music-only claim does; no other step names git.
    const outside = text.replace('there is no repository to set up', '')
    expect(outside).not.toMatch(/\b(branch|commit|worktree|repo|pull request|add_workspace)\b/)
    expect(text).toContain('files the ticket names')
    const buildAgent = (overview: any, id: string) =>
      entry(overview, id).steps.find((s: { id: string }) => s.id === 'build').agent
    expect(buildAgent((await call('GET', `/api/projects/${pid}/workflow`)).body, w)).toBe('maker')
    // A software project's Content keeps its software builder.
    const software = await newProject(['software', 'music'])
    const sw = await duplicate(software, 'Content copy', 'content')
    expect(buildAgent((await call('GET', `/api/projects/${software}/workflow`)).body, sw)).toBe('builder')
  })

  it('keeps the stored settings of the steps a save does not show when the save changes the order, through a principal round trip (round 5, C1)', async () => {
    const pid = await newProject(['software', 'writing'])
    const w = await duplicate(pid, 'Hidden settings', 'standard')
    expect(
      (
        await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
          steps: { spec: { effort: 'high' }, ci: { enabled: false } },
        })
      ).status,
    ).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })).status).toBe(200)
    // Under writing the page shows neither spec nor CI; the save changes the order and keeps both settings stored.
    const served = await orderOf(pid, w)
    expect(served).not.toContain('spec')
    const changed = [...served.slice(0, 3), 'tests', ...served.slice(3)]
    expect((await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: changed })).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })).status).toBe(200)
    // Software reads the writing order as not holding for it, so the default order stands; the settings it does show survive.
    const shown = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    expect(shown.tweaks.steps).toEqual({ spec: { effort: 'high' }, ci: { enabled: false } })
  })

  it('refuses a spec or review step in a custom of a base with no review, and serves none of them stored (round 4, C6)', async () => {
    const pid = await newProject(['writing', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })).status).toBe(200)
    const w = await duplicate(pid, 'Writing copy', 'standard')
    const order = await orderOf(pid, w)
    const at = order.indexOf('intent')
    const withReview = [...order.slice(0, at), 'review', ...order.slice(at)]
    const reviewRefused = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: withReview })
    expect(reviewRefused.status).toBe(400)
    expect(reviewRefused.body.error).toContain('"review" is a software step')
    const withSpec = [order[0]!, 'spec', ...order.slice(1)]
    const specRefused = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: withSpec })
    expect(specRefused.status).toBe(400)
    expect(specRefused.body.error).toContain('"spec" is a software step')
    expect(await orderOf(pid, w)).toEqual(order)
    // Made under software's Standard, which has the review, a copy stores it; under the writing principal it is not served.
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })).status).toBe(200)
    const made = await duplicate(pid, 'Software copy', 'standard')
    expect(await orderOf(pid, made)).toEqual(expect.arrayContaining(['spec', 'review']))
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })).status).toBe(200)
    const served = await orderOf(pid, made)
    expect(served).not.toContain('spec')
    expect(served).not.toContain('review')
    const text = (await effective(pid, `?preset=${made}&complexity=mid`)).text as string
    expect(text).not.toContain('Each round runs these phases')
  })

  it('keeps the stored settings of a git step a save does not show, when it sends back the order it was served (round 4, C1)', async () => {
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Switched off', 'standard')
    // Made while software is listed: the CI step is switched off.
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${w}`, { steps: { ci: { enabled: false } } })).status,
    ).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    // The page saves an effort on a step it shows, sending back the order it was served (no git step in it).
    const served = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).order as string[]
    expect(served).not.toContain('ci')
    const saved = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: served,
      steps: { build: { effort: 'low' } },
    })
    expect(saved.status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const shown = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    expect(shown.tweaks.steps.ci).toEqual({ enabled: false })
    expect(shown.tweaks.steps.build).toEqual({ effort: 'low' })
  })

  it('resets a custom made with software to its seed, git steps included, when software is listed again (C2)', async () => {
    const GIT = ['preview', 'push', 'pr', 'ci']
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Reset', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${w}`, { steps: { build: { effort: 'high' } } }))
        .status,
    ).toBe(200)
    // Reset while software is absent: the stored seed has the git steps, and the served copy has none.
    expect((await call('DELETE', `/api/projects/${pid}/workflow/${w}`)).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const shown = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).order as string[]
    expect(shown).toEqual(expect.arrayContaining(GIT))
  })

  it('makes a copy of a stale custom with git steps that has none, as the workflow is served (C2)', async () => {
    const pid = await newProject(['music', 'software'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    const w = await duplicate(pid, 'Stale', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const copy = await call('POST', `/api/projects/${pid}/workflow/custom`, { name: 'Copy', from: w })
    expect(copy.status).toBe(201)
    const served = await orderOf(pid, w)
    expect(served.filter((id) => ['preview', 'push', 'pr', 'ci'].includes(id))).toEqual([])
    expect(await orderOf(pid, copy.body.created)).toEqual(served)
  })

  it('does not carry the review rounds, steps or Team agents of a review into an edit that takes the review out (C3)', async () => {
    const pid = await newProject()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'Sharp', instructions: 'Hunt.' })
    const w = await duplicate(pid, 'Ours', 'standard')
    const set = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      rounds: { mid: 4 },
      agents: { 'review.hunt-a': 'Sharp' },
      steps: { preview: { enabled: false } },
    })
    expect(set.status).toBe(200)
    // The edit gives the order without the review and the preview, and sends no settings: nothing of the stored ones is refused.
    const without = STANDARD.filter((id) => id !== 'review' && id !== 'preview')
    const edited = await tool(
      'edit_workflow',
      { projectId: pid, workflowId: w, order: without },
      'orchestrator',
    )
    expect(edited.error).toBeUndefined()
    expect(entry(edited, w).order).toEqual(without)
    expect(entry(edited, w).tweaks.rounds).toBeUndefined()
    expect(entry(edited, w).tweaks.agents).toBeUndefined()
    expect(entry(edited, w).tweaks.steps).toBeUndefined()
    // The caller's own rounds for a workflow with no review are still refused, and saved nothing.
    const refused = await tool(
      'edit_workflow',
      { projectId: pid, workflowId: w, order: without, rounds: { max: 9 } },
      'orchestrator',
    )
    expect(refused.error).toContain('rounds: this workflow has no review step')
  })

  it('gives a custom copy of Content with an intent check the flow’s intent words, and a copy of Standard its own (C1)', async () => {
    const pid = await newProject()
    const content = await duplicate(pid, 'Content with intent', 'content')
    const order = await orderOf(pid, content)
    const gate = order.indexOf('gate')
    const withIntent = [...order.slice(0, gate + 1), 'intent', ...order.slice(gate + 1)]
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${content}`, { order: withIntent })).status,
    ).toBe(200)
    const standard = await duplicate(pid, 'Standard copy', 'standard')
    const sectionOf = (text: string, label: string) => {
      const at = text.search(new RegExp(`## \\d+\\. ${label}`))
      expect(at, label).toBeGreaterThanOrEqual(0)
      return text.slice(at, text.indexOf('\n## ', at + 1))
    }
    const contentIntent = sectionOf(
      (await effective(pid, `?preset=${content}&complexity=mid`)).text as string,
      'Intent',
    )
    const handoff = contentIntent.split('\n').find((l) => l.startsWith('Hand-off:')) ?? ''
    expect(handoff).not.toMatch(/review round/)
    expect(contentIntent.split('\n').find((l) => l.startsWith('Does:')) ?? '').not.toMatch(/preview/)
    const standardIntent = sectionOf(
      (await effective(pid, `?preset=${standard}&complexity=mid`)).text as string,
      'Intent',
    )
    expect(standardIntent).toMatch(/review round/)
  })

  it('puts Check these first in a Content copy with an intent step, and leaves plain Content without it', async () => {
    const pid = await newProject()
    const plain = await duplicate(pid, 'Plain Content summary', 'content')
    const content = await duplicate(pid, 'Content summary intent', 'content')
    const order = await orderOf(pid, content)
    const gate = order.indexOf('gate')
    const withIntentOrder = [...order.slice(0, gate + 1), 'intent', ...order.slice(gate + 1)]
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${content}`, { order: withIntentOrder })).status,
    ).toBe(200)
    const sectionOf = (text: string, label: string) => {
      const at = text.search(new RegExp(`## \\d+\\. ${label}`))
      expect(at, label).toBeGreaterThanOrEqual(0)
      return text.slice(at, text.indexOf('\n## ', at + 1))
    }
    const summaryOf = async (id: string) =>
      sectionOf((await effective(pid, `?preset=${id}&complexity=mid`)).text as string, 'Summary')
    const withIntent = await summaryOf(content)
    expect(withIntent).toContain(
      "Check these first, right after Readings I chose (the intent check's likely push-backs, up to three, each with its evidence: a screenshot when the draft renders visually, a file line or excerpt otherwise)",
    )
    expect(withIntent).toContain(
      '**Check these first**, right after **Readings I chose**, before what the draft says',
    )
    expect(withIntent).toContain(
      'a screenshot when the draft renders visually, otherwise the file path with the line or exact excerpt',
    )
    const none = await summaryOf(plain)
    expect(none).not.toContain('Check these first')
    const intent = sectionOf(
      (await effective(pid, `?preset=${content}&complexity=mid`)).text as string,
      'Intent',
    )
    expect(intent).toContain('Its likely push-backs go at the top of the summary under Check these first')
  })

  it('serves a custom copy of Content with an intent step the Content intent procedure, and a copy of Standard the software one (C2)', async () => {
    const pid = await newProject()
    const content = await duplicate(pid, 'Content intent proc', 'content')
    const order = await orderOf(pid, content)
    const gate = order.indexOf('gate')
    const withIntent = [...order.slice(0, gate + 1), 'intent', ...order.slice(gate + 1)]
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/${content}`, { order: withIntent })).status,
    ).toBe(200)
    const standard = await duplicate(pid, 'Standard intent proc', 'standard')
    const procedureOf = async (id: string) => {
      const text = (await effective(pid, `?preset=${id}&complexity=mid`)).text as string
      const at = text.search(/## \d+\. Intent/)
      expect(at, id).toBeGreaterThanOrEqual(0)
      return text.slice(at, text.indexOf('\n## ', at + 1))
    }
    const contentProc = await procedureOf(content)
    expect(contentProc).not.toMatch(/\bdiff\b|builder|commit|rebase/i)
    expect(contentProc).toContain('the draft')
    // Its hand-off goes to the next step, not the push (a Content copy has no git step).
    const contentSection = (await effective(pid, `?preset=${content}&complexity=mid`)).text as string
    const at = contentSection.search(/## \d+\. Intent/)
    const intentLines = contentSection.slice(at, contentSection.indexOf('\n## ', at + 1)).split('\n')
    expect(intentLines.find((l) => l.startsWith('Hand-off:'))).toContain('goes on to the next step')
    expect(intentLines.find((l) => l.startsWith('Hand-off:'))).not.toContain('the push')
    expect(intentLines.find((l) => l.startsWith('Does:'))).not.toMatch(/\bdiff\b|preview/)
    expect(await procedureOf(standard)).toMatch(/diff|builder/)
  })

  it('serves a Content copy with git steps the software hand-off, and a copy with none its own (C1)', async () => {
    const pid = await newProject()
    const plain = await duplicate(pid, 'Plain Content', 'content')
    const git = await duplicate(pid, 'Git Content', 'content')
    const order = await orderOf(pid, git)
    // The git steps go before the summary, which must come after the pull request.
    const at = order.indexOf('summary')
    const pushed = [...order.slice(0, at), 'push', 'pr', 'ci', ...order.slice(at)]
    expect((await call('PUT', `/api/projects/${pid}/workflow/${git}`, { order: pushed })).status).toBe(200)
    const handoffOf = async (id: string) => {
      const text = (await effective(pid, `?preset=${id}&complexity=mid`)).text as string
      const start = text.search(/## \d+\. Hand-off/)
      expect(start, id).toBeGreaterThanOrEqual(0)
      return text.slice(start, text.indexOf('\n## ', start + 1))
    }
    const gitHandoff = await handoffOf(git)
    expect(gitHandoff).toContain('Pushed, PR, CI')
    expect(gitHandoff).not.toContain('The phases of code delivery are not part of this workflow')
    const plainHandoff = await handoffOf(plain)
    expect(plainHandoff).toContain('The phases of code delivery are not part of this workflow')
    expect(plainHandoff).not.toContain('Pushed, PR, CI')
    // The Content preset is not offered to a music-only project, so it has no hand-off there (the golden pins its text).
    const musicOnly = await newProject(['music'])
    expect((await effective(musicOnly, '?preset=content&complexity=mid')).error).toBeTruthy()
  })

  it('serves the test-writing pass of a music custom with no git step the files wording, with no branch, worktree or commit word (round 12, C3)', async () => {
    // The custom is made while the project has no software kind, so it has no git steps; software is listed after.
    const pid = await newProject(['music'])
    const w = await duplicate(pid, 'Music with tests', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const order = await orderOf(pid, w)
    expect(order.some((id) => ['push', 'pr', 'ci', 'preview'].includes(id))).toBe(false)
    const at = order.indexOf('build') + 1
    const withTests = [...order.slice(0, at), 'tests', ...order.slice(at)]
    expect((await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: withTests })).status).toBe(200)
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    const start = text.search(/## \d+\. Test-writing pass/)
    expect(start).toBeGreaterThanOrEqual(0)
    const pass = text.slice(start, text.indexOf('\n## ', start + 1))
    expect(pass).not.toMatch(/\b(branch(es)?|worktrees?|commits?|committed)\b/i)
    expect(pass).toContain('It changes no file of the work')
  })

  it('names the ticket, not the brief, in the test-writing pass of a music Light custom with no git step (round 13, C1)', async () => {
    // Light has no brief step, so its pass checks the ticket's points; software is listed after the custom is made.
    // "briefed" and the built-in role's "brief its subagent" are verbs of the shared text, not the brief the step names.
    const pid = await newProject(['music'])
    const w = await duplicate(pid, 'Light with tests', 'light')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const order = await orderOf(pid, w)
    const at = order.indexOf('build') + 1
    const withTests = [...order.slice(0, at), 'tests', ...order.slice(at)]
    expect((await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: withTests })).status).toBe(200)
    const text = (await effective(pid, `?preset=${w}&complexity=mid`)).text as string
    const start = text.search(/## \d+\. Test-writing pass/)
    expect(start).toBeGreaterThanOrEqual(0)
    const pass = text.slice(start, text.indexOf('\n## ', start + 1))
    expect(pass).not.toMatch(/\bthe brief\b/i)
    expect(pass).toContain('The change to the ticket:')
  })

  it('refuses a copy of a workflow the project does not offer, naming the offered ones (C1)', async () => {
    const pid = await newProject(['music'])
    const refused = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Content copy',
      from: 'content',
    })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('from: one of')
    expect(refused.body.error).toContain('light, standard, thorough, maximum')
    expect(refused.body.error).not.toContain('content')
  })

  it('renames, tweaks and deletes a stored custom workflow after the project has no software kind (C2)', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    // The overview lists it, and the four levels, which every project offers.
    const listed = await call('GET', `/api/projects/${pid}/workflow`)
    expect(listed.body.presets.map((p: { id: string }) => p.id)).toContain(w)
    expect([entry(listed.body, w).offered, entry(listed.body, 'standard').offered]).toEqual([true, true])
    const renamed = await call('PATCH', `/api/projects/${pid}/workflow/custom/${w}`, { name: 'Renamed' })
    expect(renamed.status).toBe(200)
    const created = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'New',
      from: 'standard',
    })
    expect(created.status).toBe(201)
    const tweaked = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      steps: { build: { effort: 'high' } },
    })
    expect(tweaked.status).toBe(200)
    const deleted = await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    expect(deleted.status).toBe(200)
    expect(deleted.body.presets.map((p: { id: string }) => p.id)).not.toContain(w)
  })

  it('refuses a Team agent on a review phase once the review is removed', async () => {
    const pid = await newProject()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'Sharp', instructions: 'Hunt.' })
    const w = await duplicate(pid, 'Ours', 'standard')
    const without = STANDARD.filter((id) => id !== 'review')
    const res = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: without,
      agents: { 'review.hunt-a': 'Sharp' },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('no review step')
    // A pick saved while it had one is dropped with the step.
    await call('PUT', `/api/projects/${pid}/workflow/${w}`, { agents: { 'review.hunt-a': 'Sharp' } })
    const dropped = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: without, agents: {} })
    expect(entry(dropped.body, w).tweaks.agents).toBeUndefined()
  })

  it('drops the review rounds with the review, never reads the workflow as changed for them, and starts over when it is added back', async () => {
    const { removeStep, addStep } = await import('#/lib/workflow')
    const { tweakBody, withoutStep } = await import('#/lib/workflowEdit')
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    const set = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: await orderOf(pid, w),
      rounds: { low: 5, mid: 4 },
    })
    expect(entry(set.body, w).tweaks.rounds).toEqual({ low: 5, mid: 4 })
    // The page's body for taking the review out carries no rounds.
    const current = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    const next = removeStep(current.order, 'review')
    if (!next.ok) throw new Error(next.reason)
    const body = tweakBody(withoutStep(current.tweaks, 'review', next.order))
    expect(body.rounds).toBeUndefined()
    const removed = await call('PUT', `/api/projects/${pid}/workflow/${w}`, body)
    expect(removed.status).toBe(200)
    expect(entry(removed.body, w).tweaks.rounds).toBeUndefined()
    expect(entry(removed.body, w).tweaked).toBe(true)
    // A body from elsewhere that keeps rounds for a workflow with no review is refused, naming rounds, and nothing is
    // saved: the workflow stays the one it was made as, with the review out of both.
    const kept = await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: body.order,
      rounds: { max: 9 },
    })
    expect(kept.status).toBe(400)
    expect(kept.body.error).toContain('rounds: this workflow has no review step')
    expect(entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).tweaks.rounds).toBeUndefined()
    expect(entry(removed.body, w).rounds).toEqual(entry(removed.body, 'standard').rounds)
    // The review added back starts from the preset's rounds.
    const added = addStep(entry(removed.body, w).order, 'review')
    if (!added.ok) throw new Error(added.reason)
    const back = await call('PUT', `/api/projects/${pid}/workflow/${w}`, { order: added.order })
    expect(entry(back.body, w).rounds).toEqual(entry(back.body, 'standard').defaultRounds)
    expect(entry(back.body, w).tweaked).toBe(false)
  })

  it('serves a step that was removed exactly as it serves one that was switched off, bar the line listing it as skipped', async () => {
    const {
      resolveWorkflow,
      customSource,
      WORKFLOW_PRESETS,
      WORKFLOW_STEP_IDS,
      WORKFLOW_STEPS,
      removableStep,
    } = await import('#/lib/workflow')
    const { renderWorkflowText } = await import('./workflow')
    const full = [...WORKFLOW_STEP_IDS]
    const optional = full.filter(removableStep)
    expect(optional).toEqual(['spec', 'spec2', 'tests', 'review', 'preview', 'ci'])
    const render = (
      base: (typeof WORKFLOW_PRESETS)[number],
      tweak: object,
      complexity: 'mid' | 'high' | 'max',
    ) => {
      const source = customSource({ id: 'custom-abcdef0123', name: 'Same', base, seed: { order: full } })
      const w = resolveWorkflow(source, tweak, complexity)
      const text = renderWorkflowText(w, { source: 'project', projectPreset: 'standard' })
      return { text, w }
    }
    // The line that lists a skipped step, and the budget line, which says "none for this ticket" for a step
    // that is off and "none" for one that is not there: the only places the two may differ.
    const strip = (text: string, labels: string[]) =>
      flat(
        text
          .split('\n')
          .filter((line) => !labels.some((label) => line.startsWith(`- ${label} - skipped`)))
          .join('\n')
          .replace('Review: none for this ticket.', 'Review: none.'),
      )
    const lies = (text: string, gone: string[]) =>
      gone.filter((id) => {
        const label = WORKFLOW_STEPS[id as keyof typeof WORKFLOW_STEPS].label
        return text.split('\n').some((line) => /^## \d+\. /.test(line) && line.includes(`. ${label} `))
      })
    const problems: string[] = []
    for (const base of WORKFLOW_PRESETS)
      for (const complexity of ['mid', 'high', 'max'] as const) {
        const sets: string[][] = [
          ...optional.map((id) => [id]),
          ['preview', 'ci'],
          ['spec', 'spec2', 'tests'],
          optional,
        ]
        for (const gone of sets) {
          const off = render(
            base,
            { order: full, steps: Object.fromEntries(gone.map((id) => [id, { enabled: false }])) },
            complexity,
          )
          const removed = render(base, { order: full.filter((id) => !gone.includes(id)) }, complexity)
          const labels = gone.map((id) => WORKFLOW_STEPS[id as keyof typeof WORKFLOW_STEPS].label)
          const at = `${base}/${complexity}/-${gone.join(',')}`
          if (strip(off.text, labels) !== strip(removed.text, labels)) problems.push(`${at}: texts differ`)
          for (const lie of lies(removed.text, gone)) problems.push(`${at}: ${lie} is a section`)
          if (removed.w.steps.some((s) => gone.includes(s.id)))
            problems.push(`${at}: a removed step is listed`)
          // A sentence that leans on the skipped line ("unless the workflow lists CI as skipped") says nothing when
          // the step is not there at all: the text must say what holds without it.
          const hedge = flat(removed.text).match(
            /\b(?:unless|when|where) the workflow lists [^.]{0,40}? as skipped/,
          )
          if (hedge) problems.push(`${at}: leans on a skipped line: ${hedge[0]}`)
        }
      }
    expect(problems).toEqual([])
  })

  it('sends the agent to nothing of a review when the workflow has none for the ticket', async () => {
    const { resolveWorkflow, customSource, WORKFLOW_PRESETS, WORKFLOW_STEP_IDS } = await import(
      '#/lib/workflow'
    )
    const { renderWorkflowText } = await import('./workflow')
    const full = [...WORKFLOW_STEP_IDS]
    // What only a review has: its screenshots, its rounds, its depth line, its checks at hand-off, its skill.
    const review =
      /`shots\/`|review round|missingReviewPhases|post_review_result|depth\.md|\/feature-review(?!-)|review's (?:build|findings|folder|own)|the review took/i
    const problems: string[] = []
    const check = (at: string, text: string) => {
      for (const line of text.split('\n')) {
        // The budget line and the skipped lines say there is none.
        if (/^(?:Complexity:|- Review - skipped)/.test(line)) continue
        const hit = line.match(review)
        if (hit) problems.push(`${at}: "${hit[0]}" in: ${line.trim().slice(0, 120)}`)
      }
    }
    const text = (w: ReturnType<typeof resolveWorkflow>) =>
      renderWorkflowText(w, { source: 'project', projectPreset: 'standard' })
    for (const base of WORKFLOW_PRESETS)
      for (const complexity of ['low', 'mid', 'high', 'max'] as const) {
        const source = customSource({ id: 'custom-abcdef0123', name: 'Same', base, seed: { order: full } })
        const without = (extra: string[]) => full.filter((id) => id !== 'review' && !extra.includes(id))
        // The review removed, with and without the preview and the CI step; the review kept but with no rounds.
        for (const gone of [[], ['preview'], ['preview', 'ci'], ['preview', 'ci', 'spec', 'spec2', 'tests']])
          check(
            `${base}/${complexity}/-review,${gone.join(',')}`,
            text(resolveWorkflow(source, { order: without(gone) }, complexity)),
          )
        check(
          `${base}/${complexity}/0 rounds`,
          text(resolveWorkflow(source, { order: full, rounds: { [complexity]: 0 } }, complexity)),
        )
        check(
          `${base}/${complexity}/0 rounds, no preview`,
          text(
            resolveWorkflow(
              source,
              { order: full, rounds: { [complexity]: 0 }, steps: { preview: { enabled: false } } },
              complexity,
            ),
          ),
        )
      }
    // A low ticket of a preset has no review rounds either.
    for (const base of WORKFLOW_PRESETS) check(`${base}/low`, text(resolveWorkflow(base, undefined, 'low')))
    expect(problems).toEqual([])
    // And with the review in, the same words are said.
    const withReview = text(resolveWorkflow('standard', undefined, 'mid'))
    expect(withReview).toContain('`shots/`')
    expect(withReview).toContain('missingReviewPhases')
  })

  it('resets a custom workflow to how it was made, name included, and a preset to what ships', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'standard')
    const made = entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w)
    await call('PATCH', `/api/projects/${pid}/workflow/custom/${w}`, { name: 'Renamed' })
    await call('PUT', `/api/projects/${pid}/workflow/${w}`, {
      order: STANDARD.filter((id) => id !== 'ci'),
      rounds: { mid: 6 },
    })
    expect(entry((await call('GET', `/api/projects/${pid}/workflow`)).body, w).tweaked).toBe(true)
    const reset = await call('DELETE', `/api/projects/${pid}/workflow/${w}`)
    expect(reset.status).toBe(200)
    const back = entry(reset.body, w)
    expect([back.order, back.rounds, back.tweaked, back.label]).toEqual([
      made.order,
      made.rounds,
      false,
      'Renamed',
    ])
    expect((await call('DELETE', `/api/projects/${pid}/workflow/light`)).status).toBe(200)
    expect((await call('DELETE', `/api/projects/${pid}/workflow/custom-zzzzzzzzzz`)).status).toBe(400)
  })
})

describe('using a custom workflow', () => {
  it('becomes the project’s workflow, and the project’s row and the overview say so', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'maximum')
    const set = await call('PUT', `/api/projects/${pid}/workflow`, { preset: w })
    expect(set.status).toBe(200)
    expect([set.body.active, set.body.fellBack]).toEqual([w, null])
    expect((await call('GET', `/api/projects/${pid}`)).body.workflowPreset).toBe(w)
    expect((await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'custom-zzzzzzzzzz' })).status).toBe(
      400,
    )
    const t = ticket(pid, 'mid')
    const served = await effective(pid, `?ticketId=${t.id}`)
    expect([served.preset, served.source, served.base, served.custom, served.label]).toEqual([
      w,
      'project',
      'maximum',
      true,
      'Ours',
    ])
  })

  it('is named on a ticket over REST and MCP, and an id of another project or a made-up one is a 400', async () => {
    const pid = await newProject()
    const other = await newProject()
    const w = await duplicate(pid, 'Ours', 'light')
    const foreign = await duplicate(other, 'Foreign', 'light')
    const made = await call('POST', `/api/projects/${pid}/tickets`, { title: 'a', workflowPreset: w })
    expect([made.status, made.body.workflowPreset]).toEqual([201, w])
    const plain = (await call('POST', `/api/projects/${pid}/tickets`, { title: 'b' })).body
    expect((await call('PATCH', `/api/tickets/${plain.id}`, { workflowPreset: w })).body.workflowPreset).toBe(
      w,
    )
    for (const bad of [foreign, 'custom-zzzzzzzzzz', 'mega']) {
      const patch = await call('PATCH', `/api/tickets/${plain.id}`, { workflowPreset: bad })
      expect(patch.status, bad).toBe(400)
      expect(patch.body.error).toContain(
        `workflowPreset: one of light, standard, thorough, maximum, content, ${w}`,
      )
      expect(
        (await call('POST', `/api/projects/${pid}/tickets`, { title: 'c', workflowPreset: bad })).status,
      ).toBe(400)
    }
    expect(
      (await tool('update_ticket', { ticketId: plain.id, workflowPreset: null }, 'orchestrator'))
        .workflowPreset,
    ).toBeNull()
    expect(
      (await tool('update_ticket', { ticketId: plain.id, workflowPreset: w }, 'orchestrator')).workflowPreset,
    ).toBe(w)
    expect(
      (await tool('create_ticket', { projectId: pid, title: 'd', workflowPreset: w }, 'orchestrator'))
        .workflowPreset,
    ).toBe(w)
    expect(
      (await tool('update_ticket', { ticketId: plain.id, workflowPreset: foreign }, 'orchestrator')).error,
    ).toBeTruthy()
    // A lane copies its parent's.
    const lane = (
      await call('POST', `/api/projects/${pid}/tickets`, { title: 'lane', parentId: made.body.id })
    ).body
    expect(lane.workflowPreset).toBe(w)
    // get_project lists the project's own workflows for an agent to name.
    const project = await tool('get_project', { projectId: pid })
    expect(project.workflowCustom.map((c: { id: string; name: string }) => [c.id, c.name])).toEqual([
      [w, 'Ours'],
    ])
    expect(
      (await tool('get_project', { projectId: other })).workflowCustom.map((c: { id: string }) => c.id),
    ).toEqual([foreign])
  })

  it('is served by get_workflow like a preset, over MCP and REST alike', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'thorough')
    const t = ticket(pid, 'high', { workflowPreset: w })
    const rest = (await call('GET', `/api/projects/${pid}/workflow/effective?ticketId=${t.id}`)).body
    expect(await tool('get_workflow', { projectId: pid, ticketId: t.id })).toEqual(rest)
    expect([rest.preset, rest.source, rest.projectPreset, rest.fellBack]).toEqual([
      w,
      'own',
      'standard',
      null,
    ])
    const preset = (
      await call('GET', `/api/projects/${pid}/workflow/effective?preset=thorough&complexity=high`)
    ).body
    expect(rest.steps.map((s: { id: string }) => s.id)).toEqual(preset.steps.map((s: { id: string }) => s.id))
    expect(rest.steps.find((s: { id: string }) => s.id === 'review').review.runs).toEqual(
      preset.steps.find((s: { id: string }) => s.id === 'review').review.runs,
    )
    expect(rest.text).toContain(
      '# Workflow: Ours (a custom workflow of the project, based on Thorough: its review and wording are that preset',
    )
    expect(rest.text).toContain("set on the ticket; the project's workflow is Standard")
    expect(
      (await call('GET', `/api/projects/${pid}/workflow/effective?preset=custom-zzzzzzzzzz`)).status,
    ).toBe(400)
  })
})

describe('get_workflow across custom workflows', () => {
  const bases = ['light', 'standard', 'thorough', 'maximum'] as const
  const levels = ['low', 'mid', 'high', 'max'] as const

  for (const base of bases) {
    it(`serves a ${base}-based workflow with a step added, a step removed and no review, at every complexity`, async () => {
      const pid = await newProject()
      const kept = await duplicate(pid, 'Kept', base)
      const tweaked = await duplicate(pid, 'Tweaked', base)
      const tweakedOrder = await orderOf(pid, tweaked)
      const added = tweakedOrder.includes('tests')
        ? tweakedOrder.filter((id) => id !== 'preview')
        : [
            'claim',
            ...(tweakedOrder.includes('spec') ? ['spec'] : []),
            'build',
            'tests',
            ...tweakedOrder.slice(tweakedOrder.indexOf('build') + 1),
          ]
      expect((await call('PUT', `/api/projects/${pid}/workflow/${tweaked}`, { order: added })).status).toBe(
        200,
      )
      const bare = await duplicate(pid, 'Bare', base)
      const noReview = (await orderOf(pid, bare)).filter((id) => id !== 'review')
      expect((await call('PUT', `/api/projects/${pid}/workflow/${bare}`, { order: noReview })).status).toBe(
        200,
      )

      for (const level of levels) {
        const preset = await effective(pid, `?preset=${base}&complexity=${level}`)
        const same = await effective(pid, `?preset=${kept}&complexity=${level}`)
        expect(same.steps).toEqual(preset.steps)
        expect(same.rounds).toEqual(preset.rounds)
        // The text differs from the preset's only in its heading line.
        expect(same.text.split('\n').slice(1).join('\n')).toBe(preset.text.split('\n').slice(1).join('\n'))

        const mine = await effective(pid, `?preset=${tweaked}&complexity=${level}`)
        expect(ids(mine.steps)).toEqual(
          added
            .filter((id) => !(level === 'low' && ['spec', 'spec2', 'tests'].includes(id)))
            .filter((id) => {
              const step = mine.steps.find((s: { id: string }) => s.id === id)
              return step && !step.skipped
            }),
        )
        expect(mine.steps.map((s: { id: string }) => s.id)).toEqual(added)
        expect(mine.text).toContain('Test-writing pass')

        const none = await effective(pid, `?preset=${bare}&complexity=${level}`)
        expect(none.steps.map((s: { id: string }) => s.id)).toEqual(noReview)
        expect(none.flow.review).toBe(false)
        expect(flat(none.text)).toContain('Review: none.')
        expect(none.text).not.toContain('Pass to /feature-review')
      }
      // With a ticket of its own, the same.
      const t = ticket(pid, 'high', { workflowPreset: bare })
      const served = await effective(pid, `?ticketId=${t.id}`)
      expect(served.steps.map((s: { id: string }) => s.id)).toEqual(noReview)
      expect(served.complexity).toBe('high')
    })
  }

  it('checks a ticket’s review phases against its custom workflow, and not at all without the review', async () => {
    const pid = await newProject()
    const { reviewPhaseRuns } = await import('#/lib/workflow')
    const { ticketWorkflow } = await import('./workflow')
    const thorough = await duplicate(pid, 'Deep', 'thorough')
    const t = ticket(pid, 'mid', { workflowPreset: thorough })
    const needed = () => reviewPhaseRuns(ticketWorkflow({ id: t.id, projectId: pid, complexity: 'mid' }))
    expect(needed().find((p) => p.phase === 'hunt')!.expected).toBe(3)
    const light = await duplicate(pid, 'Quick', 'light')
    features.updateTicket(t.id, { workflowPreset: light }, HUMAN)
    expect(needed()).toEqual([{ phase: 'hunt', expected: 1 }])
    const bare = await duplicate(pid, 'Bare', 'standard')
    await call('PUT', `/api/projects/${pid}/workflow/${bare}`, {
      order: STANDARD.filter((id) => id !== 'review'),
    })
    features.updateTicket(t.id, { workflowPreset: bare }, HUMAN)
    expect(needed()).toEqual([])
  })
})

describe('a workflow that was deleted', () => {
  it('falls back to Standard for the project, and the page and get_workflow say so', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'light')
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: w })
    const gone = await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    expect([gone.body.active, gone.body.fellBack]).toEqual(['standard', { id: w }])
    const t = ticket(pid, 'mid')
    const served = await effective(pid, `?ticketId=${t.id}`)
    expect([served.preset, served.source, served.fellBack]).toEqual([
      'standard',
      'project',
      { id: w, of: 'project' },
    ])
    expect(ids(served.steps)).toEqual(STANDARD)
    // The project's own read says what is in effect, and names the deleted one; the row keeps the id.
    const read = await call('GET', `/api/projects/${pid}`)
    expect([read.body.workflowPreset, read.body.workflowFellBack]).toEqual(['standard', { id: w }])
    const listed = (await call('GET', '/api/projects')).body.find((x: { id: number }) => x.id === pid)
    expect([listed.workflowPreset, listed.workflowFellBack]).toEqual(['standard', { id: w }])
    expect(
      dbm.db
        .select()
        .from(dbm.schema.projects)
        .all()
        .find((x) => x.id === pid)!.workflowPreset,
    ).toBe(w)
    expect((await tool('get_project', { projectId: pid })).workflowPreset).toBe('standard')
    // Picking a workflow again clears the notice.
    expect((await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'light' })).body.fellBack).toBeNull()
    expect((await call('GET', `/api/projects/${pid}`)).body.workflowFellBack).toBeNull()
  })

  it('has a ticket that named it follow the project’s workflow, and says which it named', async () => {
    const pid = await newProject()
    const w = await duplicate(pid, 'Ours', 'light')
    const t = ticket(pid, 'high', { workflowPreset: w })
    expect((await effective(pid, `?ticketId=${t.id}`)).preset).toBe(w)
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'thorough' })
    await call('DELETE', `/api/projects/${pid}/workflow/custom/${w}`)
    const served = await effective(pid, `?ticketId=${t.id}`)
    expect([served.preset, served.source, served.fellBack]).toEqual([
      'thorough',
      'project',
      { id: w, of: 'ticket' },
    ])
    // The ticket row still names it, a later workflow does not take it over, and the checks follow the project's.
    expect((await call('GET', `/api/tickets/${t.id}`)).body.workflowPreset).toBe(w)
    await duplicate(pid, 'Ours', 'light')
    expect((await effective(pid, `?ticketId=${t.id}`)).preset).toBe('thorough')
    const { ticketWorkflow } = await import('./workflow')
    expect(ticketWorkflow({ id: t.id, projectId: pid, complexity: 'high' }).preset).toBe('thorough')
    expect((await tool('get_workflow', { projectId: pid, ticketId: t.id })).fellBack).toEqual({
      id: w,
      of: 'ticket',
    })
  })
})

describe('the activity line of a custom workflow', () => {
  it('keeps a workflow name as written in its activity line', async () => {
    const workflow = await import('./workflow')
    const pid = dbm.db.insert(dbm.schema.projects).values({ name: 'workflow names' }).returning().get().id
    workflow.createCustom(
      pid,
      { name: 'Ship *it* now', from: 'standard' },
      { name: 'enrique', role: 'human' },
    )
    const line = dbm.db
      .select()
      .from(dbm.schema.activity)
      .where(eq(dbm.schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('made the workflow'))!
    expect(plainText(line)).toMatch(/^made the workflow Ship \*it\* now from /)
  })
})

describe('a custom workflow stored while the presets had a merge check', () => {
  const OLD = 'custom-0123456789'
  /** Stores a custom workflow as the board wrote one then: five keys, and its phases nowhere. */
  const storeOld = (pid: number, agents?: Record<string, string>) => {
    const tweak = { order: STANDARD, ...(agents && { agents }) }
    const row = { id: OLD, name: 'Old', base: 'standard', tweak, seed: tweak }
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowCustom: [row] as never })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    return row
  }
  const stored = (pid: number) =>
    dbm.db.select().from(dbm.schema.projects).where(eq(dbm.schema.projects.id, pid)).get()!
      .workflowCustom as unknown as { id: string; mergeCheck?: boolean }[]
  const overview = async (pid: number) => (await call('GET', `/api/projects/${pid}/workflow`)).body
  const phasesOf = (preset: any) =>
    preset.steps
      .find((s: { id: string }) => s.id === 'review')
      .review.phases.flatMap((p: any) => [p, ...p.children])
  const mergeOf = (preset: any) => phasesOf(preset).filter((p: any) => p.phase === 'merge')

  it('keeps the check, and reading it writes nothing', async () => {
    const pid = await newProject()
    const row = storeOld(pid)
    expect(mergeOf(entry(await overview(pid), OLD)).map((p: any) => p.id)).toEqual(['review.merge'])
    await effective(pid, `?preset=${OLD}&complexity=mid`)
    await tool('get_project', { projectId: pid })
    expect(stored(pid)).toEqual([row])
  })

  it('serves the check with an agent and instructions, whether or not the Team has a merge agent', async () => {
    const pid = await newProject()
    storeOld(pid)
    const text = async () => flat((await effective(pid, `?preset=${OLD}&complexity=high`)).text)
    const bare = await text()
    expect(bare).toContain('5.7 Merge check - built-in `merge`')
    expect(bare).toContain(
      'phases=spec,env,verify,hunt,hunt,refute,merge agents=spec,env,verify,hunt,hunt,refute,merge',
    )
    expect(bare).toContain('In a delta round: phases=verify,hunt,refute,merge')
    expect(bare).toContain('the works check is YES, the base check is NO and every')
    expect(bare).toContain('**The merge check** (`merge`) ends every round, a delta round included.')
    expect(bare).toContain('no failed criterion and no merge-check failure')
    // What the built-in role is briefed from ships with the review skills.
    const { reviewBundlePaths } = await import('./agents')
    expect(reviewBundlePaths()).toEqual(
      expect.arrayContaining(['agents/feature-review-merge.md', 'run-reports/merge.md']),
    )
    await call('POST', `/api/projects/${pid}/agents`, { name: 'merge', instructions: 'Mine.' })
    expect(await text()).toContain('5.7 Merge check - Team agent `merge`')
    await call('POST', `/api/projects/${pid}/agents`, { name: 'keeper', instructions: 'Mine.' })
    storeOld(pid, { 'review.merge': 'keeper' })
    expect(await text()).toContain('5.7 Merge check - Team agent `keeper` (role `merge`)')
  })

  it('keeps the check and its pick through a save, renames, a reset and a revert', async () => {
    const pid = await newProject()
    const made = await call('POST', `/api/projects/${pid}/agents`, { name: 'keeper', instructions: 'Mine.' })
    storeOld(pid, { 'review.merge': 'keeper' })
    const pick = async () => mergeOf(entry(await overview(pid), OLD))[0]?.teamAgent.name
    await call('PUT', `/api/projects/${pid}/workflow/${OLD}`, {
      rounds: { mid: 2 },
      agents: { 'review.merge': 'keeper' },
    })
    expect(await pick()).toBe('keeper')
    await call('PATCH', `/api/projects/${pid}/workflow/custom/${OLD}`, { name: 'Older' })
    expect(await pick()).toBe('keeper')
    await call('PATCH', `/api/agents/${made.body.id}`, { name: 'gatekeeper' })
    expect(await pick()).toBe('gatekeeper')
    await call('DELETE', `/api/projects/${pid}/workflow/${OLD}`)
    expect(await pick()).toBe('gatekeeper')
    expect(stored(pid)[0]).not.toHaveProperty('mergeCheck')
  })

  it('gives a copy the review of its source, now and after a save, a rename and a reset', async () => {
    const pid = await newProject()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'keeper', instructions: 'Mine.' })
    storeOld(pid, { 'review.merge': 'keeper' })
    const ofOld = await duplicate(pid, 'Of old', OLD)
    const ofLevel = await duplicate(pid, 'Of level', 'standard')
    const ofCopy = await duplicate(pid, 'Of copy', ofLevel)
    const check = async () => {
      const now = await overview(pid)
      expect(mergeOf(entry(now, ofOld)).map((p: any) => p.teamAgent.name)).toEqual(['keeper'])
      for (const id of [ofLevel, ofCopy]) expect(mergeOf(entry(now, id)), id).toEqual([])
    }
    await check()
    for (const [i, id] of [ofOld, ofLevel, ofCopy].entries()) {
      const agents = id === ofOld ? { 'review.merge': 'keeper' } : {}
      const saved = await call('PUT', `/api/projects/${pid}/workflow/${id}`, { rounds: { mid: 2 }, agents })
      expect(saved.status).toBe(200)
      await call('PATCH', `/api/projects/${pid}/workflow/custom/${id}`, { name: `Renamed ${i}` })
    }
    await check()
    for (const id of [ofOld, ofLevel, ofCopy]) await call('DELETE', `/api/projects/${pid}/workflow/${id}`)
    await check()
    expect(stored(pid).map((c) => c.mergeCheck)).toEqual([undefined, undefined, false, false])
  })

  it('refuses a pick for the check where there is none, and ignores one a preset still stores', async () => {
    const pid = await newProject()
    await call('POST', `/api/projects/${pid}/agents`, { name: 'keeper', instructions: 'Mine.' })
    const body = { agents: { 'review.merge': 'keeper' } }
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, body)).status).toBe(400)
    const tweaks = { standard: { agents: { 'review.merge': 'keeper', 'review.env': 'keeper' } } }
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: tweaks })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const standard = entry(await overview(pid), 'standard')
    expect(mergeOf(standard)).toEqual([])
    expect(phasesOf(standard).find((p: any) => p.id === 'review.env').teamAgent.name).toBe('keeper')
  })
})
