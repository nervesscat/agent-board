import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { type Duplex, Readable } from 'node:stream'

import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'

// The board's modules open the database at import: point DATA_DIR at a throwaway directory first.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-')))
process.env.DATA_DIR = path.join(tmp, 'data')

const { readAuthMode, readPublicEntrance, config } = await import('./config')
const { guardRequest } = await import('./entrance')
const { hashSecret, sessionCookieName } = await import('./credentials')
const { mintPreviewLink, signPreviewValue, previewCookieName, PREVIEW_LINK_TTL_MS } = await import(
  './previewLink'
)
// stopRun is spied on, not replaced: a test can see whether the proxy ever asks for a stop.
vi.mock('./runs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./runs')>()
  return { ...actual, stopRun: vi.fn(actual.stopRun) }
})
const proxy = await import('./previewProxy')
const { useAppBase } = await import('./previewPaths')
const runs = await import('./runs')
type ProxyDeps = import('./previewProxy').ProxyDeps
const { db, schema } = await import('#/db')
import type { RunState } from './runs'

const PUBLIC = 'devbox.example-tailnet.ts.net'
const entrance = readPublicEntrance({ PUBLIC_ORIGIN: `https://${PUBLIC}` })!
const production = readAuthMode({})
const signOff = readAuthMode({ BOARD_ENV: 'development', AUTH: 'off', DEV_HUMAN: 'enrique' })

const FUTURE = '2099-01-01T00:00:00.000Z'
const START = Date.parse('2026-11-09T10:00:00.000Z')
const RUNNING_AT = '2026-11-09T09:59:00.000Z'

// --- the fake preview: a real HTTP server on loopback, on an ephemeral port ---

interface Seen {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}
const seen: Seen[] = []
let release: () => void = () => {}
let gate = new Promise<void>((resolve) => (release = resolve))
let previewPort = 0
let deadPort = 0
let previewServer: http.Server
let echo: WebSocketServer
/** The upgrades the preview's WebSocket server saw, as it got them. */
const upgrades: { url: string; headers: http.IncomingHttpHeaders }[] = []

function route(req: IncomingMessage, res: ServerResponse, body: Buffer) {
  const url = req.url ?? '/'
  const base = `/p/${wsA}/${RUN}/`
  let p = url.split('?')[0]
  // A preview built for the path the board proxies it at (the board's own Preview: vite.config.ts base):
  // it serves everything under that base, and sends a root path there.
  if (p === base.slice(0, -1) || p === base) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><html><head></head><body>preview home</body></html>')
  }
  if (p === `${base}projects` || p === `${base}projects/1`) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(
      `<!doctype html><html><head><script type="module" src="${base}assets/app.js"></script></head><body>projects</body></html>`,
    )
  }
  if (p === `${base}assets/app.js`) {
    res.writeHead(200, { 'content-type': 'text/javascript' })
    return res.end('const preview = 1\n')
  }
  if (p === '/projects' || p === '/projects/1') {
    // What a base-built app does with a path outside its base.
    res.writeHead(307, { location: `${base}projects/1` })
    return res.end()
  }
  // Every other route of this fake answers at the root, reached under the prefix the proxy now forwards.
  if (p.startsWith(base)) p = `/${p.slice(base.length)}`
  if (p === '/html') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': ['sid=abc; Path=/; Domain=127.0.0.1; HttpOnly', 'theme=dark; Path=/'],
    })
    return res.end('<!doctype html><html><head><title>t</title></head><body><p>Hello</p></body></html>')
  }
  if (p === '/latin') {
    res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' })
    return res.end(Buffer.from('<!doctype html><html><head></head><body>caf\xe9</body></html>', 'latin1'))
  }
  if (p === '/latin-meta') {
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end(
      Buffer.from('<html><head><meta charset="windows-1252"></head><body>caf\xe9</body></html>', 'latin1'),
    )
  }
  if (p === '/reset') {
    // 204, 205 and 304 answer with no body; 205 is the one a Response refused to carry.
    res.writeHead(205)
    return res.end()
  }
  if (p === '/no-head-end') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><title>x</title><p>hi')
  }
  if (p === '/head-script') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(
      "<!doctype html><html><head><script>fetch('/api/data')</script></head><body>head</body></html>",
    )
  }
  if (p === '/commented-head') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(
      '<!doctype html><html><head><!-- <script src="old.js"></script> --><script>fetch(\'/api/data\')</script></head><body>x</body></html>',
    )
  }
  if (p === '/conditional-head') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(
      '<!doctype html><html><head><!--[if lt IE 9]><script src="html5shiv.js"></script><![endif]--><script>fetch(\'/api/data\')</script></head><body>x</body></html>',
    )
  }
  if (p === '/template-body') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(
      "<!doctype html><html><head><title>t</title></head><body><template><script>1</script></template><script>fetch('/api/data')</script></body></html>",
    )
  }
  if (p === '/head-end-in-comment') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><!-- </head> --><title>x</title><p>hi')
  }
  if (p === '/big') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(Buffer.alloc(proxy.HTML_CAP_BYTES + 1, 'a'))
  }
  if (p === '/framed') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
    })
    return res.end('<!doctype html><html><head></head><body>framed</body></html>')
  }
  if (p === '/cookies') {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'set-cookie': [
        `board_session_${config.port}=stolen; Path=/`,
        'board_preview_1_2=stolen; Path=/',
        'lang=fr; Path=/; Domain=example.com',
      ],
    })
    return res.end('ok')
  }
  if (p === '/bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    return res.end(Buffer.from([0, 1, 2, 255, 254, 13, 10]))
  }
  if (p === '/app.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' })
    return res.end('const x = "/api/y";\r\n')
  }
  if (p === '/go') {
    res.writeHead(302, { location: `http://127.0.0.1:${previewPort}/next?x=1` })
    return res.end()
  }
  if (p === '/go-local') {
    res.writeHead(302, { location: `http://localhost:${previewPort}/a` })
    return res.end()
  }
  if (p === '/root') {
    res.writeHead(302, { location: '/login' })
    return res.end()
  }
  if (p === '/rel') {
    res.writeHead(302, { location: 'next' })
    return res.end()
  }
  if (p === '/ext') {
    res.writeHead(302, { location: 'https://example.com/a' })
    return res.end()
  }
  if (p === '/bare') {
    res.writeHead(302, { location: `http://127.0.0.1:${previewPort}?x=1` })
    return res.end()
  }
  if (p === '/proto') {
    res.writeHead(302, { location: '//evil.example/x' })
    return res.end()
  }
  if (p === '/backslash') {
    res.writeHead(302, { location: '/\\\\evil.example/x' })
    return res.end()
  }
  if (p === '/refresh') {
    res.writeHead(200, {
      'content-type': 'text/plain',
      refresh: `0; url=http://127.0.0.1:${previewPort}/next`,
    })
    return res.end('ok')
  }
  if (p === '/refresh-ext') {
    res.writeHead(200, { 'content-type': 'text/plain', refresh: '5; url=https://example.com/' })
    return res.end('ok')
  }
  if (p === '/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write('event: one\ndata: 1\n\n')
    void gate.then(() => {
      res.write('event: two\ndata: 2\n\n')
      res.end()
    })
    return
  }
  if (p === '/echo') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    return res.end(body)
  }
  if (p === '/refresh-url') {
    res.writeHead(200, { 'content-type': 'text/plain', refresh: '0 http://evil.example/' })
    return res.end('ok')
  }
  if (p === '/refresh-url-local') {
    res.writeHead(200, { 'content-type': 'text/plain', refresh: `0 url=http://127.0.0.1:${previewPort}/x` })
    return res.end('ok')
  }
  if (p === '/loc-prefix') {
    res.writeHead(302, { location: `/p/${wsA}/${RUN}` })
    return res.end()
  }
  if (p === '/own') {
    res.writeHead(302, { location: `http://localhost:${config.port}${previewPath(wsA, RUN, 'x')}` })
    return res.end()
  }
  if (p === '/own-out') {
    res.writeHead(302, { location: `http://localhost:${config.port}/login` })
    return res.end()
  }
  if (p === '/cut-html' || p === '/cut-text') {
    // Headers and a little body, then the connection is reset before the rest comes.
    res.writeHead(200, {
      'content-type': p === '/cut-html' ? 'text/html; charset=utf-8' : 'text/plain',
      'content-length': '1000',
    })
    res.write('partial')
    setTimeout(() => res.destroy(), 20)
    return
  }
  if (p === '/silent') return // never answers
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ path: url, ok: true }))
}

const upstreamCount = () => seen.length

/** Answers at once, before it has read the upload, then streams a line every 50 ms once the upload has ended. */
function earlyStream(req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.flushHeaders()
  let bytes = 0
  req.on('data', (c: Buffer) => (bytes += c.length))
  req.on('end', () => {
    let tick = 0
    const timer = setInterval(() => {
      res.write(`tick ${tick}\n`)
      if (++tick === 12) {
        clearInterval(timer)
        res.end(`finished after ${bytes} bytes\n`)
      }
    }, 50)
  })
}

