import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Setup under `vite dev`, both halves of it: the entrance in Vite's process, which sees the peer, then the board in
 * Nitro's worker, which sees every request come from loopback. Setup is done on the host (authApi.ts hostOnly).
 */

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
const { entranceMiddleware } = await import('./devEntrance')
const { REMOTE_PEER_HEADER } = await import('./entrance')
const { onThisMachine } = await import('./auth')
const { authRoutes } = await import('./authApi')
const { ApiRouter } = await import('./router')
const { api: answered } = await import('./http')

const api = new ApiRouter()
authRoutes(api)

const guard = entranceMiddleware(
  () => ({ authOff: false, port: 47100, entrance: null, dataDir: process.env.DATA_DIR! }),
  { signedIn: () => false, saved: () => null, close: () => {} },
)

const OPTIONS = '/api/auth/setup/options'

/** The request the board's worker gets for one `peer` sent to Vite: Vite's guard has passed it on. */
function handedOn(peer: string, target: string, headers: Record<string, string> = {}): Request {
  const all = { host: 'localhost:47100', 'content-type': 'application/json', ...headers }
  const req = {
    method: 'POST',
    url: target,
    headers: { ...all },
    rawHeaders: Object.entries(all).flat(),
    socket: { remoteAddress: peer },
  } as unknown as IncomingMessage
  let passed: unknown = 'not handed on'
  guard(req, {} as ServerResponse, (err) => (passed = err))
  expect(passed, `${peer} ${target}`).toBeUndefined()
  const raw = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2) raw.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
  // Whichever of Node's two forms of the headers is read, it says the same.
  expect(REMOTE_PEER_HEADER in req.headers).toBe(raw.has(REMOTE_PEER_HEADER))
  const request = new Request(`http://localhost:47100${OPTIONS}`, {
    method: 'POST',
    headers: raw,
    body: JSON.stringify({ name: 'Someone' }),
  })
  return Object.assign(request, { runtime: { node: { req: { socket: { remoteAddress: '127.0.0.1' } } } } })
}

/** What the board answers it on the setup endpoint. */
const setup = (request: Request) =>
  answered(({ request, actor }: { request: Request; actor: string }) => api.handle(request, actor))({
    request,
    actor: 'unknown',
  })

describe('setup of the board, asked for from another machine under vite dev', () => {
  it('is refused for a machine that is not this one', async () => {
    for (const peer of ['192.168.1.20', '::ffff:10.0.0.7', 'fe80::1']) {
      const res = await setup(handedOn(peer, OPTIONS))
      expect(res.status, peer).toBe(403)
      expect(await res.json()).toEqual({ error: expect.stringMatching(/^setup is done on the host/) })
    }
  })

  it('is refused however the path is spelled: what the router makes of it does not matter', () => {
    for (const target of [
      '/%5Capi%5Cauth%5Csetup%5Coptions',
      '/api/auth/setup/opt%09ions',
      '/api/auth/setup/opt%0Aions',
      '/api/auth/setup/options%09',
      '/x%5C..%5Capi/auth/setup/options',
      '/api/auth/setup/%6Fptions',
      '/api/%61uth/setup/options',
      '/api/auth/setup/verify',
      '/setup',
    ])
      expect(onThisMachine(handedOn('192.168.1.20', target), null), target).toBe(false)
  })

  it('is refused whatever the machine says of itself', () => {
    const says: Record<string, string>[] = [
      { [REMOTE_PEER_HEADER]: '' },
      { [REMOTE_PEER_HEADER]: '0' },
      { 'x-forwarded-for': '127.0.0.1' },
      { 'x-real-ip': '127.0.0.1' },
    ]
    for (const headers of says)
      expect(onThisMachine(handedOn('192.168.1.20', OPTIONS, headers), null)).toBe(false)
  })

  it('is left to this machine', async () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1'])
      expect((await setup(handedOn(peer, OPTIONS))).status, peer).toBe(200)
  })
})
