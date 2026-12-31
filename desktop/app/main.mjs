// The desktop app: runs the built board (.output/server/index.mjs) under Electron's own Node, shows it
// in a window, and keeps a tray icon to open it again or quit. Closing the window leaves the board
// running for the agents (on Linux, while a tray host shows the icon: closeWindow); Quit stops it and
// frees its port. A server that dies on its own once the board has answered is started again, with
// waits between tries and a cap (onServerExit). README: "The desktop app".
//
// The app updates itself from the repo's GitHub Releases when the human asks, from the board's Settings
// page (updates.mjs): the server's update routes reach this process over the server child's IPC
// channel, which nothing else has.
//
// On Linux it runs natively on Wayland in a Wayland session and on X11 otherwise: Electron's default
// since 38 (--ozone-platform=auto), so no switch is set here. Its Wayland app_id and X11 WM_CLASS come
// from desktopName in package.json, which the packages' desktop entry names too (desktop/package.mjs).
//
// A REMOTE_BOARD_URL in its settings makes it a window onto a board on another machine instead
// (startConnect): no server, no data folder, no port of its own. Its updater only checks (the board it
// shows is updated where it runs), and tells of a newer release itself, as local mode does: a native
// notification once per version and an entry in the tray (and the Linux menu). A board that cannot be reached is shown in the window with its
// address and retried by the app (showUnreachable), never in a dialog: the app stays until Quit. One
// that answered and then goes away is found by a slow check made while its page is shown
// (liveness.mjs), so it is reported the same way.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  session,
  shell,
  Tray,
} from 'electron'
import electronUpdater from 'electron-updater'

import {
  appFolders,
  autostartExec,
  autostartFile,
  closeAction,
  CONFIG_FILE,
  configTemplate,
  ensureWritableDir,
  exitReason,
  followAutostart,
  nearestFolder,
  portBlock,
  portBusyMessage,
  portDeniedMessage,
  readConfigFile,
  repairAutostart,
  resolveSettings,
  restartPlan,
  runLater,
  runningImage,
  setAutostart,
  SettingsError,
  tail,
  trayHostPresent,
  withLoginPath,
} from './settings.mjs'
import { boardAnswers as answersAsBoard, isGatewayAnswer, watchLiveness } from './liveness.mjs'
import { startAfterExit, startImageAfterExit } from './relaunch.mjs'
import { exitLine, logServer, missingGlibc, spawnFailedLine, startLine } from './serverLog.mjs'
import { reportDesktopCrash, sendQueuedReports } from './crashReport.mjs'
import { languageOfTag, resolveLanguage, t as translate } from './strings.mjs'
import {
  BRIDGE,
  createReleaseNotice,
  createUpdates,
  handleBridgeMessage,
  canInstallPackage,
  packageType,
  readNotifiedVersion,
  readUpdateSettings,
  updateMenuEntry,
  updateNotifyKey,
  writeNotifiedVersion,
  writeUpdateSettings,
} from './updates.mjs'
import { pickAllowed, pickResult } from './folderPick.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const LINUX = process.platform === 'linux'
const folders = appFolders(process.env)
// The config file's folder, the profile's parent: what the messages below call the app's folder.
const home = folders.config
const configFile = path.join(home, CONFIG_FILE)
// The built board and its migrations: packed beside the app, or staged by desktop/package.mjs.
const boardDir = app.isPackaged
  ? path.join(process.resourcesPath, 'board')
  : path.resolve(here, '..', '.stage', 'board')
const READY_MS = 60_000
/** Remote mode: how long a health check may take, and the waits between them (the last one repeated). */
const HEALTH_TIMEOUT_MS = 4000
const RETRY_WAITS_MS = [2000, 5000, 10_000]
const OPEN_SETTINGS = 'openSettings'
const OPEN_LOGS = 'openLogs'
const OPEN_HOME = 'openHome'

// The language of the app's own texts (strings.mjs): the board's, from its `lang` cookie in the window's
// session, and the system's until there is one. Kept here so the menus, built synchronously, read it.
let language = 'en'
/**
 * @param {string} key
 * @param {Record<string, string | number>} [params]
 */
const t = (key, params) => translate(language, key, params)

/**
 * The locale a time is written in: the system's own (24 hours in en-GB) when it is in the app's language,
 * else the language itself.
 */
const clockLocale = () => (languageOfTag(app.getLocale()) === language ? app.getLocale() : language)

/** Reads the board's language from the window's session; true when it changed. */
async function refreshLanguage() {
  let cookie
  try {
    cookie = (await session.defaultSession.cookies.get({ name: 'lang' }))[0]?.value
  } catch {
    // no session yet: the system's language
  }
  const next = resolveLanguage(cookie, app.getLocale())
  const changed = next !== language
  language = next
  return changed
}

/** The tray's and the window's menus follow the board's language: rebuilt when the cookie changes. */
function watchLanguage() {
  session.defaultSession.cookies.on('changed', (_event, cookie) => {
    if (cookie.name !== 'lang') return
    void refreshLanguage().then((changed) => {
      if (changed && !quitting) refreshMenus()
    })
  })
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof Error ? err.message : String(err)
}

// The window's profile (its sign-in, the cache) goes with the config, and so does the
// single-instance lock: one app per folder. A folder that cannot be made or written (AGENT_BOARD_HOME on
// a missing drive or naming a file, a deny-write ACL) would fail the lock as if another copy held it:
// it is reported instead, from a throwaway profile.
/** @type {unknown} */
let homeError = null
try {
  ensureWritableDir(folders.profile)
  app.setPath('userData', folders.profile)
} catch (err) {
  homeError = err
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-profile-')))
}

