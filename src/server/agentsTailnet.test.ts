import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AlertContext } from './alerts/registry'
import type { SetupEdges } from './alerts/setup'

// The db module opens SQLite at import; point it at throwaway folders before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-tailnet-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.CLAUDE_HOME = path.join(tmp, 'claude-home')
// The tailnet entrance this board serves. Sign-in stays on (production), as cloudAgents.test.ts runs it.
const TAILNET = 'https://board.example-tailnet.ts.net'
process.env.PUBLIC_ORIGIN = TAILNET
// The board's own address, as the tests run it (BOARD_URL unset).
const LOCAL = 'http://localhost:47100'
// The tests write the Codex and OpenCode files under the home they set: never the real ones.
delete process.env.CODEX_HOME
delete process.env.XDG_CONFIG_HOME

let agents: typeof import('./agents')
let config: typeof import('./config')
let alerts: typeof import('./alerts/setup')
let api: typeof import('./api').api
let projects: typeof import('./projects')
let schema: typeof import('#/db').schema
let db: typeof import('#/db').db

beforeAll(async () => {
  agents = await import('./agents')
  config = await import('./config')
  alerts = await import('./alerts/setup')
  ;({ api } = await import('./api'))
  projects = await import('./projects')
  ;({ db, schema } = await import('#/db'))
  // The Codex CLI the connect checks is started with `--version`: a script that starts and exits, in place of Codex.
  const fakeCodex = path.join(tmp, 'fake-codex.mjs')
  fs.writeFileSync(fakeCodex, 'process.exit(0)\n')
  Object.assign(config.config, { codexBin: process.execPath, codexArgs: [fakeCodex] })
}, 60_000)

afterAll(() => served(TAILNET))

/** Serves `origin` as the tailnet entrance (undefined: none), read again at once. */
function served(origin: string | undefined) {
  if (origin === undefined) delete process.env.PUBLIC_ORIGIN
  else process.env.PUBLIC_ORIGIN = origin
  config.resetServedEntrance()
}

/** A home of its own for the test: the install lines and the Codex file land under it. */
beforeEach(() => {
  served(TAILNET)
  const home = fs.mkdtempSync(path.join(tmp, 'home-'))
  process.env.HOME = home
  process.env.USERPROFILE = home
})

const get = (route: string, headers: Record<string, string> = {}) =>
  api.handle(new Request(`http://localhost${route}`, { headers }), 'human')

