import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { SoftAuthenticator } from './softAuthenticator'

/**
 * Signing in end to end, as src/start.ts serves a request: the guard and `admit`, then the sign-in page
 * or the API router. Passkeys are made and used by a software authenticator, so the board's WebAuthn
 * verification runs for real. A production board on a fresh database, with the tailnet entrance on.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp
// The user-wide .claude folder an install writes into: a folder of the test's own, never the real ~/.claude.
process.env.CLAUDE_HOME = path.join(tmp, 'claude-home')
const PUBLIC = 'devbox.example-tailnet.ts.net'
const PUBLIC_ORIGIN = `https://${PUBLIC}`
process.env.PUBLIC_ORIGIN = PUBLIC_ORIGIN
const LOCAL_ORIGIN = 'http://localhost:47100'
/** The session cookie of the board on 47100 (credentials.ts sessionCookieName). */
const COOKIE = 'board_session_47100'

/** What `tailscale serve` adds to a request from a tailnet user. */
const SERVE = {
  'x-forwarded-for': '100.101.102.103',
  'x-forwarded-host': PUBLIC,
  'x-forwarded-proto': 'https',
  'tailscale-user-login': 'someone@example.com',
}

type Via = 'host' | 'tailnet' | 'lan'

let serve: (request: Request) => Promise<Response>
let dbm: typeof import('#/db')
let hashSecret: typeof import('./credentials').hashSecret
let safeNext: typeof import('./authPages').safeNext

beforeAll(async () => {
  const { admit, rememberActor } = await import('./auth')
  const { signInPage } = await import('./authPages')
  safeNext = (await import('./authPages')).safeNext
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  dbm = await import('#/db')
  hashSecret = (await import('./credentials')).hashSecret
  const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
    api.handle(request, actor),
  )
  serve = async (request) => {
    const { pathname } = new URL(request.url)
    const admission = await admit(request, pathname)
    if (admission.kind === 'refuse') return admission.response
    if (admission.kind === 'page') return signInPage(request, pathname, admission.site)
    if (admission.kind === 'actor') rememberActor(request, admission.caller)
    return handle({ request, actor: admission.kind === 'actor' ? admission.actor : 'unknown' })
  }
  // The human the board saw before it had sign-in of its own: setup offers that name.
  dbm.db
    .insert(dbm.schema.actors)
    .values({ name: 'enrique', kind: 'human', lastSeenAt: '2026-09-01T00:00:00.000Z' })
    .run()
})
afterEach(() => vi.useRealTimers())

interface Send {
  via?: Via
  headers?: Record<string, string>
  body?: unknown
  cookie?: string
  token?: string
  html?: boolean
}

/** A request as it reaches the board: straight on this machine, through `tailscale serve`, or from the LAN. */
function send(method: string, target: string, o: Send = {}): Promise<Response> {
  const via = o.via ?? 'host'
  const headers: Record<string, string> = {
    host: via === 'tailnet' ? PUBLIC : 'localhost:47100',
    accept: o.html ? 'text/html' : 'application/json',
    ...(via === 'tailnet' ? SERVE : {}),
    ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(o.cookie ? { cookie: `theme=dark; ${COOKIE}=${o.cookie}` } : {}),
    ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
    ...o.headers,
  }
  const request = new Request(`http://${headers.host}${target}`, {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  })
  // How srvx's Node request carries the connection the request came on.
  const remoteAddress = via === 'lan' ? '192.168.1.20' : '127.0.0.1'
  return serve(Object.assign(request, { runtime: { node: { req: { socket: { remoteAddress } } } } }))
}

const json = async <T = any>(res: Response | Promise<Response>): Promise<T> => (await res).json() as T

/** The session cookie a response sets, its value and attributes. */
function setCookie(res: Response) {
  const header = res.headers.get('set-cookie') ?? ''
  const value = new RegExp(`^${COOKIE}=([^;]*)`).exec(header)?.[1] ?? null
  return { header, value }
}

