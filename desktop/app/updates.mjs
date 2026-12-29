// The app's updates (README: "Updating the app"): electron-updater against the repo's GitHub Releases,
// driven from the board's Settings page through the server's update routes (src/server/updates.ts),
// which reach this process over the server child's IPC channel (BRIDGE, handleBridgeMessage).
//
// It checks at start and then whenever a check is due while the automatic check is on: CHECK_EVERY_MS of
// wall-clock time after the last check that answered, looked at every TICK_MS, so a machine that slept
// through the six hours checks at the next tick after it wakes (a six-hour timer runs on the monotonic
// clock, which stops during sleep), and a failed check is tried again after RETRY_FIRST_MS, then after
// twice as long each time up to RETRY_MAX_MS. It downloads and
// installs only when the human asks (install): electron-updater's own autoDownload and
// autoInstallOnAppQuit are off. The download is checked against the sha512 in the release's
// latest.yml / latest-linux.yml by electron-updater, and a mismatch ends in the error state with
// nothing installed. How the update installs follows the package the app came in (packageType):
//   - nsis (Windows, per user): the board's server is stopped, then electron-updater's install runs the
//     installer silently, which starts the new version as this one quits;
//   - appimage: electron-updater's install moves the new AppImage into the old one's folder, then this
//     copy quits, which stops the board, and the new version starts once it has ended;
//   - deb, rpm, pacman: the board's server is stopped and awaited before the package manager runs,
//     so nothing of it is left on its port; electron-updater's Linux package updaters then install
//     with polkit's pkexec. Once it installed, this copy quits, and a process it leaves behind starts the
//     installed binary once it has ended and asks /api/health until it answers (a minute at most). A
//     start that does not come back is an error line naming the binary to start by hand. With no
//     pkexec, or polkit declining, nothing is stopped: the board keeps running and the state carries
//     the command to run instead (manualCommand), with the downloaded file's path. An install that
//     fails after the server was stopped starts it again. No password goes through the app.
// On Linux the new version never runs beside this one: the two would share the window's profile folder, and
// the new one would open an empty localStorage (relaunch.mjs). It is started as this copy closes for good
// (startInstalled, from main.mjs's will-quit). A quit cancelled over unsaved text (quitCancelled) has the
// board answer again and the state say that the installed version starts when the app is closed.
// The data folder and config.env are never touched: only the install location changes.
//
// Everything here takes its edges (the updater, spawnSync, the timers, the server's stop and start,
// starting the installed version once the app has ended, the app's quit) as arguments, so
// desktop/updates.test.mjs runs it without Electron.
import fs from 'node:fs'
import path from 'node:path'

import electronUpdater from 'electron-updater'

/** The messages of the update routes and their answers carry this, to tell them from any other. */
export const BRIDGE = 'agent-board:updates'
/** The update settings, beside config.env in the app's folder. */
export const UPDATES_FILE = 'updates.json'
/** How long after a check that answered the next one is due, in wall-clock time. */
export const CHECK_EVERY_MS = 6 * 60 * 60_000
/** How often the automatic check looks whether a check is due. */
export const TICK_MS = 60_000
/** The wait after the first failed check; it doubles with each further failure, up to RETRY_MAX_MS. */
export const RETRY_FIRST_MS = 2 * 60_000
export const RETRY_MAX_MS = 60 * 60_000
/** The newest version the app has told the human of, beside updates.json: once per version. */
export const NOTICE_FILE = 'update-notice.json'
/** The page of one release, which remote mode opens in the browser. @param {string} version */
export const releasePage = (version) =>
  `https://github.com/nervesscat/agent-board/releases/tag/v${encodeURIComponent(version)}`
/** @typedef {{ autoCheck: boolean, prereleases: boolean }} UpdateSettings */
/** @type {UpdateSettings} */
export const DEFAULT_UPDATE_SETTINGS = { autoCheck: true, prereleases: false }
/** The package managers each Linux package type installs with, in electron-updater's order. */
export const LINUX_PACKAGE_MANAGERS = {
  deb: ['dpkg', 'apt'],
  rpm: ['zypper', 'dnf', 'yum', 'rpm'],
  pacman: ['pacman'],
}
// pkexec's own exit codes: the human dismissed or polkit refused the authorization (126), or it found
// no authentication agent or could not authenticate (127).
const PKEXEC_REFUSED = new Set([126, 127])

/**
 * The update settings saved in `dir`, the defaults for a file that is missing or cannot be read, and
 * for each value that is not a boolean.
 * @param {string} dir
 * @returns {UpdateSettings}
 */
export function readUpdateSettings(dir) {
  /** @type {Record<string, unknown>} */
  let saved = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, UPDATES_FILE), 'utf8'))
    if (parsed && typeof parsed === 'object') saved = parsed
  } catch {
    // none saved yet, or not JSON: the defaults
  }
  return {
    autoCheck: typeof saved.autoCheck === 'boolean' ? saved.autoCheck : DEFAULT_UPDATE_SETTINGS.autoCheck,
    prereleases:
      typeof saved.prereleases === 'boolean' ? saved.prereleases : DEFAULT_UPDATE_SETTINGS.prereleases,
  }
}

/**
 * Saves the update settings in `dir`, through a temporary file so a crash never leaves half of one.
 * @param {string} dir
 * @param {UpdateSettings} settings
 */