/** @type {import('./settings.mjs').Settings} */
let settings
/** @type {import('node:child_process').ChildProcess | null} */
let server = null
/** @type {BrowserWindow | null} */
let win = null
/** @type {Tray | null} */
let tray = null
// Linux: whether a tray host was there to show the icon when it was made (closeWindow).
let trayShown = !LINUX
let quitting = false
// A failure is being shown: the first one only.
let failed = false
// The end of the server's error output since it last started, for the dialog when it stops.
let serverErr = ''
// The board has answered once: from then on a server that exits on its own is restarted.
let ready = false
// The exits counted towards the cap, and since when the server has answered (restartPlan).
let restarts = { exits: 0, healthySince: /** @type {number | null} */ (null) }
/** @type {ReturnType<typeof setTimeout> | null} */
let restartTimer = null
// The window's page failed to load while the board was down: it is loaded again once it answers.
let pageFailed = false
// Remote mode: the window is showing the page that says the board cannot be reached, the retry in
// flight, and how many waits it has gone through (scheduleRetry).
let boardUnreachable = false
let retryStep = 0
/** @type {ReturnType<typeof setTimeout> | null} */
let retryTimer = null
// Remote mode: the slow check that the board the window shows is still there (liveness.mjs), kept
// while its page is loaded.
/** @type {import('./liveness.mjs').Liveness | null} */
let liveness = null
/** @type {import('./updates.mjs').Updates | null} */
let updates = null

/**
 * A crash of the app or of its server, made into a report and sent when the person turned reports on
 * (crashReport.mjs). Nothing is written or sent while they have not; it never throws.
 * @param {string} message
 * @param {string} stack
 * @returns {Promise<unknown>}
 */
function reportCrash(message, stack) {
  if (!settings) return Promise.resolve()
  return reportDesktopCrash({
    dataDir: settings.dataDir,
    env: settings.serverEnv,
    version: app.getVersion(),
    mode: settings.mode === 'remote' ? 'desktop-remote' : 'desktop-local',
    message,
    stack,
  })
}

// An error the app did not expect is a crash too. A monitor changes nothing: the process still ends as it would.
process.on('uncaughtExceptionMonitor', (err) => {
  // A value that cannot be read as text must not make the monitor throw: the process ends as it would.
  // A value with no text form is still a crash: it is reported as an unknown error.
  let message = 'unknown error'
  let stack = ''
  try {
    message = errorText(err)
    stack = err instanceof Error ? (err.stack ?? err.message) : String(err)
  } catch {
    // no text form: the report says so
  }
  try {
    void reportCrash(message, stack)
  } catch {
    // the crash still ends the process as it would
  }
})

if (homeError) {
  void app
    .whenReady()
    .then(() =>
      fatal(
        'cannotStart',
        () => t('homeUnusable', { home, error: errorText(homeError) }),
        nearestFolder(home),
        OPEN_HOME,
      ),
    )
} else if (!app.requestSingleInstanceLock()) {
  // Another copy runs: it shows its window (second-instance, below), and this one goes.
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
  // The window closes to the tray (closeWindow); only Quit ends the app.
  app.on('window-all-closed', () => {})
  app.on('before-quit', () => {
    quitting = true
  })
  // Only once every window has let go: a page with unsaved text can still cancel the quit (its window asks
  // first, createWindow), and then the board must still be running.
  app.on('will-quit', (event) => {
    updates?.stop()
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = null
    clearRetry()
    stopLiveness()
    if (!server && !updates?.waiting()) return
    event.preventDefault()
    // A version an update installed starts once this copy has ended (updates.mjs). The quit after it goes in a
    // turn of its own: with no board to stop it can be reached inside this event, where Electron drops it.
    void stopServer()
      .then(() => updates?.startInstalled())
      .then(() => setImmediate(() => app.quit()))
  })
  // Whatever start() did not see coming still ends in a dialog, never in a process with no window
  // that holds the single-instance lock.
  void app
    .whenReady()
    .then(start)
    .catch((/** @type {unknown} */ err) =>
      fatal('cannotStart', () => errorText(err), nearestFolder(home), OPEN_HOME),
    )
}