beforeAll(async () => {
  previewServer = http.createServer((req, res) => {
    if ((req.url ?? '').startsWith('/early-stream')) return earlyStream(req, res)
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: body.toString() })
      route(req, res, body)
    })
  })
  await new Promise<void>((resolve) => previewServer.listen(0, '127.0.0.1', resolve))
  previewPort = (previewServer.address() as net.AddressInfo).port
  // A real WebSocket echo server on the preview's port: the proxy's handshake reaches the same app.
  echo = new WebSocketServer({ noServer: true })
  previewServer.on('upgrade', (req, socket, head) => {
    echo.handleUpgrade(req, socket, head, (ws) => {
      upgrades.push({ url: req.url ?? '', headers: req.headers })
      ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }))
    })
  })
  // A port nothing listens on: taken, then freed.
  const dead = net.createServer()
  await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', resolve))
  deadPort = (dead.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => dead.close(() => resolve()))

  // The board's own server as server.ts/Nitro wire it: every upgrade is the preview proxy's.
  boardServer = http.createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' })
    res.end('upgrade required')
  })
  boardServer.on('upgrade', (req, socket, head) => {
    void proxy.handlePreviewUpgrade(req, socket, head, { ...deps(), ...boardOver })
  })
  await new Promise<void>((resolve) => boardServer.listen(0, '127.0.0.1', resolve))
  boardPort = (boardServer.address() as net.AddressInfo).port

  // Projects A and B, a ticket and a workspace in each, and the agents' personas.
  const projectA = db.insert(schema.projects).values({ name: 'Project A' }).returning().get().id
  const projectB = db.insert(schema.projects).values({ name: 'Project B' }).returning().get().id
  const projectC = db.insert(schema.projects).values({ name: 'Project C' }).returning().get().id
  db.insert(schema.agents)
    .values([
      { projectId: projectA, name: 'builder', createdBy: 'test' },
      { projectId: projectB, name: 'reviewer', createdBy: 'test' },
      { projectId: projectA, name: 'dual', createdBy: 'test' },
      { projectId: projectB, name: 'dual', createdBy: 'test' },
      { projectId: projectC, name: 'other', createdBy: 'test' },
    ])
    .run()
  const ticketA = db
    .insert(schema.tickets)
    .values({ projectId: projectA, title: 'A', createdBy: 'test' })
    .returning()
    .get().id
  const ticketB = db
    .insert(schema.tickets)
    .values({ projectId: projectB, title: 'B', createdBy: 'test' })
    .returning()
    .get().id
  wsA = db.insert(schema.workspaces).values({ ticketId: ticketA, name: 'a' }).returning().get().id
  wsB = db.insert(schema.workspaces).values({ ticketId: ticketB, name: 'b' }).returning().get().id
  projectOfWs.set(wsA, projectA)
  projectOfWs.set(wsB, projectB)

  // Tokens: the builder (persona of A), the reviewer (B), a dual persona (A and B), a boss (no persona),
  // a revoked and an expired builder.
  const tokens: [string, string, string | undefined, string][] = [
    [TOKEN.builder, 'builder', undefined, FUTURE],
    [TOKEN.reviewer, 'reviewer', undefined, FUTURE],
    [TOKEN.dual, 'dual', undefined, FUTURE],
    [TOKEN.boss, 'boss', undefined, FUTURE],
    [TOKEN.revoked, 'builder', '2026-01-01T00:00:00.000Z', FUTURE],
    [TOKEN.expired, 'builder', undefined, '2026-01-01T00:00:00.000Z'],
  ]
  for (const [secret, name, revokedAt, expiresAt] of tokens)
    db.insert(schema.agentTokens)
      .values({ tokenHash: hashSecret(secret), name, revokedAt, expiresAt })
      .run()

  // The human: a session of localhost and one of the public host (a passkey for each origin).
  for (const [rpId, secret] of [
    ['localhost', SESSION.local],
    [PUBLIC, SESSION.public],
  ] as const) {
    const passkey = db
      .insert(schema.passkeys)
      .values({ credentialId: `cred-${rpId}`, publicKey: 'AAAA', rpId, name: rpId })
      .returning()
      .get()
    db.insert(schema.sessions)
      .values({ tokenHash: hashSecret(secret), passkeyId: passkey.id, expiresAt: FUTURE, lastSeenAt: FUTURE })
      .run()
  }
})

afterAll(async () => {
  for (const client of echo.clients) client.terminate()
  echo.close()
  await new Promise<void>((resolve) => boardServer.close(() => resolve()))
  await new Promise<void>((resolve) => previewServer.close(() => resolve()))
})

const TOKEN = {
  builder: 'token-of-builder',
  reviewer: 'token-of-reviewer',
  dual: 'token-of-dual',
  boss: 'token-of-boss',
  revoked: 'token-revoked',
  expired: 'token-expired',
}
const SESSION = { local: 'session-on-localhost', public: 'session-on-the-tailnet' }

let skillCredential: string | null = null

/**
 * A live skill download credential whose own row has `TOKEN.builder`'s agent token id: the two tables
 * number their rows separately, so a shared number must never make it the builder's principal. Made once.
 */
function skillCredentialWithBuilderId(): string {
  if (skillCredential !== null) return skillCredential
  const builderId = db
    .select({ id: schema.agentTokens.id })
    .from(schema.agentTokens)
    .where(eq(schema.agentTokens.tokenHash, hashSecret(TOKEN.builder)))
    .get()!.id
  for (let n = 0; n <= 100; n++) {
    // A live row past every check: only its scope can keep it out.
    const secret = `skill-token-of-builder-${n}`
    db.insert(schema.skillTokens)
      .values({ tokenHash: hashSecret(secret), expiresAt: FUTURE })
      .run()
    const row = db
      .select({ id: schema.skillTokens.id })
      .from(schema.skillTokens)
      .where(eq(schema.skillTokens.tokenHash, hashSecret(secret)))
      .get()
    if (row?.id === builderId) return (skillCredential = secret)
  }
  throw new Error(`no skill token row reached agent token ${builderId}`)
}

let wsA = 0
let wsB = 0
const projectOfWs = new Map<number, number>()
const RUN = 7

// --- run state and the clock, injected into the proxy ---

let clock = START
let states = new Map<string, RunState>()
let listening: (port: number) => Promise<string[]>
let previewRuns = new Map<number, number | null>()

/** The board's upgrade listener, as the server wires it (beforeAll), and this test's overrides. */
let boardServer: http.Server
let boardPort = 0
let boardOver: Partial<ProxyDeps> = {}

const key = (w: number, r: number) => `${w}:${r}`

function runningState(over: Partial<RunState> = {}): RunState {
  return {
    workspaceId: wsA,
    ticketId: 1,
    runId: RUN,
    runName: 'Preview',
    runType: 'preview',
    repoId: 1,
    previewBase: null,
    status: 'running',
    step: null,
    port: previewPort,
    pid: null,
    url: `http://127.0.0.1:${previewPort}`,
    startedAt: RUNNING_AT,
    runningAt: RUNNING_AT,
    stoppedAt: null,
    reason: null,
    tail: [],
    tailLog: null,
    path: '/worktree',
    logs: { build: '/b.log', server: '/s.log' },
    written: [],
    ...over,
  }
}

function deps(over: Partial<ProxyDeps> = {}): Partial<ProxyDeps> {
  return {
    now: () => clock,
    auth: () => production,
    entrance: () => null,
    runOf: (w, r) => states.get(key(w, r)) ?? null,
    statusOf: (w, r) => states.get(key(w, r)) ?? null,
    listening: (port) => listening(port),
    projectOf: (w) => projectOfWs.get(w) ?? null,
    previewRunId: (w) => previewRuns.get(w) ?? null,
    upstreamMs: 300,
    ...over,
  }
}

const LOCAL = `localhost:${config.port}`
const PUBLIC_HOST = PUBLIC

