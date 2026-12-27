import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, expect, it } from 'vitest'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

it("lists every ticket's repos in one go as it lists one ticket's", async () => {
  const { db, schema } = await import('#/db')
  const { ticketRepoList, ticketRepoLists } = await import('./ticketRepos')
  const project = (name: string) => db.insert(schema.projects).values({ name }).returning().get().id
  const repo = (projectId: number, name: string) =>
    db
      .insert(schema.repos)
      .values({ projectId, name, repoPath: path.join(tmp, name) })
      .returning()
      .get().id
  const spanned = project('spanned')
  const [a, b, c] = ['a', 'b', 'c'].map((name) => repo(spanned, name)) as [number, number, number]
  const elsewhere = repo(project('elsewhere'), 'other')
  const ticket = (repoId: number | null, others: number[] = []) => {
    const t = db
      .insert(schema.tickets)
      .values({ projectId: spanned, title: 't', createdBy: 'x', branch: 'work', repoId })
      .returning()
      .get()
    // Written last first: the order is the position's, not the rows'.
    for (const [i, repoId] of [...others.entries()].reverse())
      db.insert(schema.ticketRepos)
        .values({ ticketId: t.id, repoId, position: i + 1, branch: `work-${repoId}`, baseBranch: 'main' })
        .run()
    return t
  }
  const tickets = [
    ticket(null),
    ticket(b),
    ticket(null, [c, a]),
    ticket(c, [b, a, c]),
    ticket(a, [elsewhere]),
  ]
  const lists = ticketRepoLists(spanned, tickets)
  for (const t of tickets) expect(lists.get(t.id)).toEqual(ticketRepoList(t))
  expect(lists.get(tickets[2]!.id)!.map((r) => r.repoId)).toEqual([a, c])

  const none = project('none')
  const alone = db
    .insert(schema.tickets)
    .values({ projectId: none, title: 't', createdBy: 'x' })
    .returning()
    .get()
  expect(ticketRepoLists(none, [alone]).get(alone.id)).toEqual(ticketRepoList(alone))
})