export function writeUpdateSettings(dir, settings) {
  const file = path.join(dir, UPDATES_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`)
  fs.renameSync(tmp, file)
}

/** @typedef {'nsis' | 'appimage' | 'deb' | 'rpm' | 'pacman'} PackageType */

/**
 * The package this copy of the app was installed from, as electron-updater picks its updater: on
 * Windows the NSIS installer; on Linux an AppImage when it runs as one (APPIMAGE, set by the AppImage
 * runtime), else the `package-type` file electron-builder writes into the resources of the deb, rpm and
 * pacman packages. Null for a copy that did not come from a package: one not packaged, or unpacked
 * (linux-unpacked, win-unpacked run as they are, and an AppImage extracted and run as squashfs-root/AppRun).
 * Such a copy still checks for releases; it just cannot install one itself (canInstallPackage).
 * @param {{ platform: string, env: NodeJS.ProcessEnv, resourcesPath: string, execPath: string,
 *   isPackaged: boolean, readFile?: (file: string) => string }} o
 * @returns {PackageType | null}
 */
export function packageType({ platform, env, resourcesPath, execPath, isPackaged, readFile = readText }) {
  if (!isPackaged) return null
  if (platform === 'win32') {
    // The installer writes its uninstaller beside the executable, named after the executable (the
    // package's executableName, `agent-board`), not after productName. An unpacked folder has none.
    return isFile(path.join(path.dirname(execPath), `Uninstall ${path.basename(execPath)}`)) ? 'nsis' : null
  }
  if (platform !== 'linux') return null
  if (appImageRunning(env, resourcesPath)) return 'appimage'
  let type = ''
  try {
    type = readFile(path.join(resourcesPath, 'package-type')).trim()
  } catch {
    return null
  }
  return type === 'deb' || type === 'rpm' || type === 'pacman' ? type : null
}

/**
 * Whether this process runs from an AppImage's own mount: APPIMAGE (the runtime's file) counts when the
 * app's resources are in APPDIR, the mount the runtime set. APPIMAGE alone is not enough: a copy started
 * from a terminal that another AppImage opened inherits that image's APPIMAGE and APPDIR, and its app
 * lives elsewhere (an installed package, say) and must not be taken for the other image. Without APPDIR
 * (no runtime says where its mount is) the file is trusted as it is.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} resourcesPath
 */
export function appImageRunning(env, resourcesPath) {
  if (!env.APPIMAGE) return false
  if (!env.APPDIR) return true
  const mount = path.resolve(env.APPDIR)
  const resources = path.resolve(resourcesPath)
  return resources === mount || resources.startsWith(mount + path.sep)
}

/**
 * Whether the app can install an update to this copy itself: it came from a package the app knows how
 * to install (`type`), and for the two that replace a file, the folder holding that file can be written
 * to. A copy in a read-only folder checks and offers its download all the same, but does not stop the
 * board to fail at the replacement. deb, rpm and pacman installs need polkit, which asks by itself.
 * @param {{ type: PackageType | null, env: NodeJS.ProcessEnv, execPath: string,
 *   writable?: (dir: string) => boolean }} o
 */
export function canInstallPackage({ type, env, execPath, writable = dirWritable }) {
  if (!type) return false
  if (type === 'nsis') return writable(path.dirname(execPath))
  if (type === 'appimage') return writable(path.dirname(env.APPIMAGE ?? ''))
  return true
}

/**
 * The file a copy that cannot install an update itself is offered, for this platform: the Windows
 * installer, or the AppImage on Linux, from the release's own file list; else the release's page.
 * @param {string} version
 * @param {{ url?: string }[] | undefined} files
 * @param {string} platform
 */
export function downloadFor(version, files, platform) {
  const pattern = platform === 'win32' ? /\.exe$/i : platform === 'linux' ? /\.AppImage$/ : null
  const url = pattern
    ? (files ?? []).map((f) => f?.url).find((u) => typeof u === 'string' && pattern.test(u))
    : undefined
  return url ? releaseAsset(version, url) : releasePage(version)
}

/**
 * One file of a release, on its GitHub page.
 * @param {string} version
 * @param {string} name
 */
export const releaseAsset = (version, name) =>
  `https://github.com/nervesscat/agent-board/releases/download/v${encodeURIComponent(version)}/${encodeURIComponent(name)}`

/** Whether a folder can be written to (a file made or replaced in it). @param {string} dir */
function dirWritable(dir) {
  // access(2) and W_OK tell only the read-only flag on Windows, not the folder's permissions: the folder
  // is tried, a file made in it and removed again.
  const probe = path.join(dir, `.agent-board-write-${process.pid}`)
  try {
    fs.writeFileSync(probe, '')
  } catch {
    return false
  }
  // The file was made, so the folder takes files whatever becomes of the probe: one that will not go
  // (a scanner holding it, say) is left under this process's name.
  try {
    fs.rmSync(probe, { force: true })
  } catch {
    /* left behind: the folder still takes files */
  }
  return true
}

/** @param {string} file */
const readText = (file) => fs.readFileSync(file, 'utf8')
/** @param {string} file */
const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

/**
 * The absolute path of `cmd` in one of PATH's absolute folders, or null. A relative entry is skipped,
 * as electron-updater skips it: a folder the working directory decides could shadow a package manager.
 * @param {string} cmd
 * @param {string | undefined} envPath
 * @param {(file: string) => boolean} [isExecutable]
 */
export function findCommand(cmd, envPath, isExecutable = executable) {
  for (const dir of (envPath ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue
    const file = path.join(dir, cmd)
    if (isExecutable(file)) return file
  }
  return null
}

/** @param {string} file */
function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return isFile(file)
  } catch {
    return false
  }
}

/**
 * The package manager a Linux package installs with: the first one there in electron-updater's order,
 * else the first of the list (whose missing command then fails the install, and the manual command
 * names it).
 * @param {'deb' | 'rpm' | 'pacman'} type
 * @param {(cmd: string) => boolean} has
 */
export function packageManager(type, has) {
  const list = LINUX_PACKAGE_MANAGERS[type]
  return list.find(has) ?? list[0]
}

/** A word for a POSIX shell: as it is when it needs no quoting, else in single quotes. @param {string} s */
export function shellQuote(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * The command the human runs in a terminal to install a downloaded Linux package themselves, when
 * polkit is not there or declined: by the package manager this system has.
 * @param {'deb' | 'rpm' | 'pacman'} type
 * @param {string} file The downloaded package, an absolute path.
 * @param {(cmd: string) => boolean} has
 */
export function manualCommand(type, file, has) {
  const f = shellQuote(file)
  if (type === 'pacman') return `sudo pacman -U ${f}`
  if (type === 'deb') return has('apt') ? `sudo apt install ${f}` : `sudo dpkg -i ${f}`
  if (has('dnf')) return `sudo dnf install ${f}`
  if (has('zypper')) return `sudo zypper install ${f}`
  if (has('yum')) return `sudo yum install ${f}`
  return `sudo rpm -U ${f}`
}

/** Whether a version is a pre-release (`0.3.0-beta.1`): a suffix after its x.y.z. @param {string} v */
export const isPrerelease = (v) => /^v?\d+\.\d+\.\d+-/.test(v)

/** @param {string} v */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim())
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : null
}

/**
 * Semver order of two versions (negative, zero, positive), or null when one is not a version.
 * @param {string} a
 * @param {string} b
 * @returns {number | null}
 */
export function compareVersions(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  // A pre-release comes before its release.
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) - Number(q)
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

/** @param {string} a @param {string} b */
const isNewer = (a, b) => (compareVersions(a, b) ?? 0) > 0

/**
 * The version the app last told the human of (NOTICE_FILE in `dir`), or null.
 * @param {string} dir
 * @returns {string | null}
 */
export function readNotifiedVersion(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, NOTICE_FILE), 'utf8'))
    return parsed && typeof parsed.version === 'string' ? parsed.version : null
  } catch {
    return null
  }
}

/**
 * Saves the version the app told the human of, through a temporary file.
 * @param {string} dir
 * @param {string} version
 */
