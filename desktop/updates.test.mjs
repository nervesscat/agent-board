import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { configureRequestOptions, configureRequestUrl, HttpExecutor } from 'builder-util-runtime'
import electronUpdater from 'electron-updater'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  BRIDGE,
  canInstallPackage,
  CHECK_EVERY_MS,
  compareVersions,
  createReleaseNotice,
  downloadFor,
  createUpdates,
  DEFAULT_UPDATE_SETTINGS,
  findCommand,
  handleBridgeMessage,
  isPrerelease,
  manualCommand,
  notesMarkdown,
  notesText,
  packageManager,
  packageType,
  NOTICE_FILE,
  readNotifiedVersion,
  readUpdateSettings,
  releasePage,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  shellQuote,
  TICK_MS,
  UPDATES_FILE,
  updateError,
  updateMenuEntry,
  updateNotifyKey,
  writeNotifiedVersion,
  writeUpdateSettings,
} from './app/updates.mjs'
import { startImageAfterExit } from './app/relaunch.mjs'

// The updater runs for real here: electron-updater's own updaters (NSIS, AppImage, deb, rpm, pacman)
// against a feed served from 127.0.0.1 in the test (never github.com), its downloads checked against the
// feed's sha512 by electron-updater. What stands in: the app (electron-updater's AppAdapter), its HTTP
// (Node's http in place of Electron's net), pkexec (the spawnSync handed in), the app's own server
// stop/start and quit, and the start of the installed binary (relaunch.test.mjs has that one).

/**
 * Electron's executor (electron-updater's electronHttpExecutor.js) over Node's http: its download is
 * builder-util-runtime's doDownload, which checks the sha512 as the file comes in, as in the app.
 * @extends {HttpExecutor<http.ClientRequest>}
 */
class NodeHttp extends HttpExecutor {
  /** @param {URL} url @param {string} destination @param {any} options */
  download(url, destination, options) {
    return options.cancellationToken.createPromise(
      (/** @type {any} */ resolve, /** @type {any} */ reject, /** @type {any} */ onCancel) => {
        const requestOptions = { headers: options.headers || undefined, redirect: 'manual' }
        configureRequestUrl(url, requestOptions)
        configureRequestOptions(requestOptions)
        const internals = /** @type {any} */ (this)
        internals.doDownload(
          requestOptions,
          {
            destination,
            options,
            onCancel,
            callback: (/** @type {Error | null} */ error) =>
              error == null ? resolve(destination) : reject(error),
            responseHandler: null,
          },
          0,
        )
      },
    )
  }

  /** @param {any} options @param {(res: any) => void} callback */
  createRequest(options, callback) {
    // A connection per request, as each download is: no shared socket to pile timeout listeners on.
    return http.request({ ...options, agent: false }, callback)
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-updates-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** The files the feed serves, by name. @type {Map<string, Buffer>} */
const served = new Map()
const requested = /** @type {string[]} */ ([])
const feedServer = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(1))
  requested.push(name)
  const body = served.get(name)
  if (!body) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'content-length': body.length }).end(body)
})
let feedUrl = ''
beforeAll(async () => {
  await new Promise((resolve) => feedServer.listen(0, '127.0.0.1', () => resolve(undefined)))
  const address = /** @type {import('node:net').AddressInfo} */ (feedServer.address())
  feedUrl = `http://127.0.0.1:${address.port}/`
})
afterAll(() => new Promise((resolve) => feedServer.close(() => resolve(undefined))))
afterEach(() => {
  served.clear()
  requested.length = 0
})

const sha512 = (/** @type {Buffer} */ b) => crypto.createHash('sha512').update(b).digest('base64')
/** A program that writes how it was run into `marker`: an installer or an AppImage that does nothing. */
const program = (/** @type {string} */ marker) =>
  Buffer.from(`#!/bin/sh\necho "$@" "silent=$APPIMAGE_SILENT_INSTALL" > ${shellQuote(marker)}\n`)

/**
 * Serves a release: latest.yml and latest-linux.yml (the same, so any platform reads it) naming
 * `files`, each with its sha512, unless `badSha` says which one gets another file's.
 * @param {{ version: string, files: Record<string, Buffer>, notes?: string, badSha?: string }} o
 */
function release({ version, files, notes = '<p>Fixes &amp; <b>more</b></p>', badSha }) {
  const entries = Object.entries(files).map(([url, body]) => {
    served.set(url, body)
    const sha = url === badSha ? sha512(Buffer.from('not this file')) : sha512(body)
    return `  - url: ${url}\n    sha512: ${sha}\n    size: ${body.length}\n`
  })
  const yml =
    `version: ${version}\nfiles:\n${entries.join('')}path: ${Object.keys(files)[0]}\n` +
    `releaseDate: '2026-11-01T10:00:00.000Z'\nreleaseNotes: '${notes}'\n`
  served.set('latest.yml', Buffer.from(yml))
  served.set('latest-linux.yml', Buffer.from(yml))
}

const linuxFiles = (/** @type {string} */ v) => ({
  [`agent-board-${v}-x86_64.AppImage`]: Buffer.from(`appimage ${v}`),
  [`agent-board_${v}_amd64.deb`]: Buffer.from(`deb ${v}`),
  [`agent-board-${v}.x86_64.rpm`]: Buffer.from(`rpm ${v}`),
  [`agent-board-${v}.pacman`]: Buffer.from(`pacman ${v}`),
})

let dirs = 0
/**
 * One of electron-updater's updaters, as the app has it, on the test's feed.
 * @param {'NsisUpdater' | 'AppImageUpdater' | 'DebUpdater' | 'RpmUpdater' | 'PacmanUpdater'} kind
 * @param {string} [version] The installed version.
 */
function realUpdater(kind, version = '0.2.0') {
  const dir = path.join(tmp, `app-${++dirs}`)
  fs.mkdirSync(dir, { recursive: true })
  const config = path.join(dir, 'app-update.yml')
  fs.writeFileSync(config, `provider: generic\nurl: ${feedUrl}\nupdaterCacheDirName: agent-board-updater\n`)
  const app = {
    version,
    name: 'agent-board',
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: dir,
    baseCachePath: path.join(dir, 'cache'),
    whenReady: () => Promise.resolve(),
    relaunch: vi.fn(),
    quit: vi.fn(),
    onQuit: () => {},
  }
  const updater = new electronUpdater[kind](null, app)
  // Electron's net is not there: Node's http, to the same feed (the provider takes it as it is made).
  const internals = /** @type {any} */ (updater)
  internals.httpExecutor = new NodeHttp()
  updater.setFeedURL({ provider: 'generic', url: feedUrl })
  updater.disableWebInstaller = true
  return { updater, app, dir }
}

const quiet = { info: () => {}, warn: () => {}, error: () => {} }

/** The binary of the installed package, as main.mjs hands it in (process.execPath). */
const installedBinary = '/opt/CrossBoard/agent-board'
/** No process: above Linux's highest pid. The copy that installed an AppImage has ended. */
const ENDED = 4_194_305

/** A log that keeps its lines by level: the app's log file keeps the error ones (main.mjs). */
function recordingLog() {
  const lines = /** @type {Record<'info' | 'warn' | 'error', string[]>} */ ({ info: [], warn: [], error: [] })
  return {
    lines,
    log: {
      info: (/** @type {unknown} */ m) => void lines.info.push(String(m)),
      warn: (/** @type {unknown} */ m) => void lines.warn.push(String(m)),
      error: (/** @type {unknown} */ m) => void lines.error.push(String(m)),
    },
  }
}

/**
 * The updates over `updater` with the app's edges as spies: `commands` are the ones on PATH (name to
 * path), `pkexec` answers each run of pkexec, and `launch` the start of the installed binary. `clock` is
 * the checks' wall clock.
 * @param {{ updater: any, type: import('./app/updates.mjs').PackageType | null, installed?: string,
 *   settings?: import('./app/updates.mjs').UpdateSettings, commands?: Record<string, string>,
 *   pkexec?: (args: string[]) => { status: number | null, error?: Error, stderr?: string },
 *   launch?: () => Promise<void>, log?: import('./app/updates.mjs').Logger, checkOnly?: boolean,
 *   onOffer?: (offer: any) => void, packaged?: boolean, canInstall?: boolean }} o
 */