async function start() {
  await Promise.race([refreshLanguage(), new Promise((r) => setTimeout(r, 500))])
  watchLanguage()
  // An update renamed this AppImage and the entry still names the old file, as earlier versions left it.
  try {
    repairAutostart(autostart().file, runningImage(process.env, process.execPath))
  } catch (err) {
    console.error(`agent-board desktop: ${errorText(err)}`)
  }
  // Back from sleep: a check when one is due or the last one failed (updates.mjs).
  powerMonitor.on('resume', () => updates?.resume())
  try {
    settings = resolveSettings({
      env: process.env,
      file: readConfigFile(home, configTemplate(process.platform, folders.data)),
      home,
      dataHome: folders.data,
    })
  } catch (err) {
    if (err instanceof SettingsError)
      return fatal('settingsInvalid', () => err.message, configFile, OPEN_SETTINGS)
    // The app's folder, or its config.env, cannot be read or written.
    return fatal(
      'cannotStart',
      () => t('homeLine', { error: errorText(err), home }),
      nearestFolder(home),
      OPEN_HOME,
    )
  }
  if (settings.mode === 'remote') return startConnect()
  // Linux: the login shell's PATH for the server, looked up while the port is checked.
  const [blocked, serverEnv] = await Promise.all([
    portBlock(settings.port),
    withLoginPath(settings.serverEnv, { configPath: settings.configPath }),
  ])
  settings.serverEnv = serverEnv
  if (blocked)
    return fatal(
      'cannotStart',
      () =>
        blocked === 'denied'
          ? portDeniedMessage(settings.port, configFile)
          : portBusyMessage(settings.port, configFile),
      configFile,
      OPEN_SETTINGS,
    )
  try {
    fs.mkdirSync(path.join(settings.dataDir, 'logs'), { recursive: true })
  } catch (err) {
    return fatal(
      'cannotStart',
      () => t('dataFolderUnusable', { dir: settings.dataDir, error: errorText(err), file: configFile }),
      configFile,
      OPEN_SETTINGS,
    )
  }
  updates = startUpdates()
  startServer()
  if (!(await waitUntilUp(server))) return
  ready = true
  // A crash queued while the collector did not answer goes out now, not only with the next crash.
  void sendQueuedReports({ dataDir: settings.dataDir, env: settings.serverEnv })
  restarts.healthySince = Date.now()
  console.log(`agent-board desktop: the board answers on ${settings.url}`)
  greetServer()
  if (LINUX) trayShown = await trayHostPresent()
  createTray()
  if (LINUX) Menu.setApplicationMenu(linuxMenu())
  createWindow()
  // The check at start, once the board is up, then every few hours (updates.mjs).
  updates.start()
}

/**
 * Remote mode: the board runs on another machine, so there is nothing to start here. No port check, no
 * login shell's PATH, no data folder and no server. The updater only checks: a remote board is updated
 * where it runs (its Settings page is the host's), and this app is updated from a local install. What
 * the app still is: a window on the board, its tray, notifications (a newer release among them) and
 * Start at login, and a retry while the address does not answer.
 */
async function startConnect() {
  console.log(`agent-board desktop: the board runs elsewhere; the window opens ${settings.url}`)
  updates = startUpdates({ checkOnly: true })
  // Reports queued by a local run of this data folder go out now, as at a local start, if reports are on.
  void sendQueuedReports({ dataDir: settings.dataDir, env: settings.serverEnv })
  if (LINUX) trayShown = await trayHostPresent()
  createTray()
  if (LINUX) Menu.setApplicationMenu(linuxMenu())
  createWindow()
  // The check at start, then by the wall clock, with retries (updates.mjs).
  updates.start()
}

/**
 * The updater (updates.mjs) over electron-updater's, for the package this copy came in. Its settings
 * are in updates.json beside config.env. AGENT_BOARD_UPDATE_FEED points it at another feed than the
 * repo's GitHub Releases: a folder with latest.yml / latest-linux.yml and the packages they name,
 * served over http(s), to try an update before it is released (docs/releasing.md). A release it finds
 * is told of once per version (notifyUpdate), in either mode; `checkOnly` is remote mode's.
 * @param {{ checkOnly?: boolean }} [o]
 */
function startUpdates({ checkOnly = false } = {}) {
  // On Windows and Linux, the platforms the app is packaged for, one of electron-updater's BaseUpdaters.
  const updater =
    /** @type {import('electron-updater').AppUpdater & Pick<import('electron-updater').BaseUpdater, 'install'>} */ (
      electronUpdater.autoUpdater
    )
  const feed = process.env.AGENT_BOARD_UPDATE_FEED
  if (feed) updater.setFeedURL({ provider: 'generic', url: feed })
  // Where a version that does not come up after an update is reported (relaunch.mjs).
  const logFile = path.join(settings.dataDir, 'logs', 'board.err.log')
  /** @param {unknown} m */
  const line = (m) => `agent-board desktop: ${m instanceof Error ? m.message : String(m)}`
  const notice = createReleaseNotice({
    installed: app.getVersion(),
    read: () => readNotifiedVersion(home),
    write: (version) => writeNotifiedVersion(home, version),
    notify: notifyUpdate,
  })
  const type = packageType({
    platform: process.platform,
    env: process.env,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    isPackaged: app.isPackaged,
  })
  return createUpdates({
    updater,
    checkOnly,
    onOffer: (offer) => {
      if (offer) notice.offer(offer.version)
      refreshMenus()
    },
    onAppImageRenamed: (to) => {
      const from = runningImage(process.env, process.execPath)
      if (!from) return
      // This copy may run on (a quit can be cancelled): what it writes from here on names the file there is.
      process.env.APPIMAGE = to
      try {
        followAutostart(autostart().file, from, to)
      } catch (err) {
        console.error(line(err))
      }
    },
    installed: app.getVersion(),
    type,
    canInstall: canInstallPackage({ type, env: process.env, execPath: process.execPath }),
    packaged: app.isPackaged,
    settings: readUpdateSettings(home),
    saveSettings: (s) => writeUpdateSettings(home, s),
    spawnSync,
    // The installed binary of a deb, rpm or pacman package. The new version's board is asked as waitUntilUp
    // asks this copy's, on the same port.
    binary: process.execPath,
    launch: (binary) =>
      startAfterExit({ binary, health: `http://127.0.0.1:${settings.port}/api/health`, logFile }),
    launchImage: (image, args, env) => startImageAfterExit({ image, args, env, logFile }),
    // As Quit does: an exit asked for, so it is not restarted (onServerExit) and its line says so.
    stopServer: async () => {
      quitting = true
      if (restartTimer) clearTimeout(restartTimer)
      restartTimer = null
      await stopServer()
    },
    // An install that did not go through, or a quit after it that was cancelled: the board again.
    startServer: async () => {
      quitting = false
      startServer()
      if (await waitUntilUp(server)) greetServer()
    },
    releaseLock: () => app.releaseSingleInstanceLock(),
    takeLock: () => void app.requestSingleInstanceLock(),
    quit: () => app.quit(),
    log: {
      info: (m) => console.log(line(m)),
      warn: (m) => console.warn(line(m)),
      error: (m) => {
        console.error(line(m))
        // Remote mode has no data folder of its own.
        if (settings.mode === 'local') appendLog(path.join(settings.dataDir, 'logs'), line(m))
      },
    },
  })
}

