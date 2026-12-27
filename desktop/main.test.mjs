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

/** The board: answers /api/health, and passes /op/<op> to the app as the update routes do. */
const BOARD = `
import http from 'node:http'
const asked = new Map()
let n = 0
process.on('message', (m) => asked.get(m.id)?.(m))
http.createServer((req, res) => {
  const op = /^\\/op\\/(\\w+)$/.exec(req.url)?.[1]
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
      app.send({ unsaved: null, quit: true })
      await once(app, 'exit')
    }
    apps = []
    fs.rmSync(dir, { recursive: true, force: true })
  })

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
})
