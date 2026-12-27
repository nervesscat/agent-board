import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'

import Database from 'better-sqlite3'

import { e2eEnv } from './env'
import { expect, test } from './fixtures'

/**
 * The build's own files (public/ and /assets) behind the guard and the sign-in, as every other path is: on the
 * run's build, started as the production board with a tailnet entrance, on a free loopback port and data of its own.
 */

const PUBLIC = 'devbox.example-tailnet.ts.net'
/** What `tailscale serve` adds to a request from a tailnet user. */
const SERVE = { host: PUBLIC, 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https' }
const SESSION = 'a-session-of-the-entrance'

let board: ChildProcess
let port = 0
let files: string[] = []

/** The status of a GET with these headers, the Host included, and whether the answer may be kept. */
function get(target: string, headers: Record<string, string>) {
  return new Promise<{ status: number; cache: string | undefined }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: target, headers }, (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode!, cache: res.headers['cache-control'] }))
      })
      .on('error', reject)
  })
}

test.beforeAll(async () => {
  test.setTimeout(90_000)
  const { root } = e2eEnv()
  port = await new Promise<number>((resolve) => {
    const probe = net.createServer()
    probe.listen(Number(process.env.E2E_STATIC_PORT ?? 0), '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
  const dataDir = fs.mkdtempSync(path.join(root, 'static-files-'))
  board = spawn(process.execPath, ['.output-e2e/server/index.mjs'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      BOARD_ENV: 'production',
      AUTH: 'on',
      HOST: '127.0.0.1',
      PORT: String(port),
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: String(port),
      BOARD_URL: `http://localhost:${port}`,
      DATA_DIR: dataDir,
      HOME: path.join(root, 'home'),
      USERPROFILE: path.join(root, 'home'),
      CLAUDE_HOME: path.join(root, 'home', '.claude'),
      STORAGE: 'local',
      PUBLIC_ORIGIN: `https://${PUBLIC}`,
    },
  })
  board.stderr!.on('data', (d: Buffer) => process.stderr.write(d))
  await expect
    .poll(
      () =>
        get('/api/health', { host: `localhost:${port}` }).then(
          (r) => r.status,
          () => 0,
        ),
      {
        timeout: 60_000,
      },
    )
    .toBe(200)
  // The account, and a browser signed in through the entrance.
  const db = new Database(path.join(dataDir, 'board.db'))
  db.pragma('busy_timeout = 5000')
  const future = '2099-01-01T00:00:00.000Z'
  db.prepare(`insert into account (id, name, user_handle) values (1, 'Enrique', 'AAAA')`).run()
  const { lastInsertRowid } = db
    .prepare(`insert into passkeys (credential_id, public_key, rp_id, name) values ('p', 'AAAA', ?, 'Phone')`)
    .run(PUBLIC)
  db.prepare(
    'insert into sessions (token_hash, passkey_id, expires_at, last_seen_at) values (?, ?, ?, ?)',
  ).run(createHash('sha256').update(SESSION).digest('hex'), lastInsertRowid, future, future)
  db.close()
  const script = fs.readdirSync('.output-e2e/public/assets').find((f) => f.endsWith('.js'))!
  files = ['/favicon.svg', `/assets/${script}`]
})

test.afterAll(() => {
  board?.kill()
})

test('a foreign Host and Tailscale Funnel get a 403 for them, as for any path', async () => {
  for (const file of files)
    for (const headers of [
      { host: 'evil.example' },
      { ...SERVE, 'tailscale-funnel-request': '?1' },
      { ...SERVE, 'tailscale-funnel-request': '?1', cookie: `board_session_${port}=${SESSION}` },
    ])
      expect((await get(file, headers)).status, `${file} ${JSON.stringify(headers)}`).toBe(403)
})

test('through the tailnet entrance they need a session; on this machine they are served', async () => {
  for (const file of files) {
    const refused = await get(file, SERVE)
    expect(refused.status, file).toBe(401)
    // A browser that kept the refusal of a script would still not have it once signed in.
    expect(refused.cache ?? '', file).not.toContain('max-age')
    expect((await get(file, { ...SERVE, accept: 'text/html' })).status, file).toBe(302)
    const signedIn = await get(file, { ...SERVE, cookie: `board_session_${port}=${SESSION}` })
    expect(signedIn.status, file).toBe(200)
    expect((await get(file, { host: `localhost:${port}` })).status, file).toBe(200)
  }
  // The login page itself still opens.
  expect((await get('/login', { ...SERVE, accept: 'text/html' })).status).toBe(200)
})
