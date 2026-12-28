import { gunzipSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

import { sendOnce, takesGzip } from './httpCache'

const long = { posts: Array.from({ length: 200 }, (_, i) => `post ${i} of the ticket`) }
const ask = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request('http://localhost/api/tickets/1', { method, headers })

describe('an answer sent once', () => {
  it('is tagged, and a caller that holds it gets a 304 with no body', async () => {
    const first = await sendOnce(ask(), Response.json(long))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('private, no-cache')
    expect(await first.json()).toEqual(long)
    const etag = first.headers.get('etag')!
    const again = await sendOnce(ask({ 'if-none-match': etag }), Response.json(long))
    expect(again.status).toBe(304)
    expect(again.body).toBeNull()
    expect(again.headers.get('etag')).toBe(etag)
    const changed = await sendOnce(ask({ 'if-none-match': etag }), Response.json({ ...long, title: 'new' }))
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(etag)
  })

  it('is zipped for a caller that takes gzip, under the same tag', async () => {
    const plain = await sendOnce(ask(), Response.json(long))
    const zipped = await sendOnce(ask({ 'accept-encoding': 'gzip, deflate, br' }), Response.json(long))
    expect(plain.headers.get('content-encoding')).toBeNull()
    expect(zipped.headers.get('content-encoding')).toBe('gzip')
    expect(zipped.headers.get('vary')).toBe('Accept-Encoding')
    const bytes = Buffer.from(await zipped.arrayBuffer())
    expect(zipped.headers.get('content-length')).toBe(String(bytes.length))
    expect(JSON.parse(gunzipSync(bytes).toString())).toEqual(long)
    expect(zipped.headers.get('etag')).toBe(plain.headers.get('etag'))
    const short = await sendOnce(ask({ 'accept-encoding': 'gzip' }), Response.json({ ok: true }))
    expect(short.headers.get('content-encoding')).toBeNull()
  })

  it.each([
    ['a write', ask({}, 'POST'), () => Response.json(long)],
    ['an error', ask(), () => Response.json({ error: 'no' }, { status: 404 })],
    [
      'a part of a file',
      ask(),
      () => new Response('abc', { status: 206, headers: { 'content-type': 'application/json' } }),
    ],
    [
      'an event stream',
      ask(),
      () => new Response('data: 1\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    ],
    [
      'a file with its own rule',
      ask(),
      () => Response.json(long, { headers: { 'cache-control': 'no-store' } }),
    ],
    [
      'an answer already encoded',
      ask(),
      () => Response.json(long, { headers: { 'content-encoding': 'br' } }),
    ],
  ])('leaves %s as it is', async (_what, request, make) => {
    const answer = make()
    expect(await sendOnce(request, answer)).toBe(answer)
    expect(answer.headers.get('etag')).toBeNull()
  })

  it('reads what the caller takes', () => {
    expect(takesGzip(null)).toBe(false)
    expect(takesGzip('br, deflate')).toBe(false)
    expect(takesGzip('identity')).toBe(false)
    expect(takesGzip('gzip;q=0, *')).toBe(false)
    expect(takesGzip('br;q=1.0, gzip;q=0.8')).toBe(true)
    expect(takesGzip('*')).toBe(true)
  })
})