/** A request to the board's origin, as a browser or an agent sends it. */
function request(
  p: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {},
): Request {
  const host = opts.host ?? LOCAL
  return new Request(`http://${host}${p}`, {
    method: opts.method ?? 'GET',
    headers: { host, ...opts.headers },
    body: opts.body,
  })
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
const cookies = (...pairs: string[]) => ({ cookie: pairs.join('; ') })
const sessionHeader = (secret: string) => cookies(`${sessionCookieName(config.port)}=${secret}`)

function previewPath(w = wsA, r = RUN, rest = '') {
  return `/p/${w}/${r}/${rest}`
}

beforeEach(() => {
  clock = START
  seen.length = 0
  upgrades.length = 0
  boardOver = {}
  gate = new Promise<void>((resolve) => (release = resolve))
  states = new Map([[key(wsA, RUN), runningState()]])
  previewRuns = new Map([[wsA, RUN]])
  listening = async (port) => [`127.0.0.1:${port}`]
})

async function serve(r: Request, over: Partial<ProxyDeps> = {}) {
  const res = await proxy.servePreview(r, {}, deps(over))
  if (!res) throw new Error(`not a preview path: ${r.url}`)
  return res
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error

describe("which paths are the proxy's", () => {
  it('answers no other path', async () => {
    expect(await proxy.servePreview(request('/api/health'), {}, deps())).toBeNull()
    expect(await proxy.servePreview(request('/pages/1/2/'), {}, deps())).toBeNull()
  })

  it('answers 404 on every preview path with sign-in off, and reaches no upstream', async () => {
    for (const p of [previewPath(), previewPath(wsA, RUN, 'api/hello'), `/p/${wsA}/${RUN}`]) {
      const res = await serve(request(p, { headers: bearer(TOKEN.builder) }), { auth: () => signOff })
      expect(res.status).toBe(404)
    }
    expect(upstreamCount()).toBe(0)
  })
})

describe('who may reach the preview', () => {
  it('answers 401 JSON to a request with no credential, and reaches no upstream', async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'api/hello')))
    expect(res.status).toBe(401)
    expect(await errorOf(res)).toContain('sign in')
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(upstreamCount()).toBe(0)
  })

  it('answers 401 to a bare Bearer, an unknown, a revoked and an expired agent token, whatever cookie comes with it', async () => {
    const attempts: Record<string, string>[] = [
      { authorization: 'Bearer' },
      { authorization: 'Bearer nobody-knows-this' },
      { authorization: `Bearer ${TOKEN.revoked}` },
      { authorization: `Bearer ${TOKEN.expired}` },
      { authorization: 'Bearer nobody', ...sessionHeader(SESSION.local) },
    ]
    for (const headers of attempts) {
      const res = await serve(request(previewPath(wsA, RUN, 'api/hello'), { headers }))
      expect(res.status, JSON.stringify(headers)).toBe(401)
    }
    expect(upstreamCount()).toBe(0)
  })

  it("lets the agent token of a persona of the preview's project through", async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'api/hello'), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
    expect(upstreamCount()).toBe(1)
  })

  it("refuses a skill download credential as it refuses no credential, even when its row shares an agent token's id", async () => {
    const skill = skillCredentialWithBuilderId()
    const refused = await serve(request(previewPath(wsA, RUN, 'api/hello'), { headers: bearer(skill) }))
    expect(refused.status).toBe(401)
    expect(await errorOf(refused)).toContain('sign in')
    // Not a principal a link could be minted for either.
    const link = new Request(`http://${LOCAL}/x`, { headers: { host: LOCAL, ...bearer(skill) } })
    expect(() => proxy.linkFor(link, wsA, deps())).toThrow(/sign in/)
    expect(upstreamCount()).toBe(0)
    // A full-scope token of the same project still reaches the preview.
    const builder = await serve(
      request(previewPath(wsA, RUN, 'api/hello'), { headers: bearer(TOKEN.builder) }),
    )
    expect(builder.status).toBe(200)
    expect(upstreamCount()).toBe(1)
  })

  it("answers 403 to another project's agent, and reaches no upstream", async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'api/hello'), { headers: bearer(TOKEN.reviewer) }))
    expect(res.status).toBe(403)
    expect(upstreamCount()).toBe(0)
  })

  it('answers 403 to a token named as a persona of two projects, and to one named as none', async () => {
    expect((await serve(request(previewPath(wsA, RUN), { headers: bearer(TOKEN.dual) }))).status).toBe(403)
    expect((await serve(request(previewPath(wsA, RUN), { headers: bearer(TOKEN.boss) }))).status).toBe(403)
    expect(upstreamCount()).toBe(0)
  })

  it('lets the human in on the origin they signed in on, and refuses a session of the other origin', async () => {
    expect((await serve(request(previewPath(), { headers: sessionHeader(SESSION.local) }))).status).toBe(200)
    expect((await serve(request(previewPath(), { headers: sessionHeader(SESSION.public) }))).status).toBe(401)
    const onTheTailnet = await serve(
      request(previewPath(), { headers: sessionHeader(SESSION.public), host: PUBLIC_HOST }),
      { entrance: () => entrance },
    )
    expect(onTheTailnet.status).toBe(200)
    const sessionOfOther = await serve(
      request(previewPath(), { headers: sessionHeader(SESSION.local), host: PUBLIC_HOST }),
      { entrance: () => entrance },
    )
    expect(sessionOfOther.status).toBe(401)
  })

  it('refuses a write with the session cookie from a foreign origin before the proxy (the guard)', () => {
    const verdict = guardRequest(
      {
        method: 'POST',
        headers: new Headers({
          host: LOCAL,
          origin: 'http://evil.example',
          cookie: `${sessionCookieName(config.port)}=${SESSION.local}`,
        }),
        peer: '127.0.0.1',
      },
      { authOff: false, port: config.port, entrance: null, dataDir: tmp },
    )
    expect(verdict.allow).toBe(false)
    expect(upstreamCount()).toBe(0)
  })

  it('refuses Tailscale Funnel on a preview path (the guard)', () => {
    const verdict = guardRequest(
      {
        method: 'GET',
        headers: new Headers({ host: LOCAL, 'tailscale-funnel-request': '1' }),
        peer: '127.0.0.1',
      },
      { authOff: false, port: config.port, entrance: entrance, dataDir: tmp },
    )
    expect(verdict.allow).toBe(false)
  })

  it('redirects a path without its trailing slash, after the credentials check', async () => {
    const res = await serve(request(`/p/${wsA}/${RUN}?x=1`, { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe(`/p/${wsA}/${RUN}/?x=1`)
    const anon = await serve(request(`/p/${wsA}/${RUN}`))
    expect(anon.status).toBe(401)
  })
})

describe('the run behind the path', () => {
  it('answers 404 with the start hint for a run never started, and for a stopped one', async () => {
    states = new Map()
    const never = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(never.status).toBe(404)
    expect(await errorOf(never)).toContain('runs no preview')
    states.set(key(wsA, RUN), runningState({ status: 'stopped', port: null, runningAt: null }))
    const stopped = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(stopped.status).toBe(404)
    expect(await errorOf(stopped)).toBe(
      "the preview is not running: start it on the ticket's Preview card or with start_run",
    )
    expect(upstreamCount()).toBe(0)
  })

  it('answers 404 for a job, which has no port to proxy', async () => {
    states.set(key(wsA, RUN), runningState({ runType: 'job', port: null }))
    expect((await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))).status).toBe(404)
  })

  it('answers 502 with a message when the preview does not answer in time', async () => {
    states.set(key(wsA, RUN), runningState({ port: previewPort }))
    const res = await serve(request(previewPath(wsA, RUN, 'silent'), { headers: bearer(TOKEN.builder) }), {
      upstreamMs: 150,
    })
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toBe('the preview is running but does not answer')
  })

  it('keeps an answer that began before the upload ended, past the time for headers', async () => {
    states.set(key(wsA, RUN), runningState({ port: previewPort }))
    // An upload of ten 64 KB pieces, 50 ms apart: the preview answers during it, not after.
    const piece = new TextEncoder().encode('x'.repeat(64 * 1024))
    const upload = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < 10; i++) {
          controller.enqueue(piece)
          await new Promise((r) => setTimeout(r, 50))
        }
        controller.close()
      },
    })
    const req = new Request(`http://${LOCAL}${previewPath(wsA, RUN, 'early-stream')}`, {
      method: 'POST',
      headers: { host: LOCAL, ...bearer(TOKEN.builder) },
      body: upload,
      duplex: 'half',
    } as RequestInit)
    const res = await serve(req, { upstreamMs: 150 })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text.endsWith(`finished after ${piece.length * 10} bytes\n`)).toBe(true)
    expect(text.match(/tick \d+/g)).toHaveLength(12)
  })

  it('answers 502 when nothing listens on the port (a dead target)', async () => {
    states.set(key(wsA, RUN), runningState({ port: deadPort }))
    const res = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toBe('the preview is running but does not answer')
  })

  it('answers 502 and reaches nothing when the port listens beyond loopback', async () => {
    for (const addresses of [['0.0.0.0:PORT'], ['192.168.1.20:PORT'], ['[::]:PORT'], ['*:PORT']]) {
      listening = async (port) => addresses.map((a) => a.replace('PORT', String(port)))
      const res = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
      expect(res.status, addresses.join()).toBe(502)
      expect(await errorOf(res)).toContain('listens beyond this machine')
    }
    expect(upstreamCount()).toBe(0)
  })

  it('refuses (502) a preview beyond loopback without stopping it: the proxy stops nothing, the run watch does', async () => {
    vi.mocked(runs.stopRun).mockClear()
    listening = async (port) => [`0.0.0.0:${port}`]
    const res = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(502)
    expect(await errorOf(res)).toContain('listens beyond this machine')
    expect(vi.mocked(runs.stopRun)).not.toHaveBeenCalled()
    expect(states.get(key(wsA, RUN))?.status).toBe('running')
    expect(upstreamCount()).toBe(0)
  })

  it('answers 502 when the addresses of the port cannot be told (fails closed)', async () => {
    listening = async () => []
    const res = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(502)
    listening = async () => {
      throw new Error('ss is not installed')
    }
    expect((await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))).status).toBe(502)
    expect(upstreamCount()).toBe(0)
  })

  it('proxies when the port listens on loopback only, IPv4 and IPv6 alike', async () => {
    listening = async (port) => [`127.0.0.1:${port}`, `[::1]:${port}`]
    expect((await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))).status).toBe(200)
  })
})

describe("the listeners a run's answer comes from", () => {
  it('answers from its own last look for its port and start, and looks again for another run or a restart', async () => {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port
    const run = { workspaceId: wsA, runId: RUN, runningAt: RUNNING_AT }
    const first = await proxy.listeningNow(port, run)
    expect(first.length).toBeGreaterThan(0)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(await proxy.listeningNow(port, run)).toEqual(first)
    expect(await proxy.listeningNow(port, { ...run, runId: RUN + 1 })).toEqual([])
    expect(await proxy.listeningNow(port, { ...run, runningAt: '2026-11-09T10:30:00.000Z' })).toEqual([])
  })
})

