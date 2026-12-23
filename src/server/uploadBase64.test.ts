import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-base64-'))
process.env.DATA_DIR = tmp

let uploads: typeof import('./uploads')
let storage: typeof import('./storage')
beforeAll(async () => {
  uploads = await import('./uploads')
  storage = await import('./storage')
})

const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex')
const stored = (storedAs: string) => fs.readFileSync(storage.fileStore.localPath(storedAs))

describe('base64 uploads', () => {
  it('stores the picture as it was sent, as plain base64', async () => {
    const a = await uploads.saveBase64('shot.png', png.toString('base64'), 'ana')
    expect(stored(a.storedAs).equals(png)).toBe(true)
  })

  it('takes the data URL prefix a browser or canvas gives off, and stores the same picture', async () => {
    const a = await uploads.saveBase64('shot.png', `data:image/png;base64,${png.toString('base64')}`, 'ana')
    expect(stored(a.storedAs).equals(png)).toBe(true)
    expect(a.mime).toBe('image/png')
  })

  it('refuses text that is not base64, or has nothing to decode, with a 400', async () => {
    await expect(
      uploads.saveBase64('error.png', Buffer.from('<html>error 502</html>').toString('utf8'), 'ana'),
    ).rejects.toMatchObject({ status: 400 })
    await expect(uploads.saveBase64('junk.png', '***', 'ana')).rejects.toMatchObject({ status: 400 })
  })
})