function setup({
  updater,
  type,
  installed = '0.2.0',
  settings = DEFAULT_UPDATE_SETTINGS,
  commands = {},
  pkexec,
  launch,
  log = quiet,
  checkOnly,
  onOffer,
  packaged = true,
  canInstall = type !== null,
}) {
  const order = /** @type {string[]} */ ([])
  let clock = 0
  const edges = {
    saveSettings: vi.fn(),
    spawnSync: vi.fn((/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      order.push(`spawn ${cmd} ${args.join(' ')}`)
      const r = pkexec ? pkexec(args) : { status: 0 }
      return { stderr: '', ...r }
    }),
    stopServer: vi.fn(async () => void order.push('stopServer')),
    startServer: vi.fn(async () => void order.push('startServer')),
    releaseLock: vi.fn(() => void order.push('releaseLock')),
    takeLock: vi.fn(() => void order.push('takeLock')),
    launch: vi.fn(async (/** @type {string} */ binary) => {
      order.push(`launch ${binary}`)
      await launch?.()
    }),
    launchImage: vi.fn(
      (/** @type {string} */ image, /** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ env) =>
        startImageAfterExit({ image, args, env, logFile: path.join(tmp, 'launch.log'), pid: ENDED }),
    ),
    quit: vi.fn(() => void order.push('quit')),
  }
  const timers = { setInterval: vi.fn(() => 'timer'), clearInterval: vi.fn() }
  const updates = createUpdates({
    updater,
    installed,
    type,
    canInstall,
    packaged,
    settings,
    has: (cmd) => commands[cmd] ?? null,
    binary: installedBinary,
    now: () => new Date(clock),
    timers,
    log,
    checkOnly,
    onOffer,
    ...edges,
  })
  /** Moves the wall clock on, as a sleep does: no timer fires. @param {number} ms */
  const advance = (ms) => void (clock += ms)
  return { updates, edges, timers, order, clock: () => clock, advance }
}

describe('the update settings', () => {
  it('are the defaults until saved: automatic check on, pre-releases off', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'settings-'))
    expect(readUpdateSettings(dir)).toEqual({ autoCheck: true, prereleases: false })
    expect(DEFAULT_UPDATE_SETTINGS).toEqual({ autoCheck: true, prereleases: false })
  })

  it('are saved in updates.json and read back', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'settings-'))
    writeUpdateSettings(dir, { autoCheck: false, prereleases: true })
    expect(JSON.parse(fs.readFileSync(path.join(dir, UPDATES_FILE), 'utf8'))).toEqual({
      autoCheck: false,
      prereleases: true,
    })
    expect(readUpdateSettings(dir)).toEqual({ autoCheck: false, prereleases: true })
    expect(fs.readdirSync(dir)).toEqual([UPDATES_FILE])
  })

  it('fall back to the defaults for a broken file or a value that is not a boolean', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'settings-'))
    fs.writeFileSync(path.join(dir, UPDATES_FILE), '{ not json')
    expect(readUpdateSettings(dir)).toEqual(DEFAULT_UPDATE_SETTINGS)
    fs.writeFileSync(path.join(dir, UPDATES_FILE), JSON.stringify({ autoCheck: 'no', prereleases: true }))
    expect(readUpdateSettings(dir)).toEqual({ autoCheck: true, prereleases: true })
  })
})

describe('packageType', () => {
  const resources = path.join(tmp, 'resources')
  const linux = (/** @type {NodeJS.ProcessEnv} */ env, /** @type {string | null} */ file) =>
    packageType({
      platform: 'linux',
      env,
      resourcesPath: resources,
      execPath: '/opt/CrossBoard/agent-board',
      isPackaged: true,
      readFile: (f) => {
        expect(f).toBe(path.join(resources, 'package-type'))
        if (file === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return file
      },
    })

  it('reads the package-type file electron-builder writes into deb, rpm and pacman packages', () => {
    expect(linux({}, 'deb\n')).toBe('deb')
    expect(linux({}, 'rpm')).toBe('rpm')
    expect(linux({}, 'pacman')).toBe('pacman')
    expect(linux({}, 'snap')).toBeNull()
  })

  it('is an AppImage when the AppImage runtime set APPIMAGE, and nothing for an unpacked copy', () => {
    expect(linux({ APPIMAGE: '/home/me/agent-board-0.2.0-x86_64.AppImage' }, null)).toBe('appimage')
    expect(linux({}, null)).toBeNull()
  })

  it("is NSIS on Windows when the installer's uninstaller is beside the app, else nothing", () => {
    // electron-builder names the uninstaller after the executable (executableName, agent-board), not
    // after productName: the released installer holds `Uninstall agent-board.exe`.
    const installedDir = fs.mkdtempSync(path.join(tmp, 'win-'))
    fs.mkdirSync(path.join(installedDir, 'resources'))
    const win = () =>
      packageType({
        platform: 'win32',
        env: {},
        resourcesPath: path.join(installedDir, 'resources'),
        execPath: path.join(installedDir, 'agent-board.exe'),
        isPackaged: true,
      })
    expect(win()).toBeNull()
    fs.writeFileSync(path.join(installedDir, 'Uninstall CrossBoard.exe'), '')
    expect(win()).toBeNull()
    fs.writeFileSync(path.join(installedDir, 'Uninstall agent-board.exe'), '')
    expect(win()).toBe('nsis')
  })

  it('is not an AppImage when APPIMAGE was inherited from another AppImage (the app lives in /opt)', () => {
    // A deb started from a terminal that another AppImage opened: its environment has that image's
    // APPIMAGE and APPDIR, and the app's resources are not in that mount.
    const inherited = {
      APPIMAGE: '/home/me/Downloads/other-x86_64.AppImage',
      APPDIR: '/tmp/.mount_otherXyz',
    }
    expect(linux(inherited, 'deb')).toBe('deb')
    expect(
      packageType({
        platform: 'linux',
        env: inherited,
        resourcesPath: '/opt/CrossBoard/resources',
        execPath: '/opt/CrossBoard/agent-board',
        isPackaged: true,
        readFile: () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        },
      }),
    ).toBeNull()
    // The AppImage runtime's own mount: the app's resources are under APPDIR.
    expect(
      packageType({
        platform: 'linux',
        env: { APPIMAGE: '/home/me/a.AppImage', APPDIR: '/tmp/.mount_aXyz' },
        resourcesPath: '/tmp/.mount_aXyz/resources',
        execPath: '/opt/CrossBoard/agent-board',
        isPackaged: true,
      }),
    ).toBe('appimage')
  })

  it('is nothing for an AppImage extracted with --appimage-extract and run as squashfs-root/AppRun', () => {
    // AppRun sets APPIMAGE as a plain shell variable (not exported): the app sees no APPIMAGE, and an
    // AppImage has no package-type file. The website's no-FUSE route ends here: an unpacked copy.
    expect(linux({}, null)).toBeNull()
  })

  it('is nothing when the app is not packaged, or on another platform', () => {
    expect(
      packageType({
        platform: 'linux',
        env: { APPIMAGE: '/a' },
        resourcesPath: resources,
        execPath: '/opt/CrossBoard/agent-board',
        isPackaged: false,
      }),
    ).toBeNull()
    expect(
      packageType({
        platform: 'darwin',
        env: {},
        resourcesPath: resources,
        execPath: '/Applications/agent-board',
        isPackaged: true,
      }),
    ).toBeNull()
  })
})

describe('canInstallPackage and the download offered', () => {
  // The writable check is the folder that holds the file the install replaces (the test runs as root, which
  // can write anywhere, so the folder check is handed in).
  const writable = (/** @type {string[]} */ folders) => (/** @type {string} */ dir) => folders.includes(dir)

  it('needs a package the app can install, and for an AppImage or an installed NSIS copy a writable folder', () => {
    const env = { APPIMAGE: '/home/me/Apps/agent-board.AppImage' }
    expect(canInstallPackage({ type: null, env, execPath: '/x/agent-board', writable: () => true })).toBe(
      false,
    )
    expect(
      canInstallPackage({ type: 'appimage', env, execPath: '', writable: writable(['/home/me/Apps']) }),
    ).toBe(true)
    expect(canInstallPackage({ type: 'appimage', env, execPath: '', writable: writable([]) })).toBe(false)
    expect(
      canInstallPackage({
        type: 'nsis',
        env: {},
        execPath: path.join('C:', 'Users', 'me', 'agent-board.exe'),
        writable: writable([path.join('C:', 'Users', 'me')]),
      }),
    ).toBe(true)
    // deb, rpm and pacman: polkit asks, the folder does not decide.
    for (const type of /** @type {const} */ (['deb', 'rpm', 'pacman']))
      expect(
        canInstallPackage({ type, env: {}, execPath: '/opt/CrossBoard/agent-board', writable: () => false }),
      ).toBe(true)
  })

  it('offers the file for this platform from the release, else the release page', () => {
    const files = [{ url: 'agent-board-setup-0.3.0.exe' }, { url: 'agent-board-0.3.0-x86_64.AppImage' }]
    expect(downloadFor('0.3.0', files, 'win32')).toBe(
      'https://github.com/nervesscat/agent-board/releases/download/v0.3.0/agent-board-setup-0.3.0.exe',
    )
    expect(downloadFor('0.3.0', files, 'linux')).toBe(
      'https://github.com/nervesscat/agent-board/releases/download/v0.3.0/agent-board-0.3.0-x86_64.AppImage',
    )
    expect(downloadFor('0.3.0', [{ url: 'agent-board_0.3.0_amd64.deb' }], 'linux')).toBe(releasePage('0.3.0'))
    expect(downloadFor('0.3.0', undefined, 'win32')).toBe(releasePage('0.3.0'))
  })

  it('takes a folder as writable only when a file can be made in it, and leaves no file behind', () => {
    const folder = fs.mkdtempSync(path.join(tmp, 'writable-'))
    const nsis = path.join(folder, 'agent-board.exe')
    expect(canInstallPackage({ type: 'nsis', env: {}, execPath: nsis })).toBe(true)
    expect(fs.readdirSync(folder)).toEqual([])
    expect(
      canInstallPackage({ type: 'nsis', env: {}, execPath: path.join(folder, 'missing', 'agent-board.exe') }),
    ).toBe(false)
  })

  it('is not writable where making a file in the folder is refused, though its mode bits say it is', () => {
    // Windows reads only the read-only flag for access(W_OK): an installed copy in a folder whose ACL denies
    // the user still looks writable to it. The refused write stands in for that denial.
    const folder = fs.mkdtempSync(path.join(tmp, 'denied-'))
    const refused = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    })
    try {
      expect(
        canInstallPackage({ type: 'nsis', env: {}, execPath: path.join(folder, 'agent-board.exe') }),
      ).toBe(false)
    } finally {
      refused.mockRestore()
    }
  })

  it('is still writable when the probe file made in it cannot be removed (a scanner holding it)', () => {
    // The write succeeded, so the folder takes the install whatever becomes of the probe: a failed removal
    // must not read as a folder that cannot be written to.
    const folder = fs.mkdtempSync(path.join(tmp, 'probe-held-'))
    const held = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    })
    try {
      expect(
        canInstallPackage({ type: 'nsis', env: {}, execPath: path.join(folder, 'agent-board.exe') }),
      ).toBe(true)
    } finally {
      held.mockRestore()
    }
  })
})

