import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-paths-'))
process.env.DATA_DIR = tmp

let uploads: typeof import('./uploads')
beforeAll(async () => {
  uploads = await import('./uploads')
})

describe('uploads by path', () => {
  it('refuses a file over 200 MB with 413 before reading it, however big it is', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'big-'))
    const big = path.join(dir, 'screen.mp4')
    // A sparse file of 2.4 GB: more than a buffer can hold, and no disk spent on it.
    fs.writeFileSync(big, '')
    fs.truncateSync(big, 2_400_000_000)
    await expect(uploads.saveFromPath(big, 'ana')).rejects.toMatchObject({ status: 413 })
  })

  it.skipIf(process.getuid?.() === 0)(
    'names a file the board cannot read, with 403, instead of an internal error',
    async () => {
      const dir = fs.mkdtempSync(path.join(tmp, 'locked-'))
      const locked = path.join(dir, 'locked.png')
      fs.writeFileSync(locked, 'png')
      fs.chmodSync(locked, 0o000)
      try {
        await expect(uploads.saveFromPath(locked, 'ana')).rejects.toMatchObject({ status: 403 })
      } finally {
        fs.chmodSync(locked, 0o600)
      }
    },
  )
})
