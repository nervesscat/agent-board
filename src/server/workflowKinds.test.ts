import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import { KINDS } from '#/lib/kinds'
import { levelDef, resolveWorkflow } from '#/lib/workflow'
import { levelSource, LEVEL_PRESETS } from '#/lib/workflowKinds'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-workflow-kinds-'))

const HUMAN = 'tester'
const AGENT = 'claude'
const NON_SOFTWARE_KINDS = KINDS.filter((k) => k !== 'software')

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

const overviewOf = async (pid: number) => (await call('GET', `/api/projects/${pid}/workflow`)).body

const stepIds = (overview: any, id: string) =>
  (overview.presets.find((p: { id: string }) => p.id === id).steps as { id: string }[]).map((s) => s.id)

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

  it('is offered the four levels, not a 400, whatever its kinds (criterion 88)', async () => {
    const pid = await newProject(['music'])
    const res = await call('GET', `/api/projects/${pid}/workflow`)
    expect(res.status).toBe(200)
    expect(res.body.presets.map((p: { id: string }) => p.id)).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
    ])
    expect(res.body.active).toBe('standard')
  })

  it('refuses a ticket workflow preset the project does not offer, naming the offered ids (Content, software only)', async () => {
    const pid = await newProject(['music'])
    const made = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'a',
      workflowPreset: 'content',
    })
    expect(made.status).toBe(400)
    expect(made.body.error).toContain('workflowPreset: one of light, standard, thorough, maximum')
    const offered = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'b',
      workflowPreset: 'thorough',
    })
    expect(offered.status).toBe(201)
    const patch = await call('PATCH', `/api/tickets/${offered.body.id}`, { workflowPreset: 'content' })
    expect(patch.status).toBe(400)
    expect(patch.body.error).toContain('workflowPreset: one of light, standard, thorough, maximum')
  })

  it('stores a retired kind id on a ticket or a project as Standard (criterion 96, the API)', async () => {
    const pid = await newProject(['music'])
    const made = await call('POST', `/api/projects/${pid}/tickets`, { title: 'old', workflowPreset: 'music' })
    expect(made.status).toBe(201)
    expect(made.body.workflowPreset).toBe('standard')
    const put = await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'music' })
    expect(put.status).toBe(200)
    expect(put.body.active).toBe('standard')
  })

  it('is offered the four levels of every kind it has, and Content only with software', async () => {
    const levels = ['light', 'standard', 'thorough', 'maximum']
    expect(await presetIds(await newProject(['writing', 'life']))).toEqual(levels)
    expect(await presetIds(await newProject(['software', 'art']))).toEqual([...levels, 'content'])
  })
})