describe('the manual command', () => {
  const file = '/home/me/.cache/agent-board-updater/pending/agent-board_0.3.0_amd64.deb'
  const only =
    (/** @type {string[]} */ ...cmds) =>
    (/** @type {string} */ c) =>
      cmds.includes(c)

  it('names the package manager this system has, with the downloaded file', () => {
    expect(manualCommand('pacman', '/c/agent-board-0.3.0.pacman', only('pacman'))).toBe(
      'sudo pacman -U /c/agent-board-0.3.0.pacman',
    )
    expect(manualCommand('deb', file, only('apt', 'dpkg'))).toBe(`sudo apt install ${file}`)
    expect(manualCommand('deb', file, only('dpkg'))).toBe(`sudo dpkg -i ${file}`)
    expect(manualCommand('rpm', '/c/a.rpm', only('dnf', 'rpm'))).toBe('sudo dnf install /c/a.rpm')
    expect(manualCommand('rpm', '/c/a.rpm', only('zypper', 'rpm'))).toBe('sudo zypper install /c/a.rpm')
    expect(manualCommand('rpm', '/c/a.rpm', only('rpm'))).toBe('sudo rpm -U /c/a.rpm')
  })

  it('quotes a path the shell would split or expand', () => {
    expect(manualCommand('pacman', "/home/o'neil/my cache/a.pacman", only())).toBe(
      `sudo pacman -U '/home/o'\\''neil/my cache/a.pacman'`,
    )
  })

  it("picks the package manager in electron-updater's order", () => {
    expect(packageManager('deb', only('apt', 'dpkg'))).toBe('dpkg')
    expect(packageManager('deb', only('apt'))).toBe('apt')
    expect(packageManager('rpm', only('rpm', 'dnf'))).toBe('dnf')
    expect(packageManager('rpm', only())).toBe('zypper')
  })
})

describe('findCommand', () => {
  it('looks in the absolute folders of PATH only', () => {
    const seen = /** @type {string[]} */ ([])
    const exe = (/** @type {string} */ f) => (seen.push(f), f === path.join('/usr/bin', 'pkexec'))
    expect(findCommand('pkexec', ['bin', '/opt/x', '/usr/bin'].join(path.delimiter), exe)).toBe(
      path.join('/usr/bin', 'pkexec'),
    )
    expect(seen).toEqual([path.join('/opt/x', 'pkexec'), path.join('/usr/bin', 'pkexec')])
    expect(findCommand('pkexec', undefined, exe)).toBeNull()
  })
})

describe('notes and versions', () => {
  it('turns release notes into plain text', () => {
    expect(notesText('<h2>What&#39;s new</h2><ul><li>a &lt;b&gt;</li><li>c</li></ul>')).toBe(
      "What's new\n\n- a <b>\n- c",
    )
    expect(notesText([{ version: '0.3.0', note: '<p>x</p>' }])).toBe('0.3.0\nx')
    expect(notesText(null)).toBe('')
  })

  it('tells a pre-release by its suffix', () => {
    expect(isPrerelease('0.3.0-beta.1')).toBe(true)
    expect(isPrerelease('0.3.0')).toBe(false)
  })
})

describe('notesMarkdown', () => {
  it('turns headings, lists, emphasis, code and links into markdown', () => {
    expect(
      notesMarkdown(
        '<h2>What&#39;s new</h2><ul><li>one</li><li>two</li></ul><ol><li>first</li><li>second</li></ol>' +
          '<p><strong>bold</strong> and <b>also</b>, <em>italic</em>, <code>npm i</code></p>' +
          '<p><a href="https://example.com/a?b=1&amp;c=2">Details</a></p>' +
          '<p>one<br>two</p>',
      ),
    ).toBe(
      "## What's new\n\n- one\n- two\n\n1. first\n2. second\n\n" +
        '**bold** and **also**, *italic*, `npm i`\n\n' +
        '[Details](https://example.com/a?b=1&c=2)\n\none\\\ntwo',
    )
  })

  it('decodes the common entities', () => {
    expect(notesMarkdown('<p>&amp; &lt; &gt; &quot; &#39; &nbsp; end</p>')).toBe('& < > " \' end')
  })

  it('fences a code block as it is, without its tags', () => {
    expect(notesMarkdown('<p>Run</p><pre><code>npm i &amp;&amp; pnpm build\n</code></pre>')).toBe(
      'Run\n\n```\nnpm i && pnpm build\n```',
    )
  })

  it('keeps the indentation and the blank lines of a code block', () => {
    expect(notesMarkdown('<pre><code>def f():\n    return 1\n\n    # end\n</code></pre>')).toBe(
      '```\ndef f():\n    return 1\n\n    # end\n```',
    )
  })

  it('fences a code block with a longer fence when its code has backticks', () => {
    expect(notesMarkdown('<pre><code>```js\nx\n```\n</code></pre>')).toBe('````\n```js\nx\n```\n````')
  })

  it('keeps the text of a loose list item on its bullet', () => {
    expect(
      notesMarkdown('<ul><li><p>One</p></li><li><p>Two <a href="https://x.y">link</a></p></li></ul>'),
    ).toBe('- One\n- Two [link](https://x.y)')
  })

  it('drops script and style with their contents, and every tag of the body', () => {
    const markdown = notesMarkdown(
      '<div><span>a</span></div><script>document.title = "pwned"</script>' +
        '<style>p { color: red }</style><p>b &lt;b&gt;</p>',
    )
    expect(markdown).toBe('a\n\nb <b>')
    expect(markdown).not.toMatch(/<(div|span|script|style|p)\b/)
  })

  it('mirrors a feed’s per-version notes as a heading per entry', () => {
    expect(
      notesMarkdown([
        { version: '0.3.0', note: '<p>x</p>' },
        { version: '0.4.0', note: '<ul><li>y</li></ul>' },
      ]),
    ).toBe('## 0.3.0\n\nx\n\n## 0.4.0\n\n- y')
    // A version alone yields its heading.
    expect(notesMarkdown([{ version: '0.5.0' }])).toBe('## 0.5.0')
    expect(notesMarkdown([null, 'x'])).toBe('')
  })

  it('numbers an ordered list from its start attribute', () => {
    expect(notesMarkdown('<ol start="3"><li>a</li><li>b</li></ol>')).toBe('3. a\n4. b')
  })

  it('puts a table on lines of its own, with the separator under the first row', () => {
    expect(
      notesMarkdown('<table><tr><th>Name</th><th>Size</th></tr><tr><td>a</td><td>1</td></tr></table>'),
    ).toBe('| Name | Size |\n| --- | --- |\n| a | 1 |')
  })

  it('keeps the bullet of a newline-formatted loose list item', () => {
    expect(notesMarkdown('<ul>\n<li>\n<p>One</p>\n</li>\n<li>\n<p>Two</p>\n</li>\n</ul>')).toBe(
      '- One\n- Two',
    )
  })

  it('escapes emphasis and code characters in text, but not in code', () => {
    expect(notesMarkdown('<p>a * b and snake_case</p>')).toBe('a \\* b and snake\\_case')
    expect(notesMarkdown('<p><code>a*b</code></p>')).toBe('`a*b`')
  })

  it('gives inline code that holds a backtick a longer fence', () => {
    expect(notesMarkdown('<p>Use <code>a`b</code> here</p>')).toBe('Use ``a`b`` here')
  })

  it('keeps a space between two links split only by a newline in a list item', () => {
    expect(
      notesMarkdown('<ul><li><a href="https://x.y/1">One</a>\n<a href="https://x.y/2">Two</a></li></ul>'),
    ).toBe('- [One](https://x.y/1) [Two](https://x.y/2)')
  })

  it('keeps a space between two code spans split only by a newline in a list item', () => {
    expect(notesMarkdown('<ul><li><code>a</code>\n<code>b</code></li></ul>')).toBe('- `a` `b`')
  })

  it('escapes a block marker that starts a line of text', () => {
    expect(notesMarkdown('<p>- not a list</p>')).toBe('\\- not a list')
    expect(notesMarkdown('<p># not a heading</p>')).toBe('\\# not a heading')
    expect(notesMarkdown('<p>&gt; not a quote</p>')).toBe('\\> not a quote')
    expect(notesMarkdown('<p>+ not a list</p>')).toBe('\\+ not a list')
    expect(notesMarkdown('<p>2024. was a year</p>')).toBe('2024\\. was a year')
    expect(notesMarkdown('<p>3) not a list</p>')).toBe('3\\) not a list')
    // Not at the start of a line: unchanged.
    expect(notesMarkdown('<p>a - b</p>')).toBe('a - b')
  })

  it('escapes a tilde so it does not make strikethrough', () => {
    expect(notesMarkdown('<p>~2x faster~</p>')).toBe('\\~2x faster\\~')
  })

  it('does not decode an entity that its text already spells out', () => {
    expect(notesMarkdown('<p>&amp;lt; and &amp;copy;</p>')).toBe('\\&lt; and \\&copy;')
    expect(notesMarkdown('<p>Tom &amp; Jerry</p>')).toBe('Tom & Jerry')
  })

  it('shows a heading inside a list item as bold text on the bullet', () => {
    expect(notesMarkdown('<ul><li><h3>Title</h3></li><li>Two</li></ul>')).toBe('- **Title**\n- Two')
  })

  it('moves the edge spaces of emphasis outside its markers', () => {
    expect(notesMarkdown('<p><b>Fixed </b>now</p>')).toBe('**Fixed** now')
    expect(notesMarkdown('<p>was<em> fast</em>.</p>')).toBe('was *fast*.')
  })

  it('drops the newlines at the start and end of a list item', () => {
    expect(notesMarkdown('<ul><li>\nOne\n</li><li>Two</li></ul>')).toBe('- One\n- Two')
  })

  it('keeps the line breaks of a code block that has a br', () => {
    expect(notesMarkdown('<pre><code>line1<br>line2\n</code></pre>')).toBe('```\nline1\nline2\n```')
  })

  it('does not turn a ! before an autolink into an image', () => {
    expect(notesMarkdown('<p>Done!<a href="https://x.y/z">https://x.y/z</a></p>')).toBe(
      'Done\\![https://x.y/z](https://x.y/z)',
    )
  })

  it('keeps the heading of a list item apart from the text after it, with and without a colon', () => {
    expect(notesMarkdown('<ul>\n<li>\n<h3>Fixed:</h3>\n<p>text</p>\n</li>\n</ul>')).toBe(
      '- **Fixed:**\n\n  text',
    )
    expect(notesMarkdown('<ul>\n<li>\n<h3>Fixed</h3>\n<p>The thing.</p>\n</li>\n<li>B</li>\n</ul>')).toBe(
      '- **Fixed**\n\n  The thing.\n- B',
    )
  })

  it('percent-encodes the parentheses of a link destination so the link stays whole', () => {
    expect(notesMarkdown('<p><a href="https://x.y/a_(b">t</a></p>')).toBe('[t](https://x.y/a_%28b)')
  })

  it('keeps a line break inside a list item or a paragraph as a line break, not a new block', () => {
    expect(notesMarkdown('<ul>\n<li>line one<br />\nline two</li>\n</ul>')).toBe('- line one\\\n  line two')
    expect(notesMarkdown('<p>line one<br />\nline two</p>')).toBe('line one\\\nline two')
  })

  it('keeps the two paragraphs of a loose list item on separate lines under its bullet', () => {
    expect(notesMarkdown('<ul>\n<li>\n<p>One</p>\n<p>Two</p>\n</li>\n</ul>')).toBe('- One\n\n  Two')
  })

  it('keeps nested lists nested, and numbers each ordered list on its own', () => {
    expect(notesMarkdown('<ul><li>Parent<ul><li>Child</li></ul></li><li>Next</li></ul>')).toBe(
      '- Parent\n  - Child\n- Next',
    )
    expect(notesMarkdown('<ol><li>a<ol><li>x</li></ol></li><li>b</li></ol>')).toBe('1. a\n   1. x\n2. b')
  })

  it('escapes a block marker that starts a wrapped line, not only the first line of text', () => {
    expect(notesMarkdown('<p>Changes:\n- added a thing</p>')).toBe('Changes:\n\\- added a thing')
    expect(notesMarkdown('<p>Foo\n---</p>')).toBe('Foo\n\\---')
  })

  it('keeps a break in a table cell, a heading or a code span a space, not a backslash', () => {
    expect(notesMarkdown('<table><tr><th>A</th></tr><tr><td>a<br>b</td></tr></table>')).toBe(
      '| A |\n| --- |\n| a b |',
    )
    expect(notesMarkdown('<h2>Release<br>notes</h2>')).toBe('## Release notes')
    expect(notesMarkdown('<p><code>a<br>b</code></p>')).toBe('`a b`')
  })

  it('drops a break at the end of emphasis, so its markers still close', () => {
    expect(notesMarkdown('<p><strong>Changes:<br></strong>x</p>')).toBe('**Changes:**x')
  })

  it('keeps a paragraph after a nested list in the item that holds the list', () => {
    expect(notesMarkdown('<ul><li><p>A</p><ul><li>x</li></ul><p>B</p></li></ul>')).toBe('- A\n  - x\n\n  B')
  })

  it('keeps the indentation of raw text as text, not as a code block', () => {
    expect(notesMarkdown('<div align="center">\n    <h2>Release 2.0</h2>\n    Some text here\n</div>')).toBe(
      '## Release 2.0\n\n Some text here',
    )
  })

  it('is empty for anything that is not notes', () => {
    expect(notesMarkdown(null)).toBe('')
    expect(notesMarkdown(undefined)).toBe('')
    expect(notesMarkdown(42)).toBe('')
    expect(notesMarkdown('')).toBe('')
  })
})

