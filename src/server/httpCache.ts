import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const zip = promisify(gzip)

/** Below this an answer fits a packet or two: compressing it saves nothing a person could notice. */
const ZIP_FROM = 1024

/** Whether an If-None-Match header names this tag (weakly, as the header is compared). */
const names = (header: string | null, etag: string) =>
  header !== null &&
  (header.trim() === '*' ||
    header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag.replace(/^W\//, '')))

/** Whether the caller takes gzip: named, or covered by `*`, and not refused with q=0. */
export function takesGzip(accept: string | null): boolean {
  const rules = new Map(
    (accept ?? '').split(',').map((part) => {
      const [name, ...params] = part.trim().toLowerCase().split(';')
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((v) => v !== undefined)
      return [name!.trim(), q === undefined ? 1 : Number(q)] as const
    }),
  )
  return (rules.get('gzip') ?? rules.get('*') ?? 0) > 0
}

/**
 * A read of the API as it goes out: the same answer twice is sent once. A JSON answer to a GET gets a tag of
 * its content, a caller that already holds it gets a 304 with no body, and one that takes gzip gets it zipped.
 * The browser keeps the answer and asks again each time (`no-cache`), so nothing old is shown as new.
 *
 * Everything else passes through as it is: writes, errors, files and their ranges, event streams, and an
 * answer that names a cache rule of its own.
 */
export async function sendOnce(request: Request, response: Response): Promise<Response> {
  if (request.method !== 'GET' || response.status !== 200 || !response.body) return response
  if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return response
  if (response.headers.has('cache-control') || response.headers.has('content-encoding')) return response
  const body = Buffer.from(await response.arrayBuffer())
  const headers = new Headers(response.headers)
  // Weak: the zipped and the plain answer share it.
  const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`
  headers.set('etag', etag)
  headers.set('cache-control', 'private, no-cache')
  headers.append('vary', 'Accept-Encoding')
  if (names(request.headers.get('if-none-match'), etag)) {
    headers.delete('content-type')
    headers.delete('content-length')
    return new Response(null, { status: 304, headers })
  }
  const zipped = body.length >= ZIP_FROM && takesGzip(request.headers.get('accept-encoding'))
  if (zipped) headers.set('content-encoding', 'gzip')
  const sent = zipped ? await zip(body) : body
  headers.set('content-length', String(sent.length))
  return new Response(new Uint8Array(sent), { status: 200, headers })
}
