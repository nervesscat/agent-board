import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'

import type { Plugin } from 'vite'

import { isPreviewPath } from './previewPaths.ts'

/**
 * The body of a request the server hands over without one. srvx gives a GET or HEAD no body stream even when the
 * caller sent one (its Content-Length or chunked coding says so), and keeps the Node request it came in on as
 * `runtime.node.req`: that request's bytes are the body. Null when the request declares none.
 */
export function bodyOfNodeRequest(request: Request): ReadableStream<Uint8Array> | null {
  const node = (request as Request & { runtime?: { node?: { req?: IncomingMessage } } }).runtime?.node?.req
  if (!node) return null
  if (!Number(node.headers['content-length']) && !node.headers['transfer-encoding']) return null
  return Readable.toWeb(node) as ReadableStream<Uint8Array>
}

interface Dispatcher {
  dispatchFetch(request: Request): Promise<Response>
}

/**
 * Under `vite dev` a request passes from Vite's process to Nitro's worker, and there too srvx leaves the body of a
 * GET or HEAD out while its headers still declare it: the worker, and the preview behind it, would wait for bytes
 * that never come. A request for a preview (`/p/...`) is handed to the worker with its body.
 */
export const previewBodiesReachTheBoard = (): Plugin => ({
  name: 'agent-board:preview-bodies-reach-the-board',
  apply: 'serve',
  configureServer(server) {
    const nitro = server.environments.nitro as unknown as Dispatcher | undefined
    if (!nitro) return
    const dispatch = nitro.dispatchFetch.bind(nitro)
    nitro.dispatchFetch = (request) => {
      if (!request.body && isPreviewPath(new URL(request.url).pathname)) {
        const body = bodyOfNodeRequest(request)
        if (body) Object.defineProperty(request, 'body', { value: body })
      }
      return dispatch(request)
    }
  },
})