const count = (table: 'account' | 'passkeys' | 'sessions') =>
  (dbm.db.$client.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n

let host = new SoftAuthenticator()
const phone = new SoftAuthenticator()

/** Creation options of the board's shape for a passkey it never asked for. */
const strayOptions = (rpId = 'localhost') => ({
  challenge: 'c3RyYXk',
  rp: { id: rpId, name: 'x' },
  user: { id: 'AAAA', name: 'x', displayName: 'x' },
  pubKeyCredParams: [],
})
let hostSession = ''

/** Setup on this machine with `authenticator`: the options, the new passkey, the verify. */
async function setup(authenticator: SoftAuthenticator, name = 'Enrique', o: Send = {}) {
  const options = await send('POST', '/api/auth/setup/options', { ...o, body: { name } })
  if (!options.ok) return options
  const response = authenticator.register(await options.json(), LOCAL_ORIGIN)
  return send('POST', '/api/auth/setup/verify', { ...o, body: { device: 'Desktop', response } })
}

/** Signs in with `authenticator` on the origin `via` reaches, the browser being on `origin`. */
async function login(authenticator: SoftAuthenticator, via: Via, origin: string, credentialId?: string) {
  const options = await json(send('POST', '/api/auth/login/options', { via, body: {} }))
  const response = authenticator.assert(options, origin, credentialId)
  return send('POST', '/api/auth/login/verify', { via, body: { response } })
}

describe('first boot: no account yet', () => {
  it('sends a page to /setup and refuses every other page and call, but /api/health and setup', async () => {
    for (const target of ['/', '/projects/1', '/settings']) {
      const res = await send('GET', target, { html: true })
      expect(res.status, target).toBe(302)
      expect(res.headers.get('location')).toBe('/setup')
    }
    for (const target of ['/api/projects', '/api/me', '/api/actors']) {
      const res = await send('GET', target)
      expect(res.status, target).toBe(409)
      expect(await res.json()).toEqual({ error: expect.stringMatching(/^setup required/), code: 'setup' })
    }
    // A seeded agent token does not get in before the account exists either.
    dbm.db
      .insert(dbm.schema.agentTokens)
      .values({ tokenHash: hashSecret('early-token'), name: 'early', expiresAt: '2099-01-01T00:00:00.000Z' })
      .run()
    expect((await send('GET', '/api/projects', { token: 'early-token' })).status).toBe(409)
    // Signing out too: there is nothing to sign out of yet.
    const out = await send('POST', '/api/auth/logout', { cookie: 'made-up', body: {} })
    expect(out.status).toBe(409)
    expect(await out.json()).toEqual({ error: expect.stringMatching(/^setup required/), code: 'setup' })
    expect(out.headers.get('set-cookie')).toBeNull()
    expect(await json(send('GET', '/api/health'))).toEqual({ ok: true })
    // Through the tailnet the same, and /api/health is not open there.
    expect((await send('GET', '/', { via: 'tailnet', html: true })).headers.get('location')).toBe('/setup')
    expect((await send('GET', '/api/health', { via: 'tailnet' })).status).toBe(409)
    // The login page has nothing to sign in to yet.
    expect((await send('GET', '/login', { html: true })).headers.get('location')).toBe('/setup')
  })

  it('offers setup on the host, with the name the board knew the human by', async () => {
    const res = await send('GET', '/setup', { html: true })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('data-flow="setup"')
    expect(html).toMatch(/id="name"[^>]*value="enrique"/)
    // On 127.0.0.1 the page moves to localhost, where WebAuthn works.
    const ip = await send('GET', '/setup', { html: true, headers: { host: '127.0.0.1:47100' } })
    expect(ip.status).toBe(302)
    expect(ip.headers.get('location')).toBe(`${LOCAL_ORIGIN}/setup`)
  })

  it('says to finish setup on the host through the tailnet, and its endpoints refuse with 403', async () => {
    const page = await send('GET', '/setup', { via: 'tailnet', html: true })
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('Finish setup on the host')
    expect(html).not.toContain('data-flow="setup"')
    const asked: Send[] = [
      { via: 'tailnet' },
      // Forwarded headers on a loopback Host are the entrance too.
      { headers: { 'x-forwarded-for': '100.101.102.103' } },
      // From another machine on the LAN, with a localhost Host: not this machine.
      { via: 'lan' },
    ]
    for (const o of asked) {
      for (const step of ['options', 'verify']) {
        const res = await send('POST', `/api/auth/setup/${step}`, { ...o, body: { name: 'x', device: 'x' } })
        expect(res.status, `${JSON.stringify(o)} ${step}`).toBe(403)
        expect((await res.json()).error).toMatch(/setup is done on the host/)
      }
      // A full ceremony from there: refused, nothing stored.
      expect((await setup(new SoftAuthenticator(), 'Mallory', o)).status).toBe(403)
    }
    expect(count('account')).toBe(0)
    expect(count('passkeys')).toBe(0)
  })
})

describe('the sign-in pages speak the language of the request', () => {
  const asked = async (target: string, headers: Record<string, string> = {}, via: Via = 'host') =>
    (await send('GET', target, { html: true, via, headers })).text()

  it('draws the setup page in English by default, and in Spanish by Accept-Language or the lang cookie', async () => {
    const en = await asked('/setup')
    expect(en).toContain('<html lang="en">')
    expect(en).toContain('<title>Set up · CrossBoard</title>')
    expect(en).toContain('Create passkey')
    expect(en).toMatch(/id="device"[^>]*value="This computer"/)
    expect(en).toContain('"noPasskeys":"This browser cannot use passkeys here."')
    const variants: Record<string, string>[] = [
      { 'accept-language': 'es-MX,es;q=0.9,en;q=0.8' },
      { cookie: 'theme=dark; lang=es' },
    ]
    for (const headers of variants) {
      const es = await asked('/setup', headers)
      expect(es).toContain('<html lang="es">')
      expect(es).toContain('<title>Configuración · CrossBoard</title>')
      expect(es).toContain('Crear passkey')
      expect(es).toMatch(/id="device"[^>]*value="Este equipo"/)
      expect(es).toContain('Este navegador no puede usar passkeys aquí.')
      expect(es).not.toContain('Create passkey')
      // The flow's own attributes do not change with the language.
      expect(es).toContain('data-flow="setup"')
    }
    // The cookie wins over the header; a language that is not offered falls to English.
    expect(await asked('/setup', { cookie: 'lang=en', 'accept-language': 'es' })).toContain(
      '<html lang="en">',
    )
    const arabic = await asked('/setup', { 'accept-language': 'ar-EG,ar;q=0.9' })
    expect(arabic).toContain('<html lang="en">')
    expect(arabic).toContain('Create passkey')
    expect(await asked('/setup', { cookie: 'lang=ar' })).toContain('<html lang="en">')
  })

  it('translates the host-only notice and keeps the address in it', async () => {
    const es = await asked('/setup', { 'accept-language': 'es' }, 'tailnet')
    expect(es).toContain('<html lang="es">')
    expect(es).toContain('Termina la configuración en el host')
    expect(es).toContain('<code>http://localhost:47100/setup</code>')
  })

  it('puts the texts for the page script in an inert JSON block that cannot end the script', async () => {
    const html = await asked('/setup', { 'accept-language': 'es' })
    const block = /<script type="application\/json" id="texts">([^]*?)<\/script>/.exec(html)?.[1] ?? ''
    expect(Object.keys(JSON.parse(block)).sort()).toEqual(['noPasskeys', 'promptClosed'])
    expect(block).not.toContain('<')
  })
})

describe('the look of the sign-in pages', () => {
  const setup = async () => (await send('GET', '/setup', { html: true })).text()
  const startIn = (look: string) =>
    dbm.db.$client
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('defaultLook', ?)")
      .run(JSON.stringify(look))

  it('is the toy one on a new board, from the HTML itself', async () => {
    expect(await setup()).toContain('<body data-toy>')
  })

  it('is the plain one on a board that was in use before, and for a browser that picked it', async () => {
    startIn('plain')
    try {
      expect(await setup()).toMatch(/<body>\s*<script>/)
    } finally {
      startIn('toy')
    }
    expect(await setup()).toContain('(look === "plain") delete document.body.dataset.toy')
  })
})

describe('a broken value for the look a board starts in', () => {
  it('reads as the plain look, and the page is still drawn', async () => {
    const { boardLook } = await import('./boardLook')
    const store = (value: string) =>
      dbm.db.$client
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('defaultLook', ?)")
        .run(value)
    try {
      for (const value of ['toy', '', '"x"', 'null']) {
        store(value)
        expect(boardLook(), value).toBe('plain')
      }
      expect((await send('GET', '/setup', { html: true })).status).toBe(200)
    } finally {
      store('"toy"')
    }
    expect(boardLook()).toBe('toy')
  })
})

describe('setup on the host', () => {
  it('creates the account and its first passkey on localhost, once, and signs this browser in', async () => {
    // Two setups at once, both past their options: one creates the account, the other stores nothing.
    const rival = new SoftAuthenticator()
    const verify = async (auth: SoftAuthenticator, name: string) => {
      const options = await json(send('POST', '/api/auth/setup/options', { body: { name } }))
      return () =>
        send('POST', '/api/auth/setup/verify', {
          body: { device: 'Desktop', response: auth.register(options, LOCAL_ORIGIN) },
        })
    }
    const both = [await verify(host, 'Enrique'), await verify(rival, 'Enrique')]
    const [a, b] = await Promise.all(both.map((go) => go()))
    expect([a!.status, b!.status].sort()).toEqual([200, 409])
    const res = a!.status === 200 ? a! : b!
    if (res === b) host = rival
    expect(count('account')).toBe(1)
    expect(count('passkeys')).toBe(1)
    expect(count('sessions')).toBe(1)
    const cookie = setCookie(res)
    expect(cookie.value).toMatch(/^[\w-]{43}$/)
    expect(cookie.header).toMatch(/; Path=\//)
    expect(cookie.header).toMatch(/; HttpOnly/)
    expect(cookie.header).toMatch(/; SameSite=Lax/)
    // Plain http on localhost: not Secure. About 90 days.
    expect(cookie.header).not.toMatch(/Secure/)
    expect(Number(/Max-Age=(\d+)/.exec(cookie.header)![1])).toBeGreaterThan(89 * 86_400)
    hostSession = cookie.value!
    expect(await json(send('GET', '/api/me', { cookie: hostSession }))).toMatchObject({
      actor: 'Enrique',
      agent: false,
    })
    const passkey = dbm.db.select().from(dbm.schema.passkeys).get()!
    expect(passkey).toMatchObject({
      rpId: 'localhost',
      name: 'Desktop',
      credentialId: [...host.passkeys.keys()][0],
    })
    // The cookie is kept as its hash only.
    expect(dbm.db.select().from(dbm.schema.sessions).get()!.tokenHash).toBe(hashSecret(hostSession))
  })

  it('is refused for good once the account exists, storing nothing', async () => {
    const options = await send('POST', '/api/auth/setup/options', { body: { name: 'Again' } })
    expect(options.status).toBe(409)
    const late = await send('POST', '/api/auth/setup/verify', {
      body: { device: 'Other', response: new SoftAuthenticator().register(strayOptions(), LOCAL_ORIGIN) },
    })
    expect(late.status).toBe(409)
    expect(setCookie(late).value).toBeNull()
    expect(count('account')).toBe(1)
    expect(count('passkeys')).toBe(1)
    expect(count('sessions')).toBe(1)
    expect((await send('GET', '/setup', { html: true })).headers.get('location')).toBe('/login')
  })
})

describe('signing in on this machine', () => {
  it('sends a page without a session to its own /login, with the page to come back to', async () => {
    const res = await send('GET', '/projects/1?x=1', { html: true })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?next=%2Fprojects%2F1%3Fx%3D1')
    expect((await send('GET', '/', { html: true })).headers.get('location')).toBe('/login?next=%2F')
    // An API call gets 401 JSON, and so does a cookie the board never gave.
    for (const cookie of [undefined, 'made-up'])
      expect(await (await send('GET', '/api/projects', { cookie })).json()).toEqual({ error: 'sign in' })
  })

  it('draws the login page in Spanish by Accept-Language, escaping the account name in either language', async () => {
    const es = await (
      await send('GET', '/login', { html: true, headers: { 'accept-language': 'es' } })
    ).text()
    expect(es).toContain('<html lang="es">')
    expect(es).toContain('<title>Iniciar sesión · CrossBoard</title>')
    expect(es).toContain(
      'Te damos la bienvenida de nuevo, Enrique. Inicia sesión con una passkey de esta máquina.',
    )
    expect(es).toContain('Iniciar sesión con una passkey')
    const en = await (await send('GET', '/login', { html: true })).text()
    expect(en).toContain('<html lang="en">')
    expect(en).toContain('Welcome back, Enrique. Sign in with a passkey of this machine.')
  })

  it('serves the login page, coming back only to a path of this origin', async () => {
    const page = await (await send('GET', '/login?next=%2Fprojects%2F1', { html: true })).text()
    expect(page).toContain('data-flow="login"')
    expect(page).toContain('data-next="/projects/1"')
    for (const next of ['//evil.example/x', 'https://evil.example', '/\\evil.example'])
      expect(
        await (await send('GET', `/login?next=${encodeURIComponent(next)}`, { html: true })).text(),
      ).toContain('data-next="/"')
    // Signed in already: straight on.
    const on = await send('GET', '/login?next=%2Fsettings', { html: true, cookie: hostSession })
    expect(on.headers.get('location')).toBe('/settings')
  })

  it('never sends the browser to another site with a tab, a line break or a dot segment in next', async () => {
    // The URL parser drops tabs and line breaks: `/<tab>/evil.example/x` is `//evil.example/x`.
    for (const next of [
      '/%09/evil.example/x',
      '/%0A/evil.example',
      '/%0D/evil.example',
      '/%2E//evil.example',
    ]) {
      const on = await send('GET', `/login?next=${next}`, { html: true, cookie: hostSession })
      expect(on.status, next).toBe(302)
      expect(on.headers.get('location'), next).toBe('/')
      const page = await (await send('GET', `/login?next=${next}`, { html: true })).text()
      expect(page, next).toContain('data-next="/"')
    }
  })

  it('keeps a path of this origin for next, and nothing else', () => {
    expect(safeNext('/settings?x=1#y')).toBe('/settings?x=1#y')
    expect(safeNext('/projects/1')).toBe('/projects/1')
    // Percent-encoded where a Location header needs it, still the same path.
    expect(safeNext('/projects/ü')).toBe('/projects/%C3%BC')
    // Still encoded as it came: a path segment called `%09`, on this origin.
    expect(safeNext('/%09/evil.example')).toBe('/%09/evil.example')
    for (const next of [
      null,
      '',
      'settings',
      'https://evil.example',
      'javascript:alert(1)',
      '//evil.example/x',
      '/\\evil.example',
      '/\\/evil.example',
      '\\\\evil.example',
      '/\t/evil.example/x',
      '/\n/evil.example',
      '/\r/evil.example',
      '\t//evil.example',
      '/./\\evil.example',
      '/.//evil.example',
      '/..//evil.example',
      '/\u0000/evil.example',
      '/\u00a0/evil.example',
      '/settings?q=a b',
    ])
      expect(safeNext(next), JSON.stringify(next)).toBe('/')
  })

  it('signs in with the passkey, and signing out ends the session on the server', async () => {
    const res = await login(host, 'host', LOCAL_ORIGIN)
    expect(res.status).toBe(200)
    const session = setCookie(res).value!
    expect(session).not.toBe(hostSession)
    expect(await json(send('GET', '/api/me', { cookie: session }))).toMatchObject({
      actor: 'Enrique',
      agent: false,
    })
    const out = await send('POST', '/api/auth/logout', { cookie: session, body: {} })
    expect(out.status).toBe(200)
    expect(out.headers.get('set-cookie')).toMatch(new RegExp(`^${COOKIE}=; Path=/; Max-Age=0`))
    // What the browser kept of the board goes with the session.
    expect(out.headers.get('clear-site-data')).toBe('"cache"')
    expect((await send('GET', '/api/me', { cookie: session })).status).toBe(401)
    // A browser whose session ended elsewhere comes to the login page with its cookie: the same there, once.
    const later = await send('GET', '/login', { cookie: session, html: true })
    expect(later.status).toBe(200)
    expect(later.headers.get('clear-site-data')).toBe('"cache"')
    expect(later.headers.get('set-cookie')).toMatch(new RegExp(`^${COOKIE}=; Path=/; Max-Age=0`))
    expect((await send('GET', '/login', { html: true })).headers.get('clear-site-data')).toBeNull()
    expect(
      dbm.db.$client.prepare('select 1 from sessions where token_hash = ?').get(hashSecret(session)),
    ).toBeUndefined()
    // The counter moved: the same assertion again would be a replay.
    expect(dbm.db.select().from(dbm.schema.passkeys).get()!.counter).toBe(1)
  })

  it('refuses an assertion for another origin, a replayed challenge, and a passkey it does not know', async () => {
    // The browser on another origin (a page on another port) signing for localhost.
    expect((await login(host, 'host', 'http://localhost:47101')).status).toBe(401)
    expect((await login(host, 'host', 'https://evil.example')).status).toBe(401)
    // A challenge is used once.
    const options = await json(send('POST', '/api/auth/login/options', { body: {} }))
    const response = host.assert(options, LOCAL_ORIGIN)
    expect((await send('POST', '/api/auth/login/verify', { body: { response } })).status).toBe(200)
    const again = await send('POST', '/api/auth/login/verify', {
      body: { response: host.assert(options, LOCAL_ORIGIN) },
    })
    expect(again.status).toBe(401)
    expect(setCookie(again).value).toBeNull()
    // A passkey the board never enrolled.
    const stranger = new SoftAuthenticator()
    stranger.register(strayOptions(), LOCAL_ORIGIN)
    const unknown = await login(stranger, 'host', LOCAL_ORIGIN)
    expect(unknown.status).toBe(401)
    expect((await unknown.json()).error).toMatch(/not known/)
  })

  it('ends a session after its 90 days', async () => {
    const session = setCookie(await login(host, 'host', LOCAL_ORIGIN)).value!
    expect((await send('GET', '/api/me', { cookie: session })).status).toBe(200)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 91 * 86_400_000)
    expect((await send('GET', '/api/me', { cookie: session })).status).toBe(401)
  })
})

describe('another device, through the tailnet entrance', () => {
  let agentToken = ''
  beforeAll(() => {
    agentToken = 'agent-token-claude'
    dbm.db
      .insert(dbm.schema.agentTokens)
      .values({ tokenHash: hashSecret(agentToken), name: 'claude', expiresAt: '2099-01-01T00:00:00.000Z' })
      .run()
  })

  const makeLink = (o: Send) => send('POST', '/api/auth/enrol-links', { ...o, body: {} })

  it('gets its one-time link from the signed-in human only', async () => {
    expect((await makeLink({})).status).toBe(401)
    const agent = await makeLink({ token: agentToken })
    expect(agent.status).toBe(403)
    expect(count('passkeys')).toBe(1)
    const res = await makeLink({ cookie: hostSession })
    expect(res.status).toBe(201)
    const { links, expiresAt } = await res.json()
    expect(links).toEqual([
      {
        where: 'tailnet',
        url: expect.stringMatching(new RegExp(`^${PUBLIC_ORIGIN}/enroll\\?code=[\\w-]{43}$`)),
      },
      {
        where: 'this machine',
        url: expect.stringMatching(new RegExp(`^${LOCAL_ORIGIN}/enroll\\?code=[\\w-]{43}$`)),
      },
    ])
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000)
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000)
  })

  /** Enrols `authenticator` with the code of a new link, the browser on `origin`, through `via`. */
  async function enrol(
    authenticator: SoftAuthenticator,
    code: string,
    via: Via = 'tailnet',
    origin = PUBLIC_ORIGIN,
  ) {
    const options = await send('POST', '/api/auth/enrol/options', { via, body: { code } })
    if (!options.ok) return options
    const response = authenticator.register(await options.json(), origin)
    return send('POST', '/api/auth/enrol/verify', { via, body: { code, device: 'Phone', response } })
  }
  const newCode = async () =>
    new URL((await json(makeLink({ cookie: hostSession }))).links[0].url).searchParams.get('code')!

  it('draws the enroll page in Spanish or English, with the link and the placeholder of the language', async () => {
    const code = await newCode()
    const es = await (
      await send('GET', `/enroll?code=${code}`, {
        via: 'tailnet',
        html: true,
        headers: { cookie: 'lang=es' },
      })
    ).text()
    expect(es).toContain('<html lang="es">')
    expect(es).toContain('placeholder="Teléfono, tablet…"')
    expect(es).toContain('Crea una passkey para Enrique en este dispositivo.')
    expect(es).toContain(`data-code="${code}"`)
    const en = await (await send('GET', `/enroll?code=${code}`, { via: 'tailnet', html: true })).text()
    expect(en).toContain('placeholder="Phone, laptop…"')
    const bare = await (
      await send('GET', '/enroll', { via: 'tailnet', html: true, headers: { 'accept-language': 'es' } })
    ).text()
    expect(bare).toContain('Esta página necesita un enlace del tablero')
  })

  it('enrols a passkey on the public RP ID with the link, once, and signs it in with a Secure cookie', async () => {
    const code = await newCode()
    const page = await (await send('GET', `/enroll?code=${code}`, { via: 'tailnet', html: true })).text()
    expect(page).toContain('data-flow="enrol"')
    const res = await enrol(phone, code)
    expect(res.status).toBe(200)
    const cookie = setCookie(res)
    expect(cookie.header).toMatch(/; HttpOnly/)
    expect(cookie.header).toMatch(/; SameSite=Lax/)
    expect(cookie.header).toMatch(/; Secure/)
    expect(await json(send('GET', '/api/me', { via: 'tailnet', cookie: cookie.value! }))).toMatchObject({
      actor: 'Enrique',
      agent: false,
    })
    expect(
      dbm.db
        .select()
        .from(dbm.schema.passkeys)
        .all()
        .map((p) => [p.rpId, p.name]),
    ).toEqual([
      ['localhost', 'Desktop'],
      [PUBLIC, 'Phone'],
    ])
    // The same link again: refused, at the options and at the verify.
    const second = await enrol(new SoftAuthenticator(), code)
    expect(second.status).toBe(403)
    expect((await second.json()).error).toMatch(/used or expired/)
    expect(count('passkeys')).toBe(2)
  })

  it('refuses a link used between its options and its verify', async () => {
    const code = await newCode()
    const a = new SoftAuthenticator()
    const b = new SoftAuthenticator()
    const optionsA = await json(send('POST', '/api/auth/enrol/options', { via: 'tailnet', body: { code } }))
    const optionsB = await json(send('POST', '/api/auth/enrol/options', { via: 'tailnet', body: { code } }))
    const verify = (auth: SoftAuthenticator, options: any) =>
      send('POST', '/api/auth/enrol/verify', {
        via: 'tailnet',
        body: { code, device: 'Tablet', response: auth.register(options, PUBLIC_ORIGIN) },
      })
    expect((await verify(a, optionsA)).status).toBe(200)
    expect((await verify(b, optionsB)).status).toBe(403)
    expect(count('passkeys')).toBe(3)
  })

  it('refuses an expired link', async () => {
    const code = await newCode()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 16 * 60_000)
    const res = await enrol(new SoftAuthenticator(), code)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatch(/used or expired/)
  })

  it('never takes a passkey or a session of one origin on the other', async () => {
    // The phone's passkey (public RP ID) on localhost, and the host's (localhost) through the tailnet.
    expect((await login(phone, 'host', LOCAL_ORIGIN, [...phone.passkeys.keys()][0])).status).toBe(401)
    expect((await login(host, 'tailnet', PUBLIC_ORIGIN, [...host.passkeys.keys()][0])).status).toBe(401)
    // The right passkey, with the browser on the wrong origin.
    expect((await login(phone, 'tailnet', LOCAL_ORIGIN)).status).toBe(401)
    expect((await login(phone, 'tailnet', 'https://evil.example')).status).toBe(401)
    // A passkey made for the RP ID of the other origin, offered at enrolment.
    const code = await newCode()
    const options = await json(send('POST', '/api/auth/enrol/options', { via: 'tailnet', body: { code } }))
    const wrongRp = new SoftAuthenticator().register(
      { ...options, rp: { ...options.rp, id: 'localhost' } },
      PUBLIC_ORIGIN,
    )
    expect(
      (
        await send('POST', '/api/auth/enrol/verify', {
          via: 'tailnet',
          body: { code, device: 'x', response: wrongRp },
        })
      ).status,
    ).toBe(400)
    // Sessions: the phone's works through the tailnet only, the host's on localhost only.
    const phoneSession = setCookie(await login(phone, 'tailnet', PUBLIC_ORIGIN)).value!
    expect((await send('GET', '/api/me', { via: 'tailnet', cookie: phoneSession })).status).toBe(200)
    expect((await send('GET', '/api/me', { cookie: phoneSession })).status).toBe(401)
    expect((await send('GET', '/api/me', { via: 'tailnet', cookie: hostSession })).status).toBe(401)
    expect((await send('GET', '/api/me', { cookie: hostSession })).status).toBe(200)
    // Through the tailnet a page without a session goes to the board's own login there.
    const page = await send('GET', '/projects/1', { via: 'tailnet', html: true })
    expect(page.headers.get('location')).toBe('/login?next=%2Fprojects%2F1')
  })
})

