import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-')))
process.env.DATA_DIR = path.join(tmp, 'data')

const bridge = await import('./previewUpgradeBridge')

afterEach(() => {
  bridge.stopPreviewUpgradeBridge()
  vi.restoreAllMocks()
})

describe('the preview upgrade bridge', () => {
  it('listens on loopback without keeping the process alive', async () => {
    const create = http.createServer.bind(http) as (...args: unknown[]) => http.Server
    const unrefs: ReturnType<typeof vi.spyOn>[] = []
    vi.spyOn(http, 'createServer').mockImplementation((...args: unknown[]) => {
      const server = create(...args)
      unrefs.push(vi.spyOn(server, 'unref'))
      return server
    })
    const started = bridge.startPreviewUpgradeBridge()
    expect(started).not.toBeNull()
    await vi.waitFor(() => expect(started!.listening).toBe(true))
    expect(started!.address()).toMatchObject({ address: '127.0.0.1' })
    expect(unrefs).toHaveLength(1)
    expect(unrefs[0]).toHaveBeenCalled()
  })
})
