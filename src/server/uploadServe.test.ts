import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-upload-serve-'))
process.env.DATA_DIR = tmp
process.env.BOARD_ENV = 'test'

let handle: (ctx: { request: Request; actor: string }) => Promise<Response>
let callerOf: typeof import('./auth').callerOf

beforeAll(async () => {
  // As src/routes/api/$.ts serves it: HttpErrors become their JSON answer.
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  handle = guard(({ request, actor }: { request: Request; actor: string }) => api.handle(request, actor))
  callerOf = (await import('./auth')).callerOf
})

async function call(
  method: string,
  pathname: string,
  testActor: string,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  const headers: Record<string, string> = { accept: '*/*', 'x-test-actor': testActor, ...extra }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const caller = await callerOf(request)
  return handle({ request, actor: caller!.name })
}

/** A file an agent uploads with a type of its own choosing, as POST /api/uploads takes it. */
async function upload(name: string, mime: string, text: string) {
  const res = await call('POST', '/api/uploads', 'agent:claude', {
    name,
    base64: Buffer.from(text).toString('base64'),
    mime,
  })
  expect(res.status).toBe(201)
  return (await res.json()) as { id: number }
}

const SCRIPT = '<script>fetch("/api/agent-tokens", { method: "POST" })</script>'

describe('an uploaded file is served without running as the board', () => {
  it('downloads a page or markup a browser would run, and tells the browser not to sniff the type', async () => {
    const page = await upload('plan.html', 'text/html', `<h1>plan</h1>${SCRIPT}`)
    const res = await call('GET', `/api/uploads/${page.id}`, 'human:enrique')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    await res.body?.cancel()

    const chart = await upload(
      'chart.svg',
      'image/svg+xml',
      `<svg xmlns="http://www.w3.org/2000/svg">${SCRIPT}</svg>`,
    )
    const svg = await call('GET', `/api/uploads/${chart.id}`, 'human:enrique')
    expect(svg.headers.get('content-disposition')).toMatch(/^attachment;/)
    await svg.body?.cancel()
  })

  it('treats every markup type the same, whatever its parameters or letter case', async () => {
    const cases = [
      'TEXT/HTML',
      'text/html; charset=utf-8',
      'application/xhtml+xml',
      'text/xml',
      'application/xml',
    ]
    for (const mime of cases) {
      const file = await upload('page.bin', mime, `<p>${SCRIPT}</p>`)
      const res = await call('GET', `/api/uploads/${file.id}`, 'human:enrique')
      expect(res.headers.get('content-disposition'), mime).toMatch(/^attachment;/)
      await res.body?.cancel()
    }
  })

  it('serves one plain type, so a browser never reads a markup type the uploader wrote after it', async () => {
    const cases: [string, string][] = [
      ['image/png;,text/html', 'image/png'],
      ['image/png; a=b, text/html', 'image/png'],
      ['image/png;charset="x",text/html', 'image/png'],
      ['image/png;,image/svg+xml', 'image/png'],
      ['text/plain;,text/html;charset=utf-8', 'text/plain'],
      ['image/png,text/html', 'application/octet-stream'],
    ]
    for (const [mime, served] of cases) {
      const file = await upload('page.bin', mime, `<p>${SCRIPT}</p>`)
      const res = await call('GET', `/api/uploads/${file.id}`, 'human:enrique')
      expect(res.headers.get('content-type'), mime).toBe(served)
      expect(res.headers.get('content-disposition'), mime).toMatch(
        served === 'application/octet-stream' ? /^attachment;/ : /^inline;/,
      )
      expect(res.headers.get('x-content-type-options'), mime).toBe('nosniff')
      await res.body?.cancel()
    }
  })

  it('keeps the charset a text file was stored with, and only a plain one', async () => {
    const cases: [string, string][] = [
      ['text/plain; charset=utf-8', 'text/plain; charset=utf-8'],
      ['TEXT/PLAIN;Charset="UTF-8"', 'text/plain; charset=utf-8'],
      ['text/markdown; format=flowed; charset=windows-1251', 'text/markdown; charset=windows-1251'],
      ['application/json; charset=utf-8', 'application/json; charset=utf-8'],
      ['text/plain', 'text/plain'],
      ['image/png; charset=utf-8', 'image/png'],
      ['text/plain; charset=utf-8, text/html', 'text/plain'],
      ['text/plain; charset=utf-8;,text/html', 'text/plain'],
      ['text/plain; charset=utf-8; a=b,text/html', 'text/plain'],
      ['text/plain; charset="utf-8,text/html"', 'text/plain'],
      ['text/plain; charset="utf-8', 'text/plain'],
    ]
    for (const [mime, served] of cases) {
      const file = await upload('build.log', mime, 'build ok ✓ / café / 日本語')
      const res = await call('GET', `/api/uploads/${file.id}`, 'human:enrique')
      expect(res.headers.get('content-type'), mime).toBe(served)
      expect(res.headers.get('content-disposition'), mime).toMatch(/^inline;/)
      expect(await res.text(), mime).toBe('build ok ✓ / café / 日本語')
    }
  })

  it('keeps a range request for markup a download too', async () => {
    const page = await upload('range.html', 'text/html', `<p>${SCRIPT}</p>`)
    const res = await call('GET', `/api/uploads/${page.id}`, 'human:enrique', undefined, {
      range: 'bytes=0-3',
    })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/)
    await res.body?.cancel()
  })

  it('still shows pictures, videos and PDFs inline, with the type sniffing turned off', async () => {
    const png = await upload('shot.png', 'image/png', 'not really a png')
    const res = await call('GET', `/api/uploads/${png.id}`, 'human:enrique')
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('content-disposition')).toMatch(/^inline;/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    await res.body?.cancel()

    const pdf = await upload('report.pdf', 'application/pdf', '%PDF-1.4')
    const pdfRes = await call('GET', `/api/uploads/${pdf.id}`, 'human:enrique')
    expect(pdfRes.headers.get('content-disposition')).toMatch(/^inline;/)
    await pdfRes.body?.cancel()
  })
})
