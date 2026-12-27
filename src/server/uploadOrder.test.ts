import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The config reads STORAGE when it loads: this file runs with an S3 store whose big files take longer to store.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-order-'))
process.env.DATA_DIR = tmp

let uploads: typeof import('./uploads')
let server: http.Server
beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const big = Number(req.headers['content-length'] ?? 0) > 1024 * 1024
      setTimeout(
        () => {
          res.writeHead(200, { etag: '"stand-in"' })
          res.end()
        },
        big ? 300 : 0,
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.STORAGE = 's3'
  process.env.S3_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.S3_BUCKET = 'b'
  process.env.S3_ACCESS_KEY = 'k'
  process.env.S3_SECRET_KEY = 's'
  uploads = await import('./uploads')
})

describe('files saved for one call', () => {
  it('keep the order they were given in, though a bigger one takes longer to store', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'given-'))
    const before = path.join(dir, '1-before.png')
    const after = path.join(dir, '2-after.png')
    fs.writeFileSync(before, Buffer.alloc(3 * 1024 * 1024, 1))
    fs.writeFileSync(after, Buffer.alloc(1, 2))
    const saved = await uploads.saveFromPaths([before, after], 'ana')
    expect(saved.map((a) => a.name)).toEqual(['1-before.png', '2-after.png'])
    // Listed by when they arrived: the first given must arrive first.
    expect(saved[0]!.id).toBeLessThan(saved[1]!.id)
  })
})
