import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { previewBodiesReachTheBoard } from './requestBody'

describe('a request on its way from Vite’s process to the board’s worker', () => {
  let vite: http.Server | undefined

  afterEach(async () => {
    await new Promise((resolve) => (vite ? vite.close(resolve) : resolve(undefined)))
    vite = undefined
  })

  /** What the worker is handed for a request, which Vite's process makes as srvx does: no body for a GET or HEAD. */
  async function handed(method: string, path: string, headers: Record<string, string>, chunks: string[]) {
    const got: { body: string | null }[] = []
    const nitro = {
      async dispatchFetch(request: Request) {
        got.push({ body: request.body && (await new Response(request.body).text()) })
        return new Response(null)
      },
    }
    const plugin = previewBodiesReachTheBoard()
    const configure = plugin.configureServer as (server: unknown) => void
    configure({ environments: { nitro } })
    vite = http.createServer(async (req, res) => {
      const request = new Request(`http://localhost${req.url}`, { method: req.method })
      Object.defineProperty(request, 'runtime', { value: { name: 'node', node: { req, res } } })
      await nitro.dispatchFetch(request)
      res.end()
    })
    await new Promise<void>((resolve) => vite!.listen(0, '127.0.0.1', resolve))
    const { port } = vite.address() as AddressInfo
    await new Promise<void>((resolve, reject) => {
      const out = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
        res.resume()
        res.on('end', resolve)
      })
      out.on('error', reject)
      for (const chunk of chunks) out.write(chunk)
      out.end()
    })
    return got
  }

  for (const method of ['GET', 'HEAD']) {
    it(`carries the body of a ${method} for a preview, its length declared`, async () => {
      expect(await handed(method, '/p/1/2/search', { 'content-length': '5' }, ['hello'])).toEqual([
        { body: 'hello' },
      ])
    })

    it(`carries the body of a ${method} for a preview that came in chunks`, async () => {
      expect(
        await handed(method, '/p/1/2/search', { 'transfer-encoding': 'chunked' }, ['hello', 'again']),
      ).toEqual([{ body: 'helloagain' }])
    })
  }

  it('leaves a request without a body, and any that is not for a preview, as it was', async () => {
    expect(await handed('GET', '/p/1/2/search', {}, [])).toEqual([{ body: null }])
    await new Promise((resolve) => vite!.close(resolve))
    expect(await handed('GET', '/api/tickets', { 'content-length': '5' }, ['hello'])).toEqual([
      { body: null },
    ])
  })
})