describe('the target, whatever the request says', () => {
  it('sends the request to 127.0.0.1 on the run port, whatever Host, forwarded headers and paths it has', async () => {
    const res = await serve(
      request(previewPath(wsA, RUN, '/x'), {
        headers: {
          ...bearer(TOKEN.builder),
          'x-forwarded-host': 'evil.example',
          'x-board-target': `127.0.0.1:${deadPort}`,
          forwarded: 'for=evil',
        },
        host: 'evil.example:9999',
      }),
    )
    expect(res.status).toBe(200)
    const sent = seen.at(-1)!
    expect(sent.headers.host).toBe(`127.0.0.1:${previewPort}`)
    // No forwarding header reaches the preview: its guard would take one as a request through a proxy.
    expect(sent.headers['x-forwarded-host']).toBeUndefined()
    expect(sent.headers['x-forwarded-proto']).toBeUndefined()
    // The header is an ordinary one to the proxy: forwarded, and it names no target.
    expect(sent.headers['x-board-target']).toBe(`127.0.0.1:${deadPort}`)
    expect(seen.length).toBe(1)
    expect(sent.headers.forwarded).toBeUndefined()
  })

  it('never takes a //host path as the target: it stays a path on the run port', async () => {
    const res = await serve(
      request(previewPath(wsA, RUN, '/evil.example/x'), { headers: bearer(TOKEN.builder) }),
    )
    expect(res.status).toBe(200)
    expect(seen.at(-1)!.headers.host).toBe(`127.0.0.1:${previewPort}`)
    const dbl = await serve(request(`/p/${wsA}/${RUN}//evil.example/y`, { headers: bearer(TOKEN.builder) }))
    expect(dbl.status).toBe(200)
    expect(seen.at(-1)!.headers.host).toBe(`127.0.0.1:${previewPort}`)
    expect(seen.at(-1)!.url).toBe('//evil.example/y')
  })

  it('forwards the path under the prefix, the query as it came, and the method and body', async () => {
    const res = await serve(
      request(previewPath(wsA, RUN, 'echo?a=1'), {
        method: 'POST',
        body: 'hello',
        headers: bearer(TOKEN.builder),
      }),
    )
    expect(await res.text()).toBe('hello')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/echo?a=1', body: 'hello' })
  })
})

describe('a preview built for its own base on the board origin', () => {
  const prefix = () => previewPath(wsA, RUN)
  beforeEach(() => states.set(key(wsA, RUN), runningState({ previewBase: prefix() })))
  afterEach(() => useAppBase('/'))

  it('forwards the prefixed path the app serves, so its page answers through the proxy (no 307 loop)', async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'projects/1'), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('projects')
    // Never the stripped path: a base-built app answers that with a 307 back to its base.
    expect(seen.at(-1)!.url).toBe(`${prefix()}projects/1`)
  })

  it('answers the base root itself, and an asset under it', async () => {
    const root = await serve(request(previewPath(), { headers: bearer(TOKEN.builder) }))
    expect(root.status).toBe(200)
    expect(await root.text()).toContain('preview home')
    expect(seen.at(-1)!.url).toBe(prefix())

    const asset = await serve(
      request(previewPath(wsA, RUN, 'assets/app.js'), { headers: bearer(TOKEN.builder) }),
    )
    expect(asset.status).toBe(200)
    expect(await asset.text()).toContain('const preview')
    expect(seen.at(-1)!.url).toBe(`${prefix()}assets/app.js`)
  })

  it('still answers at its own loopback URL without the proxy', async () => {
    const direct = await fetch(`http://127.0.0.1:${previewPort}${prefix()}projects/1`)
    expect(direct.status).toBe(200)
    expect(await direct.text()).toContain('projects')
  })

  it('forwards the prefixed path only for a run built for its base: a plain preview still gets it stripped', async () => {
    states.set(key(wsA, RUN), runningState())
    const res = await serve(request(previewPath(wsA, RUN, 'html'), { headers: bearer(TOKEN.builder) }))
    expect(res.status).toBe(200)
    expect(seen.at(-1)!.url).toBe('/html')
    const asset = await serve(request(previewPath(wsA, RUN, 'app.js'), { headers: bearer(TOKEN.builder) }))
    expect(asset.status).toBe(200)
    expect(seen.at(-1)!.url).toBe('/app.js')
  })

  it('does not take its own base for a preview path, so it never proxies itself', async () => {
    useAppBase(prefix())
    expect(proxy.isPreviewPath(`${prefix()}projects/1`)).toBe(false)
    expect(proxy.isPreviewPath(prefix().slice(0, -1))).toBe(false)
    // Another run's path is still a preview to proxy.
    expect(proxy.isPreviewPath(previewPath(wsA, RUN + 1, 'projects/1'))).toBe(true)
    expect(await proxy.servePreview(request(previewPath(wsA, RUN, 'projects/1')), {}, deps())).toBeNull()
  })
})