describe('checking against a feed', () => {
  it('Check now finds the feed’s newer version and its notes, and downloads nothing', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('DebUpdater')
    const download = vi.spyOn(updater, 'downloadUpdate')
    const { updates, edges } = setup({ updater, type: 'deb' })
    expect(updates.state().status).toBe('idle')
    const done = updates.check()
    expect(updates.state().status).toBe('checking')
    await done
    expect(updates.state()).toMatchObject({
      mode: 'desktop',
      installed: '0.2.0',
      status: 'available',
      newest: {
        version: '0.3.0',
        notes: 'Fixes & more',
        notesMarkdown: 'Fixes & **more**',
        date: '2026-11-01T10:00:00.000Z',
      },
      error: null,
    })
    expect(updates.state().checkedAt).not.toBeNull()
    // Found, not fetched: the feed was asked for its metadata only, and nothing ran.
    expect(requested).toEqual(['latest-linux.yml'])
    expect(download).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(dir, 'cache', 'agent-board-updater', 'pending'))).toBe(false)
    expect(edges.spawnSync).not.toHaveBeenCalled()
    expect(edges.stopServer).not.toHaveBeenCalled()
    // electron-updater's own downloads and installs are off.
    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(false)
    expect(updater.allowDowngrade).toBe(false)
  })

  it('offers nothing when the feed has the installed version, or an older one', async () => {
    release({ version: '0.2.0', files: linuxFiles('0.2.0') })
    const { updates } = setup({ updater: realUpdater('DebUpdater').updater, type: 'deb' })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'none', newest: null })
    release({ version: '0.1.0', files: linuxFiles('0.1.0') })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'none', newest: null })
  })

  it('offers no pre-release by default, even to a pre-release install; the setting opts in', async () => {
    release({ version: '0.3.0-beta.1', files: linuxFiles('0.3.0-beta.1') })
    for (const installed of ['0.2.0', '0.2.0-beta.1']) {
      const { updater } = realUpdater('DebUpdater', installed)
      const { updates } = setup({ updater, type: 'deb', installed })
      expect(updater.allowPrerelease).toBe(false)
      await updates.check()
      expect(updates.state(), installed).toMatchObject({ status: 'none', newest: null })
      expect(() => updates.install()).toThrow(/no update to install/)
    }
    const { updater } = realUpdater('DebUpdater')
    const { updates, edges } = setup({ updater, type: 'deb' })
    await updates.check()
    updates.setSettings({ prereleases: true })
    expect(edges.saveSettings).toHaveBeenCalledWith({ autoCheck: true, prereleases: true })
    expect(updater.allowPrerelease).toBe(true)
    // Changing it checks again.
    expect(updates.state().status).toBe('checking')
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'available', newest: { version: '0.3.0-beta.1' } })
  })

  it('a change of the pre-releases setting during a check checks again once that check ends', async () => {
    // As the GitHub provider does: which release is the newest depends on allowPrerelease as the check
    // asks. A check that is held until the test lets it answer.
    /** @type {(() => void)[]} */
    const answer = []
    const asked = /** @type {boolean[]} */ ([])
    const updater = Object.assign(new EventEmitter(), {
      allowPrerelease: false,
      checkForUpdates: vi.fn(async () => {
        const pre = updater.allowPrerelease
        asked.push(pre)
        await new Promise((resolve) => answer.push(() => resolve(undefined)))
        return { isUpdateAvailable: true, updateInfo: { version: pre ? '0.3.0-beta.1' : '0.2.5' } }
      }),
    })
    const { updates } = setup({ updater, type: 'deb' })
    const first = updates.check()
    await vi.waitFor(() => expect(answer).toHaveLength(1))
    updates.setSettings({ prereleases: true })
    // Not two checks at once: the one under way goes on, asking with the old setting.
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    answer[0]?.()
    await vi.waitFor(() => expect(answer).toHaveLength(2))
    expect(updates.state().status).toBe('checking')
    answer[1]?.()
    await first
    expect(asked).toEqual([false, true])
    expect(updates.state()).toMatchObject({ status: 'available', newest: { version: '0.3.0-beta.1' } })
  })

  it('ends a check the feed cannot answer in the error state', async () => {
    const { updates } = setup({ updater: realUpdater('DebUpdater').updater, type: 'deb' })
    await updates.check()
    expect(updates.state().status).toBe('error')
    expect(updates.state().error).toMatch(/latest-linux\.yml|404/)
    expect(updates.state().checkFailed).toBe(true)
  })

  it('a failed check keeps the newer release already found, and says the check failed', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updates } = setup({ updater: realUpdater('DebUpdater').updater, type: 'deb' })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'available', checkFailed: false })
    // The feed stops answering: the check fails, and the release found before stays offered.
    served.clear()
    await updates.check()
    expect(updates.state()).toMatchObject({
      status: 'error',
      checkFailed: true,
      newest: { version: '0.3.0' },
    })
    // A check that succeeds again says so.
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'available', checkFailed: false, error: null })
  })

  it('a run from source (not packaged) checks nothing', async () => {
    const updater = { ...new EventEmitter(), on: vi.fn(), checkForUpdates: vi.fn() }
    const { updates, timers } = setup({ updater, type: null, packaged: false })
    expect(updates.state().status).toBe('unsupported')
    await updates.check()
    updates.start()
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    expect(timers.setInterval).not.toHaveBeenCalled()
    expect(() => updates.install()).toThrow(/cannot update itself/)
  })

  it('an unpacked copy checks like any copy, shows the release and offers its download, and installs nothing', async () => {
    // The website's no-FUSE route (squashfs-root/AppRun): no APPIMAGE, no package-type. electron-updater's
    // AppImage updater is inactive without APPIMAGE, so the check has to be made active; nothing else changes.
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater } = realUpdater('AppImageUpdater')
    const download = vi.spyOn(updater, 'downloadUpdate')
    const offers = /** @type {any[]} */ ([])
    const { updates, timers, edges } = setup({
      updater,
      type: null,
      onOffer: (offer) => offers.push(offer),
    })
    expect(updates.state()).toMatchObject({ status: 'idle', packageType: null, canInstall: false })
    updates.start()
    expect(timers.setInterval).toHaveBeenCalledWith(expect.any(Function), TICK_MS)
    await updates.check()
    expect(updates.state()).toMatchObject({
      status: 'available',
      canInstall: false,
      newest: {
        version: '0.3.0',
        // The file for this platform (the AppImage on Linux), from the feed's own file list.
        download:
          'https://github.com/nervesscat/agent-board/releases/download/v0.3.0/agent-board-0.3.0-x86_64.AppImage',
      },
    })
    expect(offers).toEqual([expect.objectContaining({ version: '0.3.0' })])
    expect(() => updates.install()).toThrow(/cannot install updates itself/)
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'x', op: 'install' })).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(download).not.toHaveBeenCalled()
    expect(edges.stopServer).not.toHaveBeenCalled()
    expect(edges.spawnSync).not.toHaveBeenCalled()
  })

  it('a copy in a folder it cannot write to checks and offers the download, and does not stop the board to fail', async () => {
    const before = process.env.APPIMAGE
    process.env.APPIMAGE = path.join(tmp, 'locked', 'agent-board-0.2.0-x86_64.AppImage')
    try {
      release({ version: '0.3.0', files: linuxFiles('0.3.0') })
      const { updater } = realUpdater('AppImageUpdater')
      const download = vi.spyOn(updater, 'downloadUpdate')
      const { updates, edges } = setup({ updater, type: 'appimage', canInstall: false })
      await updates.check()
      expect(updates.state()).toMatchObject({
        status: 'available',
        packageType: 'appimage',
        canInstall: false,
      })
      expect(() => updates.install()).toThrow(/cannot install updates itself/)
      expect(download).not.toHaveBeenCalled()
      expect(edges.stopServer).not.toHaveBeenCalled()
    } finally {
      if (before === undefined) delete process.env.APPIMAGE
      else process.env.APPIMAGE = before
    }
  })

  it('an unpacked copy with the newest release already installed is up to date, not unsupported', async () => {
    release({ version: '0.2.0', files: linuxFiles('0.2.0') })
    const { updater } = realUpdater('AppImageUpdater')
    const { updates } = setup({ updater, type: null })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'none', newest: null, canInstall: false })
  })
})

