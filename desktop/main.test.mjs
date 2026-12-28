import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { autostartEntry } from './app/settings.mjs'

// app/main.mjs as it is, in a process of its own, with Electron stood in for (stubElectron.mjs) and a small
// board as its server. Its HOME and everything it writes are in a temporary folder.

const here = path.dirname(fileURLToPath(import.meta.url))
const node = process.execPath
const waited = { timeout: 20_000, interval: 50 }

/**
 * The board: answers /api/health with the version it was started as, keeps the text sent to /save, and passes
 * /op/<op> to the app as the update routes do.
 */
const BOARD = `
import fs from 'node:fs'
import http from 'node:http'
const asked = new Map()
let n = 0
process.on('message', (m) => asked.get(m.id)?.(m))
process.on('disconnect', () => process.exit())
http.createServer((req, res) => {
  const op = /^\\/op\\/(\\w+)$/.exec(req.url)?.[1]
  if (req.url === '/save') return req.pipe(fs.createWriteStream(process.env.SAVED)).on('finish', () => res.end())
  if (!op) return res.end('{"ok":true}')
  const id = String(++n)
  asked.set(id, (m) => res.end(JSON.stringify(m)))
  process.send({ channel: 'agent-board:updates', id, op })
}).listen(Number(process.env.PORT), '127.0.0.1')
`

