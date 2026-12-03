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

describe('a project with kinds other than software', () => {
  it('is served its own kind presets, not a 400 (criterion 2)', async () => {
    const pid = await newProject(['music'])
    const res = await call('GET', `/api/projects/${pid}/workflow`)
    expect(res.status).toBe(200)
    expect(res.body.presets.map((p: { id: string }) => p.id)).toEqual(['music'])
    expect(res.body.active).toBe('music')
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