describe('the automatic check', () => {
  /** An updater that answers every check with no update, counting them. */
  const counting = () => {
    const updater = Object.assign(new EventEmitter(), {
      checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: false, updateInfo: { version: '0.2.0' } })),
    })
    return updater
  }

  /** The automatic check's tick, as start() handed it to setInterval. @param {any} timers */
  const tickOf = (timers) => /** @type {() => void} */ (timers.setInterval.mock.calls[0][0])
  /** Lets a check that was started finish. @param {any} updates */
  const settle = async (updates) => {
    await vi.waitFor(() => expect(updates.state().status).not.toBe('checking'))
  }

  it('checks as the board comes up, then whenever six hours of wall time have passed; quitting clears the timer', async () => {
    const updater = counting()
    const { updates, timers, advance } = setup({ updater, type: 'deb' })
    updates.start()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(timers.setInterval).toHaveBeenCalledWith(expect.any(Function), TICK_MS)
    expect(TICK_MS).toBeLessThanOrEqual(60_000)
    expect(CHECK_EVERY_MS).toBe(6 * 60 * 60 * 1000)
    const tick = tickOf(timers)
    await settle(updates)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    // Asleep for five hours, then a tick: not due yet.
    advance(5 * 60 * 60_000)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    // Six hours of wall time with no timer of six hours: the next tick checks.
    advance(60 * 60_000)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    // Started once only.
    updates.start()
    expect(timers.setInterval).toHaveBeenCalledTimes(1)
    updates.stop()
    expect(timers.clearInterval).toHaveBeenCalledWith('timer')
  })

  it('tries a failed check again after minutes, waiting longer each time up to an hour; a success goes back to six hours', async () => {
    let fail = true
    const updater = Object.assign(new EventEmitter(), {
      checkForUpdates: vi.fn(async () => {
        if (fail) throw new Error('net::ERR_INTERNET_DISCONNECTED')
        return { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } }
      }),
    })
    const { updates, timers, advance } = setup({ updater, type: 'deb' })
    updates.start()
    await settle(updates)
    expect(updates.state().status).toBe('error')
    const tick = tickOf(timers)
    /** Minutes of ticks until the next check. */
    const nextAfter = async () => {
      const before = updater.checkForUpdates.mock.calls.length
      for (let waited = TICK_MS; waited <= 2 * RETRY_MAX_MS; waited += TICK_MS) {
        advance(TICK_MS)
        tick()
        if (updater.checkForUpdates.mock.calls.length > before) {
          await settle(updates)
          return waited
        }
      }
      throw new Error('no retry')
    }
    const waits = [await nextAfter(), await nextAfter(), await nextAfter()]
    expect(waits[0]).toBe(RETRY_FIRST_MS)
    expect(waits[0]).toBeLessThanOrEqual(5 * 60_000)
    expect(waits[1]).toBeGreaterThan(waits[0])
    expect(waits[2]).toBeGreaterThan(waits[1])
    for (let i = 0; i < 6; i++) await nextAfter()
    expect(await nextAfter()).toBe(RETRY_MAX_MS)
    // Back online: one success, then nothing until six hours later.
    fail = false
    await nextAfter()
    expect(updates.state().status).toBe('none')
    const after = updater.checkForUpdates.mock.calls.length
    advance(CHECK_EVERY_MS - TICK_MS)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(after)
    advance(TICK_MS)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(after + 1)
  })

  it('with the setting off checks neither at start, nor on the timer, nor again after a failure; Check now still does', async () => {
    const updater = counting()
    const { updates, timers, advance } = setup({
      updater,
      type: 'deb',
      settings: { autoCheck: false, prereleases: false },
    })
    updates.start()
    const tick = tickOf(timers)
    for (let i = 0; i < 48; i++) {
      advance(60 * 60_000)
      tick()
      updates.resume()
    }
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    await updates.check()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    // Turned on again, a tick checks once one is due; a change of it alone does not check.
    updates.setSettings({ autoCheck: true })
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    advance(CHECK_EVERY_MS)
    tick()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('back from sleep checks when one is due or the last one failed, and never two at once', async () => {
    /** @type {(() => void)[]} */
    const answer = []
    let fail = false
    const updater = Object.assign(new EventEmitter(), {
      checkForUpdates: vi.fn(async () => {
        await new Promise((resolve) => answer.push(() => resolve(undefined)))
        if (fail) throw new Error('offline')
        return { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } }
      }),
    })
    const { updates, advance } = setup({ updater, type: 'deb' })
    updates.start()
    // The first check is still under way: a resume adds none.
    updates.resume()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    answer.shift()?.()
    await settle(updates)
    // Not due: nothing.
    updates.resume()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    // Due by the wall clock after the sleep: one.
    advance(CHECK_EVERY_MS)
    fail = true
    updates.resume()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    answer.shift()?.()
    await settle(updates)
    expect(updates.state().status).toBe('error')
    // The last one failed: a resume tries again at once, the retry's wait notwithstanding.
    fail = false
    updates.resume()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)
    answer.shift()?.()
    await settle(updates)
    expect(updates.state().status).toBe('none')
  })
})