describe.runIf(process.platform === 'linux')('the app', () => {
  let dir = ''
  let port = 0
  /** @type {import('node:child_process').ChildProcess[]} */
  let apps = []
  const at = (/** @type {string[]} */ ...parts) => path.join(dir, ...parts)
  const write = (/** @type {string} */ file, /** @type {string} */ text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, { mode })
  }

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-main-'))
    const free = net.createServer().listen(0, '127.0.0.1')
    await once(free, 'listening')
    port = /** @type {import('node:net').AddressInfo} */ (free.address()).port
    await new Promise((resolve) => free.close(resolve))
    // The app's folder, as installed: its executable, which is also the Node that runs the board.
    write(at('app', 'agent-board'), `#!/bin/sh\nexec '${node}' "$@"\n`, 0o755)
    write(at('app', 'resources', 'board', '.output', 'server', 'index.mjs'), BOARD)
    fs.mkdirSync(at('home'))
  })
  afterEach(async () => {
    for (const app of apps) {
      if (app.exitCode !== null || app.signalCode !== null) continue
      // Not a quit, which would start an installed version. Its board ends with it.
      app.kill('SIGKILL')
      await once(app, 'exit')
    }
    apps = []
    // An installed version the test started, and the process that waits for its answer.
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      try {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(dir))
          process.kill(Number(pid), 'SIGKILL')
      } catch {
        // gone, or not ours to read
      }
    }
    await vi.waitFor(async () => expect(await boardUp()).toBe(false), waited)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const boardUp = async () =>
    (await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null))?.ok ?? false
  const op = async (/** @type {string} */ name) =>
    /** @type {any} */ (await (await fetch(`http://127.0.0.1:${port}/op/${name}`)).json())

  /** Presses Download and install. The answer can be lost: the board may stop before it is sent. */
  const install = () => op('install').catch(() => null)

  /** Starts the app and waits until it offers the update it found. @param {Record<string, string>} env */
  async function start(env = {}) {
    const app = spawn(
      node,
      ['--import', path.join(here, 'stubElectron.mjs'), path.join(here, 'app', 'main.mjs')],
      {
        env: {
          HOME: at('home'),
          PATH: `${at('bin')}:/usr/bin:/bin`,
          SHELL: '/bin/sh',
          DBUS_SESSION_BUS_ADDRESS: `unix:path=${at('no-bus')}`,
          PORT: String(port),
          STUB_BINARY: at('app', 'agent-board'),
          STUB_RESOURCES: at('app', 'resources'),
          ...env,
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    )
    apps.push(app)
    await vi.waitFor(async () => expect((await op('state')).state.status).toBe('available'), waited)
    return app
  }

  describe('Start at login', () => {
    const entry = () => at('home', '.config', 'autostart', 'agent-board.desktop')
    const image = (/** @type {string} */ version) =>
      at('My $& Apps', `agent-board-${version}-x86_64.AppImage`)
    const entryFor = (/** @type {string} */ exec) => autostartEntry({ exec, name: 'CrossBoard' })
    /** What the AppImage runtime sets: the image, and its mount, which the app runs in. */
    const mounted = (/** @type {string} */ file) => ({ APPIMAGE: file, APPDIR: at('app') })

    it('follows an update that renames the AppImage', async () => {
      write(image('0.2.0'), 'old')
      write(at('download', path.basename(image('0.3.0'))), 'new')
      write(entry(), entryFor(image('0.2.0')))
      const app = await start({
        ...mounted(image('0.2.0')),
        STUB_OFFER: at('download', path.basename(image('0.3.0'))),
      })
      await install()
      await once(app, 'exit')
      expect(fs.existsSync(image('0.2.0'))).toBe(false)
      expect(fs.readFileSync(entry(), 'utf8')).toBe(entryFor(image('0.3.0')))
    }, 40_000)

    it('is repaired at start when an earlier update left it on the deleted file, and stays switched off', async () => {
      write(image('0.3.0'), 'new')
      const off = (/** @type {string} */ text) => `${text}Hidden=true\n`
      write(entry(), off(entryFor(image('0.2.0'))))
      await start(mounted(image('0.3.0')))
      expect(fs.readFileSync(entry(), 'utf8')).toBe(off(entryFor(image('0.3.0'))))
    }, 40_000)

    it('never comes to start another AppImage, whose terminal the app was opened from', async () => {
      // The installed app inherits the terminal's APPIMAGE and APPDIR; the entry's own file is gone.
      const terminal = at('My $& Apps', 'Terminal-1.0.AppImage')
      write(terminal, 'a terminal')
      write(entry(), entryFor(image('0.2.0')))
      await start({ APPIMAGE: terminal, APPDIR: at('mount-of-the-terminal') })
      expect(fs.readFileSync(entry(), 'utf8')).toBe(entryFor(image('0.2.0')))
    }, 40_000)

    it.each(['Hidden=true', 'X-GNOME-Autostart-enabled=false', 'X-GNOME-Autostart-Delay=20'])(
      'keeps an entry with %s whose file is there',
      async (line) => {
        write(image('0.2.0'), 'old')
        write(image('0.3.0'), 'new')
        const text = `${entryFor(image('0.2.0'))}${line}\n`
        write(entry(), text)
        await start(mounted(image('0.3.0')))
        expect(fs.readFileSync(entry(), 'utf8')).toBe(text)
      },
      40_000,
    )
  })

  it('closes and starts the new AppImage when the board is down as the person quits', async () => {
    const offer = at('download', 'agent-board-0.3.0-x86_64.AppImage')
    write(at('Apps', 'agent-board-0.2.0-x86_64.AppImage'), 'old')
    write(offer, `#!/bin/sh\necho started > '${at('started')}'\n`, 0o755)
    const app = await start({
      APPIMAGE: at('Apps', 'agent-board-0.2.0-x86_64.AppImage'),
      APPDIR: at('app'),
      STUB_OFFER: offer,
    })
    app.send({ unsaved: 'cancel' })
    await install()
    await vi.waitFor(async () => expect((await op('state')).state.status).toBe('error'), waited)
    // The board stops: the app starts it again a second later.
    const server = at('app', 'resources', 'board', '.output', 'server', 'index.mjs')
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      try {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(server))
          process.kill(Number(pid), 'SIGKILL')
      } catch {
        // gone, or not ours to read
      }
    }
    await vi.waitFor(async () => expect(await boardUp()).toBe(false), { timeout: 900, interval: 20 })
    app.send({ unsaved: null, quit: true })
    await vi.waitFor(() => expect(app.exitCode).toBe(0), waited)
    await vi.waitFor(() => expect(fs.existsSync(at('started'))).toBe(true), waited)
  }, 60_000)

  describe('an update of the installed package', () => {
    const saved = () => fs.readFileSync(at('saved'), 'utf8')
    /** What the installed version wrote down when it started: whether the old copy still ran. */
    const newVersion = () =>
      fs.existsSync(at('started')) ? fs.readFileSync(at('started'), 'utf8') : 'not started'
    /** The text in the window goes to the board, as Save does. */
    const save = async (/** @type {string} */ text) =>
      (await fetch(`http://127.0.0.1:${port}/save`, { method: 'POST', body: text })).status
    const installs = () => fs.readFileSync(at('installs'), 'utf8').trim().split('\n').length
    const errors = () =>
      fs.readFileSync(at('home', '.local', 'share', 'agent-board', 'data', 'logs', 'board.err.log'), 'utf8')

    beforeEach(() => {
      write(at('app', 'resources', 'package-type'), 'deb')
      // Run as Node it is the board's server (and the process that waits); else it is the app: the new
      // version, whose board answers on the port.
      write(
        at('app', 'agent-board'),
        `#!/bin/sh
if [ -n "$ELECTRON_RUN_AS_NODE" ]; then exec '${node}' "$@"; fi
if grep -q "^State:.[^Z]" "/proc/$(cat '${at('old.pid')}')/status"; then echo beside; else echo alone; fi >> '${at('started')}'
exec '${node}' '${at('app', 'resources', 'board', '.output', 'server', 'index.mjs')}'
`,
        0o755,
      )
      write(at('bin', 'pkexec'), '#!/bin/sh\nshift\nexec "$@"\n', 0o755)
      write(at('bin', 'dpkg'), `#!/bin/sh\necho "$@" >> '${at('installs')}'\n`, 0o755)
      write(at('agent-board_0.3.0_amd64.deb'), 'a package')
    })
    async function startOld() {
      const app = await start({ STUB_OFFER: at('agent-board_0.3.0_amd64.deb'), SAVED: at('saved') })
      write(at('old.pid'), String(app.pid))
      return app
    }

    it('starts the new version once the old one has ended, never beside it', async () => {
      const app = await startOld()
      await install()
      await once(app, 'exit')
      await vi.waitFor(async () => expect(await boardUp()).toBe(true), waited)
      expect(newVersion()).toBe('alone\n')
    }, 40_000)

    it('Cancel at the unsaved text question leaves a window whose text can be saved', async () => {
      const app = await startOld()
      app.send({ unsaved: 'cancel' })
      await install()
      await vi.waitFor(() => expect(fs.existsSync(at('installs'))).toBe(true), waited)
      // The question comes once the package is in; whatever stops for it is back a moment later.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await vi.waitFor(async () => expect(await boardUp()).toBe(true), waited)
      expect(app.exitCode).toBe(null)
      expect(await save('half a thought')).toBe(200)
      expect(saved()).toBe('half a thought')
    }, 40_000)

    it('after a Cancel the new version waits for the quit, and pressing install again installs nothing twice', async () => {
      const app = await startOld()
      app.send({ unsaved: 'cancel' })
      const waits = async () => {
        const { state } = await op('state')
        expect(state.error).toMatch(/^0\.3\.0 is installed, and starts when you quit the app/)
      }
      await install()
      await vi.waitFor(waits, waited)
      await install()
      await vi.waitFor(waits, waited)
      expect(newVersion()).toBe('not started')
      expect(await save('kept')).toBe(200)
      app.send({ unsaved: null, quit: true })
      await once(app, 'exit')
      await vi.waitFor(async () => expect(await boardUp()).toBe(true), waited)
      expect(newVersion()).toBe('alone\n')
      expect(installs()).toBe(1)
      expect(saved()).toBe('kept')
    }, 60_000)

    it('pressed again after a Cancel, and answered with Quit, closes the app and starts the new version', async () => {
      const app = await startOld()
      app.send({ unsaved: 'cancel' })
      await install()
      await vi.waitFor(async () => expect((await op('state')).state.status).toBe('error'), waited)
      app.send({ unsaved: 'quit' })
      await install()
      await once(app, 'exit')
      await vi.waitFor(async () => expect(await boardUp()).toBe(true), waited)
      expect(newVersion()).toBe('alone\n')
      expect(installs()).toBe(1)
    }, 60_000)

    it('says in the log that a new version did not come up', async () => {
      const binary = at('app', 'agent-board')
      write(at('bin', 'dpkg'), `#!/bin/sh\necho '#!/no/such/loader' > '${binary}'\n`, 0o755)
      const app = await startOld()
      await install()
      await once(app, 'exit')
      expect(errors()).toMatch(/the new version (could not be started|did not answer)/)
      expect(errors()).toContain(`start ${binary} by hand`)
    }, 90_000)

    it('starts no version when nothing was installed: a normal quit, cancelled or not, is as before', async () => {
      const app = await startOld()
      app.send({ unsaved: 'cancel', quit: true })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(app.exitCode).toBe(null)
      expect(await boardUp()).toBe(true)
      app.send({ unsaved: null, quit: true })
      await once(app, 'exit')
      expect(await boardUp()).toBe(false)
      expect(newVersion()).toBe('not started')
    }, 40_000)
  })
})
