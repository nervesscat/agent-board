import type Database from 'better-sqlite3'

/** The look a board starts in: the toy one, or the plain one it had before the toy look existed. */
export type BoardLook = 'toy' | 'plain'

/** The `settings` key the board's own starting look is kept under. */
export const DEFAULT_LOOK = 'defaultLook'

/**
 * What a board in use has at least one row of: a project, a person's passkey, an agent's token, or a name that
 * signed in. Rows the server writes by itself as it starts (the alerts' marker in `settings`) do not count.
 */
const IN_USE = ['projects', 'passkeys', 'agent_tokens', 'actors'] as const

/**
 * Decides which look this board starts in, once, and keeps the answer: a board with no data is a new one and
 * starts in the toy look; a board somebody already uses keeps the plain look it had, on every browser that has
 * not picked one. The answer is written the first time a version that knows the toy look opens the database, before
 * any request is served, and never again: a new board stays a toy board once it has data, and a later update
 * finds the answer there. Call it after the migrations, so every table is there.
 */
export function decideDefaultLook(sqlite: Database.Database): void {
  sqlite
    .transaction(() => {
      if (sqlite.prepare('SELECT 1 FROM settings WHERE key = ?').get(DEFAULT_LOOK)) return
      const inUse = IN_USE.some((table) => sqlite.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get())
      const look: BoardLook = inUse ? 'plain' : 'toy'
      sqlite
        .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
        .run(DEFAULT_LOOK, JSON.stringify(look))
    })
    .immediate()
}