describe('remote mode and the notice of a release', () => {
  it('a check-only updater finds the release and tells of it, but never downloads or installs', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater } = realUpdater('DebUpdater')
    const download = vi.spyOn(updater, 'downloadUpdate')
    const offers = /** @type {any[]} */ ([])
    const { updates, timers, edges } = setup({
      updater,
      type: 'deb',
      checkOnly: true,
      onOffer: (offer) => offers.push(offer),
    })
    updates.start()
    await vi.waitFor(() => expect(updates.state().status).toBe('available'))
    expect(timers.setInterval).toHaveBeenCalledWith(expect.any(Function), TICK_MS)
    expect(offers).toEqual([expect.objectContaining({ version: '0.3.0' })])
    expect(() => updates.install()).toThrow(/only checks for updates/)
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'x', op: 'install' })).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(download).not.toHaveBeenCalled()
    expect(edges.stopServer).not.toHaveBeenCalled()
    expect(edges.spawnSync).not.toHaveBeenCalled()
  })

  it('tells of each newer version once, across restarts, and never of the installed one or an older one', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'notice-'))
    const told = /** @type {string[]} */ ([])
    const notice = () =>
      createReleaseNotice({
        installed: '0.2.8',
        read: () => readNotifiedVersion(dir),
        write: (v) => writeNotifiedVersion(dir, v),
        notify: (v) => told.push(v),
        log: quiet,
      })
    expect(readNotifiedVersion(dir)).toBeNull()
    const first = notice()
    expect(first.offer('0.2.9')).toBe(true)
    // Every later check that finds it: quiet.
    expect(first.offer('0.2.9')).toBe(false)
    // A restart of the app: still quiet for 0.2.9, saved beside updates.json.
    expect(JSON.parse(fs.readFileSync(path.join(dir, NOTICE_FILE), 'utf8'))).toEqual({ version: '0.2.9' })
    const again = notice()
    expect(again.offer('0.2.9')).toBe(false)
    // A newer one is told of; the installed one and older ones never are.
    expect(again.offer('0.2.10')).toBe(true)
    expect(again.offer('0.2.9')).toBe(false)
    expect(notice().offer('0.2.8')).toBe(false)
    expect(told).toEqual(['0.2.9', '0.2.10'])
    expect(compareVersions('0.2.10', '0.2.9')).toBeGreaterThan(0)
  })

  it('a notice that cannot be saved is still shown', () => {
    const told = /** @type {string[]} */ ([])
    const notice = createReleaseNotice({
      installed: '0.2.8',
      read: () => null,
      write: () => {
        throw new Error('read-only folder')
      },
      notify: (v) => told.push(v),
      log: quiet,
    })
    expect(notice.offer('0.2.9')).toBe(true)
    expect(told).toEqual(['0.2.9'])
  })

  it('the tray entry names the release: the release page in remote mode, Settings, Updates in local mode', () => {
    const state = {
      mode: /** @type {const} */ ('desktop'),
      installed: '0.2.8',
      packageType: /** @type {const} */ ('appimage'),
      canInstall: true,
      status: /** @type {const} */ ('available'),
      newest: { version: '0.2.9', notes: '', notesMarkdown: '', date: null, download: 'x' },
      progress: null,
      error: null,
      checkFailed: false,
      manual: null,
      checkedAt: null,
      settings: DEFAULT_UPDATE_SETTINGS,
    }
    expect(updateMenuEntry(state, 'remote')).toEqual({
      version: '0.2.9',
      open: 'release',
      url: 'https://github.com/nervesscat/agent-board/releases/tag/v0.2.9',
    })
    expect(releasePage('0.2.9')).toBe('https://github.com/nervesscat/agent-board/releases/tag/v0.2.9')
    expect(updateMenuEntry(state, 'local')).toEqual({
      version: '0.2.9',
      open: 'settings',
      url: '/settings#updates',
    })
    // A check that failed after finding it keeps the entry; none newer, or none found, has none.
    expect(updateMenuEntry({ ...state, status: 'error' }, 'remote')).not.toBeNull()
    expect(updateMenuEntry({ ...state, status: 'none', newest: null }, 'remote')).toBeNull()
    expect(updateMenuEntry(null, 'local')).toBeNull()
    // A copy that cannot install the release (unpacked, or in a read-only folder) leads to its download.
    expect(
      updateMenuEntry(
        { ...state, canInstall: false, newest: { ...state.newest, download: 'https://f/0.2.9.exe' } },
        'local',
      ),
    ).toEqual({ version: '0.2.9', open: 'download', url: 'https://f/0.2.9.exe' })
  })

  it('the notification names what the click does: the download for a copy that cannot install', () => {
    expect(updateNotifyKey('local', true)).toBe('updateNotifyLocal')
    expect(updateNotifyKey('local', false)).toBe('updateNotifyDownload')
    expect(updateNotifyKey('remote', true)).toBe('updateNotifyRemote')
    expect(updateNotifyKey('remote', false)).toBe('updateNotifyRemote')
  })

  it('main.mjs starts a check-only updater in remote mode, and tells of a release in both modes', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, 'app', 'main.mjs'), 'utf8')
    const connect = source.slice(source.indexOf('async function startConnect()'))
    const body = connect.slice(0, connect.indexOf('\n}\n'))
    expect(body).toContain('updates = startUpdates({ checkOnly: true })')
    expect(body).toContain('updates.start()')
    // One notice for both modes, made where every updater is (startUpdates), and the menus' entry.
    const start = source.slice(source.indexOf('function startUpdates('))
    expect(start.slice(0, start.indexOf('\n}\n'))).toContain('notice.offer(offer.version)')
    expect(source).toMatch(
      /function trayMenu\(\) \{\n  return Menu\.buildFromTemplate\(\[\n    \.\.\.updateItems\(\),/,
    )
    expect(source).toContain("powerMonitor.on('resume', () => updates?.resume())")
  })
})

