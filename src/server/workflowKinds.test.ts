import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { KINDS } from '#/lib/kinds'
import { KIND_WORKFLOW_PRESETS, resolveWorkflow } from '#/lib/workflow'
import { KIND_PRESET } from '#/lib/workflowKinds'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-workflow-kinds-'))

const HUMAN = 'tester'
const AGENT = 'claude'

let dbm: typeof import('#/db')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  ;(await import('./actors')).noteActor(HUMAN, 'human')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? AGENT : HUMAN),
  )
  handle = (request) => guarded({ request })
})

async function call(method: string, pathname: string, body?: unknown) {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let projects = 0
const newProject = async (kinds?: string[]) =>
  (await call('POST', '/api/projects', { name: `wk${++projects}`, ...(kinds ? { kinds } : {}) })).body
    .id as number

const presetIds = async (pid: number) =>
  ((await call('GET', `/api/projects/${pid}/workflow`)).body.presets as { id: string }[]).map((p) => p.id)

let rpcId = 0
/** An MCP tool call as the agent: its parsed result, or `{error}` with the message of a refused call. */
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
  const result = ((await res.json()) as { result: any }).result as {
    isError?: boolean
    content: { text: string }[]
  }
  return result.isError ? { error: result.content[0]!.text } : JSON.parse(result.content[0]!.text)
}

describe('a project with kinds other than software', () => {
  it('has its principal kind in get_project over MCP (criterion 20)', async () => {
    const pid = await newProject(['art', 'life'])
    const project = await tool('get_project', { projectId: pid })
    expect(project.error).toBeUndefined()
    expect(project.principalKind).toBe('art')
  })

  it('is served its own kind presets, not a 400 (criterion 2)', async () => {
    const pid = await newProject(['music'])
    const res = await call('GET', `/api/projects/${pid}/workflow`)
    expect(res.status).toBe(200)
    expect(res.body.presets.map((p: { id: string }) => p.id)).toEqual(['music'])
    expect(res.body.active).toBe('music')
  })

  it('refuses a ticket workflow preset the project does not offer, naming the offered ids', async () => {
    const pid = await newProject(['music'])
    const made = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'a',
      workflowPreset: 'thorough',
    })
    expect(made.status).toBe(400)
    expect(made.body.error).toContain('workflowPreset: one of music')
    const offered = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'b',
      workflowPreset: 'music',
    })
    expect(offered.status).toBe(201)
    const patch = await call('PATCH', `/api/tickets/${offered.body.id}`, { workflowPreset: 'thorough' })
    expect(patch.status).toBe(400)
    expect(patch.body.error).toContain('workflowPreset: one of music')
  })

  it('is offered the presets of every kind it has, and software ones only with software', async () => {
    expect(await presetIds(await newProject(['writing', 'life']))).toEqual(['writing', 'life'])
    expect(await presetIds(await newProject(['software', 'art']))).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
      'content',
      'art',
    ])
  })
})

