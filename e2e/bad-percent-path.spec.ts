import http from 'node:http'

import { e2eEnv } from './env'
import { expect, test } from './fixtures'

/**
 * A request as written, its target included (Playwright's client would encode the `%` first). It resolves to
 * the status, or to null when no answer comes within the limit: the request was left open.
 */
function rawGet(target: string) {
  const { port } = e2eEnv()
  return new Promise<number | null>((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: target }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.setTimeout(5_000, () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
    req.end()
  })
}

// The built board, as the desktop app runs it: a request whose path does not decode gets its answer at once.
test('a path with a bad percent escape is answered 400 at once, and the board still answers', async () => {
  for (const target of ['/login%', '/projects/1/features/2%', '/api/projects/1/tickets/%zz']) {
    expect(await rawGet(target), target).toBe(400)
  }
  expect(await rawGet('/login%20'), 'a valid escape').not.toBeNull()
  expect(await rawGet('/api/me'), 'the board after them').toBe(200)
})
