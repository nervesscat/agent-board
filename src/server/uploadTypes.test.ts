import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-types-'))

let uploads: typeof import('./uploads')
let db: typeof import('#/db')
beforeAll(async () => {
  uploads = await import('./uploads')
  db = await import('#/db')
})

describe('the type of an upload', () => {
  it('is what its name says when it came without one, as a command line sends it', async () => {
    const types: Record<string, string> = {}
    for (const name of ['shot.png', 'Theme.MP3', 'take.wav', 'table.csv', 'mix.nervess'])
      types[name] = (
        await uploads.saveUpload(new File(['x'], name, { type: 'application/octet-stream' }), 'ana')
      ).mime
    expect(types).toEqual({
      'shot.png': 'image/png',
      'Theme.MP3': 'audio/mpeg',
      'take.wav': 'audio/wav',
      'table.csv': 'text/csv',
      'mix.nervess': 'application/octet-stream',
    })
  })

  it('is what came with it, when something did', async () => {
    const a = await uploads.saveUpload(new File(['x'], 'theme.mp3', { type: 'audio/x-own' }), 'ana')
    expect(a.mime).toBe('audio/x-own')
  })

  it('is given to the files stored without one, and to no other', () => {
    const add = (name: string, mime: string) =>
      db.db
        .insert(db.schema.attachments)
        .values({ name, mime, size: 1, storedAs: `${name}-${mime}`, uploadedBy: 'ana' })
        .returning()
        .get().id
    const ids = [
      add('old.mp3', 'application/octet-stream'),
      add('old.pdf', ''),
      add('old.bin', 'application/octet-stream'),
      add('notes.png', 'text/plain'),
    ]
    expect(uploads.typeUntypedFiles()).toBe(2)
    expect(
      ids.map(
        (id) =>
          db.db.select().from(db.schema.attachments).where(eq(db.schema.attachments.id, id)).get()!.mime,
      ),
    ).toEqual(['audio/mpeg', 'application/pdf', 'application/octet-stream', 'text/plain'])
    expect(uploads.typeUntypedFiles()).toBe(0)
  })
})