const post = (route: string, body: unknown) =>
  api.handle(
    new Request(`http://localhost${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    'human',
  )

describe('the tailnet address the Connect an agent page is offered', () => {
  it('is the origin the board serves, and null when it serves none', async () => {
    expect(agents.agentSetup().tailnetUrl).toBe(TAILNET)
    expect((await (await get('/api/agent-setup')).json()).tailnetUrl).toBe(TAILNET)
    served(undefined)
    expect(agents.agentSetup().tailnetUrl).toBeNull()
    expect((await (await get('/api/agent-setup')).json()).tailnetUrl).toBeNull()
  })
})

describe('the board skill names the address asked for', () => {
  it('names the tailnet origin with tailnet=1, the local board without it, and the tailnet host as before', async () => {
    const text = async (route: string, headers?: Record<string, string>) => (await get(route, headers)).text()
    const asked = await text('/api/agent-setup/skill?client=claude&tailnet=1')
    expect(asked).toContain(TAILNET)
    expect(asked).not.toContain(LOCAL)
    const local = await text('/api/agent-setup/skill?client=claude')
    expect(local).toContain(LOCAL)
    expect(local).not.toContain(TAILNET)
    const viaHost = await text('/api/agent-setup/skill?client=claude', {
      host: 'board.example-tailnet.ts.net',
    })
    expect(viaHost).toContain(TAILNET)
  })

  it('names the local board with tailnet=0 even at the tailnet host', async () => {
    const off = await (
      await get('/api/agent-setup/skill?client=claude&tailnet=0', { host: 'board.example-tailnet.ts.net' })
    ).text()
    expect(off).toContain(LOCAL)
    expect(off).not.toContain(TAILNET)
  })

  it('names the local board when tailnet=1 is asked and no entrance is served', async () => {
    served(undefined)
    const text = await (await get('/api/agent-setup/skill?client=claude&tailnet=1')).text()
    expect(text).toContain(LOCAL)
    expect(text).not.toContain(TAILNET)
  })
})

describe('every served setup text names the address in use, never the local board by accident', () => {
  // Each text a board serves to an agent, with a tailnet served and the tailnet asked for. Where a text names the
  // board at all it names the tailnet origin; none of them may carry the local origin. A new setup text or
  // endpoint belongs in this list (the source guard in addressSources.test.ts catches code that builds one on its own).
  const LOCAL_ORIGINS = [LOCAL, 'http://127.0.0.1:47100']
  const bodyOf = async (route: string) => {
    const res = await get(route)
    expect(res.status, route).toBe(200)
    return Buffer.from(await res.arrayBuffer()).toString('latin1')
  }
  const texts = ['claude', 'codex', 'opencode'].flatMap((client) => [
    `/api/agent-setup/skill?client=${client}&tailnet=1`,
    `/api/agent-setup/skill?client=${client}&tailnet=1&transport=rest`,
  ])
  const routes = [
    ...texts,
    '/api/agent-setup/session-skill',
    '/api/agent-setup/golden-rules-skill',
    '/api/agent-setup/review-skills',
    '/api/agent-setup/board-beat',
    '/api/agent-setup/board-slot',
    '/api/agent-setup/board-mcp',
  ]
  it.each(routes)('%s names no local origin while the tailnet is served', async (route) => {
    const body = await bodyOf(route)
    for (const local of LOCAL_ORIGINS) expect(body, `${route} names ${local}`).not.toContain(local)
  })

  it('tells the agent the address its beater posts to, so a beater on another machine does not fall back to its own loopback', async () => {
    const asked = await (await get('/api/agent-setup/skill?client=claude&tailnet=1')).text()
    expect(asked).toContain(`BOARD_URL=${TAILNET}`)
    const local = await (await get('/api/agent-setup/skill?client=claude')).text()
    expect(local).toContain(`BOARD_URL=${LOCAL}`)
  })
})

describe('the MCP connect registers the address asked for', () => {
  const connect = async (body: Record<string, unknown>) => {
    const res = await post('/api/agent-setup/mcp/connect', { client: 'codex', name: 'green-whale', ...body })
    expect(res.status).toBe(200)
    return (await res.json()) as { status: string; file?: string }
  }

  it('registers /api/mcp at the tailnet origin with tailnet true', async () => {
    const r = await connect({ tailnet: true })
    expect(r.status).toBe('connected')
    expect(fs.readFileSync(r.file!, 'utf8')).toContain(`url = "${TAILNET}/api/mcp"`)
  })

  it('registers it at the local board with tailnet false or absent', async () => {
    const absent = await connect({})
    expect(fs.readFileSync(absent.file!, 'utf8')).toContain(`url = "${LOCAL}/api/mcp"`)
    served(TAILNET)
    const off = await connect({ tailnet: false })
    expect(fs.readFileSync(off.file!, 'utf8')).toContain(`url = "${LOCAL}/api/mcp"`)
  })

  it('registers the local board with tailnet true when no entrance is served', async () => {
    served(undefined)
    const r = await connect({ tailnet: true })
    expect(fs.readFileSync(r.file!, 'utf8')).toContain(`url = "${LOCAL}/api/mcp"`)
  })
})

describe('the skill install and its status follow the address', () => {
  it('writes the board skill naming the tailnet origin, and reads it installed at that address only', async () => {
    const home = process.env.HOME!
    const res = await post('/api/agent-setup/skill/install', {
      client: 'codex',
      kind: 'skill',
      tailnet: true,
    })
    expect(res.status).toBe(200)
    const file = path.join(agents.skillDir('codex', home), 'SKILL.md')
    const written = fs.readFileSync(file, 'utf8')
    expect(written).toContain(TAILNET)
    expect(written).not.toContain(LOCAL)
    const status = async (query: string) =>
      (await (await get(`/api/agent-setup/status?client=codex${query}`)).json()) as {
        skills: { installed: boolean }
      }
    expect((await status('&tailnet=1')).skills.installed).toBe(true)
    expect((await status('')).skills.installed).toBe(false)
  })

  it('writes the board skill at the local board when tailnet is absent', async () => {
    const home = process.env.HOME!
    await post('/api/agent-setup/skill/install', { client: 'codex', kind: 'skill' })
    const written = fs.readFileSync(path.join(agents.skillDir('codex', home), 'SKILL.md'), 'utf8')
    expect(written).toContain(LOCAL)
    expect(written).not.toContain(TAILNET)
  })
})

describe('the setup alerts name the served address', () => {
  it('rewrites an outdated board skill at the served origin when its own address is not one the board knows', async () => {
    const home = process.env.HOME!
    fs.mkdirSync(agents.skillDir('claude', home), { recursive: true })
    fs.writeFileSync(path.join(agents.skillDir('claude', home), 'SKILL.md'), '# an older board skill\n')
    const outdated = (await alerts.outdatedAgentSkills(home)).find((s) => s.what.startsWith('Board skill'))!
    await outdated.write()
    const written = fs.readFileSync(path.join(agents.skillDir('claude', home), 'SKILL.md'), 'utf8')
    expect(written).toContain(TAILNET)
    expect(written).not.toContain(LOCAL)
  })

  it('gives the no-board-skill copy lines the served origin', async () => {
    const home = process.env.HOME!
    const projectId = projects.createProject({ name: 'tailnet alerts' }, 'human').id
    const repoPath = fs.mkdtempSync(path.join(tmp, 'repo-'))
    db.insert(schema.repos).values({ projectId, name: 'repo', repoPath, baseBranch: 'main' }).run()
    const edges = { home: () => home, updates: {}, tools: {} } as unknown as SetupEdges
    const type = alerts.setupAlertTypes(edges).find((t) => t.type === 'repo-without-skills')!
    const ctx = {
      projectId,
      now: () => new Date(),
      projects: { list: () => projects.listProjects(), get: (id: number) => projects.getProject(id) },
    } as unknown as AlertContext
    const [alert] = (await type.check(ctx)) as { buttons?: { id: string; text?: string }[] }[]
    const copy = alert!.buttons!.find((b) => b.id === 'copy')!.text!
    expect(copy).toContain(`${TAILNET}/api/agent-setup/skill?client=claude`)
    expect(copy).not.toContain(LOCAL)
  })
})