describe('Download and install', () => {
  /**
   * @param {any} updater
   * @param {Omit<Parameters<typeof setup>[0], 'updater'>} over
   */
  async function offered(updater, over) {
    const s = setup({ ...over, updater })
    await s.updates.check()
    expect(s.updates.state().status).toBe('available')
    return s
  }
  const pending = (/** @type {string} */ dir, /** @type {string} */ file) =>
    path.join(dir, 'cache', 'agent-board-updater', 'pending', file)

  it('refuses a download whose sha512 does not match the metadata: nothing installs', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0'), badSha: 'agent-board_0.3.0_amd64.deb' })
    const { updater, dir } = realUpdater('DebUpdater')
    const install = vi.spyOn(updater, 'install')
    const { updates, edges } = await offered(updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg' },
    })
    const done = updates.install()
    expect(updates.state().status).toBe('downloading')
    await done
    expect(requested).toContain('agent-board_0.3.0_amd64.deb')
    expect(updates.state()).toMatchObject({ status: 'error', manual: null, progress: null })
    expect(updates.state().error).toMatch(
      /sha512 checksum in the release's metadata, so nothing was installed/,
    )
    expect(edges.spawnSync).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    for (const edge of ['stopServer', 'startServer', 'releaseLock', 'takeLock', 'launch', 'quit'])
      expect(/** @type {any} */ (edges)[edge], edge).not.toHaveBeenCalled()
    expect(fs.existsSync(pending(dir, 'agent-board_0.3.0_amd64.deb'))).toBe(false)
  })

  it('a failed download keeps the release offered, and is not a failed check', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0'), badSha: 'agent-board_0.3.0_amd64.deb' })
    const { updates } = await offered(realUpdater('DebUpdater').updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg' },
    })
    expect(updates.state()).toMatchObject({ checkFailed: false })
    await updates.install()
    expect(updates.state()).toMatchObject({
      status: 'error',
      checkFailed: false,
      newest: { version: '0.3.0' },
    })
  })

  it('refuses a mismatched installer on Windows too, before the installer would run', async () => {
    release({
      version: '0.3.0',
      files: { 'agent-board-setup-0.3.0.exe': Buffer.from('MZ installer 0.3.0') },
      badSha: 'agent-board-setup-0.3.0.exe',
    })
    const { updater } = realUpdater('NsisUpdater')
    const install = vi.spyOn(updater, 'install')
    const spawned = vi.spyOn(/** @type {any} */ (updater), 'spawnLog').mockResolvedValue(true)
    const { updates, edges } = await offered(updater, { type: 'nsis' })
    await updates.install()
    expect(updates.state().status).toBe('error')
    expect(updates.state().error).toMatch(/sha512/)
    expect(install).not.toHaveBeenCalled()
    expect(spawned).not.toHaveBeenCalled()
    expect(edges.stopServer).not.toHaveBeenCalled()
  })

  it('deb: stops the board, installs the deb (not another package) with dpkg through pkexec, then starts the new version', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('DebUpdater')
    const { lines, log } = recordingLog()
    const { updates, edges, order } = await offered(updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg', apt: '/usr/bin/apt' },
      log,
    })
    await updates.install()
    const file = pending(dir, 'agent-board_0.3.0_amd64.deb')
    expect(fs.readFileSync(file, 'utf8')).toBe('deb 0.3.0')
    expect(edges.spawnSync).toHaveBeenCalledWith(
      '/usr/bin/pkexec',
      ['--disable-internal-agent', '/usr/bin/dpkg', '-i', file],
      expect.objectContaining({ encoding: 'utf8' }),
    )
    // The board is stopped and gone before the package manager runs, so nothing of the old one can
    // keep its port. Then this copy quits, its lock kept, and the installed binary is started only as it
    // closes for good: two copies at once would share the window's profile folder.
    expect(order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/dpkg -i ${file}`,
      'quit',
    ])
    expect(edges.launch).not.toHaveBeenCalled()
    expect(updates.waiting()).toBe(true)
    // Asked twice (a second Quit while the board stops), it starts once.
    await Promise.all([updates.startInstalled(), updates.startInstalled()])
    expect(edges.launch.mock.calls).toEqual([[installedBinary]])
    expect(updates.waiting()).toBe(false)
    expect(edges.releaseLock).not.toHaveBeenCalled()
    expect(edges.takeLock).not.toHaveBeenCalled()
    expect(edges.startServer).not.toHaveBeenCalled()
    expect(lines.error).toEqual([])
    expect(updates.state().status).toBe('installing')
  })

  it('deb: a new version that nothing can start is named in the log, with the binary to run', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { lines, log } = recordingLog()
    const { updates } = await offered(realUpdater('DebUpdater').updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg' },
      launch: async () => {
        throw new Error('spawn ENOENT')
      },
      log,
    })
    await updates.install()
    await updates.startInstalled()
    expect(lines.error).toEqual([
      `updates: the new version could not be started: spawn ENOENT; start ${installedBinary} by hand to use it.`,
    ])
  })

  it('deb: a cancelled quit has the board answer again; the new version waits, and is not installed twice', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updates, edges, order } = await offered(realUpdater('DebUpdater').updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg' },
    })
    // A quit cancelled with nothing installed changes nothing.
    await updates.quitCancelled()
    expect(updates.state()).toMatchObject({ status: 'available', error: null })
    expect(edges.startServer).not.toHaveBeenCalled()

    await updates.install()
    order.length = 0
    await updates.quitCancelled()
    expect(order).toEqual(['startServer'])
    const waits = { status: 'error', error: expect.stringMatching(/^0\.3\.0 is installed, and starts when/) }
    expect(updates.state()).toMatchObject(waits)
    // A check does not take the word away.
    const asked = requested.length
    await updates.check()
    expect(updates.state()).toMatchObject(waits)
    expect(requested).toHaveLength(asked)
    // Pressed again: only the quit. Cancelled again, the board already answers.
    await updates.install()
    expect(updates.state().status).toBe('installing')
    await updates.quitCancelled()
    expect(updates.state()).toMatchObject(waits)
    expect(order).toEqual(['startServer', 'quit'])
    expect(edges.spawnSync).toHaveBeenCalledTimes(1)
    expect(edges.launch).not.toHaveBeenCalled()
    // Closed at last.
    await updates.startInstalled()
    expect(edges.launch).toHaveBeenCalledTimes(1)
  })

  it('deb: without pkexec the board keeps running and the section has the command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('DebUpdater')
    const { updates, edges } = await offered(updater, {
      type: 'deb',
      commands: { dpkg: '/usr/bin/dpkg', apt: '/usr/bin/apt' },
    })
    await updates.install()
    const file = pending(dir, 'agent-board_0.3.0_amd64.deb')
    expect(updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo apt install ${file}`, file },
    })
    expect(path.isAbsolute(file)).toBe(true)
    expect(fs.existsSync(file)).toBe(true)
    expect(updates.state().error).toMatch(/pkexec \(polkit\) is not installed/)
    expect(edges.spawnSync).not.toHaveBeenCalled()
    // Nothing is stopped for an install that cannot run: the board stays up as it was.
    expect(edges.stopServer).not.toHaveBeenCalled()
    expect(edges.startServer).not.toHaveBeenCalled()
    expect(edges.launch).not.toHaveBeenCalled()
    expect(edges.quit).not.toHaveBeenCalled()
  })

  it('deb: polkit declined (exit 126) asks once, keeps the board, and gives the dpkg command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('DebUpdater')
    const { updates, edges, order } = await offered(updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg' },
      pkexec: () => ({ status: 126 }),
    })
    await updates.install()
    const file = pending(dir, 'agent-board_0.3.0_amd64.deb')
    expect(updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo dpkg -i ${file}`, file },
    })
    expect(updates.state().error).toMatch(/polkit did not authorize the install \(pkexec exit 126\)/)
    // Nothing more after a refusal (electron-updater would try apt-get install -f), and the board is
    // started again: the install left nothing that would answer on its port.
    expect(edges.spawnSync).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/dpkg -i ${file}`,
      'startServer',
    ])
    expect(edges.launch).not.toHaveBeenCalled()
    expect(edges.quit).not.toHaveBeenCalled()
    // Pressed again, it tries again.
    expect(() => updates.install()).not.toThrow()
  })

  it('rpm: installs the rpm with dnf through pkexec; with no authentication agent (127) the dnf command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const commands = { pkexec: '/usr/bin/pkexec', dnf: '/usr/bin/dnf', rpm: '/usr/bin/rpm' }
    const ok = realUpdater('RpmUpdater')
    const a = await offered(ok.updater, { type: 'rpm', commands })
    await a.updates.install()
    const file = pending(ok.dir, 'agent-board-0.3.0.x86_64.rpm')
    expect(fs.readFileSync(file, 'utf8')).toBe('rpm 0.3.0')
    expect(a.order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/dnf install --nogpgcheck -y ${file}`,
      'quit',
    ])
    const no = realUpdater('RpmUpdater')
    const b = await offered(no.updater, { type: 'rpm', commands, pkexec: () => ({ status: 127 }) })
    await b.updates.install()
    const file2 = pending(no.dir, 'agent-board-0.3.0.x86_64.rpm')
    expect(b.updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo dnf install ${file2}` },
    })
    // The board was stopped for the install: a refusal starts it again and nothing launches.
    expect(b.order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/dnf install --nogpgcheck -y ${file2}`,
      'startServer',
    ])
    expect(b.edges.launch).not.toHaveBeenCalled()
  })

  it('rpm: with rpm alone, and no pkexec, the rpm command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('RpmUpdater')
    const { updates } = await offered(updater, { type: 'rpm', commands: { rpm: '/usr/bin/rpm' } })
    await updates.install()
    expect(updates.state().manual?.command).toBe(
      `sudo rpm -U ${pending(dir, 'agent-board-0.3.0.x86_64.rpm')}`,
    )
  })

  it('pacman: installs the pacman package through pkexec; declined, the pacman -U command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const commands = { pkexec: '/usr/bin/pkexec', pacman: '/usr/bin/pacman' }
    const ok = realUpdater('PacmanUpdater')
    const a = await offered(ok.updater, { type: 'pacman', commands })
    await a.updates.install()
    const file = pending(ok.dir, 'agent-board-0.3.0.pacman')
    expect(fs.readFileSync(file, 'utf8')).toBe('pacman 0.3.0')
    expect(a.order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/pacman -U --noconfirm ${file}`,
      'quit',
    ])
    await a.updates.startInstalled()
    expect(a.edges.launch).toHaveBeenCalledWith(installedBinary)
    const no = realUpdater('PacmanUpdater')
    const b = await offered(no.updater, { type: 'pacman', commands, pkexec: () => ({ status: 126 }) })
    await b.updates.install()
    const file2 = pending(no.dir, 'agent-board-0.3.0.pacman')
    expect(b.updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo pacman -U ${file2}`, file: file2 },
    })
    // Nothing more after a refusal (electron-updater would try pacman -Sy and a second -U), and the
    // board, stopped for the install, is started again.
    expect(b.edges.spawnSync).toHaveBeenCalledTimes(1)
    expect(b.order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/pacman -U --noconfirm ${file2}`,
      'startServer',
    ])
    expect(b.edges.launch).not.toHaveBeenCalled()
    expect(b.edges.quit).not.toHaveBeenCalled()
  })

  it('pacman: a package manager that fails keeps the board and gives the command', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('PacmanUpdater')
    const { lines, log } = recordingLog()
    const { updates, edges, order } = await offered(updater, {
      type: 'pacman',
      commands: { pkexec: '/usr/bin/pkexec', pacman: '/usr/bin/pacman' },
      pkexec: () => ({ status: 1, stderr: 'error: failed to commit transaction' }),
      log,
    })
    await updates.install()
    const file = pending(dir, 'agent-board-0.3.0.pacman')
    expect(updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo pacman -U ${file}`, file },
    })
    expect(updates.state().error).toMatch(
      /The package manager failed: pacman -U --noconfirm .* exited with 1: error: failed to commit transaction/,
    )
    // One root action per press: not electron-updater's pacman -Sy (a partial sync) and second -U.
    expect(edges.spawnSync).toHaveBeenCalledTimes(1)
    expect(edges.spawnSync.mock.calls[0]?.[1]).toEqual([
      '--disable-internal-agent',
      '/usr/bin/pacman',
      '-U',
      '--noconfirm',
      file,
    ])
    expect(order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/pacman -U --noconfirm ${file}`,
      'startServer',
    ])
    expect(edges.launch).not.toHaveBeenCalled()
    // The log file names the cause, not electron-updater's retry, which never ran.
    expect(lines.error).toEqual([
      expect.stringMatching(
        /^updates: the install failed: The package manager failed: pacman -U --noconfirm .* exited with 1: error: failed to commit transaction$/,
      ),
    ])
    expect([...lines.warn, ...lines.error].join('\n')).not.toMatch(/retry|\s-Sy/i)
    // Pressed again, it asks once more, stopping and starting the board each time.
    await updates.install()
    expect(edges.spawnSync).toHaveBeenCalledTimes(2)
    expect(edges.startServer).toHaveBeenCalledTimes(2)
    expect(edges.launch).not.toHaveBeenCalled()
  })

  it('deb: a dpkg that fails keeps the board and gives the command, without apt-get install -f', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater, dir } = realUpdater('DebUpdater')
    const { lines, log } = recordingLog()
    const { updates, edges, order } = await offered(updater, {
      type: 'deb',
      commands: { pkexec: '/usr/bin/pkexec', dpkg: '/usr/bin/dpkg', 'apt-get': '/usr/bin/apt-get' },
      pkexec: () => ({ status: 1, stderr: 'dpkg: dependency problems prevent configuration' }),
      log,
    })
    await updates.install()
    const file = pending(dir, 'agent-board_0.3.0_amd64.deb')
    expect(updates.state()).toMatchObject({
      status: 'manual',
      manual: { command: `sudo dpkg -i ${file}`, file },
    })
    expect(updates.state().error).toMatch(
      /The package manager failed: dpkg -i .* exited with 1: dpkg: dependency problems/,
    )
    expect(edges.spawnSync).toHaveBeenCalledTimes(1)
    expect(edges.spawnSync.mock.calls[0]?.[1]).toEqual([
      '--disable-internal-agent',
      '/usr/bin/dpkg',
      '-i',
      file,
    ])
    expect(order).toEqual([
      'stopServer',
      `spawn /usr/bin/pkexec --disable-internal-agent /usr/bin/dpkg -i ${file}`,
      'startServer',
    ])
    expect(edges.launch).not.toHaveBeenCalled()
    expect(lines.error).toEqual([
      expect.stringMatching(
        /^updates: the install failed: The package manager failed: dpkg -i .* exited with 1: dpkg: dependency problems/,
      ),
    ])
    expect([...lines.warn, ...lines.error].join('\n')).not.toMatch(/apt-get/)
  })

  it('NSIS: stops the board, then runs the downloaded installer silently with --force-run and quits', async () => {
    release({ version: '0.3.0', files: { 'agent-board-setup-0.3.0.exe': Buffer.from('MZ installer 0.3.0') } })
    const { updater, dir } = realUpdater('NsisUpdater')
    // The installer's process is the edge: electron-updater's spawn of it, recorded.
    const internals = /** @type {any} */ (updater)
    const spawned = vi.spyOn(internals, 'spawnLog').mockResolvedValue(true)
    const { updates, order } = await offered(updater, { type: 'nsis' })
    await updates.install()
    expect(order).toEqual(['stopServer', 'releaseLock', 'quit'])
    const file = pending(dir, 'agent-board-setup-0.3.0.exe')
    expect(fs.readFileSync(file, 'utf8')).toBe('MZ installer 0.3.0')
    // quitAndInstall(true, true)'s arguments: silent, and the new version started after it.
    expect(spawned).toHaveBeenCalledWith(file, ['--updated', '/S', '--force-run'])
  })

  it('NSIS: an install that fails takes the lock back and starts the board again', async () => {
    release({ version: '0.3.0', files: { 'agent-board-setup-0.3.0.exe': Buffer.from('MZ installer 0.3.0') } })
    const { updater } = realUpdater('NsisUpdater')
    vi.spyOn(updater, 'install').mockReturnValue(false)
    const { updates, order } = await offered(updater, { type: 'nsis' })
    await updates.install()
    expect(order).toEqual(['stopServer', 'releaseLock', 'takeLock', 'startServer'])
    expect(updates.state()).toMatchObject({ status: 'error' })
  })

  describe('AppImage', () => {
    const before = process.env.APPIMAGE
    afterEach(() => {
      if (before === undefined) delete process.env.APPIMAGE
      else process.env.APPIMAGE = before
    })

    it.runIf(process.platform === 'linux')(
      'replaces the AppImage in its folder, and starts the new one only as the old one closes',
      async () => {
        const apps = fs.mkdtempSync(path.join(tmp, 'apps-'))
        const old = path.join(apps, 'agent-board-0.2.0-x86_64.AppImage')
        fs.writeFileSync(old, 'old')
        process.env.APPIMAGE = old
        const marker = path.join(tmp, 'appimage-ran')
        release({
          version: '0.3.0',
          files: { ...linuxFiles('0.3.0'), 'agent-board-0.3.0-x86_64.AppImage': program(marker) },
        })
        const { updater } = realUpdater('AppImageUpdater')
        const { updates, edges, order } = await offered(updater, { type: 'appimage' })
        await updates.install()
        expect(order).toEqual(['quit'])
        expect(fs.readdirSync(apps)).toEqual(['agent-board-0.3.0-x86_64.AppImage'])
        expect(edges.launchImage).not.toHaveBeenCalled()
        await updates.startInstalled()
        await vi.waitFor(() => expect(fs.existsSync(marker)).toBe(true))
        await vi.waitFor(() => expect(fs.readFileSync(marker, 'utf8')).toMatch(/silent=true/))
      },
    )

    it('an install that fails leaves the board running and says so', async () => {
      // electron-updater refuses an APPIMAGE that is not an absolute path, at install.
      process.env.APPIMAGE = 'relative.AppImage'
      release({ version: '0.3.0', files: linuxFiles('0.3.0') })
      const { updater } = realUpdater('AppImageUpdater')
      const { updates, order } = await offered(updater, { type: 'appimage' })
      await updates.install()
      expect(order).toEqual([])
      expect(updates.waiting()).toBe(false)
      expect(updates.state()).toMatchObject({ status: 'error' })
      expect(updates.state().error).toMatch(/0\.3\.0 update could not be installed/)
    })

    it.runIf(process.platform === 'linux')(
      'pressed again after a failed install, installs: electron-updater does not ignore the retry',
      async () => {
        // The first install fails at electron-updater's check of APPIMAGE (not an absolute path).
        process.env.APPIMAGE = 'relative.AppImage'
        const marker = path.join(tmp, 'appimage-retried')
        release({
          version: '0.3.0',
          files: { ...linuxFiles('0.3.0'), 'agent-board-0.3.0-x86_64.AppImage': program(marker) },
        })
        const { updater } = realUpdater('AppImageUpdater')
        const install = vi.spyOn(updater, 'install')
        const { updates, edges, order } = await offered(updater, { type: 'appimage' })
        await updates.install()
        expect(updates.state().status).toBe('error')
        expect(install).toHaveLastReturnedWith(false)
        // The cause fixed, Download and install again: the new AppImage replaces the old one and starts.
        const apps = fs.mkdtempSync(path.join(tmp, 'apps-'))
        const old = path.join(apps, 'agent-board-0.2.0-x86_64.AppImage')
        fs.writeFileSync(old, 'old')
        process.env.APPIMAGE = old
        order.length = 0
        await updates.install()
        expect(install).toHaveLastReturnedWith(true)
        expect(order).toEqual(['quit'])
        expect(fs.readdirSync(apps)).toEqual(['agent-board-0.3.0-x86_64.AppImage'])
        expect(edges.launchImage).not.toHaveBeenCalled()
        await updates.startInstalled()
        await vi.waitFor(() => expect(fs.readFileSync(marker, 'utf8')).toMatch(/silent=true/))
      },
    )

    it.runIf(process.platform === 'linux')(
      'the new AppImage starts without FUSE: APPIMAGE_EXTRACT_AND_RUN=1 for that install only, the variable restored after',
      async () => {
        // electron-updater starts the new AppImage with a copy of the process environment, taken inside
        // install(): the file records what it was given. Without FUSE the AppImage runtime needs the
        // variable to run at all, and the app's own variable is put back as it was.
        const before = process.env.APPIMAGE_EXTRACT_AND_RUN
        try {
          process.env.APPIMAGE_EXTRACT_AND_RUN = 'kept'
          const apps = fs.mkdtempSync(path.join(tmp, 'apps-'))
          const old = path.join(apps, 'agent-board-0.2.0-x86_64.AppImage')
          fs.writeFileSync(old, 'old')
          process.env.APPIMAGE = old
          const marker = path.join(tmp, 'appimage-extract')
          const records = `#!/bin/sh\necho "extract=$APPIMAGE_EXTRACT_AND_RUN" > ${shellQuote(marker)}\n`
          release({
            version: '0.3.0',
            files: { ...linuxFiles('0.3.0'), 'agent-board-0.3.0-x86_64.AppImage': Buffer.from(records) },
          })
          const { updater } = realUpdater('AppImageUpdater')
          const { updates, order } = await offered(updater, { type: 'appimage' })
          await updates.install()
          expect(order).toEqual(['quit'])
          expect(process.env.APPIMAGE_EXTRACT_AND_RUN).toBe('kept')
          await updates.startInstalled()
          await vi.waitFor(() => expect(fs.readFileSync(marker, 'utf8')).toBe('extract=1\n'))
        } finally {
          if (before === undefined) delete process.env.APPIMAGE_EXTRACT_AND_RUN
          else process.env.APPIMAGE_EXTRACT_AND_RUN = before
        }
      },
    )
  })
})

