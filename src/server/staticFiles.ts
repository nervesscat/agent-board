import type { H3Core } from 'nitro/h3'

import { db } from '#/db'
import { config } from './config'
import { signedIn } from './credentials'
import { guardBoardRequest } from './entrance'
// Registers the entrance Settings saved as the one config.ts serves, before the first file is asked for.
import './tailnetEntrance'

/**
 * Whether the build's own files (`/assets/*`, `public/`) may answer a request: one the guard lets through
 * (entrance.ts) and, through the tailnet entrance, signed in there. The same rule as devEntrance.ts has for the
 * files `vite dev` serves. The sign-in pages need none of them (authPages.ts).
 */
export function mayReadStaticFiles(request: Request): boolean {
  const verdict = guardBoardRequest(request)
  if (!verdict.allow) return false
  return !verdict.entrance || signedIn(db.$client, request.headers, verdict.entrance.host, config.port)
}

/**
 * Nitro answers a path that is a file of the build in a middleware of its own, ahead of the board's server entry
 * (src/server.ts), and so ahead of the guard and the sign-in. This passes a request that may not read them by
 * those middlewares: the board's entry answers it then, as it does any path (403, 401 or the login page).
 */
export function guardStaticFiles(h3: Pick<H3Core, '~middleware'>): void {
  h3['~middleware'] = h3['~middleware'].map(
    (serve) => (event, next) => (mayReadStaticFiles(event.req) ? serve(event, next) : next()),
  )
}