/**
 * The release notification shown last, held until it is clicked or the next one replaces it: a
 * Notification nothing refers to can be garbage collected, and its click handler with it. Not released
 * on 'close': Windows emits it when the toast times out into the Action Center, where it can still be
 * clicked.
 * @type {Notification | null}
 */
let updateNote = null

/**
 * The native notification of a newer release, once per version (updates.mjs: createReleaseNotice):
 * clicking it does what the tray's entry does.
 * @param {string} version
 */
function notifyUpdate(version) {
  if (!Notification.isSupported()) return
  const note = new Notification({
    title: t('updateAvailable', { name: app.getName(), version }),
    body: t(updateNotifyKey(settings.mode, updates?.state()?.canInstall ?? true)),
    icon: icon(),
  })
  const release = () => {
    if (updateNote === note) updateNote = null
  }
  note.on('click', () => {
    release()
    openUpdate()
  })
  updateNote = note
  note.show()
}

/**
 * The tray's entry for a newer release: remote mode opens the release's page in the browser, a copy
 * that cannot install it its file to download; local mode the board's Settings, Updates, in the window,
 * where it installs.
 */
function openUpdate() {
  const entry = updateMenuEntry(updates?.state(), settings.mode)
  if (!entry) return
  if (entry.open === 'release' || entry.open === 'download') {
    void shell.openExternal(entry.url)
    return
  }
  if (!win || win.isDestroyed()) return
  showWindow()
  void win.loadURL(`${settings.url}${entry.url}`).catch(() => {})
}

/**
 * The menus' entry for a newer release, while there is one.
 * @returns {Electron.MenuItemConstructorOptions[]}
 */
function updateItems() {
  const entry = updateMenuEntry(updates?.state(), settings.mode)
  return entry
    ? [{ label: t('updateAvailable', { name: app.getName(), version: entry.version }), click: openUpdate }]
    : []
}

/**
 * Tells the server it runs under the app, so its update routes ask here (src/server/updates.ts): once
 * it answers, after each start.
 */
function greetServer() {
  sendServer(server, { channel: BRIDGE, hello: true })
}

/**
 * A message to the server over its IPC channel. One it cannot take (gone, its channel closed) is
 * dropped: with a callback, a failed send is no 'error' on the child, which would end the app.
 * @param {import('node:child_process').ChildProcess | null} proc
 * @param {unknown} msg
 */
function sendServer(proc, msg) {
  if (!proc?.connected) return
  proc.send(/** @type {import('node:child_process').Serializable} */ (msg), (err) => {
    if (err) console.error(`agent-board desktop: the board's server did not take a message: ${err.message}`)
  })
}

function startServer() {
  const logs = path.join(settings.dataDir, 'logs')
  serverErr = ''
  const out = fs.createWriteStream(path.join(logs, 'board.out.log'), { flags: 'a' })
  const err = fs.createWriteStream(path.join(logs, 'board.err.log'), { flags: 'a' })
  // The server's output goes on to the app's own too, for whoever started it from a terminal. Nobody
  // may be reading that (started from the Start menu, or its reader gone), and a log file may refuse a
  // write: neither is a reason to fail, and the server's stderr still reaches the dialog.
  for (const stream of /** @type {import('node:stream').Writable[]} */ ([
    process.stdout,
    process.stderr,
    out,
    err,
  ]))
    stream.on('error', () => {})
  // Electron's own executable as Node: the staged better-sqlite3 is built for its ABI.
  server = spawn(process.execPath, [path.join(boardDir, '.output', 'server', 'index.mjs')], {
    // The migrations are read from ./drizzle (src/db/index.ts).
    cwd: boardDir,
    env: { ...settings.serverEnv, ELECTRON_RUN_AS_NODE: '1' },
    // The fourth: the IPC channel the update routes ask over (greetServer). Node takes its variable
    // out of the server's environment, so what the server starts does not inherit it.
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    // Elsewhere than Windows, a process group of its own: stopServer ends it with what it started.
    detached: process.platform !== 'win32',
  })
  const startedAt = Date.now()
  if (server.pid) logServer(logs, startLine({ pid: server.pid }))
  server.stdout?.on('data', (chunk) => {
    out.write(chunk)
    process.stdout.write(chunk)
  })
  server.stderr?.on('data', (chunk) => {
    err.write(chunk)
    process.stderr.write(chunk)
    serverErr = tail(serverErr + String(chunk), 4000)
  })
  const proc = server
  // The update routes' requests (src/server/updates.ts), answered from updates.mjs.
  proc.on('message', (msg) => {
    const reply = updates && handleBridgeMessage(updates, msg)
    if (reply) sendServer(proc, reply)
  })
  // It could not be started at all (its folder gone, say): no 'exit' follows.
  proc.on('error', (e) => {
    if (server === proc) server = null
    if (!proc.pid) logServer(logs, spawnFailedLine({ error: errorText(e) }))
    if (!quitting)
      void fatal('cannotStart', () => t('logsLine', { detail: errorText(e), logs }), logs, OPEN_LOGS)
  })
  proc.on('exit', (code, signal) => {
    if (server === proc) server = null
    logServer(logs, exitLine({ pid: proc.pid, code, signal, startedAt, quitting }))
    if (!quitting) onServerExit(code, signal)
  })
  // Its output has all arrived: the log files of this start are closed.
  proc.once('close', () => {
    out.end()
    err.end()
  })
}