describe('the principal kind (criteria 3, 5, 18)', () => {
  it('defaults to the first kind in KINDS order, and its default workflow is the active one', async () => {
    const pid = await newProject(['writing', 'music'])
    const row = dbm.db
      .select()
      .from(dbm.schema.projects)
      .all()
      .find((p) => p.id === pid)!
    expect(row.principalKind).toBe('music')
    expect(row.workflowPreset).toBe(KIND_PRESET.music)
  })

  it('is a kind of the project: a PATCH naming another kind is a 400, and a valid one is stored and returned', async () => {
    const pid = await newProject(['music', 'writing'])
    const bad = await call('PATCH', `/api/projects/${pid}`, { principalKind: 'life' })
    expect(bad.status).toBe(400)
    const ok = await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })
    expect(ok.status).toBe(200)
    expect(ok.body.principalKind).toBe('writing')
  })

  it('moves the active workflow with the principal only where it was the old default', async () => {
    const pid = await newProject(['music', 'writing', 'art'])
    expect((await call('GET', `/api/projects/${pid}/workflow`)).body.active).toBe('music')
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })
    expect((await call('GET', `/api/projects/${pid}/workflow`)).body.active).toBe('writing')

    // A preset the human chose is kept when the principal changes.
    const chosen = await newProject(['music', 'writing', 'art'])
    await call('PUT', `/api/projects/${chosen}/workflow`, { preset: 'art' })
    await call('PATCH', `/api/projects/${chosen}`, { principalKind: 'writing' })
    expect((await call('GET', `/api/projects/${chosen}/workflow`)).body.active).toBe('art')
  })

  it('refuses a create whose principal is not one of its kinds, as a PATCH does', async () => {
    const made = await call('POST', '/api/projects', {
      name: 'wk-create',
      kinds: ['music'],
      principalKind: 'software',
    })
    expect(made.status).toBe(400)
    expect(made.body.error).toContain("principalKind: software is not one of the project's kinds")
    const ok = await call('POST', '/api/projects', {
      name: 'wk-create-ok',
      kinds: ['music'],
      principalKind: 'music',
    })
    expect(ok.status).toBe(201)
    expect(ok.body.principalKind).toBe('music')
  })

  it('refuses an agent that names the principal on create, as a PATCH does, and lets it name the kinds', async () => {
    const asAgent = (body: unknown) =>
      handle(
        new Request('http://localhost/api/projects', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer gate_test' },
          body: JSON.stringify(body),
        }),
      )
    const refused = await asAgent({ name: 'wk-agent-principal', kinds: ['music'], principalKind: 'music' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'only the human sets what the project is for' })
    const kinds = await asAgent({ name: 'wk-agent-kinds', kinds: ['music'] })
    expect(kinds.status).toBe(201)
  })

  it('hands the principal to the first kind left when the principal is removed from the kinds', async () => {
    const pid = await newProject(['music', 'writing'])
    const res = await call('PATCH', `/api/projects/${pid}`, { kinds: ['writing'] })
    expect(res.status).toBe(200)
    expect(res.body.principalKind).toBe('writing')
    expect((await call('GET', `/api/projects/${pid}/workflow`)).body.active).toBe('writing')
  })
})

describe('the default workflow of a kind, as the text an agent follows (criteria 7, 9, 10, 22)', () => {
  const GIT_WORDS = /\b(branch(es)?|PRs?|pull requests?|CI|previews?|commits?|push(ed|es)?)\b/i

  it('renders each kind preset with a delivery by post_update and absolute paths, no review, no git word', async () => {
    const { renderWorkflowText } = await import('./workflow')
    for (const kind of KINDS.filter((k) => k !== 'software')) {
      const id = KIND_PRESET[kind]
      const text = renderWorkflowText(resolveWorkflow(id, undefined, 'mid', ['maker']), {
        source: 'project',
        projectPreset: id,
        ticketId: null,
      })
      expect(text, kind).toContain('post_update')
      expect(text, kind).toContain('absolute path')
      expect(text, kind).toContain('Review: none.')
      expect(text, kind).not.toMatch(/\/feature-review|refute|runner|merge check/i)
      expect(GIT_WORDS.exec(text)?.[0] ?? null, kind).toBeNull()
      if (kind === 'writing') continue
      expect(text, kind).not.toContain('Team agent `builder`')
    }
    expect(KIND_WORKFLOW_PRESETS).toContain('music')
  })
})

describe('the saved workflow of a kind', () => {
  it('reads a tweak saved on its kind preset back, as a software preset does', async () => {
    const pid = await newProject(['music'])
    const saved = await call('PUT', `/api/projects/${pid}/workflow/music`, {
      steps: { build: { effort: 'high' } },
    })
    expect(saved.status).toBe(200)
    const music = (overview: any) => overview.presets.find((p: { id: string }) => p.id === 'music')
    expect(music(saved.body).tweaks).toEqual({ steps: { build: { effort: 'high' } } })
    const read = await call('GET', `/api/projects/${pid}/workflow`)
    expect(music(read.body).tweaks).toEqual({ steps: { build: { effort: 'high' } } })
    expect(music(read.body).tweaked).toBe(true)
  })
})

