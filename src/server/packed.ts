import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { onThisMachine } from './auth'

const pack = promisify(gzip)

/** Under this many bytes an answer fits in one packet: packing it saves a reader nothing. */
const WORTH_BYTES = 1_400

/**
 * An answer of the API packed (gzip) for a reader on another device, which reaches the board over a line: a
 * ticket's page asks for nearly half a megabyte of JSON, and the board's page for its tickets again every ten
 * seconds, which on a phone is seconds of waiting and megabytes of data. JSON packs to a tenth. A reader on this
 * machine has no line to save and gets the answer as it is, and so does one that does not say it can unpack it.
 *
 * Reads only: the answer of a write may carry a token shown once, and how well a text packs tells what is in it.
 */
export async function packedForTheLine(request: Request, answer: Response): Promise<Response> {
  if (request.method !== 'GET' || !answer.body || answer.headers.has('content-encoding')) return answer
  if (!answer.headers.get('content-type')?.startsWith('application/json')) return answer
  if (!/\bgzip\b/i.test(request.headers.get('accept-encoding') ?? '')) return answer
  if (onThisMachine(request)) return answer
  const text = Buffer.from(await answer.arrayBuffer())
  const headers = new Headers(answer.headers)
  headers.append('vary', 'Accept-Encoding')
  const init = { status: answer.status, statusText: answer.statusText, headers }
  if (text.length < WORTH_BYTES) return new Response(text, init)
  const packed = await pack(text)
  headers.set('content-encoding', 'gzip')
  headers.set('content-length', String(packed.length))
  return new Response(packed, init)
}