describe('the headers on each side', () => {
  it("sends no Authorization and no board cookie upstream, and keeps the preview's own cookies", async () => {
    await serve(
      request(previewPath(wsA, RUN, 'api/hello'), {
        headers: {
          ...bearer(TOKEN.builder),
          cookie: `${sessionCookieName(config.port)}=${SESSION.local}; ${previewCookieName(wsA, RUN)}=v1.1.s1.x; theme=dark`,
          'x-test-actor': 'human:someone',
        },
      }),
    )
    const sent = seen.at(-1)!
    expect(sent.headers.authorization).toBeUndefined()
    expect(sent.headers.cookie).toBe('theme=dark')
    expect(sent.headers['x-test-actor']).toBeUndefined()
  })

  it("shows a form's Origin and Referer as the preview's own where they name the board, and leaves a foreign one", async () => {
    const own = `http://${LOCAL}`
    const res = await serve(
      request(previewPath(wsA, RUN, 'echo?a=1'), {
        method: 'POST',
        body: 'hello',
        headers: {
          ...sessionHeader(SESSION.local),
          origin: own,
          referer: `${own}/p/${wsA}/${RUN}/form?x=1`,
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(seen.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${previewPort}`)
    expect(seen.at(-1)!.headers.referer).toBe(`http://127.0.0.1:${previewPort}/p/${wsA}/${RUN}/form?x=1`)

    // Another site's origin is passed on as it came, so the preview refuses what it refuses; so is `null`.
    await serve(
      request(previewPath(wsA, RUN, 'echo'), {
        method: 'POST',
        body: 'x',
        headers: {
          ...bearer(TOKEN.builder),
          origin: 'https://evil.example',
          referer: 'https://evil.example/a',
        },
      }),
    )
    expect(seen.at(-1)!.headers.origin).toBe('https://evil.example')
    expect(seen.at(-1)!.headers.referer).toBe('https://evil.example/a')
    await serve(
      request(previewPath(wsA, RUN, 'echo'), {
        method: 'POST',
        body: 'x',
        headers: { ...bearer(TOKEN.builder), origin: 'null' },
      }),
    )
    expect(seen.at(-1)!.headers.origin).toBe('null')
  })

  it("drops a Set-Cookie named as the board's own, and keeps the preview's others on its path", async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'cookies'), { headers: bearer(TOKEN.builder) }))
    expect(res.headers.getSetCookie()).toEqual([`lang=fr; Path=/p/${wsA}/${RUN}/`])
  })

  it("strips a preview's refusal to be framed, so the board's window can show its own proxy page (F3)", async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'framed'), { headers: bearer(TOKEN.builder) }))
    expect(res.headers.get('x-frame-options')).toBeNull()
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'; frame-ancestors 'self'")
    expect(await res.text()).toContain('framed')
  })

  it('narrows every frame-ancestors to self, across comma-joined policies, and keeps the rest', () => {
    expect(proxy.frameAncestorsSelf("default-src 'self'; frame-ancestors 'none'")).toBe(
      "default-src 'self'; frame-ancestors 'self'",
    )
    expect(proxy.frameAncestorsSelf("default-src 'self', frame-ancestors 'none'")).toBe(
      "default-src 'self', frame-ancestors 'self'",
    )
    expect(proxy.frameAncestorsSelf("frame-ancestors 'self' https://a.example; img-src *")).toBe(
      "frame-ancestors 'self'; img-src *",
    )
    expect(proxy.frameAncestorsSelf("default-src 'self'")).toBe("default-src 'self'")
  })

  it("rewrites the preview's Set-Cookie to the run's path with no Domain, and its Location to the prefix", async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'html'), { headers: bearer(TOKEN.builder) }))
    const cookies = res.headers.getSetCookie()
    expect(cookies).toContain(`sid=abc; HttpOnly; Path=/p/${wsA}/${RUN}/`)
    expect(cookies).toContain(`theme=dark; Path=/p/${wsA}/${RUN}/`)
    expect(cookies.join()).not.toMatch(/domain=/i)
    expect(res.headers.get('referrer-policy')).toBe('same-origin')
  })

  it('rewrites a Location of the loopback address on the run port or a root path to the prefix, and leaves a relative one', async () => {
    const prefix = `/p/${wsA}/${RUN}/`
    const go = await serve(request(previewPath(wsA, RUN, 'go'), { headers: bearer(TOKEN.builder) }))
    expect(go.headers.get('location')).toBe(`${prefix}next?x=1`)
    const local = await serve(request(previewPath(wsA, RUN, 'go-local'), { headers: bearer(TOKEN.builder) }))
    expect(local.headers.get('location')).toBe(`${prefix}a`)
    const bare = await serve(request(previewPath(wsA, RUN, 'bare'), { headers: bearer(TOKEN.builder) }))
    expect(bare.headers.get('location')).toBe(`${prefix}?x=1`)
    const root = await serve(request(previewPath(wsA, RUN, 'root'), { headers: bearer(TOKEN.builder) }))
    expect(root.headers.get('location')).toBe(`${prefix}login`)
    const rel = await serve(request(previewPath(wsA, RUN, 'rel'), { headers: bearer(TOKEN.builder) }))
    expect(rel.headers.get('location')).toBe('next')
  })

  it('refuses (502) a Location that leads off the preview: another host, another scheme, protocol-relative', async () => {
    for (const rest of ['ext', 'proto', 'backslash']) {
      const res = await serve(request(previewPath(wsA, RUN, rest), { headers: bearer(TOKEN.builder) }))
      expect(res.status, rest).toBe(502)
      expect(await errorOf(res)).toBe('the preview redirects beyond itself: refused')
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('rewrites a Refresh header the same way, and drops one that leads off the preview', async () => {
    const prefix = `/p/${wsA}/${RUN}/`
    const ok = await serve(request(previewPath(wsA, RUN, 'refresh'), { headers: bearer(TOKEN.builder) }))
    expect(ok.headers.get('refresh')).toBe(`0; url=${prefix}next`)
    const ext = await serve(request(previewPath(wsA, RUN, 'refresh-ext'), { headers: bearer(TOKEN.builder) }))
    expect(ext.status).toBe(200)
    expect(ext.headers.get('refresh')).toBeNull()
  })

  it('rewrites a Refresh that names its URL with no separator or with url=, drops one to another host, keeps a delay alone', async () => {
    const off = await serve(request(previewPath(wsA, RUN, 'refresh-url'), { headers: bearer(TOKEN.builder) }))
    expect(off.status).toBe(200)
    expect(off.headers.get('refresh')).toBeNull()
    const local = await serve(
      request(previewPath(wsA, RUN, 'refresh-url-local'), { headers: bearer(TOKEN.builder) }),
    )
    expect(local.headers.get('refresh')).toBe(`0; url=/p/${wsA}/${RUN}/x`)
    expect(proxy.rewriteRefresh('0 http://evil.example/', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteRefresh('0 url=http://127.0.0.1:9/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteRefresh('0 url=http://127.0.0.1:8/x', '/p/1/2/', 8)).toBe('0; url=/p/1/2/x')
    expect(proxy.rewriteRefresh('0', '/p/1/2/', 8)).toBe('0')
    expect(proxy.rewriteRefresh('0;', '/p/1/2/', 8)).toBe('0;')
    // An unmatched quote does not hide the target from the Location rules.
    expect(proxy.rewriteRefresh('0; url="https://evil.example/', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteRefresh("0; url='http://evil.example/", '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteRefresh('0; url="/x', '/p/1/2/', 8)).toBe('0; url=/p/1/2/x')
  })

  it('never doubles the prefix on a loopback Location that already carries it', () => {
    expect(proxy.rewriteLocation('http://127.0.0.1:8/p/1/2/login', '/p/1/2/', 8)).toBe('/p/1/2/login')
    expect(proxy.rewriteLocation('http://127.0.0.1:8/login', '/p/1/2/', 8)).toBe('/p/1/2/login')
  })

  it('passes a Location already under the prefix through, with or without its slash, and never doubles the prefix', async () => {
    const noSlash = await serve(
      request(previewPath(wsA, RUN, 'loc-prefix'), { headers: bearer(TOKEN.builder) }),
    )
    expect(noSlash.headers.get('location')).toBe(`/p/${wsA}/${RUN}`)
    expect(proxy.rewriteLocation('/p/1/2/x', '/p/1/2/', 8)).toBe('/p/1/2/x')
    expect(proxy.rewriteLocation('/p/1/2', '/p/1/2/', 8)).toBe('/p/1/2')
    expect(proxy.rewriteLocation('/p/1/2?x=1', '/p/1/2/', 8)).toBe('/p/1/2?x=1')
    expect(proxy.rewriteLocation('/p/1/23/x', '/p/1/2/', 8)).toBe('/p/1/2/p/1/23/x')
    expect(proxy.rewriteLocation('/p/1/2/../../x', '/p/1/2/', 8)).toBe('/p/1/2/p/1/2/../../x')
  })

  it("rewrites a same-origin absolute Location under the run's prefix, and refuses one outside it", async () => {
    const inside = await serve(request(previewPath(wsA, RUN, 'own'), { headers: bearer(TOKEN.builder) }))
    expect(inside.status).toBe(302)
    expect(inside.headers.get('location')).toBe(`/p/${wsA}/${RUN}/x`)
    const outside = await serve(request(previewPath(wsA, RUN, 'own-out'), { headers: bearer(TOKEN.builder) }))
    expect(outside.status).toBe(502)
    expect(await errorOf(outside)).toBe('the preview redirects beyond itself: refused')
    expect(
      proxy.rewriteLocation('https://devbox.example/p/1/2/x', '/p/1/2/', 8, 'https://devbox.example'),
    ).toBe('/p/1/2/x')
    expect(
      proxy.rewriteLocation('https://devbox.example/login', '/p/1/2/', 8, 'https://devbox.example'),
    ).toBeNull()
    expect(
      proxy.rewriteLocation('https://other.example/p/1/2/x', '/p/1/2/', 8, 'https://devbox.example'),
    ).toBeNull()
    expect(
      proxy.rewriteLocation('http://devbox.example/p/1/2/x', '/p/1/2/', 8, 'https://devbox.example'),
    ).toBeNull()
  })

  it('refuses the Location targets browsers would follow off the preview, and rewrites the loopback ones', () => {
    expect(proxy.rewriteLocation('http://127.0.0.1:8/x', '/p/1/2/', 8)).toBe('/p/1/2/x')
    expect(proxy.rewriteLocation('http://127.0.0.1:9/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('http://localhost:8', '/p/1/2/', 8)).toBe('/p/1/2/')
    expect(proxy.rewriteLocation('http://[::1]:8/a?b=1#c', '/p/1/2/', 8)).toBe('/p/1/2/a?b=1#c')
    expect(proxy.rewriteLocation('http://example.com:8/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('javascript:alert(1)', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('//evil.example/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('/\\evil.example/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation(' \t//evil.example/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('\u0000//evil.example/x', '/p/1/2/', 8)).toBeNull()
    expect(proxy.rewriteLocation('/x', '/p/1/2/', 8)).toBe('/p/1/2/x')
    expect(proxy.rewriteLocation('/p/1/2/x', '/p/1/2/', 8)).toBe('/p/1/2/x')
    expect(proxy.rewriteLocation('next?x=1', '/p/1/2/', 8)).toBe('next?x=1')
  })

  it('rewrites a Refresh target the same way, and drops a refused one', () => {
    expect(proxy.rewriteRefresh('0; url=http://127.0.0.1:8/a', '/p/1/2/', 8)).toBe('0; url=/p/1/2/a')
    expect(proxy.rewriteRefresh('3', '/p/1/2/', 8)).toBe('3')
    expect(proxy.rewriteRefresh('0; url=https://example.com', '/p/1/2/', 8)).toBeNull()
  })

  it('rewrites a Set-Cookie: no Domain, Path set, the rest kept', () => {
    expect(proxy.rewriteSetCookie('a=1; Domain=127.0.0.1; Path=/; Secure', '/p/1/2/')).toBe(
      'a=1; Secure; Path=/p/1/2/',
    )
    expect(proxy.rewriteSetCookie('path=5; Max-Age=3', '/p/1/2/')).toBe('path=5; Max-Age=3; Path=/p/1/2/')
  })
})

describe('the body', () => {
  it('gives an HTML page one runtime script, once, and passes every other body byte for byte', async () => {
    const html = await serve(request(previewPath(wsA, RUN, 'html'), { headers: bearer(TOKEN.builder) }))
    const text = await html.text()
    expect(text.match(/<script>\(function \(p\)/g)).toHaveLength(1)
    expect(text.indexOf('<script>')).toBeLessThan(text.indexOf('</head>'))
    expect(text).toContain(`})("/p/${wsA}/${RUN}/");`)

    const bin = await serve(request(previewPath(wsA, RUN, 'bin'), { headers: bearer(TOKEN.builder) }))
    expect(Buffer.from(await bin.arrayBuffer())).toEqual(Buffer.from([0, 1, 2, 255, 254, 13, 10]))
    const js = await serve(request(previewPath(wsA, RUN, 'app.js'), { headers: bearer(TOKEN.builder) }))
    expect(await js.text()).toBe('const x = "/api/y";\r\n')
  })

  it('puts the runtime before the page’s own scripts, and after the doctype when the page has no head end', async () => {
    const head = await (
      await serve(request(previewPath(wsA, RUN, 'head-script'), { headers: bearer(TOKEN.builder) }))
    ).text()
    expect(head.indexOf('<script>(function (p)')).toBeGreaterThan(-1)
    expect(head.indexOf('<script>(function (p)')).toBeLessThan(head.indexOf("fetch('/api/data')"))

    const bare = await (
      await serve(request(previewPath(wsA, RUN, 'no-head-end'), { headers: bearer(TOKEN.builder) }))
    ).text()
    expect(bare.startsWith('<!doctype html><script>(function (p)')).toBe(true)
    expect(bare.endsWith('<title>x</title><p>hi')).toBe(true)
  })

  it('never puts the runtime inside a comment or a template, where it would never run', async () => {
    const page = async (name: string) =>
      await (await serve(request(previewPath(wsA, RUN, name), { headers: bearer(TOKEN.builder) }))).text()
    // Each page: the runtime comes after the part that holds no running script, and before the page's own script.
    for (const [name, inert] of [
      ['commented-head', '<!-- <script src="old.js"></script> -->'],
      ['conditional-head', '<![endif]-->'],
    ] as const) {
      const text = await page(name)
      const at = text.indexOf('<script>(function (p)')
      expect(at, name).toBeGreaterThanOrEqual(text.indexOf(inert) + inert.length)
      expect(at, name).toBeLessThan(text.indexOf("<script>fetch('/api/data')"))
      expect(text.match(/<script>\(function \(p\)/g), name).toHaveLength(1)
    }

    // A template of the body is left as it is: the head's end comes before it.
    const template = await page('template-body')
    expect(template).toContain('<title>t</title><script>(function (p)')
    expect(template).toContain('</script></head><body><template><script>1</script></template><script>fetch(')

    const hidden = await page('head-end-in-comment')
    expect(hidden.startsWith('<!doctype html><script>(function (p)')).toBe(true)
    expect(hidden).toContain('<!-- </head> -->')
  })

  it('reads the head as a browser does to place the runtime, and never takes text of the body for a place', () => {
    const api = "<script>fetch('/api/data')</script>"
    // `|` is where the runtime goes.
    for (const page of [
      // The body holds what looks like a script and is none: a value, nested templates.
      `<!doctype html><html><head><title>t</title>|</head><body><input value="<script src=/w.js></script>">${api}</body></html>`,
      `<html><head>|</head><body><template><template>a</template><script>1</script></template>${api}</body></html>`,
      `<!doctype html>|<title>x</title><input value="<script src=/w.js></script>">${api}`,
      // The head does too, or what looks like its end.
      `<head><meta content="<script></script></head>"><title><script></head></title>|${api}</head><body>`,
      `<head><meta content='>"<script>' name=a><link href=/a.css /><style>/*</head>*/</style>|</head><body>${api}`,
      `<head><noscript><link href=/a.css><script></script></noscript>|<SCRIPT src=/a.js></SCRIPT></head>`,
      `<head>|<template><template></template><script>1</script></template>${api}</head>`,
      // The start of the head, when nothing says where it ends.
      `<!doctype html><html lang="a>b" data-x='<head>'>|<body>${api}`,
      `<?xml version="1.0"?>\n<!-- <!doctype x> -->\n<!DOCTYPE html>|\n<header>x</header>${api}`,
      `<html><head prefix="og: x">|<div>${api}</div></head>`,
      `<!doctype html>|<!-- never ends ${api}`,
      `<!doctype html>|<title>never ends ${api}`,
      `|${api}`,
      '|just text',
      '|',
    ]) {
      const [before, after] = page.split('|') as [string, string]
      const text = proxy.injectRuntime(before + after, '/p/1/2/')
      const script = `<script>${proxy.runtimeScript('/p/1/2/')}</script>`
      expect(text.replace(script, () => '|')).toBe(page)
    }
  })

  it('places the runtime at once in a large page of tags that never end', () => {
    for (const piece of [
      '<iframe src=x>',
      '<noscript>',
      '<title>',
      '<!--',
      '<template>',
      '<meta a="',
      '<link ',
    ]) {
      for (const start of ['<!doctype html><html><head>', '<!doctype html><body>']) {
        const page = start + piece.repeat(Math.ceil(200_000 / piece.length))
        const from = performance.now()
        proxy.injectRuntime(page, '/p/1/2/')
        expect(performance.now() - from, start + piece).toBeLessThan(1000)
      }
    }
  })

  it('decodes an HTML page by its charset, sends it as UTF-8, and refuses one bigger than the cap', async () => {
    for (const rest of ['latin', 'latin-meta']) {
      const res = await serve(request(previewPath(wsA, RUN, rest), { headers: bearer(TOKEN.builder) }))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
      const text = await res.text()
      expect(text).toContain('<body>café</body>')
      expect(text).toContain('<script>')
    }
    const big = await serve(request(previewPath(wsA, RUN, 'big'), { headers: bearer(TOKEN.builder) }))
    expect(big.status).toBe(502)
    expect(await errorOf(big)).toBe('the preview response is too large: refused')
  })

  it('reads the charset of a page from its header or its meta, and only for the first kilobyte of the head', () => {
    expect(proxy.charsetOf('text/html; charset="ISO-8859-1"', '')).toBe('iso-8859-1')
    expect(proxy.charsetOf('text/html', '<meta http-equiv="x" content="y"><meta charset=utf-8>')).toBe(
      'utf-8',
    )
    expect(proxy.charsetOf('text/html', '<p>nothing</p>')).toBeNull()
    expect(proxy.withCharset('text/html; charset=iso-8859-1', 'utf-8')).toBe('text/html; charset=utf-8')
    expect(proxy.withCharset('text/html', 'utf-8')).toBe('text/html; charset=utf-8')
  })

  it('does not count the time a slow upload takes against the preview: its clock starts once the request is sent', async () => {
    const chunks = ['a', 'b', 'c']
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = chunks.shift()
        if (next === undefined) return controller.close()
        await new Promise((resolve) => setTimeout(resolve, 150))
        controller.enqueue(new TextEncoder().encode(next))
      },
    })
    const upload = new Request(`http://${LOCAL}${previewPath(wsA, RUN, 'echo')}`, {
      method: 'POST',
      headers: { host: LOCAL, ...bearer(TOKEN.builder) },
      body,
      duplex: 'half',
    } as RequestInit)
    // The upload takes about 450 ms, the test's answer timer is 300 ms: it still reaches the preview.
    const res = await serve(upload)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('abc')
  })

  it('passes an event stream as it is sent: event one arrives before the preview sends event two', async () => {
    const res = await serve(request(previewPath(wsA, RUN, 'sse'), { headers: bearer(TOKEN.builder) }))
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let got = ''
    while (!got.includes('event: one')) {
      const { value, done } = await reader.read()
      if (done) break
      got += decoder.decode(value)
    }
    expect(got).toContain('event: one')
    expect(got).not.toContain('event: two')
    release()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      got += decoder.decode(value)
    }
    expect(got).toContain('event: two')
  })
})

describe('a status with no body', () => {
  it('answers 205 Reset Content through the board as the preview did', async () => {
    const res = await serve(
      request(previewPath(wsA, RUN, 'reset'), { method: 'POST', body: 'x', headers: bearer(TOKEN.builder) }),
    )
    expect(res.status).toBe(205)
    expect(await res.text()).toBe('')
  })
})

describe('a GET or HEAD that carries a body', () => {
  /**
   * Sends `chunks` as the body through a real HTTP server, as the board's: the request it hands the proxy is built
   * as srvx builds one, with no body for a GET or HEAD and the Node request it came in on (runtime.node.req), which
   * holds the bytes. Answers the status.
   */
  async function send(method: string, headers: Record<string, string>, chunks: string[]) {
    const board = http.createServer(async (nodeReq, nodeRes) => {
      const bodiless = method === 'GET' || method === 'HEAD'
      const req = new Request(`http://${LOCAL}${nodeReq.url}`, {
        method: nodeReq.method,
        headers: new Headers(nodeReq.headers as Record<string, string>),
        ...(bodiless ? {} : { body: Readable.toWeb(nodeReq) as ReadableStream, duplex: 'half' }),
      } as RequestInit)
      Object.defineProperty(req, 'runtime', { value: { name: 'node', node: { req: nodeReq, res: nodeRes } } })
      const res = (await proxy.servePreview(req, {}, deps({ upstreamMs: 1000 })))!
      nodeRes.writeHead(res.status, { 'content-type': res.headers.get('content-type') ?? 'text/plain' })
      nodeRes.end(await res.text())
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const port = (board.address() as net.AddressInfo).port
    try {
      return await new Promise<number | undefined>((resolve, reject) => {
        const out = http.request(
          {
            host: '127.0.0.1',
            port,
            method,
            path: previewPath(wsA, RUN, 'echo?a=1'),
            headers: {
              host: LOCAL,
              'content-type': 'application/json',
              ...headers,
              ...bearer(TOKEN.builder),
            },
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
          },
        )
        out.on('error', reject)
        for (const chunk of chunks) out.write(chunk)
        out.end()
      })
    } finally {
      await new Promise<void>((resolve) => board.close(() => resolve()))
    }
  }

  it('sends the body on, so a Content-Length the preview waits for is answered at once', async () => {
    states.set(key(wsA, RUN), runningState({ port: previewPort }))
    for (const method of ['GET', 'HEAD']) {
      expect(await send(method, { 'content-length': '5' }, ['hello']), method).toBe(200)
      expect(seen.at(-1), method).toMatchObject({ method, url: '/echo?a=1', body: 'hello' })
    }
  })

  it('sends a body that came in chunks on in chunks, whatever the method', async () => {
    states.set(key(wsA, RUN), runningState({ port: previewPort }))
    for (const method of ['GET', 'HEAD', 'DELETE', 'OPTIONS', 'POST']) {
      expect(await send(method, { 'transfer-encoding': 'chunked' }, ['hello', 'again']), method).toBe(200)
      expect(seen.at(-1), method).toMatchObject({ method, url: '/echo?a=1', body: 'helloagain' })
    }
  })

  it('sends a request without a body with no body coding', async () => {
    states.set(key(wsA, RUN), runningState({ port: previewPort }))
    for (const method of ['GET', 'HEAD', 'DELETE']) {
      expect(await send(method, {}, []), method).toBe(200)
      expect(seen.at(-1), method).toMatchObject({ method, body: '' })
      expect(seen.at(-1)!.headers, method).not.toHaveProperty('transfer-encoding')
    }
  })
})

describe('a reset connection and a foreign write', () => {
  it('answers 502 when the preview resets its connection mid-body, and the request does not fail', async () => {
    const html = await serve(request(previewPath(wsA, RUN, 'cut-html'), { headers: bearer(TOKEN.builder) }))
    expect(html.status).toBe(502)
    expect(await errorOf(html)).toBe('the preview ended its answer early: refused')
    const text = await serve(request(previewPath(wsA, RUN, 'cut-text'), { headers: bearer(TOKEN.builder) }))
    expect(text.status).toBe(200)
    await text.arrayBuffer().catch(() => null)
  })

  it('answers 401, not 403, to a foreign-origin write under a preview with no credential at all', async () => {
    const req = new Request(`http://${LOCAL}${previewPath(wsA, RUN, 'api/save')}`, {
      method: 'POST',
      headers: { host: LOCAL, origin: 'https://evil.example' },
      body: 'x',
    })
    const guard = guardRequest(
      { method: 'POST', headers: req.headers, peer: '127.0.0.1', path: previewPath(wsA, RUN, 'api/save') },
      { authOff: false, port: config.port, entrance: null, dataDir: tmp },
    )
    expect(guard.allow).toBe(true)
    const res = await serve(req)
    expect(res.status).toBe(401)
    expect(upstreamCount()).toBe(0)
  })
})

describe('a WebSocket upgrade to a preview', () => {
  interface Answer {
    status: number
    headers: http.IncomingHttpHeaders
    body: string
    socket?: Duplex
  }

  /** A WebSocket handshake to the board, answered with its 101 or its refusal. */
  function upgrade(path: string, headers: Record<string, string> = {}, host = LOCAL): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: boardPort,
        path,
        method: 'GET',
        headers: {
          host,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          origin: `http://${host}`,
          ...headers,
        },
      })
      req.once('upgrade', (res, socket) =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '', socket }),
      )
      req.once('response', (res) => {
        let body = ''
        res.on('data', (chunk: Buffer) => (body += chunk.toString()))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      })
      req.once('error', reject)
      req.end()
    })
  }

  const closeOf = (socket: Duplex, ms = 3000) =>
    new Promise<void>((resolve, reject) => {
      if (socket.destroyed) return resolve()
      const timer = setTimeout(() => reject(new Error('the proxied socket stayed open')), ms)
      socket.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })

  const waitFor = async (ok: () => boolean, ms = 2000) => {
    for (const until = Date.now() + ms; Date.now() < until; ) {
      if (ok()) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(ok()).toBe(true)
  }

  it('answers 401 JSON with no credential, before the handshake, and reaches no preview', async () => {
    const res = await upgrade(previewPath(wsA, RUN, 'live'))
    expect(res.status).toBe(401)
    expect(JSON.parse(res.body).error).toContain('sign in')
    expect(res.socket).toBeUndefined()
    expect(upgrades.length).toBe(0)
  })

  it('answers 401 to a skill download credential, as it does to none, before the handshake', async () => {
    const res = await upgrade(previewPath(wsA, RUN, 'live'), bearer(skillCredentialWithBuilderId()))
    expect(res.status).toBe(401)
    expect(JSON.parse(res.body).error).toContain('sign in')
    expect(res.socket).toBeUndefined()
    expect(upgrades.length).toBe(0)
  })

  it("answers 403 to another project's agent token", async () => {
    const res = await upgrade(previewPath(wsA, RUN, 'live'), bearer(TOKEN.reviewer))
    expect(res.status).toBe(403)
    expect(JSON.parse(res.body).error).toContain('not one of its agents')
    expect(res.socket).toBeUndefined()
    expect(upgrades.length).toBe(0)
  })

  it("refuses an Origin that is not the board's own, with a valid credential", async () => {
    const res = await upgrade(previewPath(wsA, RUN, 'live'), {
      ...bearer(TOKEN.builder),
      origin: 'https://evil.example',
    })
    expect(res.status).toBe(403)
    expect(JSON.parse(res.body).error).toContain('Origin')
    expect(upgrades.length).toBe(0)
  })

  it('refuses an upgrade that carries no Origin at all (a non-browser client)', async () => {
    const req = http.request({
      host: '127.0.0.1',
      port: boardPort,
      path: previewPath(wsA, RUN, 'live'),
      headers: {
        host: LOCAL,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...bearer(TOKEN.builder),
      },
    })
    const status = await new Promise<number>((resolve, reject) => {
      req.once('response', (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.once('upgrade', () => reject(new Error('it opened')))
      req.once('error', reject)
      req.end()
    })
    expect(status).toBe(403)
    expect(upgrades.length).toBe(0)
  })

  it("lets the preview link's cookie in, as it does for HTTP", async () => {
    const id = db
      .select()
      .from(schema.agentTokens)
      .where(eq(schema.agentTokens.tokenHash, hashSecret(TOKEN.builder)))
      .get()!.id
    const value = signPreviewValue(wsA, RUN, RUNNING_AT, `t${id}`, clock + 60_000)
    const res = await upgrade(previewPath(wsA, RUN, 'live'), {
      cookie: `${previewCookieName(wsA, RUN)}=${value}`,
    })
    expect(res.status).toBe(101)
    res.socket!.destroy()
  })

  it('always dials 127.0.0.1 on the run port, and shows the preview its own origin', async () => {
    const host = `127.0.0.1:${config.port}`
    const res = await upgrade(
      previewPath(wsA, RUN, 'echo?x=1'),
      {
        ...bearer(TOKEN.builder),
        'x-board-target': `127.0.0.1:${deadPort}`,
        'x-test-actor': 'human:someone',
      },
      host,
    )
    expect(res.status).toBe(101)
    const got = upgrades.at(-1)!
    expect(got.url).toBe('/echo?x=1')
    expect(got.headers.host).toBe(`127.0.0.1:${previewPort}`)
    // The preview sees itself at its own origin, never the board's entrance.
    expect(got.headers.origin).toBe(`http://127.0.0.1:${previewPort}`)
    // No board credential or acting header reaches it either.
    expect(got.headers.authorization).toBeUndefined()
    expect(got.headers['x-test-actor']).toBeUndefined()
    res.socket!.destroy()
  })

  it('closes the proxied socket when the run stops', async () => {
    const res = await upgrade(previewPath(wsA, RUN, 'live'), bearer(TOKEN.builder))
    expect(res.status).toBe(101)
    const socket = res.socket!
    states.set(key(wsA, RUN), runningState({ status: 'stopped', port: null, runningAt: null }))
    await closeOf(socket)
  })

  it('answers an absolute-form target instead of leaving the socket unanswered', async () => {
    const target = `http://${LOCAL}${previewPath(wsA, RUN, 'echo?x=1')}`
    const res = await upgrade(target, bearer(TOKEN.builder))
    expect(res.status).toBe(101)
    expect(upgrades.at(-1)!.url).toBe('/echo?x=1')
    res.socket!.destroy()
    // Without a credential the same form is refused with its own 401, not left hanging.
    const anon = await upgrade(`http://${LOCAL}${previewPath(wsA, RUN, 'live')}`)
    expect(anon.status).toBe(401)
  })

  it('forgets a proxied socket when either side closes it, and stops the sweep with the last one', async () => {
    // Whatever an earlier test's socket left is gone by now.
    await waitFor(() => proxy.previewSocketState().sockets === 0)
    const res = await upgrade(previewPath(wsA, RUN, 'live'), bearer(TOKEN.builder))
    expect(res.status).toBe(101)
    expect(proxy.previewSocketState()).toEqual({ sockets: 1, sweeping: true })
    res.socket!.destroy()
    await waitFor(() => proxy.previewSocketState().sockets === 0)
    expect(proxy.previewSocketState()).toEqual({ sockets: 0, sweeping: false })
  })

  it('carries a preview WebSocket end to end: a message echoes back through the board', async () => {
    const client = new WebSocket(`ws://127.0.0.1:${boardPort}${previewPath(wsA, RUN, 'live')}`, {
      origin: `http://${LOCAL}`,
      headers: { host: LOCAL, ...bearer(TOKEN.builder) },
    })
    await once(client, 'open')
    client.send('hello through the board')
    const [data] = (await once(client, 'message')) as [Buffer, boolean]
    expect(data.toString()).toBe('hello through the board')
    client.close()
    await once(client, 'close')
  })
})

describe('links to a preview', () => {
  const mint = (principal: `s${number}` | `t${number}`, w = wsA, r = RUN, runningAt = RUNNING_AT) =>
    mintPreviewLink(w, r, runningAt, principal, clock)

  const tokenId = (secret: string) =>
    db
      .select()
      .from(schema.agentTokens)
      .where(eq(schema.agentTokens.tokenHash, hashSecret(secret)))
      .get()!.id

  it('redeems a link once or many times within five minutes, sets the cookie, and then the cookie reaches the preview', async () => {
    const link = mint(`t${tokenId(TOKEN.builder)}`)
    for (let i = 0; i < 2; i++) {
      const res = await serve(request(link.url))
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe(previewPath())
    }
    const first = await serve(request(link.url))
    const setCookie = first.headers.get('set-cookie')!
    const value = setCookie.split(';')[0]!.split('=').slice(1).join('=')
    const cookieOnly = await serve(
      request(previewPath(wsA, RUN, 'api/hello'), {
        headers: cookies(`${previewCookieName(wsA, RUN)}=${value}`),
      }),
    )
    expect(cookieOnly.status).toBe(200)
  })

  it('redirects with the rest of the query as it came, only the link taken off', () => {
    expect(proxy.withoutLink('?pl=abc&q=%20a%7Eb+c&r=%2B', 'abc')).toBe('q=%20a%7Eb+c&r=%2B')
    expect(proxy.withoutLink('?q=1&pl=abc', 'abc')).toBe('q=1')
    expect(proxy.withoutLink('?p%6c=abc&x=1', 'abc')).toBe('x=1')
    expect(proxy.withoutLink('?pl=other&pl=abc', 'abc')).toBe('pl=other')
    expect(proxy.withoutLink('?pl=abc', 'abc')).toBe('')
  })

  it('keeps the query of a redeemed link as it came in the redirect', async () => {
    const link = mint(`t${tokenId(TOKEN.builder)}`)
    const res = await serve(request(`${link.url}&q=%20a%7Eb`))
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${previewPath()}?q=%20a%7Eb`)
  })

  it('sets the cookie with HttpOnly, SameSite=Lax, the run path and Max-Age 900, Secure only over https', async () => {
    const link = mint(`t${tokenId(TOKEN.builder)}`)
    const res = await serve(request(link.url))
    const setCookie = res.headers.get('set-cookie')!
    expect(setCookie.startsWith(`${previewCookieName(wsA, RUN)}=`)).toBe(true)
    for (const attr of ['Path=/p/' + wsA + '/' + RUN + '/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=900'])
      expect(setCookie).toContain(attr)
    expect(setCookie).not.toContain('Secure')
    const secure = await serve(request(link.url, { host: PUBLIC_HOST }), { entrance: () => entrance })
    expect(secure.headers.get('set-cookie')).toContain('Secure')
  })

  it('answers 401 after five minutes, for another run, after a restart, and for a link that was tampered with', async () => {
    const link = mint(`t${tokenId(TOKEN.builder)}`)
    clock += PREVIEW_LINK_TTL_MS + 1000
    expect((await serve(request(link.url))).status).toBe(401)

    clock = START
    const other = mint(`t${tokenId(TOKEN.builder)}`, wsA, RUN + 1)
    expect((await serve(request(other.url))).status).toBe(401)

    const before = mint(`t${tokenId(TOKEN.builder)}`, wsA, RUN, '2026-11-09T09:00:00.000Z')
    expect((await serve(request(before.url))).status).toBe(401)

    const forged = link.url.replace(/\.[^.]+$/, '.AAAA')
    expect((await serve(request(forged))).status).toBe(401)
    const swapped = link.url.replace(/\.t\d+\./, '.t999999.')
    expect((await serve(request(swapped))).status).toBe(401)
  })

  it('answers 401 for a link once its token is revoked, and for a cookie of a token revoked later', async () => {
    const secret = 'token-to-revoke'
    db.insert(schema.agentTokens)
      .values({ tokenHash: hashSecret(secret), name: 'builder', expiresAt: FUTURE })
      .run()
    const id = tokenId(secret)
    const link = mint(`t${id}`)
    const res = await serve(request(link.url))
    const value = res.headers.get('set-cookie')!.split(';')[0]!.split('=').slice(1).join('=')
    db.update(schema.agentTokens)
      .set({ revokedAt: new Date(clock).toISOString() })
      .where(eq(schema.agentTokens.id, id))
      .run()
    expect((await serve(request(link.url))).status).toBe(401)
    const cookie = await serve(
      request(previewPath(), { headers: cookies(`${previewCookieName(wsA, RUN)}=${value}`) }),
    )
    expect(cookie.status).toBe(401)
  })

  it("a pl that is not a good link is the preview's own query: the usual checks go on, the preview gets it", async () => {
    const res = await serve(
      request(previewPath(wsA, RUN, 'echo?pl=nope&a=%20b~'), { headers: sessionHeader(SESSION.local) }),
    )
    expect(res.status).toBe(200)
    expect(seen.at(-1)!.url).toBe('/echo?pl=nope&a=%20b~')
    expect((await serve(request(previewPath(wsA, RUN, 'echo?pl=nope')))).status).toBe(401)
  })

  it("a good link on a path other than the run's root is not redeemed: it is the preview's query", async () => {
    const link = mint(`t${tokenId(TOKEN.builder)}`)
    const pl = new URL(link.url, 'http://board.test').searchParams.get('pl')!
    expect((await serve(request(previewPath(wsA, RUN, `echo?pl=${pl}`)))).status).toBe(401)
    const res = await serve(
      request(previewPath(wsA, RUN, `echo?pl=${pl}`), { headers: bearer(TOKEN.builder) }),
    )
    expect(res.status).toBe(200)
    expect(seen.at(-1)!.url).toBe(`/echo?pl=${pl}`)
  })

  it('answers 401 for a cookie past its fifteen minutes', async () => {
    const value = signPreviewValue(wsA, RUN, RUNNING_AT, `t${tokenId(TOKEN.builder)}`, clock + 15 * 60_000)
    const cookie = cookies(`${previewCookieName(wsA, RUN)}=${value}`)
    expect((await serve(request(previewPath(), { headers: cookie }))).status).toBe(200)
    clock += 15 * 60_000
    expect((await serve(request(previewPath(), { headers: cookie }))).status).toBe(401)
  })

  it('a link for a human session works without any header, and fails once the session is gone', async () => {
    const secret = 'session-for-a-link'
    const passkey = db
      .insert(schema.passkeys)
      .values({ credentialId: 'cred-link', publicKey: 'AAAA', rpId: 'localhost', name: 'link' })
      .returning()
      .get()
    db.insert(schema.sessions)
      .values({ tokenHash: hashSecret(secret), passkeyId: passkey.id, expiresAt: FUTURE, lastSeenAt: FUTURE })
      .run()
    const sessionId = db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, hashSecret(secret)))
      .get()!.id
    const link = mint(`s${sessionId}`)
    const res = await serve(request(link.url))
    expect(res.status).toBe(302)
    const value = res.headers.get('set-cookie')!.split(';')[0]!.split('=').slice(1).join('=')
    expect(
      (await serve(request(previewPath(), { headers: cookies(`${previewCookieName(wsA, RUN)}=${value}`) })))
        .status,
    ).toBe(200)
    db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run()
    expect(
      (await serve(request(previewPath(), { headers: cookies(`${previewCookieName(wsA, RUN)}=${value}`) })))
        .status,
    ).toBe(401)
  })

  it('never puts the token, nor its hash, in the link, the redirect or the cookie', async () => {
    const id = tokenId(TOKEN.builder)
    const link = mint(`t${id}`)
    const res = await serve(request(link.url))
    const everything = [link.url, res.headers.get('location'), res.headers.get('set-cookie')].join('\n')
    const sha = createHash('sha256').update(TOKEN.builder).digest('hex')
    expect(everything).not.toContain(TOKEN.builder)
    expect(everything).not.toContain(sha)
  })

  it('mints a link only for a caller who may view the preview, and only for a running one', () => {
    const builder = new Request(`http://${LOCAL}/api/workspaces/${wsA}/preview/link`, {
      method: 'POST',
      headers: { host: LOCAL, ...bearer(TOKEN.builder) },
    })
    const link = proxy.linkFor(builder, wsA, deps())
    expect(link.url).toMatch(new RegExp(`^/p/${wsA}/${RUN}/\\?pl=v1\\.`))
    expect(link.expiresAt).toBeDefined()
    const reviewer = new Request(`http://${LOCAL}/x`, { headers: { host: LOCAL, ...bearer(TOKEN.reviewer) } })
    expect(() => proxy.linkFor(reviewer, wsA, deps())).toThrow(/project/)
    const anon = new Request(`http://${LOCAL}/x`, { headers: { host: LOCAL } })
    expect(() => proxy.linkFor(anon, wsA, deps())).toThrow()
    states.set(key(wsA, RUN), runningState({ status: 'stopped', port: null }))
    expect(() => proxy.linkFor(builder, wsA, deps())).toThrow(/not running/)
  })

  it('mints nothing with sign-in off', () => {
    const builder = new Request(`http://${LOCAL}/x`, { headers: { host: LOCAL, ...bearer(TOKEN.builder) } })
    expect(() => proxy.linkFor(builder, wsA, deps({ auth: () => signOff }))).toThrow(/sign-in is off/)
  })
})
