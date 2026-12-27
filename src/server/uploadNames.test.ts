import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-names-'))
process.env.DATA_DIR = tmp

let uploads: typeof import('./uploads')
let storage: typeof import('./storage')
beforeAll(async () => {
  uploads = await import('./uploads')
  storage = await import('./storage')
})

const data = Buffer.from('bytes').toString('base64')

describe('stored file names', () => {
  it('stores a file whose name has a dot near its start and a long rest, without a file-name-length error', async () => {
    // "1. " and 115 Cyrillic letters: 233 bytes, which the file system accepts as a plain name.
    const name = `1. ${'я'.repeat(115)}`
    expect(Buffer.byteLength(name)).toBe(233)
    const a = await uploads.saveBase64(name, data, 'ana')
    expect(a.name).toBe(name)
    expect(fs.existsSync(storage.fileStore.localPath(a.storedAs))).toBe(true)
  })

  it('stores a long name whose part after the last dot is not an extension the same way', async () => {
    const name = `notes.${'b'.repeat(240)}`
    const a = await uploads.saveBase64(name, data, 'ana')
    expect(fs.existsSync(storage.fileStore.localPath(a.storedAs))).toBe(true)
  })

  it('keeps a normal extension, in lower case, on the stored name', async () => {
    const a = await uploads.saveBase64('Shot.PNG', data, 'ana')
    expect(a.storedAs).toMatch(/^[0-9a-f-]{36}\.png$/)
    const b = await uploads.saveBase64('config.mts', data, 'ana')
    expect(b.storedAs).toMatch(/^[0-9a-f-]{36}\.mts$/)
  })
})