/**
 * The glibc this system runs (the C library's version, as Node's process report names it), for the message
 * that says the system is too old; 'unknown' when the report does not say.
 */
function systemGlibc() {
  try {
    const report = process.report?.getReport()
    const header = report && typeof report === 'object' && 'header' in report ? report.header : undefined
    const version =
      header && typeof header === 'object' && 'glibcVersionRuntime' in header
        ? header.glibcVersionRuntime
        : undefined
    return typeof version === 'string' && version !== '' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * The server exited on its own. Before the board has ever answered, that is a failure to start,
 * shown at once; after, it is started again (restartServer) after a wait that grows with each exit,
 * until restartPlan gives up: then the board stopped, with the end of its last error output.
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 */
function onServerExit(code, signal) {
  const logs = path.join(settings.dataDir, 'logs')
  const reason = exitReason(code, signal)
  const shownReason = () =>
    code !== null ? t('reasonCode', { code }) : signal ? t('reasonSignal', { signal }) : t('reasonNone')
  const plan = ready ? restartPlan(restarts, Date.now()) : { exits: 0, delay: null }
  restarts = { exits: plan.exits, healthySince: null }
  if (plan.delay === null) {
    const at = new Date()
    void fatal(
      'stopped',
      () => {
        const time = at.toLocaleTimeString(clockLocale())
        const sentence = signal
          ? t('exitedSignal', { signal, time })
          : code !== null
            ? t('exitedCode', { code, time })
            : t('exited', { time })
        const tried = plan.exits > 1 ? t('restartedTimes', { count: plan.exits - 1 }) : ''
        // The server's native code needs a newer glibc than this system has: the plain words first, the trace below.
        const needed = process.platform === 'linux' ? missingGlibc(serverErr) : null
        const tooOld = needed ? `${t('tooOld', { needed, system: systemGlibc() })}\n\n` : ''
        const detail = `${tooOld}${sentence}${tried}\n\n${tail(serverErr) || t('noOutput')}`
        return t('logsLine', { detail, logs })
      },
      logs,
      OPEN_LOGS,
    )
    return
  }
  const note = `the board's server exited (${reason}); starting it again in ${plan.delay / 1000} s`
  console.error(`agent-board desktop: ${note}`)
  appendLog(logs, note)
  tray?.setToolTip(t('tipRestarting', { name: app.getName(), reason: shownReason() }))
  restartTimer = runLater(
    plan.delay,
    () => restartServer(reason, shownReason()),
    (err) => {
      if (!quitting)
        void fatal('cannotStart', () => t('logsLine', { detail: errorText(err), logs }), logs, OPEN_LOGS)
    },
  )
}

/**
 * Starts the server again after it exited with `reason` and, once it answers, says so without
 * blocking anyone (the tray's tooltip, a notification) and loads the window again if its page failed
 * while the board was down; an open page catches up by itself. Its exit, if it dies again, is
 * onServerExit's.
 * @param {string} reason The log's wording.
 * @param {string} restartedReason The same, in the person's language.
 */
async function restartServer(reason, restartedReason) {
  restartTimer = null
  if (quitting) return
  startServer()
  if (!(await waitUntilUp(server))) return
  restarts.healthySince = Date.now()
  greetServer()
  const at = new Date().toLocaleTimeString(clockLocale())
  console.log(`agent-board desktop: the board answers again on ${settings.url} (it had exited: ${reason})`)
  appendLog(path.join(settings.dataDir, 'logs'), `the board answers again on ${settings.url}`)
  const shown = restartedReason
  tray?.setToolTip(t('tipRestarted', { name: app.getName(), url: settings.url, time: at, reason: shown }))
  if (Notification.isSupported())
    new Notification({
      title: app.getName(),
      body: t('notifyRestarted', { reason: shown }),
      icon: icon(),
      silent: true,
    }).show()
  if (pageFailed && win && !win.isDestroyed()) {
    pageFailed = false
    win.webContents.reload()
  }
}

/**
 * A line from the app itself in the server's error log, for whoever reads it later. A log that refuses
 * the write is no reason to fail.
 * @param {string} logs
 * @param {string} text
 */
function appendLog(logs, text) {
  try {
    fs.appendFileSync(
      path.join(logs, 'board.err.log'),
      `[agent-board desktop ${new Date().toISOString()}] ${text}\n`,
    )
  } catch {
    // not written
  }
}

/**
 * Polls /api/health until the board answers, `proc` (the server just started) exits, or a minute
 * passes.
 * @param {import('node:child_process').ChildProcess | null} proc
 */
async function waitUntilUp(proc) {
  const health = `http://127.0.0.1:${settings.port}/api/health`
  for (const until = Date.now() + READY_MS; Date.now() < until; ) {
    if (!proc || server !== proc) return false
    try {
      const res = await fetch(health, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return true
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  const logs = path.join(settings.dataDir, 'logs')
  await fatal(
    'didNotStart',
    () => t('logsLine', { detail: t('didNotAnswer', { url: health }), logs }),
    logs,
    OPEN_LOGS,
  )
  return false
}

/** Stops the server and everything it started, and waits until it is gone so its port is free. */
async function stopServer() {
  const proc = server
  if (!proc || proc.exitCode !== null) return
  const exited = new Promise((resolve) => proc.once('exit', () => resolve(true)))
  /** @param {number} ms */
  const within = (ms) => Promise.race([exited, new Promise((r) => setTimeout(() => r(false), ms))])
  if (process.platform === 'win32') {
    if (proc.pid) spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true })
    else proc.kill()
    await within(10_000)
    return
  }
  // Its process group: the server and whatever it started that stayed in it. Asked first, then made to.
  signalGroup(proc, 'SIGTERM')
  if (!(await within(10_000))) {
    signalGroup(proc, 'SIGKILL')
    await within(2000)
  }
}

/**
 * @param {import('node:child_process').ChildProcess} proc
 * @param {NodeJS.Signals} signal
 */
function signalGroup(proc, signal) {
  try {
    if (proc.pid) return process.kill(-proc.pid, signal)
  } catch {
    // no group (already gone): the process alone
  }
  proc.kill(signal)
}

/**
 * Says what went wrong in a dialog (and on stderr), offers to open the file or folder to fix it, and
 * ends the app, stopping the board first if it runs. Only the first failure is shown.
 * @param {string} message The key of the headline (strings.mjs).
 * @param {() => string} detail The text under it, made once the language is known.
 * @param {string | null} target Null when there is nothing to open: the dialog offers Quit alone.
 * @param {string} open The key of the button that opens `target`.
 */
async function fatal(message, detail, target, open) {
  if (failed) return
  failed = true
  quitting = true
  console.error(`agent-board desktop: ${translate('en', message)} ${detail()}`)
  // The report goes out while the server stops, and the dialog waits for it three seconds at most.
  const reported = Promise.race([
    reportCrash(translate('en', message), detail()),
    new Promise((r) => setTimeout(r, 3000)),
  ])
  try {
    await stopServer()
    // The language the window's session says now, but never a reason for the dialog not to show: a session that
    // does not answer in half a second leaves the language as it was.
    await Promise.race([refreshLanguage(), new Promise((r) => setTimeout(r, 500))])
    await reported
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: app.getName(),
      message: t(message),
      detail: detail(),
      buttons: target ? [t(open), t('quit')] : [t('quit')],
      defaultId: target ? 1 : 0,
      cancelId: target ? 1 : 0,
      noLink: true,
    })
    if (target && response === 0) await shell.openPath(target)
  } finally {
    app.exit(1)
  }
}

const icon = () => nativeImage.createFromPath(path.join(here, 'icon.png'))
/** The logo drawn for small sizes, 32 px: the large one shrunk to a tray's size is a blur. */
const trayIcon = () => nativeImage.createFromPath(path.join(here, 'tray.png'))

/**
 * Whether the window navigates to a URL itself: the board's own pages, its sign-in (`/setup`, `/login`)
 * among them. Anything else opens in the browser.
 */
function ownOrigin(/** @type {string} */ url) {
  try {
    return new URL(url).origin === new URL(settings.url).origin
  } catch {
    return false
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** Whether a URL is a server on this machine, which the embedded preview may frame beside the board. */
function loopbackOrigin(/** @type {string} */ url) {
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname)
    )
  } catch {
    return false
  }
}

