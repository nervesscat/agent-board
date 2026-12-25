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

  it('refuses base64 with characters lost from the middle, which the padding gives away, with a 400', async () => {
    // 20 bytes: 28 characters with one '=' of padding. Losing one character from the middle leaves 27.
    const text = png.toString('base64')
    expect(text.endsWith('=')).toBe(true)
    await expect(
      uploads.saveBase64('lost.png', text.slice(0, 10) + text.slice(11), 'ana'),
    ).rejects.toMatchObject({
      status: 400,
    })
    // 61 bytes: 84 characters with '==' of padding. Losing two from the middle leaves 82, not a multiple of 4.
    const longer = Buffer.concat([png, Buffer.alloc(41, 1)]).toString('base64')
    expect(longer.endsWith('==')).toBe(true)
    await expect(
      uploads.saveBase64('lost-two.png', longer.slice(0, 20) + longer.slice(22), 'ana'),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('refuses a long run of padding that is not at the end without holding the server up', async () => {
    // The check runs on the server's only thread: its time must not grow with the square of the length.
    const run = '='.repeat(100_000)
    for (const text of [`${run}x`, `iVBO${run}Rw0K`, `data:image/png;base64,iVBO${run}x`]) {
      const before = process.cpuUsage()
      await expect(uploads.saveBase64('shot.png', text, 'ana')).rejects.toMatchObject({ status: 400 })
      const used = process.cpuUsage(before)
      expect((used.user + used.system) / 1000).toBeLessThan(2000)
    }
  }, 60_000)
})