describe('the principal kind (criteria 3, 5, 18, 102)', () => {
  it('defaults to the first kind in KINDS order, and its Standard is the active level', async () => {
    const pid = await newProject(['writing', 'music'])
    const row = dbm.db
      .select()
      .from(dbm.schema.projects)
      .all()
      .find((p) => p.id === pid)!
    expect(row.principalKind).toBe('music')
    expect(row.workflowPreset).toBe('standard')
  })

  it('is a kind of the project: a PATCH naming another kind is a 400, and a valid one is stored and returned', async () => {
    const pid = await newProject(['music', 'writing'])
    const bad = await call('PATCH', `/api/projects/${pid}`, { principalKind: 'life' })
    expect(bad.status).toBe(400)
    const ok = await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })
    expect(ok.status).toBe(200)
    expect(ok.body.principalKind).toBe('writing')
  })

  it("keeps the level the project follows when the principal changes, and the level's steps follow the new principal (criterion 102)", async () => {
    const pid = await newProject(['music', 'writing', 'art'])
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'thorough' })
    expect((await overviewOf(pid)).active).toBe('thorough')
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })
    const after = await overviewOf(pid)
    expect(after.active).toBe('thorough')
    expect(stepIds(after, 'thorough')).toEqual(levelDef('writing', 'thorough').steps)
  })

  it("keeps another level's stored order through a principal round trip when one level is saved (C3)", async () => {
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const order = stepIds(await overviewOf(pid), 'standard')
    const [push, preview] = [order.indexOf('push'), order.indexOf('preview')]
    ;[order[push], order[preview]] = [order[preview]!, order[push]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order })).status).toBe(200)
    // Under software, the stored Standard order is not software's, so it reads as hidden: saving Light must keep it.
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })
    const light = await call('PUT', `/api/projects/${pid}/workflow/light`, {
      steps: { build: { effort: 'high' } },
    })
    expect(light.status).toBe(200)
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    expect(stepIds(await overviewOf(pid), 'standard')).toEqual(order)
    const row = dbm.db
      .select()
      .from(dbm.schema.projects)
      .all()
      .find((p) => p.id === pid)!
    expect((row.workflowTweaks as { standard?: { order?: string[] } }).standard?.order).toEqual(order)
  })

  it('keeps the stored setting of a step the level has no more when the level is saved after the software kind is taken away (round 4, C2)', async () => {
    const pid = await newProject(['software', 'music'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: { ci: { enabled: false } } }))
        .status,
    ).toBe(200)
    // Without software, the music Standard has no CI step: the principal moves to music, and a save of Standard keeps CI's setting.
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const saved = await call('PUT', `/api/projects/${pid}/workflow/standard`, {
      steps: { build: { effort: 'low' } },
    })
    expect(saved.status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaks.steps).toEqual({ ci: { enabled: false }, build: { effort: 'low' } })
  })

  it('keeps a preset level’s stored order when a save under another principal sends none (round 5, C2)', async () => {
    const pid = await newProject(['software', 'music'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })
    const standardOf = async () =>
      (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    const served = (await standardOf()).order as string[]
    const at = served.indexOf('ci')
    const swapped = [...served]
    swapped[at] = served[at + 1]!
    swapped[at + 1] = 'ci'
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: swapped })).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    // The page sends back no order under music (its Standard is not the one stored); the save changes a build effort only.
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: { build: { effort: 'low' } } }))
        .status,
    ).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })).status).toBe(200)
    const standard = await standardOf()
    expect(standard.order).toEqual(swapped)
    expect(standard.tweaks.steps).toEqual({ build: { effort: 'low' } })
  })

  it('keeps the order a retired kind’s stored entry serves as Standard when a save sends none (round 6, C1)', async () => {
    const pid = await newProject(['music'])
    const served = levelDef('music', 'standard').steps as string[]
    const at = served.indexOf('brief')
    const swapped = [...served]
    swapped[at] = served[at + 1]!
    swapped[at + 1] = 'brief'
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { music: { order: swapped } } as any })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const standardOf = async () =>
      (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect((await standardOf()).order).toEqual(swapped)
    // A steps-only save sends no order: the order Standard is served under music stays, and the effort is saved.
    const saved = await call('PUT', `/api/projects/${pid}/workflow/standard`, {
      steps: { build: { effort: 'low' } },
    })
    expect(saved.status).toBe(200)
    const standard = await standardOf()
    expect(standard.order).toEqual(swapped)
    expect(standard.tweaks.steps).toEqual({ build: { effort: 'low' } })
  })

  it('clears the stored settings of a step the level does not show when its preset is reset, so they do not come back with the kind (round 6, C2)', async () => {
    const pid = await newProject(['software', 'music'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: { ci: { enabled: false } } }))
        .status,
    ).toBe(200)
    // Without software the music Standard has no CI step, so its setting is stored but not shown: a reset still clears it.
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    expect((await call('DELETE', `/api/projects/${pid}/workflow/standard`)).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaked).toBe(false)
    expect(standard.tweaks?.steps).toBeUndefined()
  })

  it('clears the retired kind entry Standard reads as its own when Standard is reset, so its hidden setting does not come back with software', async () => {
    const pid = await newProject(['music'])
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { music: { steps: { ci: { enabled: false } } } } as any })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    // Without software the music Standard has no CI step, so the stored setting is not shown: a reset still clears it.
    expect((await call('DELETE', `/api/projects/${pid}/workflow/standard`)).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaked).toBe(false)
    expect(standard.tweaks?.steps).toBeUndefined()
  })

  it('keeps another retired kind entry through a reset of Standard under a principal without git, and a principal change to that kind reads it', async () => {
    const pid = await newProject(['music', 'art'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    dbm.db
      .update(dbm.schema.projects)
      .set({
        workflowTweaks: {
          art: { steps: { build: { effort: 'low' } } },
          music: { steps: { ci: { enabled: false } } },
        } as any,
      })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    expect((await call('DELETE', `/api/projects/${pid}/workflow/standard`)).status).toBe(200)
    // The music entry Standard reads as its own goes; the art entry, another kind's, stays as it was stored.
    const stored = dbm.db
      .select({ tweaks: dbm.schema.projects.workflowTweaks })
      .from(dbm.schema.projects)
      .where(eq(dbm.schema.projects.id, pid))
      .get()
    expect(stored?.tweaks).toEqual({ art: { steps: { build: { effort: 'low' } } } })
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'art' })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaks.steps).toEqual({ build: { effort: 'low' } })
  })

  it('keeps another retired kind entry through a save of Standard under a principal without git (C1, round 11)', async () => {
    const pid = await newProject(['music', 'art'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { art: { steps: { build: { effort: 'low' } } } } as any })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const put = await call('PUT', `/api/projects/${pid}/workflow/standard`, {
      steps: { build: { effort: 'high' } },
    })
    expect(put.status).toBe(200)
    // The save changes Standard's own entry only: the art entry, another kind's, is kept as it was stored.
    const stored = dbm.db
      .select({ tweaks: dbm.schema.projects.workflowTweaks })
      .from(dbm.schema.projects)
      .where(eq(dbm.schema.projects.id, pid))
      .get()
    const tweaks = stored?.tweaks as Record<string, unknown>
    expect(tweaks.art).toEqual({ steps: { build: { effort: 'low' } } })
    expect(tweaks.music).toBeUndefined()
  })

  it('reads the retired kind entry a save of Standard kept, when the principal changes to that kind (C1, round 11)', async () => {
    const pid = await newProject(['music', 'art'])
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })).status).toBe(200)
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { art: { steps: { build: { effort: 'low' } } } } as any })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    // A save with no change leaves Standard with no entry of its own, so the art entry is the one it reads.
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: {} })).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { principalKind: 'art' })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaks.steps).toEqual({ build: { effort: 'low' } })
  })

  it('keeps the hidden setting of a retired kind entry Standard reads as its own through a steps-only save of Standard', async () => {
    const pid = await newProject(['music'])
    dbm.db
      .update(dbm.schema.projects)
      .set({ workflowTweaks: { music: { steps: { ci: { enabled: false } } } } as any })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    expect(
      (await call('PUT', `/api/projects/${pid}/workflow/standard`, { steps: { build: { effort: 'low' } } }))
        .status,
    ).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.tweaks.steps).toEqual({ ci: { enabled: false }, build: { effort: 'low' } })
  })

  it('answers the effective workflow for a retired kind id as Standard, as the write routes store it (round 4, C8)', async () => {
    const pid = await newProject(['music'])
    const effective = await call(
      'GET',
      `/api/projects/${pid}/workflow/effective?preset=writing&complexity=mid`,
    )
    expect(effective.status).toBe(200)
    expect(effective.body.preset).toBe('standard')
    expect(effective.body.steps).toEqual(
      (await call('GET', `/api/projects/${pid}/workflow/effective?preset=standard&complexity=mid`)).body
        .steps,
    )
  })

  it('keeps a software custom’s rounds tweak through a principal round trip and another custom’s write (C6)', async () => {
    const pid = await newProject(['music', 'software'])
    const first = (
      await call('POST', `/api/projects/${pid}/workflow/custom`, { name: 'Ours', from: 'standard' })
    ).body.created as string
    expect((await call('PUT', `/api/projects/${pid}/workflow/${first}`, { rounds: { mid: 2 } })).status).toBe(
      200,
    )
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const sibling = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Other',
      from: 'light',
    })
    expect(sibling.status).toBe(201)
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'software' })
    const ours = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === first)
    expect([ours.rounds.mid, ours.tweaked]).toEqual([2, true])
  })

  it('reads a retired id in a project’s stored custom base and tweak keys as Standard, and standard wins a collision (C8)', async () => {
    const pid = await newProject(['software'])
    const set = (workflowTweaks: unknown) =>
      dbm.db
        .update(dbm.schema.projects)
        .set({
          workflowCustom: [
            { id: 'custom-abcdef1234', name: 'Old', base: 'music', tweak: {}, seed: {} },
          ] as never,
          workflowTweaks: workflowTweaks as never,
        })
        .where(eq(dbm.schema.projects.id, pid))
        .run()
    set({ music: { rounds: { mid: 3 } } })
    const read = (await call('GET', `/api/projects/${pid}`)).body
    expect(read.workflowCustom[0].base).toBe('standard')
    // A software project's Standard reads no other kind's retired key (C7, round 4): music's tweak is not Standard's here.
    expect(read.workflowTweaks ?? {}).toEqual({})
    set({ standard: { rounds: { mid: 3 } } })
    expect((await call('GET', `/api/projects/${pid}`)).body.workflowTweaks.standard.rounds.mid).toBe(3)
    // Both keys stored: standard's own is the one read.
    set({ music: { rounds: { mid: 3 } }, standard: { rounds: { mid: 5 } } })
    const both = (await call('GET', `/api/projects/${pid}`)).body
    expect(both.workflowTweaks.standard.rounds.mid).toBe(5)
    expect(both.workflowTweaks.music).toBeUndefined()
    // The stored JSON is not rewritten.
    const row = dbm.db
      .select()
      .from(dbm.schema.projects)
      .all()
      .find((p) => p.id === pid)!
    expect(Object.keys(row.workflowTweaks as object)).toEqual(['music', 'standard'])
  })

  it('lists Content as not offered once a project that followed it has no software kind (C9)', async () => {
    const pid = await newProject(['software'])
    expect((await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'content' })).status).toBe(200)
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).status).toBe(200)
    const overview = await overviewOf(pid)
    expect(overview.fellBack).toEqual({ id: 'content' })
    expect(overview.active).toBe('standard')
    const content = overview.presets.find((p: { id: string }) => p.id === 'content')
    expect(content).toMatchObject({ id: 'content', offered: false })
    expect(overview.presets.find((p: { id: string }) => p.id === 'standard').offered).toBe(true)
    // Offered only where software is: a project that still has it lists Content as offered.
    expect((await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })).status).toBe(200)
    const back = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'content')
    expect(back.offered).toBe(true)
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
    expect((await call('GET', `/api/projects/${pid}/workflow`)).body.active).toBe('standard')
  })
})

