import http from 'node:http'
import https from 'node:https'

/**
 * Whether a request's path holds a percent escape that does not decode (`/login%`, `/api/x/%zz`). The framework
 * decodes the path before any of the board's code runs: such a path throws a URIError out of the request
 * listener, which never answers, so the browser waits for good. A valid escape, `%25` included, is not one.
 */
export function malformedPath(url: string | undefined): boolean {
  const path = (url ?? '').split(/[?#]/, 1)[0] ?? ''
  if (!path.includes('%')) return false
  return decodeOrNull(path) === null
}

/**
 * The decoded path, or null when it does not decode. The result is returned and used: a build drops a call whose
 * value nothing reads (it takes decodeURI for pure), and then no bad path would ever be caught.
 */
function decodeOrNull(path: string): string | null {
  try {
    return decodeURI(path)
  } catch {
    return null
  }
}

/** The request listener the built board's server runs: a malformed path gets a 400 here, anything else goes on. */
export function answerMalformedPaths<
  L extends (req: http.IncomingMessage, res: http.ServerResponse) => unknown,
>(listener: L): L {
  return function (this: unknown, req: http.IncomingMessage, res: http.ServerResponse) {
    if (malformedPath(req.url)) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      return res.end('Bad Request')
    }
    return listener.call(this, req, res)
  } as L
}

const KEY = Symbol.for('agent-board.malformed-path-hook')
const kept = ((globalThis as { [KEY]?: { installed?: boolean } })[KEY] ??= {})

/**
 * Wraps `http.createServer` (and https's) so every server the built board creates answers a malformed path at
 * once (src/server/plugins/badPaths.ts, before the server is made, as keepAlive.ts does). Kept on `globalThis`,
 * so the wrapper is not stacked once per reload.
 */
export function installBadPaths(): void {
  if (kept.installed) return
  kept.installed = true
  for (const mod of [http, https] as const) {
    const create = mod.createServer as unknown as (...args: unknown[]) => http.Server
    const patched = function (this: unknown, ...args: unknown[]) {
      const wrapped = args.map((a) =>
        typeof a === 'function'
          ? answerMalformedPaths(a as (req: http.IncomingMessage, res: http.ServerResponse) => unknown)
          : a,
      )
      return create.apply(this, wrapped)
    }
    ;(mod as { createServer: unknown }).createServer = patched
  }
}