// The native folder dialog behind the board's Browse button (preload.cjs). Refused unless the window runs in local
// mode and the request comes from the board's own origin; a refusal answers null and is logged once.
let pickRefusalLogged = false
ipcMain.handle('board:pick-folder', async (event, start) => {
  const senderUrl = event.senderFrame?.url ?? event.sender.getURL()
  if (!pickAllowed({ mode: settings.mode, senderUrl, boardUrl: settings.url })) {
    if (!pickRefusalLogged) {
      pickRefusalLogged = true
      console.error(
        `agent-board desktop: a folder pick was refused (mode ${settings.mode}, from ${senderUrl})`,
      )
    }
    return null
  }
  /** @type {import('electron').OpenDialogOptions} */
  const options = {
    title: t('chooseFolder'),
    defaultPath: typeof start === 'string' && start ? start : undefined,
    properties: ['openDirectory'],
  }
  const answer = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return pickResult(answer)
})

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    show: false,
    title: app.getName(),
    icon: icon(),
    autoHideMenuBar: true,
    // webviewTag: the board's embedded preview window (PreviewWindow.tsx) shows a running preview in a
    // real browser view of that tag in the desktop app, where the web build frames it instead.
    // preload: the native folder dialog's bridge in local mode (--agent-board-local), and the remote mode's marker
    // (--agent-board-remote); sandbox stays on.
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      preload: path.join(here, 'preload.cjs'),
      additionalArguments: [settings.mode === 'local' ? '--agent-board-local' : '--agent-board-remote'],
    },
  })
  // A preview is embedded only from the board's own origin (its proxy path) or from a loopback server
  // on this machine: a page anywhere else opens in the browser. The guest gets no preload and no Node.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    if (!ownOrigin(params.src) && !loopbackOrigin(params.src)) event.preventDefault()
  })
  win.once('ready-to-show', () => win?.show())
  // Closed for good (once the app is failing or quitting): nothing may show it again.
  win.on('closed', () => {
    win = null
    stopLiveness()
  })
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    if (process.platform === 'win32') win?.hide()
    else void closeWindow()
  })
  // A page with unsaved text (the Instructions editor) cancels the window's unload. On a quit that is
  // asked here: Quit goes on, Cancel keeps the app and the board running, as the page promises. Electron
  // then abandons the quit before will-quit stops anything.
  win.webContents.on('will-prevent-unload', (event) => {
    const owner = win
    if (!quitting || !owner) return
    const response = dialog.showMessageBoxSync(owner, {
      type: 'question',
      title: app.getName(),
      message: t('unsavedQuit'),
      detail: t('unsavedQuitDetail'),
      buttons: [t('quit'), t('cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    if (response === 0) event.preventDefault()
    else quitting = false
    if (response !== 0) void updates?.quitCancelled()
  })
  // A page that could not load (the board down for a restart) is loaded again by restartServer; a remote
  // board's absence shows the page that says so (showUnreachable). An aborted load (a navigation that
  // replaced it) is no failure.
  win.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (!mainFrame || code === -3) return
    pageFailed = true
    if (settings.mode === 'remote') showUnreachable()
  })
  // A proxy in front of a stopped remote board answers its page with 502, 503 or 504, and that is a page that
  // loads, so did-fail-load does not see it. Its answer is the board not being there, as for the checks.
  win.webContents.on('did-navigate', (_event, url, httpResponseCode) => {
    if (settings.mode !== 'remote' || quitting || !ownOrigin(url) || !isGatewayAnswer(httpResponseCode))
      return
    pageFailed = true
    showUnreachable()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (ownOrigin(url)) {
      // Remote mode: from the page that says the board cannot be reached, the retry only goes to the
      // board once it answers (retryNow); a try that fails keeps that page rather than a browser error.
      if (settings.mode === 'remote' && boardUnreachable) {
        event.preventDefault()
        retryNow()
      }
      return
    }
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
  // Remote mode asks the board first, so the window shows its address at once when it is away.
  if (settings.mode === 'remote') void openBoard()
  else void win.loadURL(`${settings.url}/`)
}

/** Whether the board at the address answers at all (liveness.mjs). */
function boardAnswers() {
  return answersAsBoard(settings.url, HEALTH_TIMEOUT_MS)
}

/** Remote mode's first load: the board's page when it answers, else the page that says it does not. */
async function openBoard() {
  if (await boardAnswers()) loadBoard()
  else showUnreachable()
}

/** Loads the board's page in the window, and has the tray and the window's menu drop their Retry. */
function loadBoard() {
  clearRetry()
  retryStep = 0
  pageFailed = false
  if (boardUnreachable) {
    boardUnreachable = false
    refreshMenus()
  }
  if (!win || win.isDestroyed()) return
  startLiveness()
  // A load that fails anyway is did-fail-load's, which shows the page that says so.
  void win.loadURL(`${settings.url}/`).catch(() => {})
}

/**
 * Remote mode: has the board the window shows checked every so often, and takes several checks failing in
 * a row as the board going away (showUnreachable), which retries until it answers again (loadBoard). One
 * late answer leaves the page, and what is open in it, alone.
 */
function startLiveness() {
  if (settings.mode !== 'remote' || quitting) return
  stopLiveness()
  liveness = watchLiveness({
    check: boardAnswers,
    onLost: () => {
      liveness = null
      showUnreachable()
    },
  })
  liveness.start()
}

/** Stops the checks: the board's page is not in the window, or the app is going. */
function stopLiveness() {
  liveness?.stop()
  liveness = null
}

/**
 * The board at the address does not answer (offline, the tailnet down, the server restarting): the
 * window shows a page of the app's own that names the address and has a Retry now, and the app checks
 * by itself on a growing wait (scheduleRetry), so the board's return needs no restart and no dialog.
 */
function showUnreachable() {
  stopLiveness()
  if (!win || win.isDestroyed()) return
  if (!boardUnreachable) {
    boardUnreachable = true
    retryStep = 0
    refreshMenus()
    void win.loadURL(unreachablePage(settings.url)).catch(() => {})
  }
  scheduleRetry()
}

/** Waits before the next health check: 2 s, 5 s, then every 10 s while the board stays away. */
function scheduleRetry() {
  if (quitting || retryTimer || !boardUnreachable) return
  const wait = RETRY_WAITS_MS[Math.min(retryStep, RETRY_WAITS_MS.length - 1)]
  retryStep++
  retryTimer = setTimeout(() => {
    retryTimer = null
    void retryBoard()
  }, wait)
}

/** Checks once whether the board answers and loads it when it does, else waits and checks again. */
async function retryBoard() {
  if (quitting) return
  if (await boardAnswers()) loadBoard()
  else scheduleRetry()
}

/** Tries the board at once, as the page's link and the tray's Retry now do, whatever wait was left. */
function retryNow() {
  clearRetry()
  retryStep = 0
  void retryBoard()
}

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
}

/**
 * The tray and the window's own menu offer Retry now only while the board cannot be reached, and a newer
 * release while there is one.
 */
function refreshMenus() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(trayMenu())
  if (LINUX) Menu.setApplicationMenu(linuxMenu())
}

/**
 * The page the window shows while the board does not answer: the app's own (a data: URL), naming the
 * address and what to check. Its link is the board's address, which will-navigate turns into a check
 * (retryNow) rather than a navigation, so a try that fails leaves this page up.
 * @param {string} address
 */
function unreachablePage(address) {
  const where = address.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<title>${app.getName()}</title>
<style>
  /* The board's own first look, as its sign-in page has it (src/server/authPages.ts). */
  :root { color-scheme: light dark; --bg: #f6a6b8; --fg: #0b2b22; --muted: #4f635c; --card: #fff;
    --primary: #0b2b22; --on-primary: #fff7f0; --ring: #2b4bdb; --ply: #ecc995; --ply-dark: #c08d52 }
  @media (prefers-color-scheme: dark) { :root { --bg: #5a2433; --fg: #f1f4f1; --muted: #a3b5ad; --card: #17221e;
    --primary: #f6a6b8; --on-primary: #0b2b22; --ring: #93a6ff; --ply: #b98f58; --ply-dark: #7d5a33 } }
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px;
    font: 15px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg) }
  main { width: 100%; max-width: 440px; padding: 28px; border-radius: 20px; background: var(--card);
    box-shadow: 0 5px 0 var(--ply), 0 10px 0 var(--ply-dark) }
  h1 { font-size: 20px; line-height: 1.3; margin: 0 0 8px }
  p { margin: 0 0 20px; color: var(--muted) }
  code { font-size: 0.85em; overflow-wrap: anywhere }
  a { display: inline-block; padding: 9px 14px; border-radius: 10px; font-weight: 600;
    background: var(--primary); color: var(--on-primary); text-decoration: none }
  a:focus-visible { outline: 3px solid var(--ring); outline-offset: 2px }
</style>
</head>
<body>
<main>
<h1>${t('unreachableHeading', { address: where })}</h1>
<p>${t('unreachableBody')}</p>
<a href="${where}/">${t('retryNow')}</a>
</main>
</body>
</html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/**
 * Closing the window on Linux: to the tray while a tray host shows the icon, as on Windows; with none
 * (no waybar tray module, GNOME without its AppIndicator extension), nothing would bring it back, so
 * the app quits and stops the board. The host is asked again each time: it may have gone since.
 */
async function closeWindow() {
  const action = closeAction(trayShown && (await trayHostPresent()))
  if (quitting) return
  if (action === 'hide') win?.hide()
  // After the window's close event, which is cancelled: Electron drops a quit that starts inside it, and the
  // board would run on with no window.
  else setImmediate(() => app.quit())
}

function showWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const openInBrowser = () => void shell.openExternal(`${settings.url}/`)

function createTray() {
  // A tray host scales the icon itself on Linux; Windows' notification area wants 16 px.
  tray = new Tray(LINUX ? trayIcon() : trayIcon().resize({ width: 16, height: 16 }))
  tray.setToolTip(`${app.getName()}: ${settings.url}`)
  tray.setContextMenu(trayMenu())
  tray.on('click', showWindow)
}

/**
 * Remote mode, only while the board cannot be reached: try the address again now, beside the app's own
 * retries (the window's page has the same link).
 * @returns {Electron.MenuItemConstructorOptions}
 */
const retryItem = () => ({ label: t('retryNow'), click: retryNow })

function trayMenu() {
  return Menu.buildFromTemplate([
    ...updateItems(),
    { label: t('open'), click: showWindow },
    { label: t('openInBrowser'), click: openInBrowser },
    ...(settings.mode === 'remote' && boardUnreachable ? [retryItem()] : []),
    ...(LINUX ? [startAtLoginItem()] : []),
    { type: 'separator' },
    { label: t('quit'), click: () => app.quit() },
  ])
}

/**
 * Linux: the window's own menu (Alt shows it) has what the tray has, for a desktop with no tray host,
 * beside the usual Edit, View and Window menus.
 */
function linuxMenu() {
  return Menu.buildFromTemplate([
    {
      label: app.getName(),
      submenu: [
        ...updateItems(),
        { label: t('openInBrowser'), click: openInBrowser },
        ...(settings.mode === 'remote' && boardUnreachable ? [retryItem()] : []),
        startAtLoginItem(),
        { type: 'separator' },
        { label: t('quit'), accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ])
}

const autostart = () => ({
  file: autostartFile(process.env),
  exec: autostartExec(process.env, process.execPath),
  name: app.getName(),
})

/**
 * Linux: Start at login, off until turned on: an entry in ~/.config/autostart that runs what started
 * this app (settings.mjs: autostartExec). Its tick is whether the entry is there.
 * @returns {Electron.MenuItemConstructorOptions}
 */
function startAtLoginItem() {
  return {
    id: 'start-at-login',
    label: t('startAtLogin'),
    type: 'checkbox',
    checked: fs.existsSync(autostart().file),
    click: () => {
      const entry = autostart()
      try {
        setAutostart(!fs.existsSync(entry.file), entry)
      } catch (err) {
        void dialog.showMessageBox({
          type: 'error',
          title: app.getName(),
          message: t('startAtLoginFailed'),
          detail: `${errorText(err)}\n\n${entry.file}`,
        })
      }
      // Both menus show the entry as it now is.
      tray?.setContextMenu(trayMenu())
      Menu.setApplicationMenu(linuxMenu())
    },
  }
}
