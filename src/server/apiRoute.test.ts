import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-api-route-'))
process.env.BOARD_ENV = 'test'

type Handler = (ctx: { request: Request }) => Promise<Response>
let handler: Handler
let handleMcp: typeof import('./mcp').handleMcp

beforeAll(async () => {
  const { Route } = await import('#/routes/api/$')
  handler = (Route.options as unknown as { server: { handlers: { ANY: Handler } } }).server.handlers.ANY
  handleMcp = (await import('./mcp')).handleMcp
})

const call = (accept: string) =>
  new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept,
      'accept-encoding': 'gzip',
      'x-test-actor': 'agent:claude',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
const sent = async (res: Response) => ({
  status: res.status,
  headers: Object.fromEntries(res.headers),
  body: await res.text(),
})

it('sends an MCP answer exactly as the MCP server gave it, however long', async () => {
  const accept = 'application/json, text/event-stream'
  const through = await sent(await handler({ request: call(accept) }))
  expect(through.body.length).toBeGreaterThan(10_000)
  expect(through.headers['content-encoding']).toBeUndefined()
  expect(through.headers.etag).toBeUndefined()
  expect(through).toEqual(await sent(await handleMcp(call(accept), 'claude')))
})

it('sends an answer of the API once, zipped', async () => {
  const made = await handler({
    request: new Request('http://localhost/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Sent once', instructions: 'Read this first. '.repeat(200) }),
    }),
  })
  expect(made.status).toBe(201)
  const { id } = (await made.json()) as { id: number }
  const ask = (headers: Record<string, string>) =>
    handler({ request: new Request(`http://localhost/api/projects/${id}`, { headers }) })
  const first = await ask({ 'accept-encoding': 'gzip' })
  expect(first.headers.get('content-encoding')).toBe('gzip')
  expect((await ask({ 'if-none-match': first.headers.get('etag')! })).status).toBe(304)
})
