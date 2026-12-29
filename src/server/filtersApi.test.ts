import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-filters-api-'))
process.env.DATA_DIR = tmp

let handle: (request: Request) => Promise<Response>
let pid: number
beforeAll(async () => {
  const dbm = await import('#/db')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`, any other error a 500.
  const guarded = guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))
  handle = (request) => guarded({ request })
  pid = dbm.db.insert(dbm.schema.projects).values({ name: 'filters' }).returning().get().id
})

async function get(pathname: string) {
  const res = await handle(new Request(`http://localhost${pathname}`))
  return { status: res.status, body: (await res.json()) as any }
}

describe('a filter the REST API cannot read', () => {
  it('answers 400 naming the filter, as the parent filter of the same route does', async () => {
    expect(await get(`/api/projects/${pid}/tickets?status=todo`)).toMatchObject({ status: 200, body: [] })
    expect(await get(`/api/projects/${pid}/tickets?parent=x`)).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('parent') },
    })

    // A trailing comma makes an empty stage key.
    const trailing = await get(`/api/projects/${pid}/tickets?status=todo,`)
    expect(trailing.status).toBe(400)
    expect(trailing.body.error).toMatch(/^status:/)

    const archived = await get(`/api/projects/${pid}/tickets?archived=yes`)
    expect(archived.status).toBe(400)
    expect(archived.body.error).toMatch(/^archived:/)
  })

  it('answers 400 naming the date of the daily report when it is not a day', async () => {
    const res = await get('/api/daily?date=today')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/^date:/)
    expect((await get('/api/daily?date=2026-12-24')).status).toBe(200)
  })
})