describe('the default workflow of each kind, as the text an agent follows (criteria 7, 9, 10, 22, 91, 92)', () => {
  // `push-back` is the intent check's own word, not git's push: it is matched out.
  const GIT_WORDS = /\b(branch(es)?|PRs?|pull requests?|CI|previews?|commits?|push(?!-back)(ed|es)?)\b/i
  const MID_ROUNDS: Record<string, number> = { light: 1, standard: 1, thorough: 2, maximum: 3 }

  it('renders each level of each kind with a delivery by post_update and absolute paths, its rounds count, and no git word', async () => {
    const { renderWorkflowText } = await import('./workflow')
    for (const kind of NON_SOFTWARE_KINDS)
      for (const level of LEVEL_PRESETS) {
        const text = renderWorkflowText(
          resolveWorkflow(levelSource([kind], kind, level), undefined, 'mid', ['maker']),
          { source: 'project', projectPreset: level, ticketId: null },
        )
        const at = `${kind} ${level}`
        expect(text, at).toContain('post_update')
        expect(text, at).toContain('absolute path')
        expect(text, at).toContain(`Human rounds: up to ${MID_ROUNDS[level]} round`)
        expect(text, at).not.toMatch(/\/feature-review|refute|runner|merge check/i)
        expect(GIT_WORDS.exec(text)?.[0] ?? null, at).toBeNull()
        if (level === 'light') expect(text, at).not.toContain('## 2. Brief')
      }
  })

  it('states the rounds of every complexity in the default text of a kind with no ticket complexity', async () => {
    const { renderWorkflowText } = await import('./workflow')
    const text = renderWorkflowText(
      resolveWorkflow(levelSource(['research'], 'research', 'maximum'), undefined, null),
      {
        source: 'project',
        projectPreset: 'maximum',
        ticketId: null,
      },
    )
    expect(text).toContain('Human rounds: low 0, mid 3, high 5, max 12')
  })
})

