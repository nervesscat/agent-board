import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'
import { afterAll, describe, expect, it } from 'vitest'

import { DEFAULT_LOOK, decideDefaultLook } from './defaultLook'
import { applyMigrations, MIGRATIONS_SEEN } from './migrate'

/** Which boards start in the toy look: decided by the server at the first start that knows it, and kept. */

const folder = path.resolve('drizzle')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-default-look-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** The migrations of the last version without the toy look. */
function oldVersion(): string {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
  const end = journal.entries.findIndex((entry) => entry.tag === '20261227062458_special_zarda')
  expect(end).toBeGreaterThan(0)
  const dir = fs.mkdtempSync(path.join(tmp, 'drizzle-'))
  fs.mkdirSync(path.join(dir, 'meta'))
  const entries = journal.entries.slice(0, end + 1)
  for (const { tag } of entries)
    fs.copyFileSync(path.join(folder, `${tag}.sql`), path.join(dir, `${tag}.sql`))
  fs.writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }))
  return dir
}

/** A start of this version on a board's database, as src/db/index.ts does it. */
function start(sqlite: Database.Database) {
  applyMigrations(sqlite, folder)
  decideDefaultLook(sqlite)
  return (sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(DEFAULT_LOOK) as { value: string })
    .value
}

const now = '2026-12-29T00:00:00.000Z'
const project = (sqlite: Database.Database) =>
  sqlite.prepare('INSERT INTO projects (name, created_at) VALUES (?, ?)').run('Bakery', now)
const person = (sqlite: Database.Database) =>
  sqlite.prepare("INSERT INTO actors (name, kind, last_seen_at) VALUES ('Ana', 'human', ?)").run(now)

describe('the look a board starts in', () => {
  it('is the toy one on a new board, and stays it once the board has data', () => {
    const sqlite = new Database(':memory:')
    expect(start(sqlite)).toBe('"toy"')
    project(sqlite)
    person(sqlite)
    expect(start(sqlite)).toBe('"toy"')
  })

  it('is the plain one on a board that was in use, and stays it over a second update', () => {
    for (const use of [project, person]) {
      const sqlite = new Database(':memory:')
      applyMigrations(sqlite, oldVersion())
      use(sqlite)
      expect(start(sqlite)).toBe('"plain"')
      expect(start(sqlite)).toBe('"plain"')
      // Not even with everything deleted since: the board was somebody's.
      sqlite.exec('DELETE FROM projects; DELETE FROM actors')
      expect(start(sqlite)).toBe('"plain"')
    }
  })

  it('is the toy one on a board an older version only started: what a server writes by itself is no data', () => {
    const sqlite = new Database(':memory:')
    applyMigrations(sqlite, oldVersion())
    sqlite
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .run(MIGRATIONS_SEEN, JSON.stringify({ at: 1, announced: [1] }))
    expect(start(sqlite)).toBe('"toy"')
  })
})
