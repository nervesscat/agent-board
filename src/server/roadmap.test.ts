import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-roadmap-'))
process.env.DATA_DIR = tmp

let features: typeof import('./features')
let roadmapModule: typeof import('./roadmap')
let projectId: number
beforeAll(async () => {
  features = await import('./features')
  roadmapModule = await import('./roadmap')
  const { db, schema } = await import('#/db')
  projectId = db.insert(schema.projects).values({ name: 'p' }).returning().get().id
  db.insert(schema.repos).values({ projectId, name: 'api', repoPath: '/r/api', baseBranch: 'main' }).run()
})

const ticket = (title: string, status: string, more: { parentId?: number } = {}) =>
  features.createTicket(
    projectId,
    { title, status, tasks: [{ text: 'Implementation', subtasks: ['A', 'B'] }, 'Pushed'], ...more },
    'claude',
  )

describe('roadmap', () => {
  it('lists the tickets being worked, blocked or in review, with their tasks and lanes', () => {
    const worked = ticket('worked', 'in_progress')
    const lane = ticket('lane', 'in_progress', { parentId: worked.id })
    const sub = ticket('sub-lane', 'blocked', { parentId: lane.id })
    ticket('dropped lane', 'cancelled', { parentId: worked.id })
    const waiting = ticket('waiting', 'blocked')
    const reviewed = ticket('reviewed', 'review')
    ticket('todo', 'todo')
    ticket('done', 'done')

    const view = roadmapModule.roadmap(projectId)
    expect(view.map((t) => t.id).sort()).toEqual([worked.id, waiting.id, reviewed.id].sort())
    const row = view.find((t) => t.id === worked.id)!
    expect(row.tasks.map((t) => t.text)).toEqual(['Implementation', 'A', 'B', 'Pushed'])
    expect(row.tasks[1]!.parentId).toBe(row.tasks[0]!.id)
    expect(row.lanes.map((l) => [l.id, l.depth])).toEqual([
      [lane.id, 0],
      [sub.id, 1],
    ])
  })

  it('gives each row the kind of its stage, so the page can tell blocked and review rows apart without the project', () => {
    const view = roadmapModule.roadmap(projectId)
    const kindOfTicket = (id: number) => view.find((t) => t.id === id)!.stageKind
    const worked = view.find((t) => t.title === 'worked')!
    expect(kindOfTicket(worked.id)).toBe('active')
    expect(worked.lanes.map((l) => [l.title, l.stageKind])).toEqual([
      ['lane', 'active'],
      ['sub-lane', 'blocked'],
    ])
    expect(view.find((t) => t.title === 'waiting')!.stageKind).toBe('blocked')
    expect(view.find((t) => t.title === 'reviewed')!.stageKind).toBe('review')
  })

  it('lists a ticket in an approved-kind stage too, whatever its key', async () => {
    const { createStage } = await import('./stages')
    const go = createStage(projectId, { name: 'Go ahead', kind: 'approved' }, 'enrique')
    const approved = ticket('approved', 'approved')
    const elsewhere = ticket('approved elsewhere', go.key)
    const ids = roadmapModule.roadmap(projectId).map((t) => t.id)
    expect(ids).toContain(approved.id)
    expect(ids).toContain(elsewhere.id)
  })

  it('lists the tickets last updated first, wherever they are placed in their column', async () => {
    const { db, schema } = await import('#/db')
    const { eq } = await import('drizzle-orm')
    const older = ticket('older', 'review')
    const newer = ticket('newer', 'review')
    const at = (id: number, updatedAt: string, rank: number | null) =>
      db.update(schema.tickets).set({ updatedAt, rank }).where(eq(schema.tickets.id, id)).run()
    // The older one is placed at the top of the review column: the board shows it first, the roadmap not.
    at(older.id, '2026-01-01T00:00:00.000Z', 1)
    at(newer.id, '2026-01-02T00:00:00.000Z', null)

    const ids = roadmapModule.roadmap(projectId).map((t) => t.id)
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id))
    const updated = roadmapModule.roadmap(projectId).map((t) => t.updatedAt)
    expect(updated).toEqual([...updated].sort().reverse())
  })

  it('gives every row its tags, complexity and repo, its lanes too', async () => {
    const { db, schema } = await import('#/db')
    const { eq } = await import('drizzle-orm')
    const repo = db.select().from(schema.repos).where(eq(schema.repos.projectId, projectId)).get()!
    const big = features.createTicket(
      projectId,
      {
        title: 'tagged',
        status: 'in_progress',
        tags: ['UI', 'Roadmap'],
        complexity: 'high',
        repoId: repo.id,
      },
      'claude',
    )
    const lane = features.createTicket(
      projectId,
      { title: 'tagged lane', status: 'in_progress', parentId: big.id, tags: ['Docs'], complexity: 'max' },
      'claude',
    )
    const plain = ticket('plain', 'review')

    const view = roadmapModule.roadmap(projectId)
    const row = view.find((t) => t.id === big.id)!
    expect(row).toMatchObject({ tags: ['UI', 'Roadmap'], complexity: 'high', repoId: repo.id })
    expect(row.lanes.find((l) => l.id === lane.id)).toMatchObject({
      tags: ['Docs'],
      complexity: 'max',
      repoId: repo.id,
    })
    // A ticket that names no repo is in the project's first one.
    expect(view.find((t) => t.id === plain.id)).toMatchObject({ tags: [], repoId: repo.id })
  })

  it('answers on the API', async () => {
    const { api } = await import('./api')
    const res = await api.handle(new Request(`http://localhost/api/projects/${projectId}/roadmap`), 'enrique')
    expect(res?.status).toBe(200)
    expect(Array.isArray(await res!.json())).toBe(true)
  })
})