describe('the levels of a kind, tweaked and served the same in every place (criteria 96 to 99)', () => {
  it('reads a tweak saved on its Standard level back, as a software level does', async () => {
    const pid = await newProject(['music'])
    const saved = await call('PUT', `/api/projects/${pid}/workflow/standard`, {
      steps: { build: { effort: 'high' } },
    })
    expect(saved.status).toBe(200)
    const standard = (overview: any) => overview.presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard(saved.body).tweaks).toEqual({ steps: { build: { effort: 'high' } } })
    const read = await overviewOf(pid)
    expect(standard(read).tweaks).toEqual({ steps: { build: { effort: 'high' } } })
    expect(standard(read).tweaked).toBe(true)
  })

  it('serves a reorder saved on a Light level of a research project, and its reset returns the default (criterion 98)', async () => {
    const pid = await newProject(['research'])
    const light = levelDef('research', 'light').steps
    const order = [...light]
    ;[order[4], order[5]] = [order[5]!, order[4]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/light`, { order })).status).toBe(200)
    expect(stepIds(await overviewOf(pid), 'light')).toEqual(order)
    const reset = await call('DELETE', `/api/projects/${pid}/workflow/light`)
    expect(reset.status).toBe(200)
    expect(stepIds(reset.body, 'light')).toEqual(light)
  })

  it('serves a ticket that follows a level the same steps as the overview and the effective workflow (criterion 97)', async () => {
    const pid = await newProject(['research'])
    await call('PUT', `/api/projects/${pid}/workflow`, { preset: 'thorough' })
    const t = await call('POST', `/api/projects/${pid}/tickets`, { title: 't', complexity: 'mid' })
    const overview = stepIds(await overviewOf(pid), 'thorough')
    const effective = await call('GET', `/api/projects/${pid}/workflow/effective?ticketId=${t.body.id}`)
    expect(effective.body.steps.map((s: { id: string }) => s.id)).toEqual(overview)
    expect(effective.body.steps.map((s: { id: string }) => s.id)).toEqual(
      levelDef('research', 'thorough').steps,
    )
    const byLevel = await call(
      'GET',
      `/api/projects/${pid}/workflow/effective?preset=thorough&complexity=mid`,
    )
    expect(byLevel.body.steps.map((s: { id: string }) => s.id)).toEqual(overview)
  })

  it('stores a retired kind id read from the JSON columns as Standard, and a Standard tweak wins over a retired key (criterion 96)', async () => {
    const pid = await newProject(['music'])
    const row = () =>
      dbm.db
        .select()
        .from(dbm.schema.projects)
        .all()
        .find((p) => p.id === pid)!
    dbm.db
      .update(dbm.schema.projects)
      .set({
        workflowPreset: 'music',
        workflowTweaks: { music: { steps: { build: { effort: 'high' } } } } as any,
      })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const read = await overviewOf(pid)
    expect(read.active).toBe('standard')
    expect(read.presets.find((p: { id: string }) => p.id === 'standard').tweaks).toEqual({
      steps: { build: { effort: 'high' } },
    })
    // The stored JSON is not rewritten.
    expect(row().workflowTweaks).toEqual({ music: { steps: { build: { effort: 'high' } } } })

    dbm.db
      .update(dbm.schema.projects)
      .set({
        workflowTweaks: {
          standard: { steps: { build: { effort: 'low' } } },
          music: { steps: { build: { effort: 'high' } } },
        } as any,
      })
      .where(eq(dbm.schema.projects.id, pid))
      .run()
    const collided = await overviewOf(pid)
    expect(collided.presets.find((p: { id: string }) => p.id === 'standard').tweaks).toEqual({
      steps: { build: { effort: 'low' } },
    })
  })

  it('reads a tag that names a retired kind id as Standard', async () => {
    const pid = await newProject(['music'])
    const tags = await call('PUT', `/api/projects/${pid}/workflow-tags`, { tags: { bug: 'music' } })
    expect(tags.status).toBe(200)
    expect(tags.body).toEqual({ bug: 'standard' })
  })

  it('offers a custom workflow of a project with no software kind to its tickets too (criterion 99)', async () => {
    const pid = await newProject(['software'])
    const made = await call('POST', `/api/projects/${pid}/workflow/custom`, {
      name: 'Our cycle',
      from: 'standard',
    })
    expect(made.status).toBe(201)
    const customId = made.body.created as string
    expect(await call('PATCH', `/api/projects/${pid}`, { kinds: ['music'] })).toMatchObject({ status: 200 })
    expect((await presetIds(pid)).includes(customId)).toBe(true)
    const ticket = await call('POST', `/api/projects/${pid}/tickets`, {
      title: 'c',
      workflowPreset: customId,
    })
    expect(ticket.status).toBe(201)
    expect(ticket.body.workflowPreset).toBe(customId)
  })
})

describe('the saved order of a mixed project (criteria 93, 94, 100)', () => {
  it('serves the git steps a software secondary brings after the rounds, and refuses a saved order without them', async () => {
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const before = await overviewOf(pid)
    const standard = stepIds(before, 'standard')
    const at = standard.indexOf('rounds') + 1
    expect(standard.slice(at, at + 4)).toEqual(['preview', 'push', 'pr', 'ci'])
    expect(standard).not.toContain('spec')
    expect(standard).not.toContain('review')
    // The Standard steps alone leave out the git steps the software secondary brings: refused, naming them.
    const alone = levelDef('music', 'standard').steps
    const refused = await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: alone })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('missing: preview')
    // The served order with two steps swapped is kept and read back.
    const order = [...standard]
    const [i, j] = [order.indexOf('deliver'), order.indexOf('rounds')]
    ;[order[i], order[j]] = [order[j]!, order[i]!]
    const saved = await call('PUT', `/api/projects/${pid}/workflow/standard`, { order })
    expect(saved.status).toBe(200)
    expect(stepIds(saved.body, 'standard')).toEqual(order)
    expect(stepIds(await overviewOf(pid), 'standard')).toEqual(order)
  })

  it("states in a level's card only what its steps are, the git steps of a software secondary included (C3)", async () => {
    const pid = await newProject(['writing', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'writing' })
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    // The steps carry the git steps the software secondary brings, so the card does not claim there are none.
    expect(standard.order).toEqual(expect.arrayContaining(['preview', 'push', 'pr', 'ci']))
    expect(standard.description).not.toMatch(/no .*git/i)
    // What the card does say is true of the steps: no spec or review step.
    expect(standard.description).toContain('No spec or review steps.')
    expect(standard.order).not.toEqual(expect.arrayContaining(['spec', 'review']))
  })

  it("has no review for a mixed default: its rounds are the principal's Standard, whatever the secondary", async () => {
    const { resolveFor } = await import('./workflow')
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const rounds = (complexity: 'low' | 'mid' | 'high') =>
      resolveFor(pid, 'standard', complexity).rounds[complexity]
    expect([rounds('low'), rounds('mid'), rounds('high')]).toEqual([
      levelDef('music', 'standard').rounds.low,
      levelDef('music', 'standard').rounds.mid,
      levelDef('music', 'standard').rounds.high,
    ])
    expect(resolveFor(pid, 'standard', 'mid').steps.some((s) => s.id === 'review')).toBe(false)
  })

  it('keeps a saved order of its Standard level when software is added, placing the git steps after the rounds', async () => {
    const pid = await newProject(['music'])
    const alone = stepIds(await overviewOf(pid), 'standard')
    const order = [...alone]
    const [i, j] = [order.indexOf('deliver'), order.indexOf('rounds')]
    ;[order[i], order[j]] = [order[j]!, order[i]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order })).status).toBe(200)
    const added = await call('PATCH', `/api/projects/${pid}`, { kinds: ['music', 'software'] })
    expect(added.status).toBe(200)
    const standard = (await overviewOf(pid)).presets.find((p: { id: string }) => p.id === 'standard')
    expect(standard.order.filter((id: string) => alone.includes(id))).toEqual(
      order.filter((id) => alone.includes(id)),
    )
    expect(standard.order).toEqual(expect.arrayContaining(['preview', 'push', 'pr', 'ci']))
    expect(standard.order.length).toBe(standard.defaultOrder.length)
    expect(standard.tweaked).toBe(true)
  })

  it('refuses push before gate, keeps the served default and a valid reorder', async () => {
    const pid = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${pid}`, { principalKind: 'music' })
    const defaults = stepIds(await overviewOf(pid), 'standard')
    expect(defaults.indexOf('intent')).toBeLessThan(defaults.indexOf('preview'))
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: defaults })).status).toBe(
      200,
    )

    const early = defaults.filter((id) => id !== 'push')
    early.splice(early.indexOf('gate'), 0, 'push')
    const refused = await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: early })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('push must come after')

    const swapped = [...defaults]
    const [i, j] = [swapped.indexOf('deliver'), swapped.indexOf('rounds')]
    ;[swapped[i], swapped[j]] = [swapped[j]!, swapped[i]!]
    expect((await call('PUT', `/api/projects/${pid}/workflow/standard`, { order: swapped })).status).toBe(200)
  })

  it('serves the same steps for each level in every place, whatever the kind (criterion 97)', async () => {
    const pid = await newProject(['writing'])
    for (const level of LEVEL_PRESETS) {
      const overview = stepIds(await overviewOf(pid), level)
      expect(overview, level).toEqual(levelDef('writing', level).steps)
    }
  })
})

