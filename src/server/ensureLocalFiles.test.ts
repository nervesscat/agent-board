import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The config reads STORAGE when it loads: this file runs with an S3 store (a stand-in server below).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-ensure-'))
process.env.DATA_DIR = tmp

let uploads: typeof import('./uploads')
let server: http.Server
beforeAll(async () => {
  // A stand-in S3: `here.png` is in the bucket, `broken.png` answers as a failing store, any other key is gone.
  server = http.createServer((req, res) => {
    req.resume()
    // The SDK adds a query (?x-id=GetObject) to the key's path.
    const key = new URL(req.url ?? '/', 'http://stand-in').pathname
    if (key === '/b/here.png') {
      res.writeHead(200, { 'content-length': 4, 'content-type': 'image/png' })
      res.end('png!')
    } else if (key === '/b/broken.png') {
      res.writeHead(500, { 'content-type': 'application/xml' })
      res.end('<?xml version="1.0"?><Error><Code>InternalError</Code><Message>down</Message></Error>')
    } else {
      res.writeHead(404, { 'content-type': 'application/xml' })
      res.end('<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>gone</Message></Error>')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.STORAGE = 's3'
  process.env.S3_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.S3_BUCKET = 'b'
  process.env.S3_ACCESS_KEY = 'k'
  process.env.S3_SECRET_KEY = 's'
  uploads = await import('./uploads')
})

const file = (storedAs: string) => ({ name: storedAs, storedAs, path: path.join(tmp, 'cache', storedAs) })

describe('ensureLocalFiles with s3', () => {
  it('marks a file the store no longer has as missing, and still answers the rest of the ticket', async () => {
    const ticket = {
      id: 1,
      title: 'a ticket',
      updates: [{ body: 'with files', attachments: [file('here.png'), file('gone.png')] }],
    }
    const out = await uploads.ensureLocalFiles(ticket)
    expect(out.title).toBe('a ticket')
    expect(out.updates[0]!.body).toBe('with files')
    const [here, gone] = out.updates[0]!.attachments
    expect(here!.path).toBe(path.join(tmp, 'cache', 'here.png'))
    expect(fs.existsSync(here!.path)).toBe(true)
    expect(gone).toEqual({ name: 'gone.png', storedAs: 'gone.png', missing: true })
  })

  it('still fails the whole answer when the store is failing, not missing the file', async () => {
    await expect(uploads.ensureLocalFiles({ attachments: [file('broken.png')] })).rejects.toMatchObject({
      status: 503,
    })
  })
})
