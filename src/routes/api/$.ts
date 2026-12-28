import { createFileRoute } from '@tanstack/react-router'

import { api } from '#/server/api'
import { actorOf } from '#/server/auth'
import { api as guard } from '#/server/http'
import { sendOnce } from '#/server/httpCache'

// Every /api/* request lands here; src/server/api.ts holds the actual routes.
const answer = guard(({ request }: { request: Request }) => api.handle(request, actorOf(request)))
const handler = async (ctx: { request: Request }) => sendOnce(ctx.request, await answer(ctx))

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      ANY: handler,
    },
  },
})
