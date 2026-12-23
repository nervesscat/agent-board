import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-stages-'))
process.env.DATA_DIR = tmp

let dbm: typeof import('#/db')
let features: typeof import('./features')
let prTickets: typeof import('./prTickets')
let projects: typeof import('./projects')
let matchStages: typeof import('./stages').matchStages
let handle: (input: { request: Request; actor: string }) => Promise<Response>
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  prTickets = await import('./prTickets')
  projects = await import('./projects')
  matchStages = (await import('./stages')).matchStages
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  handle = guard(({ request, actor }: { request: Request; actor: string }) => api.handle(request, actor))
})

const call = (method: string, pathname: string) =>
  handle({ request: new Request(`http://localhost${pathname}`, { method }), actor: 'enrique' })

describe('a stage that holds only a PR’s own ticket', () => {
  it('is counted on the page, so the removal asks where the ticket goes, and the ticket moves there', async () => {
    const { db, schema } = dbm
    const projectId = projects.createProject({ name: 'stage with a pr ticket' }, 'enrique').id
    const now = new Date().toISOString()
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'api',
        repoPath: '/r/stage-pr-api',
        baseBranch: 'main',
        githubRepo: 'acme/api',
      })
      .returning()
      .get()
    db.insert(schema.prs)
      .values({
        projectId,
        repoId: repo.id,
        number: 7,
        title: 'seven',
        url: 'https://github.com/acme/api/pull/7',
        author: 'ana',
        headRef: 'feat/seven',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: now,
        fetchedAt: now,
      })
      .run()
    prTickets.openPrTickets(projectId, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, projectId)).get()!
    features.updateTicket(own.id, { status: 'blocked' }, 'enrique')

    const page = (await (await call('GET', `/api/projects/${projectId}/stages`)).json()) as {
      key: string
      id: number
      tickets: number
    }[]
    const blocked = page.find((s) => s.key === 'blocked')!
    // The page counts the ticket the removal will move, so its window asks where it goes.
    expect(blocked.tickets).toBe(1)

    const refused = await call('DELETE', `/api/projects/${projectId}/stages/${blocked.id}`)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: '1 ticket in Blocked; say where they go' })

    const target = page.find((s) => s.key !== 'blocked')!.key
    expect(
      (await call('DELETE', `/api/projects/${projectId}/stages/${blocked.id}?moveTo=${target}`)).status,
    ).toBe(200)
    expect(features.getTicket(own.id)).toMatchObject({ status: target })
  })
})

describe('a status filter names a stage as a move does', () => {
  it("takes a stage's own key before another stage's name, so the same word means the same stage in a list and a move", () => {
    const stages = [
      { key: 'review_2', name: 'Review', kind: 'review' },
      { key: 'review', name: 'In review', kind: 'review' },
    ] as unknown as Parameters<typeof matchStages>[0]
    expect([...matchStages(stages, ['review'])]).toEqual(['review'])
    // A name typed as it is shown still takes the stage it names, as a move takes it.
    expect([...matchStages(stages, ['In review'])]).toEqual(['review'])
  })
})