describe('handleBridgeMessage', () => {
  const fake = () => {
    const updater = Object.assign(new EventEmitter(), {
      checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: false, updateInfo: { version: '0.2.0' } })),
    })
    return setup({ updater, type: 'deb' })
  }

  it('answers the state, and starts a check, answering with the state as it then is', async () => {
    const { updates } = fake()
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'a', op: 'state' })).toEqual({
      channel: BRIDGE,
      id: 'a',
      ok: true,
      state: expect.objectContaining({ mode: 'desktop', status: 'idle', installed: '0.2.0' }),
    })
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'b', op: 'check' })).toMatchObject({
      ok: true,
      state: { status: 'checking' },
    })
    await updates.check()
    expect(updates.state().status).toBe('none')
  })

  it('refuses an install with nothing offered (409), and an unknown request (400)', () => {
    const { updates } = fake()
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'c', op: 'install' })).toEqual({
      channel: BRIDGE,
      id: 'c',
      ok: false,
      status: 409,
      error: 'there is no update to install: check for updates first',
    })
    expect(handleBridgeMessage(updates, { channel: BRIDGE, id: 'd', op: 'delete' })).toMatchObject({
      ok: false,
      status: 400,
    })
  })

  it('changes the settings', () => {
    const { updates, edges } = fake()
    expect(
      handleBridgeMessage(updates, { channel: BRIDGE, id: 'e', op: 'settings', body: { autoCheck: false } }),
    ).toMatchObject({ ok: true, state: { settings: { autoCheck: false, prereleases: false } } })
    expect(edges.saveSettings).toHaveBeenCalledWith({ autoCheck: false, prereleases: false })
  })

  it('leaves alone what is not one of its messages', () => {
    const { updates } = fake()
    expect(handleBridgeMessage(updates, 'hello')).toBeNull()
    expect(handleBridgeMessage(updates, { channel: 'other', id: 'x', op: 'state' })).toBeNull()
    expect(handleBridgeMessage(updates, { channel: BRIDGE, op: 'state' })).toBeNull()
  })
})

describe('updateError', () => {
  it("keeps the first line of electron-updater's message, without its headers and stack", () => {
    const err = new Error(
      'Cannot find channel "latest-linux.yml" update info: HttpError: 404 Not Found\n"method: GET"\n    at x',
    )
    expect(updateError(err)).toBe(
      'Cannot find channel "latest-linux.yml" update info: HttpError: 404 Not Found',
    )
    const mismatch = Object.assign(new Error('sha512 checksum mismatch, expected a, got b'), {
      code: 'ERR_CHECKSUM_MISMATCH',
    })
    expect(updateError(mismatch)).toBe(
      "The download did not match the sha512 checksum in the release's metadata, so nothing was installed. sha512 checksum mismatch, expected a, got b",
    )
  })
})

describe('a release that is withdrawn', () => {
  it('is told to the app as no offer, so the menus drop its entry', async () => {
    release({ version: '0.3.0', files: linuxFiles('0.3.0') })
    const { updater } = realUpdater('AppImageUpdater')
    const offers = /** @type {any[]} */ ([])
    const { updates } = setup({ updater, type: null, onOffer: (offer) => offers.push(offer) })
    await updates.check()
    expect(offers.at(-1)).toMatchObject({ version: '0.3.0' })
    // Withdrawn: the feed's newest is the installed one again.
    release({ version: '0.2.0', files: linuxFiles('0.2.0') })
    await updates.check()
    expect(updates.state()).toMatchObject({ status: 'none', newest: null })
    expect(offers.at(-1)).toBeNull()
  })
})
