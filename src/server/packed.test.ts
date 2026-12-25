import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

// auth.ts reaches the database: a throwaway one, set before it is imported.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
const { packedForTheLine } = await import('./packed')

const ROWS = Array.from({ length: 200 }, (_, id) => ({
  id,
  title: 'Checkout: keep the cart',
  stage: 'review',
}))
/** What a phone sends: the entrance's proxy on this machine adds the X-Forwarded-* headers. */
const PHONE = { 'accept-encoding': 'gzip, deflate, br', 'x-forwarded-for': '100.64.0.7' }
const ask = (headers: Record<string, string>, method = 'GET') =>
  new Request('http://127.0.0.1:47100/api/projects/1/tickets', { method, headers })

describe('an answer of the API on its way to a reader', () => {
  it('goes packed to another device, and unpacks to the same', async () => {
    const answer = await packedForTheLine(ask(PHONE), Response.json(ROWS, { status: 200 }))
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-encoding')).toBe('gzip')
    expect(answer.headers.get('vary')).toBe('Accept-Encoding')
    expect(answer.headers.get('content-type')).toMatch(/^application\/json/)
    const packed = Buffer.from(await answer.arrayBuffer())
    expect(answer.headers.get('content-length')).toBe(String(packed.length))
    expect(JSON.parse(gunzipSync(packed).toString())).toEqual(ROWS)
    expect(packed.length * 8).toBeLessThan(JSON.stringify(ROWS).length)
  })

  it('keeps a refusal a refusal', async () => {
    const said = { error: 'x'.repeat(2_000) }
    const answer = await packedForTheLine(ask(PHONE), Response.json(said, { status: 409 }))
    expect(answer.status).toBe(409)
    expect(JSON.parse(gunzipSync(Buffer.from(await answer.arrayBuffer())).toString())).toEqual(said)
  })

  it('is left as it is on this machine, for one that cannot unpack, and when it is small', async () => {
    const { 'x-forwarded-for': _, ...here } = PHONE
    const { 'accept-encoding': __, ...plain } = PHONE
    for (const headers of [here, plain]) {
      const answer = Response.json(ROWS)
      expect(await packedForTheLine(ask(headers), answer)).toBe(answer)
    }
    const small = await packedForTheLine(ask(PHONE), Response.json({ ok: true }))
    expect(small.headers.get('content-encoding')).toBeNull()
    expect(await small.json()).toEqual({ ok: true })
  })

  it('is left as it is for a write, whose answer may carry a secret, and for a file', async () => {
    const minted = Response.json({ token: 'x'.repeat(3_000) })
    expect(await packedForTheLine(ask(PHONE, 'POST'), minted)).toBe(minted)
    const picture = new Response(new Uint8Array(5_000), { headers: { 'content-type': 'image/png' } })
    expect(await packedForTheLine(ask(PHONE), picture)).toBe(picture)
  })
})
