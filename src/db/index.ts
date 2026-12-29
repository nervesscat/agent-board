import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'

import { cacheDir, config, logsDir, uploadsDir } from '#/server/config'
import { decideDefaultLook } from './defaultLook'
import { applyMigrations, upgradeLegacyMarker } from './migrate'
import * as schema from './schema'

for (const dir of [config.dataDir, uploadsDir, cacheDir, logsDir]) fs.mkdirSync(dir, { recursive: true })

const sqlite = new Database(path.join(config.dataDir, 'board.db'))
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
// Wait this long for another connection's write lock before answering SQLITE_BUSY; the write path
// then tries the whole create again a couple of times (`./busy`), since the lock is normally held for
// a moment only.
sqlite.pragma('busy_timeout = 5000')

export const db = drizzle(sqlite, { schema })

// Migrations are committed in ./drizzle (drizzle-kit generate); applying them at boot keeps `pnpm dev` zero-setup.
// The alert marker is upgraded first, so the migrations this boot applies are not in its announced list.
upgradeLegacyMarker(sqlite)
applyMigrations(sqlite, path.resolve(process.cwd(), 'drizzle'))
// Before the first write of anybody: a board that has no data now is a new one.
decideDefaultLook(sqlite)

export { schema }
