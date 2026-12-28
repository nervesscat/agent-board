import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real processes: a copy of the app that installed an update (a Node process here, which arranges the
// start and then ends when told), the process that waits for it, and the installed version (a script). The
// board that answers is the test's own server.

const relaunch = new URL('./app/relaunch.mjs', import.meta.url).href

/** The old copy: writes down its pid, says `ready` once it may end, and ends on a line from the test. */
const OLD_COPY = `
(await import('node:fs')).writeFileSync(process.env.OLD_PID, String(process.pid))
const relaunch = await import(${JSON.stringify(relaunch)})
await relaunch[process.argv[1]](JSON.parse(process.argv[2]))
process.stdin.once('data', () => process.exit(0))
process.stdout.write('ready')
`

// deb, rpm, pacman and AppImage are Linux packages: nothing else starts its new version this way.
describe.runIf(process.platform === 'linux')('starting an installed version', () => {
  let dir = ''
  let started = ''
  let logFile = ''
  /** @type {http.Server} */
  let board
  /** Whether the new version's board comes up once it is started. */
  let comesUp = true
  /** @type {import('node:child_process').ChildProcess[]} */
  let copies = []

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-relaunch-'))
    started = path.join(dir, 'started')
    logFile = path.join(dir, 'board.err.log')
    comesUp = true
    copies = []
    board = http.createServer((_req, res) =>
      res.writeHead(comesUp && fs.existsSync(started) ? 200 : 503).end(),
    )
    board.listen(0, '127.0.0.1')
    await once(board, 'listening')
  })
  afterEach(() => {
    for (const copy of copies) copy.kill('SIGKILL')
    board.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** The installed version: writes down whether the old copy still ran, and how it was itself started. */
  function newVersion() {
    const file = path.join(dir, 'agent-board')
    fs.writeFileSync(
      file,
      `#!/bin/sh
if grep -q "^State:.[^Z]" "/proc/$(cat '${dir}/old.pid')/status" 2>/dev/null; then beside=yes; else beside=no; fi
echo "beside=$beside asNode=$ELECTRON_RUN_AS_NODE args=$*" > '${started}.tmp'
mv '${started}.tmp' '${started}'
`,
      { mode: 0o755 },
    )
    return file
  }

  /**
   * `reaped: false`: started by a process that never collects it, so once it ended it stays a zombie.
   * @param {'startAfterExit' | 'startImageAfterExit'} how @param {object} input
   */
  async function oldCopy(how, input, { reaped = true } = {}) {
    const { port } = /** @type {import('node:net').AddressInfo} */ (board.address())
    const all = {
      health: `http://127.0.0.1:${port}/api/health`,
      logFile,
      readyMs: 1500,
      probeMs: 50,
      ...input,
    }
    const run = [process.execPath, '--input-type=module', '-e', OLD_COPY, how, JSON.stringify(all)]
    if (!reaped) run.unshift('/bin/sh', '-c', '"$0" "$@" <&3 & exec sleep 60 >/dev/null')
    const old = spawn(run[0], run.slice(1), {
      env: { ...process.env, OLD_PID: path.join(dir, 'old.pid') },
      stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    })
    copies.push(old)
    const told = /** @type {import('node:stream').Writable} */ (reaped ? old.stdin : old.stdio[3])
    await once(/** @type {import('node:stream').Readable} */ (old.stdout), 'data')
    return {
      end: async () => {
        told.write('end\n')
        if (reaped) await once(old, 'exit')
      },
    }
  }
  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '')
  const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const waited = { timeout: 15_000, interval: 50 }

  it('a package: starts it only once the old copy has ended, as an app and not as Node', async () => {
    const old = await oldCopy('startAfterExit', { binary: newVersion() })
    await pause(500)
    expect(fs.existsSync(started)).toBe(false)
    await old.end()
    await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true), waited)
    expect(fs.readFileSync(started, 'utf8')).toBe('beside=no asNode= args=\n')
    // It answered, so nothing is reported, past the time it had to.
    await pause(2000)
    expect(log()).toBe('')
  }, 30_000)

  it('a package: one that never answers is reported, with the binary to start by hand', async () => {
    comesUp = false
    const binary = newVersion()
    await (await oldCopy('startAfterExit', { binary })).end()
    await vi.waitFor(() => expect(log()).not.toBe(''), waited)
    expect(fs.existsSync(started)).toBe(true)
    expect(log()).toMatch(
      /^\[agent-board desktop \S+\] .*did not answer on http:\S+\/api\/health within 1\.5 s; /,
    )
    expect(log()).toContain(`start ${binary} by hand`)
  }, 30_000)

  it('a package: one that cannot be run is reported', async () => {
    const binary = path.join(dir, 'gone')
    await (await oldCopy('startAfterExit', { binary })).end()
    await vi.waitFor(() => expect(log()).not.toBe(''), waited)
    expect(log()).toMatch(/could not be started: .*ENOENT/)
    expect(log()).toContain(`start ${binary} by hand`)
  }, 30_000)

  it('an AppImage: starts it only once the old copy has ended, with its arguments and environment', async () => {
    const env = { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: 'as given' }
    const old = await oldCopy('startImageAfterExit', { image: newVersion(), args: ['--a b'], env })
    await pause(500)
    expect(fs.existsSync(started)).toBe(false)
    await old.end()
    await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true), waited)
    expect(fs.readFileSync(started, 'utf8')).toBe('beside=no asNode=as given args=--a b\n')
    expect(log()).toBe('')
  }, 30_000)

  it.each([
    ['startAfterExit', 'binary'],
    ['startImageAfterExit', 'image'],
  ])(
    '%s: an old copy that ended and that nobody reaped is not waited for',
    async (how, name) => {
      const input = { [name]: newVersion(), args: [], env: process.env, exitMs: 10_000 }
      const old = await oldCopy(/** @type {any} */ (how), input, { reaped: false })
      await old.end()
      await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true), { timeout: 5000, interval: 50 })
      const pid = fs.readFileSync(path.join(dir, 'old.pid'), 'utf8')
      expect(fs.readFileSync(`/proc/${pid}/status`, 'utf8')).toMatch(/^State:\s*Z/m)
      expect(fs.readFileSync(started, 'utf8')).toMatch(/^beside=no /)
    },
    30_000,
  )

  it.each([
    ['startAfterExit', 'binary'],
    ['startImageAfterExit', 'image'],
  ])(
    '%s: an old copy that does not end gets no second one beside it, and the log says so',
    async (how, name) => {
      const file = newVersion()
      const old = await oldCopy(/** @type {any} */ (how), {
        [name]: file,
        args: [],
        env: process.env,
        exitMs: 500,
      })
      await vi.waitFor(() => expect(log()).not.toBe(''), waited)
      expect(log()).toMatch(/^\[agent-board desktop \S+\] .*did not close, so the new one was not started; /)
      expect(log()).toContain(`start ${file} by hand`)
      // Nor later, once it ends: nothing waits any more.
      await old.end()
      await pause(500)
      expect(fs.existsSync(started)).toBe(false)
    },
    30_000,
  )
})
