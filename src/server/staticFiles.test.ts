import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { H3 } from 'nitro/h3'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * The built board's own files behind the guard: an app laid out as Nitro lays out the built board, its static
 * files in a middleware ahead of the board's entry. e2e/static-files.spec.ts asks the build itself.
 */

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
const PUBLIC = 'devbox.example-tailnet.ts.net'
process.env.PUBLIC_ORIGIN = `https://${PUBLIC}`
const { guardStaticFiles } = await import('./staticFiles')
const { config } = await import('./config')
const { hashSecret, sessionCookieName } = await import('./credentials')
const { db, schema } = await import('#/db')

const app = new H3()
app.use((event) => (event.url.pathname === '/favicon.svg' ? 'a file' : undefined))
app.all('/**', () => new Response('the board', { status: 401 }))
guardStaticFiles(app)

/** What `tailscale serve` adds to a request from a tailnet user. */
const SERVE = { host: PUBLIC, 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https' }
const cookie = (session: string) => ({ cookie: `${sessionCookieName(config.port)}=${session}` })
const ask = async (headers: Record<string, string>, target = '/favicon.svg') =>
  (await app.fetch(new Request(`http://localhost${target}`, { headers }))).text()

beforeAll(() => {
  const future = '2099-01-01T00:00:00.000Z'
  db.insert(schema.account).values({ id: 1, name: 'Enrique', userHandle: 'AAAA' }).run()
  for (const [rpId, session, expiresAt] of [
    ['localhost', 'local', future],
    [PUBLIC, 'public', future],
    [PUBLIC, 'public-expired', '2026-01-01T00:00:00.000Z'],
  ] as const) {
    const { id } = db
      .insert(schema.passkeys)
      .values({ credentialId: session, publicKey: 'AAAA', rpId, name: session })
      .returning()
      .get()
    db.insert(schema.sessions)
      .values({ tokenHash: hashSecret(session), passkeyId: id, expiresAt, lastSeenAt: future })
      .run()
  }
  db.insert(schema.agentTokens)
    .values([
      { tokenHash: hashSecret('agent'), name: 'claude', expiresAt: future },
      { tokenHash: hashSecret('revoked'), name: 'old', expiresAt: future, revokedAt: future },
    ])
    .run()
})

describe("the built board's own files", () => {
  it('are not served to a request the guard refuses: the board answers it', async () => {
    expect(await ask({ host: 'evil.example' })).toBe('the board')
    expect(await ask({ host: 'localhost:47100', 'tailscale-funnel-request': '?1' })).toBe('the board')
    expect(await ask({ ...SERVE, 'tailscale-funnel-request': '?1', ...cookie('public') })).toBe('the board')
  })

  it('are not served through the entrance without a session of it or an agent token', async () => {
    const refused: Record<string, string>[] = [
      {},
      cookie('made-up'),
      cookie('public-expired'),
      cookie('local'),
      { authorization: 'Bearer revoked' },
    ]
    for (const headers of refused)
      expect(await ask({ ...SERVE, ...headers }), JSON.stringify(headers)).toBe('the board')
    // Forwarded headers on a loopback Host are the entrance too.
    expect(await ask({ ...SERVE, host: 'localhost:47100' })).toBe('the board')
    // A HEAD would tell as much as the file.
    const head = new Request('http://localhost/favicon.svg', { method: 'HEAD', headers: SERVE })
    expect((await app.fetch(head)).status).toBe(401)
  })

  it('are served there once signed in, and on this machine as before', async () => {
    expect(await ask({ ...SERVE, ...cookie('public') })).toBe('a file')
    expect(await ask({ ...SERVE, authorization: 'Bearer agent' })).toBe('a file')
    expect(await ask({ host: 'localhost:47100' })).toBe('a file')
    expect(await ask({ host: '127.0.0.1:47100' }, '/not-a-file')).toBe('the board')
  })
})