export function writeNotifiedVersion(dir, version) {
  const file = path.join(dir, NOTICE_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify({ version }, null, 2)}\n`)
  fs.renameSync(tmp, file)
}

/**
 * The app's own notice of a newer release (a native notification): once per version, kept across
 * restarts in `read` / `write`. `offer` tells of a version newer than the installed one and than the
 * last one told of, and answers whether it did.
 * @param {{ installed: string, read: () => string | null, write: (version: string) => void,
 *   notify: (version: string) => void, log?: Logger }} o
 */
export function createReleaseNotice({ installed, read, write, notify, log = console }) {
  return {
    /** @param {string} version */
    offer(version) {
      if (!isNewer(version, installed)) return false
      const told = read()
      if (told && !isNewer(version, told)) return false
      try {
        write(version)
      } catch (err) {
        // Told again after a restart rather than not at all.
        log.warn(`updates: the notice of ${version} could not be saved: ${updateError(err)}`)
      }
      notify(version)
      return true
    },
  }
}

/**
 * The tray's (and the Linux menu's) entry for a newer release, from the updater's state: what it names
 * and where it leads. Remote mode opens the release's page in the browser (the board it shows is another
 * machine's, with its own updates); a local copy that cannot install an update itself opens the file to
 * download; a local copy that can opens the board's Settings, Updates, in the window.
 * @param {UpdatesState | null | undefined} state
 * @param {'local' | 'remote'} mode
 * @returns {{ version: string, open: 'release' | 'download' | 'settings', url: string } | null}
 */
export function updateMenuEntry(state, mode) {
  if (!state?.newest || !isNewer(state.newest.version, state.installed)) return null
  if (['none', 'unsupported', 'installing'].includes(state.status)) return null
  const version = state.newest.version
  if (mode === 'remote') return { version, open: 'release', url: releasePage(version) }
  if (!state.canInstall) return { version, open: 'download', url: state.newest.download }
  return { version, open: 'settings', url: '/settings#updates' }
}

/**
 * The text key of the native notification of a newer release, by what its click leads to (updateMenuEntry):
 * the release page in remote mode; the file to download for a copy that cannot install; else Settings.
 * @param {'local' | 'remote'} mode
 * @param {boolean} canInstall
 * @returns {'updateNotifyRemote' | 'updateNotifyDownload' | 'updateNotifyLocal'}
 */
export function updateNotifyKey(mode, canInstall) {
  if (mode === 'remote') return 'updateNotifyRemote'
  return canInstall ? 'updateNotifyLocal' : 'updateNotifyDownload'
}

/**
 * Release notes as plain text: GitHub's are HTML, a feed's may be a list per version. Tags go, the
 * common entities are decoded, and paragraphs, line breaks and list items become lines; the page shows
 * the text as text, never as markup.
 * @param {unknown} notes
 * @returns {string}
 */
export function notesText(notes) {
  if (Array.isArray(notes))
    return notes
      .map((n) => (n && typeof n === 'object' ? `${n.version ?? ''}\n${notesText(n.note)}`.trim() : ''))
      .filter(Boolean)
      .join('\n\n')
  if (typeof notes !== 'string') return ''
  return notes
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|ul|ol|pre|blockquote)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * The release notes as markdown, from the same HTML `notesText` flattens (or a feed's list per version):
 * what Settings shows as plain text, the update card renders as the release's own story. Headings, lists,
 * emphasis, inline code, links and code blocks keep their markdown; script and style go with their
 * contents; entities are decoded. Nothing here makes HTML: the page renders the markdown with its own
 * renderer, which escapes raw HTML.
 * @param {unknown} notes
 * @returns {string}
 */
export function notesMarkdown(notes) {
  // A feed's notes come per version: each entry under its own version heading, like notesText's lines.
  if (Array.isArray(notes))
    return notes
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return ''
        const version = typeof entry.version === 'string' ? entry.version.trim() : ''
        const body = notesMarkdown(entry.note).trim()
        return [version && `## ${version}`, body].filter(Boolean).join('\n\n')
      })
      .filter(Boolean)
      .join('\n\n')
  if (typeof notes !== 'string') return ''
  return htmlToMarkdown(notes)
}

/** The entities GitHub's release bodies carry, decoded as the page would show them. */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'" }

/**
 * Decodes the common entities in one pass, so `&amp;lt;` reads as `&lt;` rather than as a tag, and
 * leaves anything it does not know as it is.
 * @param {string} text
 */
function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name) => {
    const decoded = ENTITIES[/** @type {keyof typeof ENTITIES} */ (name.toLowerCase())]
    return decoded ?? whole
  })
}

/** @param {string} html */
const stripTags = (html) => html.replace(/<[^>]*>/g, '')

/**
 * The attributes of one tag: an anchor's href is the only one read, and it must be the author's own.
 * @param {string} source
 */
function attributes(source) {
  /** @type {Record<string, string>} */
  const found = {}
  for (const m of source.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g))
    found[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? ''
  return found
}

/** Marks where a lifted-out code block goes: a private-use character no release body carries. */
const FENCE_MARK = '\uF8FF'

/** Marks one column of a list's indentation: the converter writes these, and they become spaces at the end. */
const INDENT_MARK = '\uF8FD'

/** @param {number} columns */
const indentation = (columns) => INDENT_MARK.repeat(columns)

/**
 * The HTML of one release body as markdown. Code blocks are lifted out first (their contents are text,
 * not markup), then each tag is replaced by its markdown and the text between them is decoded.
 * @param {string} html
 */