describe('agent tokens', () => {
  const seed = (
    name: string,
    token: string,
    extra: Partial<typeof import('#/db/schema').agentTokens.$inferInsert> = {},
  ) =>
    dbm.db
      .insert(dbm.schema.agentTokens)
      .values({ tokenHash: hashSecret(token), name, expiresAt: '2099-01-01T00:00:00.000Z', ...extra })
      .run()

  it('signs an agent in by its token, named after it, on REST and /api/mcp, on both origins', async () => {
    seed('codex', 'token-of-codex')
    for (const via of ['host', 'tailnet'] as const)
      expect(await json(send('GET', '/api/me', { via, token: 'token-of-codex' }))).toMatchObject({
        actor: 'codex',
        agent: true,
      })
    const mcp = await send('POST', '/api/mcp', {
      token: 'token-of-codex',
      headers: { accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } },
    })
    expect(mcp.status).toBe(200)
    expect(JSON.parse((await mcp.json()).result.content[0].text)).toEqual({
      actor: 'codex',
      name: 'codex',
      role: 'worker',
      parent: '',
      token: 'codex',
    })
    expect(
      (await send('POST', '/api/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status,
    ).toBe(401)
    // Its last use is kept.
    expect(
      dbm.db
        .select()
        .from(dbm.schema.agentTokens)
        .all()
        .find((t) => t.name === 'codex')!.lastUsedAt,
    ).not.toBeNull()
  })

  it('refuses an unknown, revoked or expired token with 401, whatever cookie comes with it', async () => {
    seed('revoked', 'token-revoked', { revokedAt: '2026-10-01T00:00:00.000Z' })
    seed('expired', 'token-expired', { expiresAt: '2026-01-01T00:00:00.000Z' })
    for (const token of ['garbage', 'token-revoked', 'token-expired']) {
      const res = await send('GET', '/api/me', { token, cookie: hostSession })
      expect(res.status, token).toBe(401)
      expect(await res.json()).toEqual({ error: 'sign in' })
    }
    expect((await send('GET', '/api/me', { headers: { authorization: 'Bearer' } })).status).toBe(401)
  })

  it('refuses a bare Bearer with 401 even with a valid session cookie, on REST and /api/mcp', async () => {
    expect((await send('GET', '/api/me', { cookie: hostSession })).status).toBe(200)
    for (const authorization of ['Bearer', 'bearer', 'BEARER ', 'Bearer\t']) {
      const me = await send('GET', '/api/me', { cookie: hostSession, headers: { authorization } })
      expect(me.status, authorization).toBe(401)
      const mcp = await send('POST', '/api/mcp', {
        cookie: hostSession,
        headers: { authorization, accept: 'application/json, text/event-stream' },
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } },
      })
      expect(mcp.status, authorization).toBe(401)
    }
  })

  it('keeps no token in plain text', () => {
    const columns = (
      dbm.db.$client.prepare('pragma table_info(agent_tokens)').all() as { name: string }[]
    ).map((c) => c.name)
    expect(columns).toEqual([
      'id',
      'token_hash',
      'name',
      'createdAt',
      'last_used_at',
      'expires_at',
      'revoked_at',
      'role',
    ])
    const rows = dbm.db.$client.prepare('select * from agent_tokens').all() as Record<string, unknown>[]
    for (const row of rows) expect(JSON.stringify(row)).not.toMatch(/token-of-codex|agent-token-claude/)
  })
})