describe('the saved order of a mixed project', () => {
  it("keeps the principal kind's merged steps when the order is saved (what the Workflow page sends)", async () => {
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const music = (overview: any) => overview.presets.find((p: { id: string }) => p.id === 'music')
    const before = music((await call('GET', `/api/projects/${pid}/workflow`)).body)
    expect(before.defaultOrder).toContain('spec')
    // The music steps alone leave out the software steps the merged default has: refused, naming them.
    const alone = ['claim', 'brief', 'build', 'gate', 'intent', 'deliver', 'rounds', 'summary', 'handoff']
    const refused = await call('PUT', `/api/projects/${pid}/workflow/music`, { order: alone })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('missing: spec')
    // The merged default with two steps swapped is kept and read back.
    const order = [...before.defaultOrder]
    const [i, j] = [order.indexOf('deliver'), order.indexOf('rounds')]
    ;[order[i], order[j]] = [order[j]!, order[i]!]
    const saved = await call('PUT', `/api/projects/${pid}/workflow/music`, { order })
    expect(saved.status).toBe(200)
    expect(music(saved.body).order).toEqual(order)
    expect(music((await call('GET', `/api/projects/${pid}/workflow`)).body).order).toEqual(order)
  })
})

describe('the review of a mixed project (software secondary)', () => {
  it("runs software's review rounds for its ticket: none at low, Standard's at mid and high", async () => {
    const { resolveFor } = await import('./workflow')
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const review = (complexity: 'low' | 'mid' | 'high') => {
      const step = resolveFor(pid, 'music', complexity).steps.find((s) => s.id === 'review')!
      return { skipped: step.skipped?.reason ?? null, rounds: step.review?.rounds ?? null }
    }
    expect(review('low')).toEqual({ skipped: 'low', rounds: 0 })
    expect(review('mid')).toEqual({ skipped: null, rounds: 1 })
    expect(review('high')).toEqual({ skipped: null, rounds: 3 })
  })
})

describe('the saved order of a project when a kind is added', () => {
  it('keeps a saved order of its music preset when software is added, placing the software steps', async () => {
    const pid = await newProject(['music'])
    const alone = (await call('GET', `/api/projects/${pid}/workflow`)).body.presets[0]
      .defaultOrder as string[]
    const order = [...alone]
    const [i, j] = [order.indexOf('deliver'), order.indexOf('rounds')]
    ;[order[i], order[j]] = [order[j]!, order[i]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/music`, { order })).status).toBe(200)
    const added = await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })
    expect(added.status).toBe(200)
    const music = ((await call('GET', `/api/projects/${pid}/workflow`)).body.presets as any[]).find(
      (p) => p.id === 'music',
    )
    expect(music.order.filter((id: string) => alone.includes(id))).toEqual(
      order.filter((id) => alone.includes(id)),
    )
    expect(music.order).toEqual(expect.arrayContaining(['spec', 'review', 'preview', 'push', 'pr', 'ci']))
    expect(music.order.length).toBe(music.defaultOrder.length)
    expect(music.tweaked).toBe(true)
  })
})

describe('the order of a mixed project checks the steps a software secondary brings', () => {
  it('refuses push before gate, keeps the merged default and a valid reorder, and keeps intent before preview', async () => {
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const music = (overview: any) => overview.presets.find((p: { id: string }) => p.id === 'music')
    const defaults = music((await call('GET', `/api/projects/${pid}/workflow`)).body).defaultOrder as string[]
    expect(defaults.indexOf('intent')).toBeLessThan(defaults.indexOf('preview'))
    expect((await call('PUT', `/api/projects/${pid}/workflow/music`, { order: defaults })).status).toBe(200)

    const early = defaults.filter((id) => id !== 'push')
    early.splice(early.indexOf('gate'), 0, 'push')
    const refused = await call('PUT', `/api/projects/${pid}/workflow/music`, { order: early })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('push must come after')

    const swapped = [...defaults]
    const [i, j] = [swapped.indexOf('deliver'), swapped.indexOf('rounds')]
    ;[swapped[i], swapped[j]] = [swapped[j]!, swapped[i]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/music`, { order: swapped })).status).toBe(200)
  })
})

describe('the custom workflows of a project with no software kind', () => {
  it('lists it for its owner, but offers it to no ticket, once software is switched off', async () => {
    const pid = await newProject(['software'])
    const made = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Our cycle',
      from: 'standard',
    })
    expect(made.status).toBe(201)
    const customId = made.body.created as string
    expect((await presetIds(pid)).includes(customId)).toBe(true)

    const switched = await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })
    expect(switched.status).toBe(200)
    // Listed, so its owner can rename or delete it; no ticket may name it.
    expect((await presetIds(pid)).includes(customId)).toBe(true)
    const refused = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'c',
      workflowPreset: customId,
    })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('workflowPreset: one of music')
  })
})