function htmlToMarkdown(html) {
  /** @type {string[]} */
  const fences = []
  let text = html
    // Scripts, styles and comments are not notes: they go with their contents.
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_whole, body) => {
      // A line break in the code is a `<br>`, which the tag strip would otherwise drop.
      const code = decodeEntities(stripTags(body.replace(/<br\s*\/?>/gi, '\n'))).replace(/^\n+|\s+$/g, '')
      // A fence longer than any run of backticks in the code, so a code line never closes it.
      const runs = [...code.matchAll(/`+/g)].map((m) => m[0].length + 1)
      const fence = '`'.repeat(Math.max(3, ...runs))
      fences.push(`${fence}\n${code}\n${fence}`)
      return `${FENCE_MARK}${fences.length - 1}${FENCE_MARK}`
    })
  // The collapse runs on the text alone: the code blocks go back in after it, with their spaces and blank lines.
  text = tagsToMarkdown(text)
    .replace(/[ \t\uF8FD]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(
      /[ \t\n\uF8FD]*\uF8FF(\d+)\uF8FF[ \t\n\uF8FD]*/g,
      (_whole, i) => `\n\n${fences[Number(i)] ?? ''}\n\n`,
    )
    // The list indentation the converter marked goes back in as spaces, after the collapse above.
    .replace(/\uF8FD/g, ' ')
  return text.trim()
}

/**
 * Escapes what release text would otherwise read as markdown: emphasis, code, strikethrough, links and the
 * escape itself.
 * @param {string} text
 */
const escapeMarkdown = (text) => text.replace(/[\\`*_~[\]]/g, '\\$&')

/** An ampersand that starts something the markdown pass would read as an entity (`&lt;`, `&#39;`). */
const ENTITY_START = /&(?=#?\w+;)/g

/** The output is at the start of a line (after its indentation). */
const LINE_START = /(^|\n)[ \t\uF8FD]*$/

/** A block marker at the start of a line of text: a heading, quote, bullet, or ordered-list number. */
const BLOCK_MARKER = /^([ \t]*)(?:([#>+-])|(\d+)([.)]))/

/** @param {string} line */
const escapeBlockMarker = (line) =>
  line.replace(BLOCK_MARKER, (_whole, space, sign, digits, delimiter) =>
    sign ? `${space}\\${sign}` : `${space}${digits}\\${delimiter}`,
  )

/** The output ends with a list item's marker (`- `, `1. `): what follows it starts the item's text. */
const ITEM_START = /(^|\n)[ \t\uF8FD]*(?:\d+\.|-)[ \t]+$/

/** The block tags: whitespace between them, or before their closers, is layout. */
const BLOCK_TAGS = /^(p|div|h[1-6]|ul|ol|li|table|tr|blockquote|hr)$/

/**
 * Whether whitespace between two tags is layout (the source's line breaks and indentation) rather than the
 * space between two inline elements.
 * @param {{ name: string, closing: boolean } | null} before the tag before the whitespace
 * @param {{ name: string, closing: boolean } | null} after the tag after it
 */
function isLayout(before, after) {
  if (before && !before.closing && before.name === 'li') return true
  if (after && after.closing && BLOCK_TAGS.test(after.name)) return true
  return Boolean(before && after && BLOCK_TAGS.test(before.name) && BLOCK_TAGS.test(after.name))
}

/**
 * A code span for `content`: its fence is one backtick longer than the longest run in it, and it is padded
 * with a space when the content starts or ends with a backtick, so the backticks stay part of the code.
 * @param {string} content
 */
function codeSpan(content) {
  if (content === '') return ''
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((m) => m[0].length))
  const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : ''
  const fence = '`'.repeat(longest + 1)
  return `${fence}${pad}${content}${pad}${fence}`
}

/**
 * Replaces the tags release notes carry with their markdown, keeping the text between them (decoded).
 * Unknown tags are dropped; their text stays.
 * @param {string} html
 */
function tagsToMarkdown(html) {
  /**
   * The open lists. `base` is the column their markers start at (the content column of the item they nest
   * in, 0 at the top), `content` the column of the text of the item now open, where its continuation lines go.
   * @type {{ ordered: boolean, count: number, base: number, content: number }[]}
   */
  const lists = []
  /** The column a line of the innermost list item's text starts at. */
  const contentColumn = () => (lists.length > 0 ? lists[lists.length - 1].content : 0)
  /** @type {{ header: boolean } | null} */
  let table = null
  /** @type {{ start: number, cells: number } | null} */
  let row = null
  let inCell = false
  /** The output position of each open code element's backtick. @type {number[]} */
  const codes = []
  /** The open emphasis elements: their marker and the output position of the opening one. @type {{ marker: string, start: number }[]} */
  const emphasis = []
  /** @type {string | null} */
  let href = null
  /** A heading outside a list: one line of markdown, so a break in it is a space. */
  let blockHeading = false
  let out = ''
  let last = 0

  /**
   * The text between two tags: decoded, escaped outside code, and kept on one line in a table. Whitespace
   * between tags is layout where isLayout says so, and goes; elsewhere it is one space. Inside a list item the
   * text's leading and trailing whitespace goes too, so a bullet is never left empty.
   * @param {string} raw
   * @param {{ name: string, closing: boolean } | null} before the tag before the text
   * @param {{ name: string, closing: boolean } | null} after the tag after the text
   */
  const text = (raw, before, after) => {
    if (table && !inCell && /^\s*$/.test(raw)) return ''
    if (/^\s*$/.test(raw)) {
      if (isLayout(before, after)) return ''
      return out === '' || /[\s\uF8FD]$/.test(out) ? '' : ' '
    }
    let chunk = raw
    if (after?.closing && after.name === 'li') chunk = chunk.replace(/\s+$/, '')
    if (ITEM_START.test(out)) chunk = chunk.replace(/^\s+/, '')
    // The text after a `<br>` starts its own line, indented under the item: the source's own line break goes.
    let lineStart = ''
    if (before?.name === 'br' && out.endsWith('\\\n')) {
      chunk = chunk.replace(/^\s+/, '')
      lineStart = indentation(contentColumn())
    }
    let decoded = decodeEntities(chunk)
    if (codes.length === 0) {
      decoded = escapeMarkdown(decoded).replace(ENTITY_START, '\\&')
      // A block marker at the start of a line would make a list, heading or quote: escape it, on every line
      // of the text (the first only when the output is at a line start).
      const startsLine = LINE_START.test(out) || ITEM_START.test(out)
      decoded = decoded
        .split('\n')
        .map((line, i) => (i === 0 && !startsLine ? line : escapeBlockMarker(line)))
        .join('\n')
    }
    // A pipe would end its table cell, even inside code.
    return lineStart + (table ? decoded.replace(/\|/g, '\\|') : decoded)
  }

  /**
   * A hard break at the end of its line (nothing but whitespace after it) becomes a plain line break before a block tag.
   * @param {string} name the block tag that ends the line
   */
  const dropBreakBefore = (name) => {
    if (BLOCK_TAGS.test(name) && out.endsWith('\\\n')) out = `${out.slice(0, -2)}\n`
  }

  /** Closes the innermost open code element: its text becomes a code span. */
  const closeCode = () => {
    const start = codes.pop()
    if (start !== undefined) out = out.slice(0, start) + codeSpan(out.slice(start + 1))
  }

  /** @param {string} marker */
  const openEmphasis = (marker) => {
    emphasis.push({ marker, start: out.length })
    out += marker
  }

  /**
   * Closes the innermost emphasis with this marker. Whitespace at the edges of its text moves outside the
   * markers: `**Fixed **` would show its asterisks.
   * @param {string} marker
   */
  const closeEmphasis = (marker) => {
    const index = emphasis.map((e) => e.marker).lastIndexOf(marker)
    if (index < 0) {
      out += marker
      return
    }
    const [{ start }] = emphasis.splice(index, 1)
    // A break at the very end of the emphasis has no text after it to break: it goes, or its marker would close after a backslash.
    const inner = out.slice(start + marker.length).replace(/\\\n$/, '')
    const body = inner.trim()
    if (body === '') {
      out = out.slice(0, start) + inner
      return
    }
    const lead = inner.slice(0, inner.indexOf(body))
    const trail = inner.slice(lead.length + body.length)
    out = `${out.slice(0, start)}${lead}${marker}${body}${marker}${trail}`
  }

  /** @type {{ name: string, closing: boolean } | null} */
  let previous = null

  for (const m of html.matchAll(/<\/?([a-zA-Z][\w-]*)((?:\s[^>]*?)?)\/?>/g)) {
    const name = m[1].toLowerCase()
    const closing = m[0].startsWith('</')
    const piece = text(html.slice(last, m.index), previous, { name, closing })
    out += piece
    // A hard break is only a break when text follows it: before a block tag it would end the line with a backslash.
    if (piece === '') dropBreakBefore(name)
    previous = { name, closing }
    last = m.index + m[0].length
    if (name === 'br') {
      // A hard break needs a line of its own: in a table cell, a heading or a code span it is a space.
      out += table || codes.length > 0 || blockHeading ? ' ' : '\\\n'
      continue
    }
    if (/^h[1-6]$/.test(name)) {
      // In a list item a heading is bold text on the bullet's line: a block break would end the item.
      if (lists.length > 0) {
        if (closing) {
          closeEmphasis('**')
          // The text after the heading (a paragraph of the item) must not run into its closing asterisks.
          out += ' '
        } else openEmphasis('**')
        continue
      }
      blockHeading = !closing
      out += closing ? '\n\n' : `\n\n${'#'.repeat(Number(name[1]))} `
      continue
    }
    if (name === 'table') {
      table = closing ? null : { header: false }
      out += '\n\n'
      continue
    }
    if (name === 'tr') {
      if (closing && row) {
        if (row.cells > 0) {
          // The row is one line: a break inside a cell would end the table.
          const line = out.slice(row.start).replace(/\s*\n\s*/g, ' ')
          out = `${out.slice(0, row.start)}${line}|\n`
          if (table && !table.header) {
            table.header = true
            // The separator under the first row makes it the table's header.
            out += `|${' --- |'.repeat(row.cells)}\n`
          }
        } else out = out.slice(0, row.start)
      }
      row = closing ? null : { start: out.length, cells: 0 }
      continue
    }
    if (name === 'td' || name === 'th') {
      if (!row) continue
      inCell = !closing
      if (closing) out += ' '
      else {
        row.cells += 1
        out += '| '
      }
      continue
    }
    if (name === 'ul' || name === 'ol') {
      if (closing) {
        lists.pop()
        // A nested list ends with its item's line; only a top-level list is followed by a block break.
        if (lists.length === 0) out += '\n\n'
        continue
      }
      // An ordered list's start attribute numbers its first item.
      const start = attributes(m[2] ?? '').start
      const number = start !== undefined && /^\s*-?\d+\s*$/.test(start) ? Number(start) : NaN
      const first = name === 'ol' && Number.isSafeInteger(number) ? number : 1
      const base = contentColumn()
      // A list inside an item starts on the next line, indented under the item's text.
      out += lists.length > 0 ? '\n' : '\n\n'
      lists.push({ ordered: name === 'ol', count: first - 1, base, content: base })
      continue
    }
    if (name === 'li') {
      const list = lists[lists.length - 1]
      if (closing) {
        // A nested list's last item already ended its line.
        if (!out.endsWith('\n')) out += '\n'
      } else if (list) {
        const marker = list.ordered ? `${(list.count += 1)}. ` : '- '
        // A new line starts at the list's column; the first item of a list after text is on a line of its own.
        const lead = out === '' || out.endsWith('\n') ? indentation(list.base) : ''
        out += `${lead}${marker}`
        list.content = list.base + marker.length
      } else out += '- '
      continue
    }
    if (name === 'strong' || name === 'b' || name === 'em' || name === 'i') {
      const marker = name === 'strong' || name === 'b' ? '**' : '*'
      if (closing) closeEmphasis(marker)
      else openEmphasis(marker)
      continue
    }
    if (name === 'code') {
      if (closing) closeCode()
      else {
        codes.push(out.length)
        out += '`'
      }
      continue
    }
    if (name === 'a') {
      if (closing) {
        if (href !== null) out += `](${href})`
        href = null
      } else {
        // A destination's parentheses and spaces would end the link early: they are percent-encoded.
        const url = decodeEntities(attributes(m[2] ?? '').href ?? '')
          .trim()
          .replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
        href = url ? url : null
        if (href !== null) {
          // A `!` right before a link would make it an image: it is escaped, as its text is.
          if (codes.length === 0 && out.endsWith('!')) out = `${out.slice(0, -1)}\\!`
          out += '['
        }
      }
      continue
    }
    if (name === 'hr') {
      out += '\n\n---\n\n'
      continue
    }
    // A loose item's paragraph (`<li><p>…</p></li>`) stays on the bullet's line: a break here would leave the bullet empty.
    if (name === 'p' && lists.length > 0) {
      if (closing) out += ' '
      // A further paragraph of the item (after its text, or after a nested list) starts a new paragraph on the
      // item's column, not on the same line and not inside the nested item.
      else if (!ITEM_START.test(out) && /[ \t\n]$/.test(out)) {
        out = `${out.replace(/[ \t\n]+$/, '')}\n\n${indentation(contentColumn())}`
      }
      continue
    }
    // Paragraphs and divisions end a block; every other tag only wraps its text.
    if (closing && (name === 'p' || name === 'div' || name === 'blockquote')) out += '\n\n'
  }
  out += text(html.slice(last), previous, null)
  if (out.endsWith('\\\n')) out = `${out.slice(0, -2)}\n`
  while (codes.length > 0) closeCode()
  return out
}

/**
 * An error as the Updates section shows it, on one line. A download that did not match the release's sha512 says
 * so in words, with electron-updater's own message after.
 * @param {unknown} err
 */
export function updateError(err) {
  // Its first line: electron-updater's messages go on with the response's headers and a stack.
  const message = (err instanceof Error ? err.message : String(err)).split('\n')[0].trim()
  const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
  if (code === 'ERR_CHECKSUM_MISMATCH')
    return `The download did not match the sha512 checksum in the release's metadata, so nothing was installed. ${message}`
  return message
}

/**
 * @typedef {'unsupported' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'installing'
 *   | 'manual' | 'error'} UpdateStatus
 * @typedef {{ version: string, notes: string, notesMarkdown: string, date: string | null, download: string }} Offer
 * @typedef {{ percent: number, transferred: number, total: number }} Progress
 * @typedef {{ mode: 'desktop', installed: string, packageType: PackageType | null, canInstall: boolean,
 *   status: UpdateStatus, newest: Offer | null, progress: Progress | null, error: string | null,
 *   checkFailed: boolean, manual: { command: string, file: string } | null, checkedAt: string | null,
 *   settings: UpdateSettings }} UpdatesState
 * @typedef {{ info(message?: unknown): void, warn(message?: unknown): void, error(message?: unknown): void }}
 *   Logger
 * @typedef {(command: string, args: string[], options: import('node:child_process').SpawnSyncOptionsWithStringEncoding)
 *   => { status: number | null, error?: Error, stderr: string }} SpawnSync
 */

/**
 * The app's updates over an electron-updater updater.
 * @param {{
 *   updater: import('electron-updater').AppUpdater & Pick<import('electron-updater').BaseUpdater, 'install'>,
 *   installed: string,
 *   type: PackageType | null,
 *   canInstall?: boolean,
 *   packaged?: boolean,
 *   platform?: string,
 *   settings: UpdateSettings,
 *   saveSettings: (settings: UpdateSettings) => void,
 *   has?: (cmd: string) => string | null,
 *   spawnSync: SpawnSync,
 *   binary: string,
 *   launch: (binary: string) => Promise<void>,
 *   launchImage: (image: string, args: string[], env: NodeJS.ProcessEnv) => Promise<void>,
 *   stopServer: () => Promise<void>,
 *   startServer: () => Promise<void>,
 *   releaseLock: () => void,
 *   takeLock: () => void,
 *   quit: () => void,
 *   timers?: { setInterval: (fn: () => void, ms: number) => unknown, clearInterval: (t: any) => void },
 *   now?: () => Date,
 *   log?: Logger,
 *   checkOnly?: boolean,
 *   onOffer?: (offer: Offer | null) => void,
 *   onAppImageRenamed?: (to: string) => void,
 * }} o
 * `launch`, `launchImage`: have the installed binary, or the new AppImage, started once this copy has ended;
 * they resolve when that is arranged.
 * `checkOnly`: remote mode, where the board is another machine's: checks, and never downloads or installs.
 * `onOffer`: told of the release each check offers, and of none (null) when a check finds no newer one, so the
 * menus drop an entry for a release that was withdrawn (the app's notification and tray).
 * `onAppImageRenamed`: told of the AppImage's new path when an install gave it the new version's name and
 * deleted the old file, so what names that file (the Start at login entry) can follow.
 * `packaged`: the app is an installed or unpacked build (electron-builder's app.isPackaged). Not packaged
 * (a run from source) there is no release to check against: nothing is checked.
 * `canInstall`: the app can install an update to this copy itself (canInstallPackage). A copy that cannot
 * (unpacked, or in a folder it cannot write to) checks and offers its download (`newest.download`), and
 * install() refuses it.
 */
export function createUpdates({
  updater,
  installed,
  type,
  canInstall = type !== null,
  packaged = true,
  platform = process.platform,
  settings: initial,
  saveSettings,
  has = (cmd) => findCommand(cmd, process.env.PATH),
  spawnSync,
  binary,
  launch,
  launchImage,
  stopServer,
  startServer,
  releaseLock,
  takeLock,
  quit,
  timers = { setInterval, clearInterval },
  now = () => new Date(),
  log = console,
  checkOnly = false,
  onOffer = () => {},
  onAppImageRenamed = () => {},
}) {
  let settings = { ...initial }
  /** @type {UpdatesState} */
  let state = {
    mode: 'desktop',
    installed,
    packageType: type,
    canInstall: canInstall && type !== null,
    status: packaged ? 'idle' : 'unsupported',
    newest: null,
    progress: null,
    error: null,
    checkFailed: false,
    manual: null,
    checkedAt: null,
    settings,
  }
  /** @type {Promise<void> | null} */
  let checking = null
  // The pre-releases setting changed while a check ran with the old one: check again once it ends.
  let recheckDue = false
  /** @type {unknown} */
  let timer = null
  /** When the last check that answered ended (wall clock, ms); the failures since, and when the last ended. */
  /** @type {number | null} */
  let answeredAt = null
  let failures = 0
  let failedAt = 0
  /** The version an install put in place on Linux, until this copy closes and starts it. */
  /** @type {{ version: string, file: string, start: () => Promise<void> } | null} */
  let next = null
  /** @type {Promise<void> | null} */
  let starting = null
  // The board was stopped for the install, and a cancelled quit has to start it again.
  let boardStopped = false

  // Nothing downloads or installs unless install() asks; never anything older, never a pre-release
  // unless the setting says so (even when the installed version is one: electron-updater would allow
  // them then).
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowDowngrade = false
  updater.allowPrerelease = settings.prereleases
  // electron-updater's AppImage updater is inactive without APPIMAGE, which a copy extracted and run as
  // squashfs-root/AppRun does not have: its check is made anyway (the download is refused, install()).
  // Every other copy gets electron-updater's own check, unchanged.
  if (packaged && type === null) updater.forceDevUpdateConfig = true
  // A full download every time: the releases publish no blockmaps.
  updater.disableDifferentialDownload = true
  updater.logger = log
  updater.on('download-progress', (/** @type {import('electron-updater').ProgressInfo} */ p) => {
    if (state.status === 'downloading')
      set({ progress: { percent: Math.round(p.percent), transferred: p.transferred, total: p.total } })
  })

  updater.on('appimage-filename-updated', (/** @type {string} */ to) => onAppImageRenamed(to))

  /** @param {Partial<UpdatesState>} change */
  const set = (change) => {
    state = { ...state, ...change }
  }
  const busy = () =>
    state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'
  /** @param {string} cmd */
  const hasCommand = (cmd) => has(cmd) !== null

  const answered = () => {
    answeredAt = now().getTime()
    failures = 0
  }
  /** @param {Offer | null} offer */
  const tellOffer = (offer) => {
    try {
      onOffer(offer)
    } catch (err) {
      log.error(`updates: ${updateError(err)}`)
    }
  }
  /** The wait before the next try after `n` failures in a row. @param {number} n */
  const retryWait = (n) => Math.min(RETRY_FIRST_MS * 2 ** (n - 1), RETRY_MAX_MS)
  /** Whether a check is due: none answered yet, six hours of wall time since, or a retry's wait over. */
  function due() {
    const t = now().getTime()
    if (failures > 0) return t - failedAt >= retryWait(failures) || t < failedAt
    if (answeredAt === null) return true
    // A clock set back is no reason to wait for it to catch up.
    return t - answeredAt >= CHECK_EVERY_MS || t < answeredAt
  }
  /** The automatic check's turn: a check when one is due, while the setting is on. */
  function tick() {
    if (settings.autoCheck && !checking && !busy() && due()) void check()
  }

  /** Asks the feed for a newer release; resolves once the state says what it found. */
  function check() {
    if (checking) return checking
    // With a version installed and waiting there is nothing to look for: the next one is, once it runs.
    if (!packaged || next || state.status === 'downloading' || state.status === 'installing')
      return Promise.resolve()
    set({ status: 'checking', error: null })
    checking = (async () => {
      try {
        updater.allowPrerelease = settings.prereleases
        const result = await updater.checkForUpdates()
        const info = result?.updateInfo
        if (!result || !info) {
          // Not packaged (refused above) or an updater that is inactive for this copy: nothing was asked.
          answered()
          set({
            status: 'error',
            error: 'electron-updater did not check for this copy',
            checkFailed: true,
            checkedAt: now().toISOString(),
          })
          return
        }
        const offered = result.isUpdateAvailable && (settings.prereleases || !isPrerelease(info.version))
        log.info(
          `updates: ${info.version} is the newest release${offered ? '' : ' (not offered)'}, ${installed} installed`,
        )
        set({
          status: offered ? 'available' : 'none',
          newest: offered
            ? {
                version: info.version,
                notes: notesText(info.releaseNotes),
                notesMarkdown: notesMarkdown(info.releaseNotes),
                date: info.releaseDate ?? null,
                download: downloadFor(info.version, info.files, platform),
              }
            : null,
          manual: null,
          progress: null,
          checkFailed: false,
          checkedAt: now().toISOString(),
        })
        answered()
        tellOffer(state.newest)
      } catch (err) {
        failures++
        failedAt = now().getTime()
        set({
          status: 'error',
          error: updateError(err),
          checkFailed: true,
          checkedAt: now().toISOString(),
        })
      } finally {
        checking = null
      }
      if (recheckDue) {
        recheckDue = false
        await check()
      }
    })()
    return checking
  }

  /**
   * Downloads the offered update and installs it (the human's Download and install). Throws at once
   * when there is nothing to install, or it is already under way; else resolves once it is done, or
   * has stopped in the error or the manual state.
   */
  function install() {
    if (checkOnly)
      throw new UpdateRefused('this app shows a board on another machine, and only checks for updates')
    if (!packaged) throw new UpdateRefused('this copy of the app cannot update itself')
    if (!type || !canInstall)
      throw new UpdateRefused('this copy cannot install updates itself: download the new release instead')
    if (busy()) throw new UpdateRefused(`an update is already ${state.status}`)
    const offer = state.newest
    if (!offer || !['available', 'error', 'manual'].includes(state.status))
      throw new UpdateRefused('there is no update to install: check for updates first')
    if (next) {
      // Installed already, and the quit after it was cancelled: only the quit is left.
      set({ status: 'installing', error: null })
      quit()
      return Promise.resolve()
    }
    set({
      status: 'downloading',
      progress: { percent: 0, transferred: 0, total: 0 },
      error: null,
      manual: null,
    })
    return runInstall(type, offer)
  }

  /**
   * @param {PackageType} type
   * @param {Offer} offer
   */
  async function runInstall(type, offer) {
    /** @type {string} */
    let file
    try {
      const files = await updater.downloadUpdate()
      if (!files[0]) throw new Error('the download gave no file')
      file = files[0]
    } catch (err) {
      set({ status: 'error', error: updateError(err), checkFailed: false, progress: null })
      return
    }
    log.info(`updates: ${offer.version} downloaded to ${file}; installing (${type})`)
    set({ status: 'installing', progress: null })
    if (type === 'nsis') {
      // The installer starts the new version: the board's server has to be gone first (its port, its
      // database), and the new copy must be able to take the single-instance lock.
      await stopServer()
      releaseLock()
      if (runUpdaterInstall()) return quit()
      takeLock()
      await startServer()
      set(notInstalled(offer))
      return
    }
    if (type === 'appimage') {
      if (installAppImage(offer)) quit()
      else set(notInstalled(offer))
      return
    }
    // deb, rpm and pacman: the server goes first. The package manager replaces the files this board
    // runs from, and once it succeeded nothing may leave the old board on its port: with the server
    // already stopped and its exit awaited, a successful install hands the port to the new version.
    // The pkexec check comes before that, so an install that cannot run leaves the board as it was.
    const pkexec = has('pkexec')
    if (!pkexec) {
      set({
        status: 'manual',
        error: 'pkexec (polkit) is not installed, so the app cannot install the package itself.',
        manual: { command: manualCommand(type, file, hasCommand), file },
      })
      return
    }
    await stopServer()
    const result = installPackage(type, file, pkexec)
    if (!result.ok) {
      // The package manager failed (or polkit declined): nothing is left of the install to come back
      // as, so the board starts again, and the Updates section has the command to finish by hand.
      await startServer()
      set({
        status: 'manual',
        error: result.error,
        manual: { command: manualCommand(type, file, hasCommand), file },
      })
      return
    }
    log.info(`updates: ${offer.version} installed; ${binary} starts once this copy has closed`)
    next = { version: offer.version, file: binary, start: () => launch(binary) }
    boardStopped = true
    quit()
  }

  /** @param {Offer} offer @returns {Partial<UpdatesState>} */
  const notInstalled = (offer) => ({
    status: 'error',
    error: `The ${offer.version} update could not be installed; see the app's log.`,
    checkFailed: false,
  })

  /** electron-updater's own install, which runs the downloaded file; whether it went through. */
  function runUpdaterInstall() {
    try {
      if (updater.install(true, true)) return true
    } catch (err) {
      log.error(`updates: the install failed: ${updateError(err)}`)
    }
    // electron-updater's install marks itself called before it runs and ignores every later call;
    // only its quitAndInstall (which quits the app through Electron) clears the mark when it fails.
    // Cleared here the same way, so pressing Download and install again really installs again.
    Object.assign(updater, { quitAndInstallCalled: false })
    return false
  }

  /**
   * Puts the new AppImage in the old one's place. The board runs on: this copy keeps its own mount.
   * electron-updater would start the new one at once, through its spawnLog: that start is kept for when this
   * copy closes.
   * @param {Offer} offer
   */
  function installAppImage(offer) {
    Object.assign(updater, {
      spawnLog: async (
        /** @type {string} */ image,
        /** @type {string[]} */ args,
        /** @type {NodeJS.ProcessEnv} */ env,
      ) => {
        next = { version: offer.version, file: image, start: () => launchImage(image, args, env) }
        return true
      },
    })
    // On a machine without FUSE 2 the AppImage runtime runs an image only with APPIMAGE_EXTRACT_AND_RUN=1.
    // electron-updater starts the new AppImage with a copy of the process environment, taken inside
    // install(), so the variable is set for that call alone and put back as it was after.
    const extractBefore = process.env.APPIMAGE_EXTRACT_AND_RUN
    process.env.APPIMAGE_EXTRACT_AND_RUN = '1'
    try {
      return runUpdaterInstall()
    } finally {
      if (extractBefore === undefined) delete process.env.APPIMAGE_EXTRACT_AND_RUN
      else process.env.APPIMAGE_EXTRACT_AND_RUN = extractBefore
      Reflect.deleteProperty(updater, 'spawnLog')
    }
  }

  /**
   * The quit was cancelled (unsaved text in the window), so the app runs on. With an installed version
   * waiting, the board answers again and the state says when that version starts.
   */
  async function quitCancelled() {
    if (!next) return
    set({
      status: 'error',
      error:
        `${next.version} is installed, and starts when you quit the app. Save your text first; ` +
        'pressing Download and install again quits the app too.',
      checkFailed: false,
    })
    if (!boardStopped) return
    boardStopped = false
    await startServer()
  }

  /** Has the installed version started once this copy has ended: called as the app closes for good. */
  function startInstalled() {
    if (!next) return Promise.resolve()
    const { file, start } = next
    starting ??= start()
      .catch((err) =>
        log.error(
          `updates: the new version could not be started: ${updateError(err)}; start ${file} by hand to use it.`,
        ),
      )
      .finally(() => {
        next = null
      })
    return starting
  }

  /**
   * deb, rpm and pacman: electron-updater's own install for the package type, its command run through
   * pkexec (no shell). One root action per press of Download and install: after the first command
   * failed, or polkit declined it, nothing more runs. electron-updater would go on with a second
   * command (apt-get install -f after dpkg; pacman -Sy, a sync without the upgrade, and -U again), each
   * asking polkit again; the human gets the manual command instead.
   * @param {'deb' | 'rpm' | 'pacman'} type
   * @param {string} file
   * @param {string} pkexec The absolute pkexec the caller found: nothing is stopped without one.
   * @returns {{ ok: true } | { ok: false, error: string }}
   */
  function installPackage(type, file, pkexec) {
    /** Why the first command failed: the commands after it are refused unrun. @type {string | null} */
    let failed = null
    /** @param {string[]} argv */
    const run = ([cmd, ...args]) => {
      if (failed) throw new Error(failed)
      if (!cmd) throw new Error('no command to run')
      log.info(`updates: pkexec ${cmd} ${args.join(' ')}`)
      const res = spawnSync(pkexec, ['--disable-internal-agent', has(cmd) ?? cmd, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (res.error) {
        failed = `pkexec could not be run: ${res.error.message}`
        throw new Error(failed)
      }
      if (res.status !== null && PKEXEC_REFUSED.has(res.status)) {
        failed = `polkit did not authorize the install (pkexec exit ${res.status}).`
        throw new Error(failed)
      }
      if (res.status !== 0) {
        const why = res.stderr.trim().split('\n').slice(-3).join(' ')
        failed = `The package manager failed: ${cmd} ${args.join(' ')} exited with ${res.status ?? 'a signal'}${why ? `: ${why}` : ''}`
        throw new Error(failed)
      }
    }
    /**
     * electron-updater's log for the install. After the first failure what it says is about the
     * commands it goes on with, refused unrun ("attempting to update package database and retry",
     * "Retry after pacman -Sy failed"): kept for the record, as info and marked so, not as what happened.
     * @type {Logger}
     */
    const runnerLog = {
      info: (m) => log.info(m),
      warn: (m) => (failed ? log.info(`updates: electron-updater, after the failure: ${m}`) : log.warn(m)),
      error: (m) => (failed ? log.info(`updates: electron-updater, after the failure: ${m}`) : log.error(m)),
    }
    try {
      const { DebUpdater, RpmUpdater, PacmanUpdater } = electronUpdater
      if (type === 'pacman') PacmanUpdater.installWithCommandRunner(file, run, runnerLog)
      else if (type === 'deb')
        DebUpdater.installWithCommandRunner(
          /** @type {'dpkg' | 'apt'} */ (packageManager(type, hasCommand)),
          file,
          run,
          runnerLog,
        )
      else
        RpmUpdater.installWithCommandRunner(
          /** @type {'zypper' | 'dnf' | 'yum' | 'rpm'} */ (packageManager(type, hasCommand)),
          file,
          run,
          runnerLog,
        )
      return { ok: true }
    } catch (err) {
      const error = failed ?? `The package manager failed: ${updateError(err)}`
      // At error, the level the app keeps in its log file: the cause, for whoever reads it later.
      log.error(`updates: the install failed: ${error}`)
      return { ok: false, error }
    }
  }

  /**
   * Changes the settings and saves them. A change to the pre-releases one checks again, what is offered
   * depending on it: at once, or once the check under way (which asked with the old one) ends.
   * @param {Partial<UpdateSettings>} change
   */
  function setSettings(change) {
    const next = { ...settings }
    if (typeof change.autoCheck === 'boolean') next.autoCheck = change.autoCheck
    if (typeof change.prereleases === 'boolean') next.prereleases = change.prereleases
    saveSettings(next)
    const recheck = next.prereleases !== settings.prereleases
    settings = next
    updater.allowPrerelease = settings.prereleases
    set({ settings })
    if (!recheck || !packaged) return
    if (checking) recheckDue = true
    else if (!busy()) void check()
  }

  return {
    state: () => state,
    check,
    install,
    setSettings,
    quitCancelled,
    /** Whether an installed version waits for this copy to close (startInstalled). */
    waiting: () => next !== null,
    startInstalled,
    /** The check as the board comes up, then a look every TICK_MS whether one is due, while the setting is on. */
    start() {
      if (!packaged || timer) return
      if (settings.autoCheck) void check()
      timer = timers.setInterval(tick, TICK_MS)
    },
    /**
     * The machine woke from sleep: a check when one is due, or the last one failed (the network may only
     * now be back), while the setting is on; never a second one at once.
     */
    resume() {
      if (!packaged || !timer || !settings.autoCheck || checking || busy()) return
      if (failures > 0 || due()) void check()
    },
    stop() {
      if (timer) timers.clearInterval(timer)
      timer = null
    },
  }
}

/** A request the updates refuse as they are (nothing to install, one under way): the route's 409. */
export class UpdateRefused extends Error {}

/** @typedef {ReturnType<typeof createUpdates>} Updates */

/**
 * The answer to one message from the server's update routes, or null for a message that is not one.
 * `state` reads the state; `check` and `install` start (the page follows them by reading the state
 * again), and answer with the state as it is once started; `settings` changes the settings.
 * @param {Updates} updates
 * @param {unknown} msg
 */
export function handleBridgeMessage(updates, msg) {
  if (!msg || typeof msg !== 'object') return null
  const { channel, id, op, body } = /** @type {Record<string, unknown>} */ (msg)
  if (channel !== BRIDGE || typeof id !== 'string') return null
  const reply = (/** @type {Record<string, unknown>} */ r) => ({ channel: BRIDGE, id, ...r })
  try {
    if (op === 'check') void updates.check()
    else if (op === 'install')
      void updates
        .install()
        .catch((err) => console.error(`agent-board desktop: updates: ${updateError(err)}`))
    else if (op === 'settings')
      updates.setSettings(
        body && typeof body === 'object' ? /** @type {Partial<UpdateSettings>} */ (body) : {},
      )
    else if (op !== 'state')
      return reply({ ok: false, status: 400, error: `unknown update request ${String(op)}` })
    return reply({ ok: true, state: updates.state() })
  } catch (err) {
    if (err instanceof UpdateRefused) return reply({ ok: false, status: 409, error: err.message })
    return reply({ ok: false, status: 500, error: updateError(err) })
  }
}