describe('the agent tokens the board issues', () => {
  const DAY = 86_400_000
  const mint = (o: Send, name: unknown = 'claude') =>
    send('POST', '/api/agent-tokens', { ...o, body: { name } })

  it('are made by the signed-in human only, the token itself in that answer alone', async () => {
    expect((await mint({})).status).toBe(401)
    const agent = await mint({ token: 'agent-token-claude' })
    expect(agent.status).toBe(403)
    expect(await agent.json()).toEqual({ error: 'only the human makes agent tokens' })
    const before = dbm.db.select().from(dbm.schema.agentTokens).all().length

    const res = await mint({ cookie: hostSession }, ' opencode ')
    expect(res.status).toBe(201)
    const made = await res.json()
    expect(made).toEqual({
      id: expect.any(Number),
      name: 'opencode',
      token: expect.stringMatching(/^[\w-]{43}$/),
      // Connect an agent's token is the one that runs and delegates: an orchestrator unless asked otherwise.
      role: 'orchestrator',
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
    })
    expect(dbm.db.select().from(dbm.schema.agentTokens).all().length).toBe(before + 1)
    // The board keeps its hash only, and the token signs that agent in.
    expect(JSON.stringify(dbm.db.$client.prepare('select * from agent_tokens').all())).not.toContain(
      made.token,
    )
    expect(await json(send('GET', '/api/me', { token: made.token }))).toMatchObject({
      actor: 'opencode',
      agent: true,
    })
    // What the install lines download, with it.
    for (const target of ['/api/agent-setup/skill?client=opencode', '/api/agent-setup/review-skills'])
      expect((await send('GET', target, { token: made.token })).status, target).toBe(200)
    // Each press makes another one.
    const again = await json(mint({ cookie: hostSession }, 'opencode'))
    expect(again.token).not.toBe(made.token)
  })

  it("takes a name that can be an agent's on the board, never the human's", async () => {
    for (const name of ['', '   ', 'two words', '-dash', 'a/b', 'x'.repeat(41), 7, null]) {
      const res = await mint({ cookie: hostSession }, name)
      expect(res.status, JSON.stringify(name)).toBe(400)
    }
    for (const name of ['Enrique', 'enrique']) {
      const res = await mint({ cookie: hostSession }, name)
      expect(res.status, name).toBe(409)
      expect((await res.json()).error).toMatch(/human's name/)
    }
    expect((await mint({ cookie: hostSession }, 'review-bot_2.x')).status).toBe(201)
  })

  it("refuses the account's name in any case, with no other human known to the board", async () => {
    const { actors } = dbm.schema
    const { eq } = await import('drizzle-orm')
    const humans = dbm.db.select().from(actors).where(eq(actors.kind, 'human')).all()
    dbm.db.delete(actors).where(eq(actors.kind, 'human')).run()
    try {
      expect(dbm.db.select().from(actors).where(eq(actors.kind, 'human')).all()).toEqual([])
      for (const name of ['ENRIQUE', 'enrique', 'eNrIqUe', 'Enrique']) {
        const res = await mint({ cookie: hostSession }, name)
        expect(res.status, name).toBe(409)
        expect((await res.json()).error).toMatch(/human's name/)
      }
    } finally {
      if (humans.length) dbm.db.insert(actors).values(humans).onConflictDoNothing().run()
    }
  })

  it("expires a year after it is made, outliving the human's session", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const made = await json(mint({ cookie: hostSession }, 'codex'))
    expect(Date.parse(made.expiresAt) - Date.parse(made.createdAt)).toBe(365 * DAY)
    vi.setSystemTime(Date.now() + 91 * DAY)
    // The session the token was made with is over; the token is not.
    expect((await send('GET', '/api/me', { cookie: hostSession })).status).toBe(401)
    expect((await send('GET', '/api/me', { token: made.token })).status).toBe(200)
    vi.setSystemTime(Date.parse(made.expiresAt) - 60_000)
    expect((await send('GET', '/api/me', { token: made.token })).status).toBe(200)
    vi.setSystemTime(Date.parse(made.expiresAt) + 1)
    expect((await send('GET', '/api/me', { token: made.token })).status).toBe(401)
  })

  it('lists name, made, last used and expiry, never a token, and Revoke ends one at its next request', async () => {
    for (const o of [{}, { token: 'agent-token-claude' }]) {
      expect((await send('GET', '/api/agent-tokens', o)).status).toBe(o.token ? 403 : 401)
      expect((await send('DELETE', '/api/agent-tokens/1', o)).status).toBe(o.token ? 403 : 401)
    }
    const made = await json(mint({ cookie: hostSession }, 'revokee'))
    await send('GET', '/api/me', { token: made.token })
    const list = await json<any[]>(send('GET', '/api/agent-tokens', { cookie: hostSession }))
    const row = list.find((t) => t.id === made.id)
    expect(row).toEqual({
      id: made.id,
      name: 'revokee',
      createdAt: made.createdAt,
      lastUsedAt: expect.any(String),
      expiresAt: made.expiresAt,
      role: 'orchestrator',
    })
    for (const t of list) expect(Object.keys(t).sort()).toEqual(Object.keys(row).sort())
    expect(JSON.stringify(list)).not.toContain(made.token)
    expect(JSON.stringify(list)).not.toMatch(/hash/i)

    expect((await send('DELETE', `/api/agent-tokens/${made.id}`, { cookie: hostSession })).status).toBe(204)
    const res = await send('GET', '/api/me', { token: made.token })
    expect(res.status).toBe(401)
    expect(
      (await json<any[]>(send('GET', '/api/agent-tokens', { cookie: hostSession }))).map((t) => t.id),
    ).not.toContain(made.id)
    expect((await send('DELETE', `/api/agent-tokens/${made.id}`, { cookie: hostSession })).status).toBe(404)
  })
})

describe('the devices section', () => {
  it('lists passkeys and sessions to the human only', async () => {
    for (const target of ['/api/auth/passkeys', '/api/auth/sessions']) {
      expect((await send('GET', target)).status).toBe(401)
      expect((await send('GET', target, { token: 'agent-token-claude' })).status).toBe(403)
    }
    const keys = await json<any[]>(send('GET', '/api/auth/passkeys', { cookie: hostSession }))
    expect(keys.map((k) => [k.name, k.rpId])).toEqual([
      ['Desktop', 'localhost'],
      ['Phone', PUBLIC],
      ['Tablet', PUBLIC],
    ])
    const sessions = await json<any[]>(send('GET', '/api/auth/sessions', { cookie: hostSession }))
    expect(sessions.filter((s) => s.current)).toEqual([
      expect.objectContaining({ passkey: 'Desktop', rpId: 'localhost', current: true }),
    ])
    expect(JSON.stringify(sessions)).not.toMatch(/token|hash/i)
  })

  it('revokes a passkey, ending its sessions at their next request', async () => {
    const phoneSession = setCookie(await login(phone, 'tailnet', PUBLIC_ORIGIN)).value!
    expect((await send('GET', '/api/me', { via: 'tailnet', cookie: phoneSession })).status).toBe(200)
    const phoneKey = (await json<any[]>(send('GET', '/api/auth/passkeys', { cookie: hostSession }))).find(
      (k) => k.name === 'Phone',
    )
    // Not by an agent, nor without a session.
    expect(
      (await send('DELETE', `/api/auth/passkeys/${phoneKey.id}`, { token: 'agent-token-claude' })).status,
    ).toBe(403)
    expect((await send('DELETE', `/api/auth/passkeys/${phoneKey.id}`)).status).toBe(401)
    const res = await send('DELETE', `/api/auth/passkeys/${phoneKey.id}`, {
      cookie: hostSession,
      headers: { origin: LOCAL_ORIGIN },
    })
    expect(res.status).toBe(204)
    expect((await send('GET', '/api/me', { via: 'tailnet', cookie: phoneSession })).status).toBe(401)
    // And the passkey signs in no more.
    expect((await login(phone, 'tailnet', PUBLIC_ORIGIN)).status).toBe(401)
  })

  it('never revokes the last passkey of this machine', async () => {
    const desktop = (await json<any[]>(send('GET', '/api/auth/passkeys', { cookie: hostSession }))).find(
      (k) => k.rpId === 'localhost',
    )
    const res = await send('DELETE', `/api/auth/passkeys/${desktop.id}`, { cookie: hostSession })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'last-passkey' })
    expect((await send('GET', '/api/me', { cookie: hostSession })).status).toBe(200)
  })

  it('ends one session', async () => {
    const other = setCookie(await login(host, 'host', LOCAL_ORIGIN)).value!
    const sessions = await json<any[]>(send('GET', '/api/auth/sessions', { cookie: other }))
    const mine = sessions.find((s) => s.current)
    expect((await send('DELETE', `/api/auth/sessions/${mine.id}`, { cookie: hostSession })).status).toBe(204)
    expect((await send('GET', '/api/me', { cookie: other })).status).toBe(401)
    expect((await send('GET', '/api/me', { cookie: hostSession })).status).toBe(200)
  })

  it('keeps its session cookie apart from a board on another port of localhost', async () => {
    // Browsers keep one cookie jar for every port of localhost: a copy of the board on 47101 names its
    // cookie for its port, so this board neither reads nor overwrites nor clears it.
    const res = await login(host, 'host', LOCAL_ORIGIN)
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^${COOKIE}=[^;]+;`))
    const session = setCookie(res).value!
    const other = { cookie: `board_session_47101=${session}` }
    expect((await send('GET', '/api/me', { headers: other })).status).toBe(401)
    expect((await send('GET', '/api/me', { headers: { cookie: `board_session=${session}` } })).status).toBe(
      401,
    )
    const out = await send('POST', '/api/auth/logout', {
      headers: { cookie: `board_session_47101=x; ${COOKIE}=${session}` },
      body: {},
    })
    expect(out.headers.get('set-cookie')).toMatch(new RegExp(`^${COOKIE}=; Path=/; Max-Age=0`))
    expect(out.headers.get('set-cookie')).not.toMatch(/board_session_47101/)
  })

  it('refuses a write with the session cookie from a page of another origin', async () => {
    const res = await send('POST', '/api/auth/enrol-links', {
      cookie: hostSession,
      headers: { origin: 'http://localhost:47101' },
      body: {},
    })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatch(/session cookie/)
  })
})

describe("agent roles: the human's call alone, bound to the token", () => {
  const mint = async (name: string, role?: string) =>
    json<{ id: number; token: string; role: string }>(
      send('POST', '/api/agent-tokens', { cookie: hostSession, body: { name, ...(role ? { role } : {}) } }),
    )
  const setRole = (id: number, role: unknown, o: Send = { cookie: hostSession }) =>
    send('PATCH', `/api/agent-tokens/${id}`, { ...o, body: { role } })
  const roleInDb = (id: number) =>
    dbm.db
      .select()
      .from(dbm.schema.agentTokens)
      .all()
      .find((t) => t.id === id)!.role
  const me = (token: string, headers: Record<string, string> = {}) =>
    json(send('GET', '/api/me', { token, headers }))
  const actors = () => json<any[]>(send('GET', '/api/actors', { cookie: hostSession }))
  /** A tool call over /api/mcp with the token: its parsed result, or `{error}` when the tool refused. */
  async function tool(token: string, name: string, args: Record<string, unknown>, headers = {}) {
    const res = await send('POST', '/api/mcp', {
      token,
      headers: { accept: 'application/json, text/event-stream', ...headers },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    })
    expect(res.status).toBe(200)
    const { result } = await res.json()
    const text = result.content[0].text
    return result.isError ? { error: text } : JSON.parse(text)
  }

  let orch: { id: number; token: string; role: string }
  let worker: { id: number; token: string; role: string }
  let projectId: number
  beforeAll(async () => {
    orch = await mint('orch')
    worker = await mint('wrk', 'worker')
    const res = await send('POST', '/api/projects', { cookie: hostSession, body: { name: 'roles' } })
    projectId = (await res.json()).id
  })

  it('makes a token an orchestrator by default, a worker when the human asks for one', async () => {
    // Connect an agent hands the human commands whose token runs and delegates: an orchestrator.
    expect(orch.role).toBe('orchestrator')
    expect(roleInDb(orch.id)).toBe('orchestrator')
    expect(await me(orch.token)).toMatchObject({
      actor: 'orch',
      agent: true,
      role: 'orchestrator',
      parent: '',
    })
    // A worker is still the human's to choose, at minting and with the switch.
    expect(worker.role).toBe('worker')
    expect(roleInDb(worker.id)).toBe('worker')
    expect(await me(worker.token)).toMatchObject({ actor: 'wrk', agent: true, role: 'worker', parent: '' })
    // No agent changes a role, its own included, nor makes a token: whatever it sends.
    for (const token of [orch.token, worker.token])
      for (const headers of [{}, { 'x-agent-name': `${token === orch.token ? 'orch' : 'wrk'}/x` }] as Record<
        string,
        string
      >[]) {
        for (const role of ['orchestrator', 'worker'])
          expect((await setRole(orch.id, role, { token, headers })).status).toBe(403)
        const refused = await setRole(orch.id, 'orchestrator', { token, headers })
        expect(await refused.json()).toEqual({ error: "only the human sets an agent token's role" })
        const made = await send('POST', '/api/agent-tokens', {
          token,
          headers,
          body: { name: 'x', role: 'orchestrator' },
        })
        expect(made.status).toBe(403)
      }
    expect((await setRole(orch.id, 'worker', {})).status).toBe(401)
    expect(roleInDb(orch.id)).toBe('orchestrator')
    expect(await me(orch.token)).toMatchObject({ role: 'orchestrator' })

    const res = await setRole(orch.id, 'orchestrator')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ id: orch.id, name: 'orch', role: 'orchestrator' })
    // The actor row shows it before the token's next request.
    expect((await actors()).find((a) => a.name === 'orch')).toEqual({
      name: 'orch',
      kind: 'agent',
      role: 'orchestrator',
      parent: '',
      lastSeenAt: expect.any(String),
    })
    expect(await me(orch.token)).toMatchObject({ actor: 'orch', role: 'orchestrator', parent: '' })
    const line = dbm.db
      .select()
      .from(dbm.schema.activity)
      .all()
      .find((a) => a.kind === 'agent-token' && a.text === 'made the agent token orch an orchestrator')
    expect(line).toMatchObject({ actor: 'Enrique', projectId: null })
    expect(
      (await json<any[]>(send('GET', '/api/agent-tokens', { cookie: hostSession }))).find(
        (t) => t.id === orch.id,
      ),
    ).toMatchObject({ role: 'orchestrator' })

    // The switch takes the default away, and gives it back.
    expect(await json(setRole(orch.id, 'worker'))).toMatchObject({ role: 'worker' })
    expect(await me(orch.token)).toMatchObject({ role: 'worker' })
    expect(await json(setRole(orch.id, 'orchestrator'))).toMatchObject({ role: 'orchestrator' })
  })

  it('tells a connecting client a Connect token is an orchestrator by default', async () => {
    const res = await send('POST', '/api/mcp', {
      token: worker.token,
      headers: { accept: 'application/json, text/event-stream' },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '0' },
        },
      },
    })
    expect(res.status).toBe(200)
    const { result } = await res.json()
    expect(result.instructions).toContain(
      'An agent token made by Connect is an orchestrator by default; the human can make it a worker.',
    )
  })

  it('refuses any other role, and an unknown or revoked token', async () => {
    for (const role of ['admin', 'human', '', null, 1, 'Orchestrator']) {
      const res = await setRole(worker.id, role)
      expect(res.status, JSON.stringify(role)).toBe(400)
      // Not at mint time either.
      const made = await send('POST', '/api/agent-tokens', {
        cookie: hostSession,
        body: { name: 'bad-role', role },
      })
      expect(made.status, JSON.stringify(role)).toBe(400)
    }
    expect(roleInDb(worker.id)).toBe('worker')
    expect((await setRole(999_999, 'orchestrator')).status).toBe(404)
    const gone = await mint('gone')
    await send('DELETE', `/api/agent-tokens/${gone.id}`, { cookie: hostSession })
    const res = await setRole(gone.id, 'orchestrator')
    expect(res.status).toBe(404)
    expect(roleInDb(gone.id)).toBe('orchestrator')
  })

  it('X-Agent-Name makes a REST call a worker sub-identity of the token; anything else is a 400', async () => {
    expect(await me(orch.token, { 'x-agent-name': 'orch/worker-1' })).toMatchObject({
      actor: 'orch/worker-1',
      agent: true,
      role: 'worker',
      parent: 'orch',
    })
    expect(await me(orch.token, { 'x-agent-name': 'orch/a/b' })).toMatchObject({
      role: 'worker',
      parent: 'orch/a',
    })
    expect(await me(orch.token, { 'x-agent-name': 'orch' })).toMatchObject({
      actor: 'orch',
      role: 'orchestrator',
    })
    // A worker cannot name itself as the orchestrator, or as anyone else's.
    for (const name of ['orch', 'orch/worker-1', 'Enrique', '../orch', 'wrk/../orch']) {
      const res = await send('GET', '/api/me', { token: worker.token, headers: { 'x-agent-name': name } })
      expect(res.status, name).toBe(400)
      expect((await res.json()).error).toMatch(/^X-Agent-Name must be <token-name>\/<name>, here wrk\/<name>/)
    }
    expect((await actors()).find((a) => a.name === 'orch/worker-1')).toEqual({
      name: 'orch/worker-1',
      kind: 'agent',
      role: 'worker',
      parent: 'orch',
      lastSeenAt: expect.any(String),
    })
    // The human is the human whatever the header says.
    expect(
      await json(send('GET', '/api/me', { cookie: hostSession, headers: { 'x-agent-name': 'orch/x' } })),
    ).toMatchObject({
      actor: 'Enrique',
      agent: false,
      role: 'human',
      parent: '',
    })
  })

  it('whoami says name, role, parent and token, a sub-identity by agentName or X-Agent-Name', async () => {
    expect(await tool(orch.token, 'whoami', {})).toEqual({
      actor: 'orch',
      name: 'orch',
      role: 'orchestrator',
      parent: '',
      token: 'orch',
    })
    expect(await tool(orch.token, 'whoami', { agentName: 'orch/worker-2' })).toEqual({
      actor: 'orch/worker-2',
      name: 'orch/worker-2',
      role: 'worker',
      parent: 'orch',
      token: 'orch',
    })
    expect(await tool(orch.token, 'whoami', {}, { 'x-agent-name': 'orch/worker-3' })).toMatchObject({
      name: 'orch/worker-3',
      role: 'worker',
    })
    // Both, the same name: fine; different names, refused.
    expect(
      await tool(orch.token, 'whoami', { agentName: 'orch/worker-3' }, { 'x-agent-name': 'orch/worker-3' }),
    ).toMatchObject({ name: 'orch/worker-3' })
    expect(
      await tool(orch.token, 'whoami', { agentName: 'orch/worker-4' }, { 'x-agent-name': 'orch/worker-3' }),
    ).toEqual({
      error:
        'agentName orch/worker-4 and X-Agent-Name orch/worker-3 disagree: give one of them, or the same name in both',
    })
    const refused = await tool(worker.token, 'whoami', { agentName: 'orch' })
    expect(refused.error).toMatch(/^agentName must be <token-name>\/<name>, here wrk\/<name>/)
    expect(await tool(worker.token, 'whoami', { agentName: 'wrk' })).toMatchObject({
      name: 'wrk',
      role: 'worker',
    })
  })

  it("lets the orchestrator change a project's instructions, never a worker nor its sub-identity", async () => {
    const changed = await tool(orch.token, 'set_project_instructions', { projectId, instructions: 'by orch' })
    expect(changed).toMatchObject({
      instructions: 'by orch',
      change: { changedBy: 'orch', role: 'orchestrator', state: 'pending' },
    })
    expect((await tool(orch.token, 'get_project', { projectId })).instructions).toBe('by orch')

    const refusal = (name: string) =>
      `only an orchestrator or the human changes the project's instructions: ask your orchestrator (you are ${name}, a worker)`
    expect(await tool(worker.token, 'set_project_instructions', { projectId, instructions: 'x' })).toEqual({
      error: refusal('wrk'),
    })
    expect(
      await tool(orch.token, 'set_project_instructions', {
        projectId,
        instructions: 'x',
        agentName: 'orch/worker-1',
      }),
    ).toEqual({ error: refusal('orch/worker-1') })
    expect(
      await tool(
        orch.token,
        'set_project_instructions',
        { projectId, instructions: 'x' },
        { 'x-agent-name': 'orch/w' },
      ),
    ).toEqual({ error: refusal('orch/w') })

    // REST: PUT and PATCH alike.
    const put = (o: Send, instructions: string) =>
      send('PUT', `/api/projects/${projectId}/instructions`, { ...o, body: { instructions } })
    expect((await put({ token: worker.token }, 'x')).status).toBe(403)
    expect((await put({ token: orch.token, headers: { 'x-agent-name': 'orch/w' } }, 'x')).status).toBe(403)
    const patch = (o: Send, body: unknown) => send('PATCH', `/api/projects/${projectId}`, { ...o, body })
    expect((await patch({ token: worker.token }, { instructions: 'x' })).status).toBe(403)
    expect((await patch({ token: worker.token }, { name: 'renamed by a worker' })).status).toBe(200)
    expect((await put({ token: orch.token }, 'by orch again')).status).toBe(200)
    expect((await put({ cookie: hostSession }, 'by the human')).status).toBe(200)
    expect((await patch({ token: orch.token }, { instructions: 'orch patch' })).status).toBe(200)
    const changes = await json<any[]>(
      send('GET', `/api/projects/${projectId}/instructions/changes`, { cookie: hostSession }),
    )
    expect(changes.map((c) => [c.newValue, c.changedBy, c.role, c.state])).toEqual([
      ['orch patch', 'orch', 'orchestrator', 'pending'],
      ['by the human', 'Enrique', 'human', 'accepted'],
      ['by orch again', 'orch', 'orchestrator', 'pending'],
      ['by orch', 'orch', 'orchestrator', 'pending'],
    ])
    // Reviewing and reverting are the human's, an orchestrator's token cannot.
    expect(
      (await send('POST', `/api/instructions/changes/${changes[0].id}/revert`, { token: orch.token })).status,
    ).toBe(403)
    expect(
      (await send('POST', `/api/instructions/changes/${changes[0].id}/review`, { token: orch.token })).status,
    ).toBe(403)
    expect(
      (await send('POST', `/api/instructions/changes/${changes[0].id}/revert`, { cookie: hostSession }))
        .status,
    ).toBe(200)
  })
})