describe('the words of a level that has no brief, and of a mixed default whose intent check runs before its preview (C5, C6)', () => {
  const textOf = async (pid: number, preset: string) =>
    (
      (await call('GET', `/api/projects/${pid}/workflow/effective?preset=${preset}&complexity=mid`)).body
        .text as string
    ).replace(/\s+/g, ' ')

  it('names the ticket where Light has no brief step, and the brief where Standard has one', async () => {
    const pid = await newProject(['music'])
    const light = await textOf(pid, 'light')
    expect(light).toContain('Focus: the points of the ticket, one by one')
    expect(light).toContain('which point of the ticket it covers')
    for (const brief of ['the points of the brief', 'which point of the brief', 'the brief carries'])
      expect(light, brief).not.toContain(brief)
    const standard = await textOf(pid, 'standard')
    expect(standard).toContain('Focus: the points of the brief, one by one')
    expect(standard).toContain('which point of the brief it covers')
  })

  it('does not say a mixed default’s intent check is given a preview that comes after it, and keeps that for software', async () => {
    const mixed = await newProject(['music', 'software'])
    await call('PATCH', `/api/projects/${mixed}`, { principalKind: 'music' })
    const served = await textOf(mixed, 'standard')
    expect(served).toContain(
      'The intent check ran before this preview was made, so it is not given this preview.',
    )
    expect(served).not.toContain('The intent check is given this preview')
    expect(served).not.toContain('come back here when no preview runs for the head being handed off')
    const software = await textOf(await newProject(), 'standard')
    expect(software).toContain(
      'The intent check is given this preview, these screenshots, the browser script and the diff.',
    )
    expect(software).toContain('come back here when no preview runs for the head being handed off')
  })
})
