import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// The module is loaded by Node servers too (through the router): its cross-tab channel must not keep
// such a process alive. A child process loads the module, closes its HTTP server on SIGTERM, and must exit.
const MODULE = new URL('./remembered.ts', import.meta.url).href

const CHILD = `
import { createServer } from 'node:http'
await import(${JSON.stringify(MODULE)})
const server = createServer((_req, res) => res.end('ok'))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.on('SIGTERM', () => {
  server.close(() => console.log('closed'))
})
process.kill(process.pid, 'SIGTERM')
`

// SIGTERM is a POSIX signal. The check is about POSIX signal delivery: on Windows a killed child
// runs no SIGTERM handler, so there is nothing equivalent to test there. Skipped on win32.
const onWindows = process.platform === 'win32'

describe('a server that loaded the module', () => {
  it.skipIf(onWindows)(
    'exits once its HTTP server closes on SIGTERM',
    async () => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk))
      const result = await new Promise<{ code: number | null; signal: string | null } | 'stuck'>(
        (resolve) => {
          const stuck = setTimeout(() => {
            child.kill('SIGKILL')
            resolve('stuck')
          }, 10_000)
          child.on('exit', (code, signal) => {
            clearTimeout(stuck)
            resolve({ code, signal })
          })
        },
      )
      expect(stdout).toContain('closed')
      expect(result).toEqual({ code: 0, signal: null })
    },
    30_000,
  )
})
