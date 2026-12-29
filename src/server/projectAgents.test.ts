import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import { CHARACTERS } from '#/lib/characters'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-faces-'))

let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let agents: typeof import('./projectAgents')
let projects: typeof import('./projects')
beforeAll(async () => {
  ;({ db, schema } = await import('#/db'))
  agents = await import('./projectAgents')
  projects = await import('./projects')
})

const project = () => db.insert(schema.projects).values({ name: 'p' }).returning().get().id
const add = (projectId: number, name: string, more = {}) =>
  agents.createAgent(projectId, { name, ...more }, 'enrique')
const picture = () =>
  db
    .insert(schema.attachments)
    .values({ name: 'f.png', mime: 'image/png', size: 1, storedAs: 'f.png', uploadedBy: 'enrique' })
    .returning()
    .get().id

describe("an agent's character", () => {
  it('is its own in the project while there are free ones, and shared after that', () => {
    const p = project()
    const given = Array.from({ length: 21 }, (_, i) => add(p, `a${i}`).character)
    expect(new Set(given.slice(0, 20)).size).toBe(20)
    expect(given[20]).toBe(given[0])
    // Another project starts again.
    expect(add(project(), 'other').character).toBe(given[0])
  })

  it('stays through a rename, and when the agents before it go', () => {
    const p = project()
    const [first, second] = [add(p, 'one'), add(p, 'two')]
    agents.deleteAgent(first.id, 'enrique')
    expect(agents.updateAgent(second.id, { name: 'renamed' }, 'enrique').character).toBe(second.character)
    // The one that left is free again.
    expect(add(p, 'three').character).toBe(first.character)
  })

  it('gives way to an uploaded picture, and is there again without it', () => {
    const p = project()
    const file = picture()
    const a = add(p, 'painter', { avatarId: file, character: 'cat' })
    expect(a).toMatchObject({ avatarUrl: `/api/uploads/${file}`, character: 'cat' })
    // Picking a character alone leaves the picture where it is.
    expect(agents.updateAgent(a.id, { character: 'fish' }, 'enrique').avatarUrl).toBe(a.avatarUrl)
    expect(agents.updateAgent(a.id, { avatarId: null }, 'enrique')).toMatchObject({
      avatarUrl: null,
      character: 'fish',
    })
  })

  it('is the same on the project and on the list of projects, also for a key this version does not know', () => {
    const p = project()
    const a = add(p, 'future')
    db.update(schema.agents).set({ character: 'dragon' }).where(eq(schema.agents.id, a.id)).run()
    const shown = agents.getAgent(a.id).character
    expect(CHARACTERS).toContain(shown)
    expect(projects.listProjectsWithStages().find((x) => x.id === p)!.agents).toEqual([
      { id: a.id, name: 'future', avatarUrl: null, character: shown },
    ])
  })
})