describe('the skill download credential', () => {
  // A year-long agent token of this test's own: it reaches every route it always did.
  const AGENT_TOKEN = 'token-for-the-skill-tests'
  beforeAll(() => {
    dbm.db
      .insert(dbm.schema.agentTokens)
      .values({
        tokenHash: hashSecret(AGENT_TOKEN),
        name: 'skill-tests',
        expiresAt: '2099-01-01T00:00:00.000Z',
      })
      .run()
  })

  const mint = (o: Send = { cookie: hostSession }) =>
    send('POST', '/api/agent-setup/skill-token', { ...o, body: {} })
  const skillRows = () => dbm.db.select().from(dbm.schema.skillTokens).all()

  it('is minted by the signed-in human only, ten minutes at a time, and never listed with the tokens', async () => {
    expect((await mint({})).status).toBe(401)
    const before = skillRows().length
    const agent = await mint({ token: AGENT_TOKEN })
    expect(agent.status).toBe(403)
    expect((await agent.json()).error).toMatch(/only the human/)
    expect(skillRows()).toHaveLength(before)

    const listed = await json<any[]>(send('GET', '/api/agent-tokens', { cookie: hostSession }))
    const res = await mint()
    expect(res.status).toBe(201)
    const made = await res.json()
    expect(made).toEqual({ token: expect.stringMatching(/^[\w-]{43}$/), expiresAt: expect.any(String) })
    const minutes = (Date.parse(made.expiresAt) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThanOrEqual(9)
    expect(minutes).toBeLessThanOrEqual(11)
    // Every press makes another one, and none of them shows in the agent tokens.
    expect((await json(mint())).token).not.toBe(made.token)
    for (let i = 0; i < 3; i++) await mint()
    expect(await json(send('GET', '/api/agent-tokens', { cookie: hostSession }))).toEqual(listed)
    expect(skillRows()).toHaveLength(before + 5)
  })

  it('downloads the skills, and is refused on every other route', async () => {
    const { token } = await json(mint())
    const human = (target: string) => send('GET', target, { cookie: hostSession })
    for (const target of [
      '/api/agent-setup/skill',
      '/api/agent-setup/skill?client=codex',
      '/api/agent-setup/skill?client=opencode',
      '/api/agent-setup/skill?client=claude&transport=rest',
      '/api/agent-setup/session-skill',
      '/api/agent-setup/golden-rules-skill',
      '/api/agent-setup/review-skills',
      '/api/agent-setup/review-skills?list',
    ]) {
      const theirs = await human(target)
      const ours = await send('GET', target, { token })
      expect(ours.status, target).toBe(200)
      expect(
        Buffer.from(await ours.arrayBuffer()).equals(Buffer.from(await theirs.arrayBuffer())),
        target,
      ).toBe(true)
    }

    const refused: [string, string, unknown?][] = [
      ['GET', '/api/mcp'],
      [
        'POST',
        '/api/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } },
      ],
      ['GET', '/api/me'],
      ['GET', '/api/projects'],
      ['GET', '/api/agent-tokens'],
      ['GET', '/api/settings'],
      ['GET', '/api/agent-setup/review-skills/status'],
      [
        'GET',
        `/api/agent-setup/review-skills/diff?path=${encodeURIComponent('skills/feature-review/SKILL.md')}`,
      ],
      ['POST', '/api/agent-setup/skill/install'],
    ]
    for (const [method, target, body] of refused) {
      const res = await send(method, target, {
        token,
        body,
        headers: target === '/api/mcp' ? { accept: 'application/json, text/event-stream' } : {},
      })
      expect(res.status, `${method} ${target}`).toBe(401)
      expect(await res.json()).toEqual({ error: expect.stringMatching(/only downloads the skills/) })
    }
    // No handler ran with it: nothing it could write, and no actor of its own.
    expect(
      dbm.db
        .select()
        .from(dbm.schema.actors)
        .all()
        .filter((a) => a.name === 'skill-download'),
    ).toEqual([])
  })

  it('reaches the golden rules skill as the human and an agent token do, and nobody without a credential', async () => {
    const target = '/api/agent-setup/golden-rules-skill'
    const { token } = await json(mint())
    const theirs = await send('GET', target, { cookie: hostSession })
    expect(theirs.status).toBe(200)
    expect(theirs.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    const text = await theirs.text()
    expect(text).toMatch(/^---\nname: golden-rules\n/)
    for (const [who, o] of [
      ['skill credential', { token }],
      ['agent token', { token: AGENT_TOKEN }],
    ] as const) {
      const res = await send('GET', target, o)
      expect(res.status, who).toBe(200)
      expect(await res.text(), who).toBe(text)
    }
    expect((await send('GET', target, {})).status).toBe(401)
    expect((await send('GET', target, { token: 'not-a-token' })).status).toBe(401)
    // The credential still reaches nothing beside the downloads: a route next to this one stays shut.
    expect((await send('GET', '/api/agent-setup', { token })).status).toBe(401)
  })

  it('is refused from its expiresAt on either download, without a revocation', async () => {
    const { token, expiresAt } = await json(mint())
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse(expiresAt) - 1000)
    for (const target of ['/api/agent-setup/skill', '/api/agent-setup/review-skills'])
      expect((await send('GET', target, { token })).status, target).toBe(200)
    vi.setSystemTime(Date.parse(expiresAt))
    for (const target of ['/api/agent-setup/skill', '/api/agent-setup/review-skills'])
      expect((await send('GET', target, { token })).status, target).toBe(401)
  })

  it("is no way around admission with a sub-identity's name", async () => {
    const { token } = await json(mint())
    for (const target of ['/api/projects', '/api/agent-setup/review-skills/status'])
      expect(
        (
          await send('GET', target, {
            token,
            headers: { 'x-agent-name': 'skill-download/worker-1' },
          })
        ).status,
        target,
      ).toBe(401)
  })

  it('leaves a year-long agent token every route it had', async () => {
    for (const target of [
      '/api/agent-setup/skill?client=claude',
      '/api/agent-setup/review-skills',
      '/api/agent-setup/review-skills?list',
      '/api/agent-setup/review-skills/status',
      '/api/me',
    ])
      expect((await send('GET', target, { token: AGENT_TOKEN })).status, target).toBe(200)
  })

  it('leaves the credential in no post, activity entry or other text', async () => {
    const { token } = await json(mint())
    const sqlite = dbm.db.$client
    const tables = sqlite
      .prepare(
        "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'",
      )
      .all() as { name: string }[]
    const fragment = token.slice(0, 8)
    for (const { name } of tables) {
      const rows = JSON.stringify(sqlite.prepare(`select * from "${name}"`).all())
      expect(rows, name).not.toContain(token)
      expect(rows, name).not.toContain(fragment)
    }
  })
})

describe('installing the skills on the board’s machine', () => {
  const claudeHome = process.env.CLAUDE_HOME!
  const install = (body: unknown, o: Send = {}) =>
    send('POST', '/api/agent-setup/skill/install', { ...o, body })

  it("is the human's alone", async () => {
    for (const body of [{ client: 'claude', kind: 'skill' }, { kind: 'review-skills' }]) {
      expect((await install(body)).status).toBe(401)
      const agent = await install(body, { token: 'token-for-the-skill-tests' })
      expect(agent.status).toBe(403)
      expect((await agent.json()).error).toMatch(/only the human/)
    }
  })

  it('writes the board skill and the golden rules skill under the home, and the bundle into CLAUDE_HOME, saying what each file took', async () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'))
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
    fs.rmSync(claudeHome, { recursive: true, force: true })
    try {
      const human = { cookie: hostSession }
      const skillFile = path.join(home, '.claude', 'skills', 'board', 'SKILL.md')
      const rulesFile = path.join(home, '.claude', 'skills', 'golden-rules', 'SKILL.md')
      const first = await install({ client: 'claude', kind: 'skill' }, human)
      expect(first.status).toBe(200)
      const made = await first.json()
      expect(Date.parse(made.at)).not.toBeNaN()
      expect(made).toEqual({
        at: expect.any(String),
        files: [
          { path: skillFile, action: 'created' },
          { path: rulesFile, action: 'created' },
        ],
      })
      expect(fs.readFileSync(skillFile, 'utf8')).toBe(
        await (await send('GET', '/api/agent-setup/skill?client=claude', human)).text(),
      )
      expect(fs.readFileSync(rulesFile, 'utf8')).toBe(
        await (await send('GET', '/api/agent-setup/golden-rules-skill', human)).text(),
      )
      const actions = async () =>
        (await (await install({ client: 'claude', kind: 'skill' }, human)).json()).files.map(
          (f: { action: string }) => f.action,
        )
      expect(await actions()).toEqual(['unchanged', 'unchanged'])
      fs.appendFileSync(skillFile, '\nAn older line.\n')
      expect(await actions()).toEqual(['updated', 'unchanged'])
      expect(fs.readFileSync(skillFile, 'utf8')).not.toContain('An older line.')
      fs.appendFileSync(rulesFile, '\nA rule of my own.\n')
      expect(await actions()).toEqual(['unchanged', 'updated'])
      expect(fs.readFileSync(rulesFile, 'utf8')).not.toContain('A rule of my own.')
      // The CLI is needed for its own skill, not for the bundle.
      expect((await install({ kind: 'skill' }, human)).status).toBe(400)

      const bundle = await install({ kind: 'review-skills' }, human)
      expect(bundle.status).toBe(200)
      const installed = await bundle.json()
      const paths = await json<string[]>(
        send('GET', '/api/agent-setup/review-skills?list', { cookie: hostSession }),
      )
      expect(installed.files.map((f: { path: string }) => f.path)).toEqual(
        paths.map((p) => path.join(claudeHome, ...p.split('/'))),
      )
      expect(installed.files.every((f: { action: string }) => f.action === 'created')).toBe(true)
      // Byte for byte what the tar holds.
      const served = fs.mkdtempSync(path.join(tmp, 'served-'))
      fs.writeFileSync(
        path.join(served, 'b.tar'),
        Buffer.from(await (await send('GET', '/api/agent-setup/review-skills', human)).arrayBuffer()),
      )
      execFileSync('tar', ['-xf', 'b.tar'], { cwd: served })
      for (const p of paths)
        expect(
          fs
            .readFileSync(path.join(claudeHome, ...p.split('/')))
            .equals(fs.readFileSync(path.join(served, p))),
          p,
        ).toBe(true)
      expect(
        (await (await install({ kind: 'review-skills' }, human)).json()).files.every(
          (f: { action: string }) => f.action === 'unchanged',
        ),
      ).toBe(true)

      // A folder where a file must be: an error naming the file, and the earlier copy as it was.
      const target = path.join(claudeHome, 'skills', 'todo-review', 'SKILL.md')
      const kept = path.join(claudeHome, 'skills', 'feature-review', 'SKILL.md')
      const bytes = fs.readFileSync(kept)
      fs.rmSync(target, { force: true })
      fs.mkdirSync(target)
      const failed = await install({ kind: 'review-skills' }, human)
      expect(failed.status).toBe(500)
      expect((await failed.json()).error).toContain(target)
      expect(fs.readFileSync(kept).equals(bytes)).toBe(true)
    } finally {
      homedir.mockRestore()
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(claudeHome, { recursive: true, force: true })
    }
  })
})
