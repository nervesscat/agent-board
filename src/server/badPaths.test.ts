import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { answerMalformedPaths } from './badPaths'

/**
 * A listener that decodes the path the way the framework does before any of the board's code runs: a path
 * with a bad percent escape throws a URIError out of the listener, and nothing is ever written back.
 */
const framework = (req: http.IncomingMessage, res: http.ServerResponse) => {
  decodeURI(req.url!.split('?')[0]!)
  res.end('answered')
}

let server: http.Server
let base: string

beforeAll(async () => {
  server = http.createServer(answerMalformedPaths(framework))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

/** The status and body of a request, or null when no answer comes within the limit. */
async function get(path: string) {
  const res = await Promise.race([
    fetch(`${base}${path}`).then(async (r) => ({ status: r.status, body: await r.text() })),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
  ])
  return res
}

describe('a path with a bad percent escape is answered at once', () => {
  it('answers 400 for a malformed path, never leaving the request open', async () => {
    for (const path of ['/login%', '/projects/1/features/2%', '/api/projects/1/tickets/%zz']) {
      const res = await get(path)
      expect(res, path).not.toBeNull()
      expect(res!.status, path).toBe(400)
    }
  })

  it('still hands every other path to the framework, a valid escape included', async () => {
    expect(await get('/login%20')).toEqual({ status: 200, body: 'answered' })
    expect(await get('/projects/1/features?q=50%25')).toEqual({ status: 200, body: 'answered' })
  })
})
