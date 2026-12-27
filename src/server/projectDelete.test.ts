import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-project-delete-'))
process.env.DATA_DIR = tmp

let dbm: typeof import('#/db')
let handle: (request: Request) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`. A bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? 'claude' : 'enrique'),
  )
  handle = (request) => guarded({ request })
}, 900_000)

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

/** A project with a repo, as a ticket can be made in it (the repo is a row, not a checkout, for this test). */
async function projectWithTicket(name: string, title: string) {
  const made = await call('POST', '/api/projects', { name })
  expect(made.status).toBe(201)
  const pid = made.body.id as number
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: pid, name, repoPath: `/tmp/${name}` })
    .run()
  const ticket = await call('POST', `/api/projects/${pid}/tickets`, { title })
  expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
  return { pid, ticketId: ticket.body.id as number }
}

describe('deleting a project', () => {
  it('is the human only: an agent gets 403 and the project and its tickets stay', async () => {
    const { pid, ticketId } = await projectWithTicket('keep-me', 'a ticket of this project')

    const refused = await call('DELETE', `/api/projects/${pid}`, undefined, 'agent')
    expect(refused.status).toBe(403)
    expect(refused.body.error).toMatch(/only the human deletes a project/)

    // Nothing changed: the human still reads the project and its ticket.
    expect((await call('GET', `/api/projects/${pid}`)).status).toBe(200)
    expect((await call('GET', `/api/tickets/${ticketId}`)).status).toBe(200)
  })

  it('still lets the human delete it, with its tickets', async () => {
    const { pid, ticketId } = await projectWithTicket('delete-me', 'goes with the project')

    expect((await call('DELETE', `/api/projects/${pid}`)).body).toEqual({ ok: true })
    expect((await call('GET', `/api/projects/${pid}`)).status).toBe(404)
    expect((await call('GET', `/api/tickets/${ticketId}`)).status).toBe(404)
  })
})
