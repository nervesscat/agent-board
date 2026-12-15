// Bug and crash reports, shared by the desktop app's main process and the board server (both import
// this one file: the board through src/server/reports.ts, the desktop app beside it in app.asar). It holds
// the report's format, the scrubber every report passes before it is stored or sent, the consent switch,
// the outbox a report waits in when it cannot be sent, the rate limit and the sender. Nothing here reads
// or writes the database; the data folder (`<dataDir>/reports`) is the only place it touches.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** A body the collector takes at most, in bytes of JSON. */
export const MAX_BODY_BYTES = 64 * 1024
/** The last log lines a report carries. */
export const LOG_LINES = 100
/** The most reports one install may send in an hour, on the client and on the collector. */
export const REPORTS_PER_HOUR = 20
export const HOUR_MS = 60 * 60 * 1000

const MESSAGE_MAX = 2000
const STACK_MAX = 8000
const LINE_MAX = 500
const TITLE_MAX = 120
const OS_MAX = 80
const VERSION_MAX = 64

/** The kinds of report: a crash the app or the board saw, or a bug the person wrote down. */
export const KINDS = /** @type {const} */ (['crash', 'bug'])

/**
 * Cuts `text` to `max` characters, with an ellipsis when it had to.
 * @param {string} text
 * @param {number} max
 */
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/**
 * The home folder and the user name of the machine a text is scrubbed on. The folder is the one the OS reports
 * (it may have spaces in it: `John Smith`), the name the one the OS account has.
 * @typedef {{ dir: string, user: string }} Home
 */

/** @returns {Home} */
export function localHome() {
  let user = ''
  let dir = ''
  try {
    user = os.userInfo().username
  } catch {
    // no account to name (a container with no passwd entry)
  }
  try {
    dir = os.homedir()
  } catch {
    // no home folder to name
  }
  return { dir, user }
}

/** @type {Home | undefined} */
let machineHome
/** @returns {Home} */
const defaultHome = () => (machineHome ??= localHome())

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What may follow a name in a text: the end, a separator, a space or a quote or a punctuation mark. */
const NAME_END = String.raw`(?=$|[\\/\s:'"().,;])`
/**
 * What may follow the machine's home folder when that folder has no space in its name. A space and a word after it
 * may be the start of another folder's name (`/home/John Smith` for the home `/home/John`), so the home is not
 * matched there and the generic rules remove the whole name. A dot ends the home unless a name character follows it:
 * a letter, a digit, `_`, `-` or another dot (`/home/John.Smith`, `/home/John.Ömer`, `/home/John..Smith`) continues
 * the name, while `/home/John.]` or `/home/John.?` keep their words. A folder with a space keeps its NAME_END.
 * Matched with the `u` flag.
 */
const PLAIN_HOME_END = String.raw`(?=$|[\\/:'"(),;\r\n]|\.(?![\p{L}\p{N}_.-])|[ \t]+(?=$|[\\/:'"().,;\r\n]))`
/** The text that comes before a home folder's name: `/home/`, `/Users/` or a Windows drive and `\Users\`. */
const HOME_PREFIX = String.raw`(?:/home/|/Users/|[A-Za-z]:[\\/]+Users[\\/]+)`

/**
 * The home folder's segments, joined by any run of slashes or backslashes, so the path matches the way the OS
 * writes it, escaped in a JSON text or with forward slashes too. A folder of one segment (`/root`, `C:\`) is not
 * matched here: the generic rules below name it.
 * @param {string} dir
 * @returns {string | null}
 */
function folderPattern(dir) {
  const segments = dir.split(/[\\/]+/).filter(Boolean)
  if (segments.length < 2) return null
  const lead = /^[\\/]/.test(dir) ? String.raw`(?<![\\/])[\\/]+` : ''
  return lead + segments.map(escapeRegExp).join(String.raw`[\\/]+`)
}

/**
 * Replaces the machine's own home folder with `~`, and its user name where it is a home folder's name with `~`.
 * Runs before the generic rules. A user name is replaced only right after a home prefix and as a whole segment:
 * a segment of an ordinary path (`/app/server.js`, `test/dev page`) keeps its words.
 * @param {string} text
 * @param {Home} home
 */
function scrubMachineHome(text, home) {
  let out = text
  const pattern = home.dir ? folderPattern(home.dir) : null
  if (pattern)
    out = out.replace(new RegExp(`${pattern}${/\s/.test(home.dir) ? NAME_END : PLAIN_HOME_END}`, 'giu'), '~')
  if (home.user) {
    out = out.replace(
      new RegExp(String.raw`(?<=${HOME_PREFIX})${escapeRegExp(home.user)}(?=[\\/\r\n]|$)`, 'gi'),
      '~',
    )
  }
  return out
}

/**
 * Removes what must never leave the machine from a text: authorization and cookie headers, bearer tokens,
 * e-mail addresses, the name in a home folder (`~` instead), values of secret-named settings and long
 * secret-looking strings. Each rule is one replacement, so the same text always scrubs the same way.
 * The machine's own home folder and user name (`home`, by default the OS's) are removed first; the generic
 * rules then name any other home folder, and a name in one ends at its first space unless a `/` follows it.
 * @param {string} text
 * @param {Home} [home]
 * @returns {string}
 */
export function scrubText(text, home = defaultHome()) {
  return scrubRules(scrubMachineHome(text, home))
}

/**
 * The rules after the machine's own home: the generic ones.
 * @param {string} text
 * @returns {string}
 */
function scrubRules(text) {
  return (
    text
      .replace(/^([ \t]*)authorization[ \t]*:.*$/gim, '$1Authorization: [removed]')
      .replace(/^([ \t]*)(set-)?cookie[ \t]*:.*$/gim, '$1$2Cookie: [removed]')
      .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [removed]')
      // The user name and password of a web or database address (scheme://user:password@host): the host and the
      // path stay. A user name alone is removed too, since it can be a token. Without a colon the credential has no
      // slash, query or fragment, and it ends at the last at sign before one (a password may hold raw at signs). With
      // a colon the password may hold a slash: it ends at the last at sign of its run, unless the text after the colon
      // is a port (digits and then a slash, a whitespace or quote, the end, or a query or fragment with no at sign after
      // it). After a colon the password may also hold a question mark or a hash sign (`deploy:p?ss@host`,
      // `deploy:12345?abc@host`), unless an equals sign comes between it and the at sign: then that sign starts the query
      // of an address with an e-mail in it (`example.com:x?email=bob@corp.com`), and the host stays. So digits followed by
      // a question mark or a hash sign are a password when an at sign follows them, and a port otherwise. A user name
      // with no colon is not a credential when it holds one of those signs.
      .replace(
        /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/'"?#]+@|[^\s/'"?#@:]+:(?![0-9]+(?:(?=[/\s'"]|$)|(?=[?#])(?![?#](?=[^\s'"=]*@))))(?:[^\s'"?#]|[?#](?=[^\s'"=]*@))*@)/gi,
        '$1[removed]@',
      )
      .replace(/\bbasic\s+[A-Za-z0-9+/=]{8,}/gi, 'Basic [removed]')
      .replace(/(["']?(?:authorization|cookie)["']?\s*[:=]\s*["']?)[^"'\n}]+/gi, '$1[removed]')
      .replace(
        /(--?(?:token|password|passwd|secret|api[_-]?key)\s+)("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|[^\s"']+)/gi,
        (_, flag, value) => `${flag}${/^["']/.test(value) ? `${value[0]}[removed]${value[0]}` : '[removed]'}`,
      )
      .replace(
        /((?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*)("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)/gi,
        (_, name, value) => `${name}${value[0]}[removed]${value[0]}`,
      )
      .replace(
        /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
        '[email]',
      )
      // A home folder's name runs to the next separator or the end of the line, so a name with spaces is removed
      // whole. The words after it on the same line go with it: a name cannot be told from the words after it.
      .replace(/\/home\/[^\\/\r\n]+/g, '~')
      .replace(/\/Users\/[^\\/\r\n]+/g, '~')
      .replace(/\/root(?=[/\s:'"()]|$)/g, '~')
      .replace(/[A-Za-z]:[\\/]+users[\\/]+[^\\/\r\n]+/gi, '~')
      .replace(
        /(token|secret|password|passwd|api[_-]?key|key)(["']?\s*[:=]\s*)("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|["']?[^\s"',;&]+)/gi,
        (match, name, sep, value) => {
          if (/^(["']?)\[removed\]\1$/.test(value)) return match
          const quote = /^(["'])[\s\S]*\1$/.test(value) ? value[0] : ''
          return `${name}${sep.includes(':') ? '=' : sep}${quote}[removed]${quote}`
        },
      )
      // A value after an explicit secret key name (sig=, signature:, token=, ...) that starts with a slash is a secret,
      // not a path: only the key name in front of it tells them apart, so a stack frame's path stays. The value may be
      // quoted, and the quotes may be escaped (a JSON text logged inside a JSON line: \"signature\":\"/...\"). A JSON
      // encoder writes a slash as \/ and a JSON text in a JSON line doubles that backslash, so each slash of the value
      // may come with backslashes in front of it. The backslashes before the value are part of the value, not the key.
      .replace(
        /((?:sig|signature|token|key|secret|password)\\*["']?\s*[:=]\s*(?:\\*["'])?)\\*\/(?:[A-Za-z0-9+]|\\*\/)*={0,2}(?![A-Za-z0-9+/=]|\.[A-Za-z0-9])/gi,
        (match, key) => {
          if (!(match.length - key.length >= 40 && /[A-Za-z]/.test(match) && /\d/.test(match))) return match
          return `${key.replace(/\\+$/, '')}[secret]`
        },
      )
      // A base64 secret with a slash, a plus or an equals sign (an AWS-style key) is one run. A run starts after
      // `=` or `:` (a key's value), or at a slash (a URL path's first segment, or a path's start), but never in the
      // middle of a word or of a path, so a path is not cut into runs. A run that starts with a slash is a path and is
      // kept, unless it holds a plus or an equals sign: a token in a URL path, which keeps its slash. A percent-encoded
      // plus, slash or equals sign (%2B, %2F, %3D: a signed URL's signature) counts as one of those symbols.
      .replace(
        /(?<![A-Za-z0-9+/.\\~@%])(?:[A-Za-z0-9+/]|%2[BbFf]|%3[Dd])+={0,2}(?![A-Za-z0-9+/=]|\.[A-Za-z0-9])|(?<!\/)\/[A-Za-z0-9+/]+={0,2}(?![A-Za-z0-9+/=]|\.[A-Za-z0-9])/g,
        (run) => {
          if (
            run.length < 40 ||
            !/[+/=]|%2[BbFf]|%3[Dd]/i.test(run) ||
            !/[A-Za-z]/.test(run) ||
            !/\d/.test(run)
          ) {
            return run
          }
          if (!run.startsWith('/')) return '[secret]'
          return /[+=]|%2[BbFf]|%3[Dd]/i.test(run) ? '/[secret]' : run
        },
      )
      .replace(/[A-Za-z0-9_-]{32,}/g, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? '[secret]' : run))
  )
}

/**
 * The lines of a log, the last LOG_LINES of them, each scrubbed and cut. A JSON line's text fields (title,
 * body and the like) are blanked: a ticket's words never leave the machine, whatever they were logged with.
 * @param {string[]} lines
 * @param {Home} [home]
 * @returns {string[]}
 */
export function scrubLines(lines, home = defaultHome()) {
  return lines.slice(-LOG_LINES).map((line) =>
    cut(
      scrubText(String(line), home)
        .replace(
          /"(title|body|text|content|instructions|message|description)"\s*:\s*"(?:[^"\\]|\\.)*"?/g,
          '"$1":"[removed]"',
        )
        // A JSON text logged inside a JSON line has escaped keys and values (\"title\":\"...\"): its value ends at
        // the escaped quote, not at a bare one, which the line's own string may hold. An escaped quote inside the
        // value is 3 backslashes and a quote (\\\"), an escaped backslash 4 (\\\\): these are taken as units, so
        // the quote in `Say \\\"hi\\\"` does not end the value.
        .replace(
          /\\"(title|body|text|content|instructions|message|description)\\"\s*:\s*\\"(?:\\\\\\\\|\\\\\\"|\\(?!")|[^"\\])*(?:\\"|$)/g,
          '\\"$1\\":\\"[removed]\\"',
        ),
      LINE_MAX,
    ),
  )
}

/**
 * The report as it is stored and sent. Every free text goes through the scrubber. A title is kept for a bug
 * report only: a crash's title is made from its message when it is grouped.
 * @param {{ kind: string, message?: string, stack?: string, title?: string, logLines?: string[],
 *   version?: string, os?: string, glibc?: string | null, mode?: string, installId?: string,
 *   createdAt?: string }} input
 * @param {Home} [home]
 */
export function buildReport(input, home = defaultHome()) {
  const report = {
    kind: input.kind,
    message: cut(scrubText(String(input.message ?? ''), home), MESSAGE_MAX),
    stack: cut(scrubText(String(input.stack ?? ''), home), STACK_MAX),
    logLines: scrubLines(input.logLines ?? [], home),
    version: cuts(input.version, VERSION_MAX, home),
    os: cuts(input.os, OS_MAX, home),
    glibc: input.glibc ? cuts(input.glibc, 32, home) : null,
    mode: String(input.mode ?? ''),
    installId: String(input.installId ?? ''),
    createdAt: String(input.createdAt ?? ''),
  }
  if (input.kind === 'bug' && input.title) {
    const title = cut(scrubText(String(input.title), home), TITLE_MAX)
    if (title) Object.assign(report, { title })
  }
  return report
}

/**
 * A short text field, scrubbed and cut; an unset one is empty.
 * @param {unknown} value
 * @param {number} max
 * @param {Home} home
 */
function cuts(value, max, home) {
  return cut(scrubText(String(value ?? ''), home), max)
}

/** @param {string} text */
const isoTime = (text) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(text) && !Number.isNaN(Date.parse(text))

/**
 * Whether `input` is a report the collector takes, and the report it stores (scrubbed again). Refused with
 * the HTTP status the collector answers: 413 for a body over MAX_BODY_BYTES, 400 for a bad shape.
 * @param {unknown} input
 * @param {Home} [home]
 * @returns {{ ok: true, report: ReturnType<typeof buildReport> } | { ok: false, status: number, error: string }}
 */
export function checkReport(input, home = defaultHome()) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { ok: false, status: 400, error: 'the body is not a report object' }
  // The queue adds a reportId (32 hex, with its key about 48 bytes) to a report that has none: it is sized with one,
  // so a report the client accepts is one the collector takes.
  const sized =
    /** @type {Record<string, unknown>} */ (input).reportId === undefined
      ? { ...input, reportId: '0'.repeat(32) }
      : input
  if (Buffer.byteLength(JSON.stringify(sized)) > MAX_BODY_BYTES)
    return { ok: false, status: 413, error: `a report is at most ${MAX_BODY_BYTES} bytes` }
  const r = /** @type {Record<string, unknown>} */ (input)
  /** @param {string} error */
  const bad = (error) => /** @type {const} */ ({ ok: false, status: 400, error })
  if (!KINDS.includes(/** @type {never} */ (r.kind))) return bad('kind is crash or bug')
  if (typeof r.message !== 'string' || r.message.trim() === '') return bad('message is required')
  if (typeof r.stack !== 'string' && r.stack !== undefined) return bad('stack is text')
  if (!Array.isArray(r.logLines) || !r.logLines.every((l) => typeof l === 'string' && l.length <= 2000))
    return bad('logLines is a list of text lines')
  if (r.logLines.length > LOG_LINES) return bad(`logLines holds at most ${LOG_LINES} lines`)
  if (typeof r.version !== 'string' || r.version.length > VERSION_MAX) return bad('version is text')
  if (typeof r.os !== 'string' || r.os.length > OS_MAX) return bad('os is text')
  if (r.glibc !== null && r.glibc !== undefined && (typeof r.glibc !== 'string' || r.glibc.length > 32))
    return bad('glibc is text or null')
  if (typeof r.mode !== 'string' || !/^[a-z][a-z-]{0,31}$/.test(r.mode)) return bad('mode is a word')
  if (typeof r.installId !== 'string' || !/^[0-9a-f]{32}$/.test(r.installId))
    return bad('installId is 32 hex')
  if (typeof r.createdAt !== 'string' || !isoTime(r.createdAt)) return bad('createdAt is an ISO time')
  if (r.title !== undefined && typeof r.title !== 'string') return bad('title is text')
  if (r.reportId !== undefined && (typeof r.reportId !== 'string' || !/^[0-9a-f]{32}$/.test(r.reportId)))
    return bad('reportId is 32 hex')
  const report = buildReport(/** @type {never} */ (r), home)
  // The id a report was made with (see enqueue) is kept as it came: the collector takes each id once.
  if (typeof r.reportId === 'string') Object.assign(report, { reportId: r.reportId })
  return { ok: true, report }
}

/**
 * The first line of a text.
 * @param {string} text
 */
const firstLine = (text) => text.split('\n')[0].trim()

/**
 * The group a report belongs to: the same kind, the same first line of the message and the same top frame,
 * with numbers, quoted paths and file names left out, so one crash on many machines is one group.
 * @param {{ kind: string, message: string, stack: string }} report
 */
export function groupKey(report) {
  const message = firstLine(report.message)
    .replace(/"[^"]*"/g, '"…"')
    .replace(/\d+/g, '#')
  const frame = report.stack.split('\n').find((line) => /^\s*at\s/.test(line)) ?? ''
  const fn = /^\s*at\s+([^\s(]+)/.exec(frame)?.[1] ?? ''
  return createHash('sha256').update(`${report.kind}\n${message}\n${fn}`).digest('hex').slice(0, 16)
}

/**
 * The title a board ticket or a group gets: "Crash: <first line>" or "Bug report: <first line>".
 * @param {{ kind: string, message: string }} report
 */
export function reportTitle(report) {
  const what = report.kind === 'bug' ? 'Bug report' : 'Crash'
  return cut(`${what}: ${firstLine(report.message)}`, TITLE_MAX)
}

// --- the consent switch, the install id, the outbox and the sender: the data folder's reports/ ---

/** @typedef {ReturnType<typeof buildReport> & { reportId?: string }} Report */

/** Most reports the outbox keeps; past it the oldest waiting one goes. */
export const MAX_QUEUED = 100
/** How long one send may take before it counts as failed. */
const SEND_TIMEOUT_MS = 15_000
/** The suffix of a report a pass has claimed: `<name>.json.<pid>.<host tag>.sending` (see claim). */
const CLAIM = '.sending'
/** The suffix of a claim the collector took that could not be removed: `<name>.json.sent`, never posted. */
const SENT = '.sent'
/** What a claim's name ends with: the pid and host tag of the pass that made it (none for a claim made before them). */
const CLAIM_NAME = /\.(?:(\d+)\.([0-9a-f]{8})\.)?sending$/
/** The host tag in a claim's name: a short hash of this machine's name, so a folder shared by two machines is not read as one. */
const CLAIM_TAG = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8)
/**
 * A claim is stale when the process that made it is gone (same host), or when it is older than this: a backstop for a
 * process whose pid was reused, and for a claim made by another host. A live send ends within SEND_TIMEOUT_MS, so a
 * claim is never stale for a clock step during its send.
 */
export const CLAIM_STALE_MS = 10 * 60_000
/** A temporary file of a write (`<name>.json.tmp`) older than this was left by a kill between its write and its rename. */
const TEMP_STALE_MS = 10 * 60_000
/** The first wait after a failed send, doubled for each failure after, up to an hour. */
const BACKOFF_MS = 60_000

/** @param {string} dataDir */
const reportsDir = (dataDir) => path.join(dataDir, 'reports')
/** @param {string} dataDir */
const outboxDir = (dataDir) => path.join(reportsDir(dataDir), 'outbox')
/** @param {string} dataDir */
const indexFile = (dataDir) => path.join(outboxDir(dataDir), 'index.json')

/** The collector's origin from REPORTS_URL, or null when it is unset or not an http(s) URL. */
/**
 * @param {Record<string, string | undefined>} env
 */
export function collectorUrl(env) {
  const raw = (env.REPORTS_URL ?? '').trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

/** Whether the person turned reports on. Off unless the file says on: a missing or broken file is off. */
/** @param {string} dataDir */
export function readConsent(dataDir) {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(reportsDir(dataDir), 'settings.json'), 'utf8')).enabled === true
    )
  } catch {
    return false
  }
}

/** Saves the switch (the Settings page and the desktop app read the same file). */
/**
 * @param {string} dataDir
 * @param {boolean} enabled
 */
export function writeConsent(dataDir, enabled) {
  fs.mkdirSync(reportsDir(dataDir), { recursive: true })
  const file = path.join(reportsDir(dataDir), 'settings.json')
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ enabled: enabled === true }, null, 2)}\n`)
  fs.renameSync(`${file}.tmp`, file)
}

/** The random id of this install, made once and kept in the data folder; it is sent with each report. */
/** @param {string} dataDir */
export function installId(dataDir) {
  const file = path.join(reportsDir(dataDir), 'install-id')
  try {
    const id = fs.readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{32}$/.test(id)) return id
  } catch {
    // not made yet
  }
  fs.mkdirSync(reportsDir(dataDir), { recursive: true })
  const id = randomBytes(16).toString('hex')
  fs.writeFileSync(file, `${id}\n`)
  return id
}

/** @param {string} dataDir */
const readIndex = (dataDir) => {
  try {
    return { recent: [], retryAt: 0, failures: 0, ...JSON.parse(fs.readFileSync(indexFile(dataDir), 'utf8')) }
  } catch {
    return { recent: [], retryAt: 0, failures: 0 }
  }
}

/**
 * @param {string} dataDir
 * @param {Record<string, unknown>} index
 */
const writeIndex = (dataDir, index) => {
  fs.mkdirSync(outboxDir(dataDir), { recursive: true })
  fs.writeFileSync(indexFile(dataDir), `${JSON.stringify(index)}\n`)
}

/** The waiting reports, oldest first: their file names start with the time they were queued. */
/** @param {string} dataDir */
function waiting(dataDir) {
  /** @type {string[]} */
  let names = []
  try {
    names = fs.readdirSync(outboxDir(dataDir)).filter((n) => n.endsWith('.json') && n !== 'index.json')
  } catch {
    // no outbox yet
  }
  return names.sort()
}

/** The waiting reports with their names, oldest first. */
/** @param {string} dataDir */
export function pending(dataDir) {
  return waiting(dataDir).flatMap((/** @type {string} */ name) => {
    const file = path.join(outboxDir(dataDir), name)
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      // A read that fails now (a lock, a passing scan, a directory in its place) leaves the entry for the next pass.
      return []
    }
    try {
      return [{ name, report: JSON.parse(text) }]
    } catch {
      // A file cut short (a full disk, a kill while it was written) can never be sent: it is dropped, not kept.
      // A removal that fails is tried again on the next pass, and never throws.
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // kept for the next pass
      }
      return []
    }
  })
}

/** The reports a pass has claimed and is posting (or that a pass which died left behind), by file name. */
/** @param {string} dataDir */
function claimed(dataDir) {
  try {
    return fs.readdirSync(outboxDir(dataDir)).filter((n) => n.endsWith(CLAIM))
  } catch {
    return []
  }
}

/**
 * Takes one waiting report for this pass: its file is renamed to `<name>.<pid>.<host tag>.sending`, so the claim names
 * the process that holds it (the stale rule checks that process). A rename is atomic, so of two processes that try
 * for one file only one gets it; the other finds no file and skips it. The claim's file time is set to now. Returns
 * the claim's path, or null when the report is gone or taken.
 * @param {string} dataDir
 * @param {string} name
 */
function claim(dataDir, name) {
  const file = path.join(outboxDir(dataDir), name)
  const claimFile = `${file}.${process.pid}.${CLAIM_TAG}${CLAIM}`
  try {
    fs.renameSync(file, claimFile)
  } catch {
    return null
  }
  try {
    const now = new Date()
    fs.utimesSync(claimFile, now, now)
  } catch {
    release(claimFile, false)
    return null
  }
  return claimFile
}

/**
 * Lets go of a claim: removed when the collector took the report (`done`), else renamed back to `.json` so the
 * next pass sends it. A taken report whose claim cannot be removed is renamed to `<name>.json.sent` instead, which
 * no pass posts (clearSent deletes it), so the stale rule cannot give the report back. Never throws; a claim that
 * cannot be moved is left, and the stale rule takes it back later.
 * @param {string} claimFile
 * @param {boolean} done
 */
function release(claimFile, done) {
  const back = claimFile.replace(CLAIM_NAME, '')
  try {
    if (done) fs.rmSync(claimFile, { force: true })
    else fs.renameSync(claimFile, back)
  } catch {
    if (!done) return
    try {
      fs.renameSync(claimFile, `${back}${SENT}`)
    } catch {
      // left for the stale rule
    }
  }
}

/**
 * Deletes the sent markers (see release): a report the collector took, never posted again. A removal that fails is
 * tried again by the next pass. Never throws.
 * @param {string} dataDir
 */
function clearSent(dataDir) {
  /** @type {string[]} */
  let names = []
  try {
    names = fs.readdirSync(outboxDir(dataDir)).filter((n) => n.endsWith(`.json${SENT}`))
  } catch {
    // no outbox yet
  }
  for (const name of names) {
    try {
      fs.rmSync(path.join(outboxDir(dataDir), name), { force: true })
    } catch {
      // kept for the next pass
    }
  }
}

/**
 * Whether the process that made a claim is gone (the same host, and no process with its pid is running), or the claim
 * is older than CLAIM_STALE_MS. A claim made by a live process is never given back for its file time alone.
 * @param {string} claimFile
 * @param {number} now
 */
function claimIsStale(claimFile, now) {
  const made = CLAIM_NAME.exec(claimFile)
  if (made?.[1] && made[2] === CLAIM_TAG && !processAlive(Number(made[1]))) return true
  return now - fs.statSync(claimFile).mtimeMs >= CLAIM_STALE_MS
}

/**
 * Whether a process with this pid is running. A process we may not signal is running too.
 * @param {number} pid
 */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'EPERM'
  }
}

/**
 * Gives back the stale claims (see claimIsStale): a pass that died while it posted one left it, and the report is sent
 * again by the next pass. A claim of a live process stays with it.
 * @param {string} dataDir
 */
function recoverStale(dataDir) {
  for (const name of claimed(dataDir)) {
    const claimFile = path.join(outboxDir(dataDir), name)
    try {
      if (claimIsStale(claimFile, Date.now())) release(claimFile, false)
    } catch {
      // gone since the listing
    }
  }
}

/** How many reports wait and how many bytes they take (the Settings page shows it). */
/** @param {string} dataDir */
export function outboxSize(dataDir) {
  let count = 0
  let bytes = 0
  for (const n of [...waiting(dataDir), ...claimed(dataDir)]) {
    try {
      bytes += fs.statSync(path.join(outboxDir(dataDir), n)).size
      count++
    } catch {
      // taken or sent by another process since the listing
    }
  }
  return { count, bytes }
}

/**
 * Removes the temporary files of writes that were cut short (see enqueue) once they are old. A newer one may be a
 * write in progress by another process, so it is kept. Never throws.
 * @param {string} dataDir
 */
function sweepTemps(dataDir) {
  /** @type {string[]} */
  let names = []
  try {
    names = fs.readdirSync(outboxDir(dataDir)).filter((n) => n.endsWith('.json.tmp'))
  } catch {
    // no outbox yet
  }
  for (const name of names) {
    const file = path.join(outboxDir(dataDir), name)
    try {
      if (Date.now() - fs.statSync(file).mtimeMs >= TEMP_STALE_MS) fs.rmSync(file, { force: true })
    } catch {
      // gone since the listing
    }
  }
}

/**
 * Writes a report to the outbox, unless this install already queued REPORTS_PER_HOUR in the last hour. Returns
 * the file's name when it was written. The report gets a random id (`reportId`) the first time it is written, and
 * keeps it in its file: the collector takes a report under that id once, so a report posted again after a lost
 * claim is not stored twice.
 * @param {string} dataDir
 * @param {Report} report
 * @param {number} [now]
 * @returns {{ ok: true, name: string } | { ok: false, reason: 'rate' }}
 */
export function enqueue(dataDir, report, now = Date.now()) {
  const index = readIndex(dataDir)
  const recent = index.recent.filter((/** @type {number} */ t) => now - t < HOUR_MS)
  if (recent.length >= REPORTS_PER_HOUR) return { ok: false, reason: 'rate' }
  const name = `${String(now).padStart(15, '0')}-${randomBytes(4).toString('hex')}.json`
  fs.mkdirSync(outboxDir(dataDir), { recursive: true })
  const file = path.join(outboxDir(dataDir), name)
  const reportId = report.reportId ?? randomBytes(16).toString('hex')
  try {
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...report, reportId })}\n`)
    fs.renameSync(`${file}.tmp`, file)
  } catch (err) {
    // A write cut short leaves its temporary file: removed now, or by sweepTemps once it is old.
    try {
      fs.rmSync(`${file}.tmp`, { force: true })
    } catch {
      // swept later
    }
    throw err
  }
  // Past the cap, the oldest waiting report goes: a long offline spell cannot fill the disk.
  const names = waiting(dataDir)
  for (const old of names.slice(0, Math.max(0, names.length - MAX_QUEUED)))
    fs.rmSync(path.join(outboxDir(dataDir), old), { force: true })
  writeIndex(dataDir, { ...index, recent: [...recent, now] })
  return { ok: true, name }
}

/**
 * One POST of a report to the collector: its status, or 0 when the request did not get an answer.
 * @param {string} url The collector's origin.
 * @param {unknown} report
 * @param {typeof fetch} fetchImpl
 */
export async function sendReport(url, report, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${url}/api/reports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    return { status: res.status }
  } catch {
    return { status: 0 }
  }
}

/** One pass at a time per data folder in this process: two passes at once would post the same report twice. */
const passes = new Map()
/** The names a bug press is posting now, per data folder: a queue pass leaves them to the press. */
const posting = new Map()
/** The reports a submit is waiting on, and those of them the collector refused for good (400, 413). */
const watched = new Set()
const refused = new Set()

/**
 * Sends the waiting reports, oldest first (only `only`, a file name, when it is given). Each one the collector
 * takes (202), or refuses for good (400, 413), leaves the outbox. Any other answer keeps the rest and waits before
 * trying again, longer after each failure. Passes for one data folder run one after another. Never throws.
 * @param {string} dataDir
 * @param {{ url: string | null, fetch?: typeof fetch, now?: number }} opts
 * @param {string} [only]
 */
export function flush(dataDir, opts, only) {
  const previous = passes.get(dataDir) ?? Promise.resolve()
  const next = previous.then(() => flushNow(dataDir, opts, only))
  passes.set(
    dataDir,
    next.catch(() => {}),
  )
  return next
}

/**
 * @param {string} dataDir
 * @param {{ url: string | null, fetch?: typeof fetch, now?: number }} opts
 * @param {string} [only]
 */
async function flushNow(dataDir, { url, fetch: fetchImpl = fetch, now = Date.now() }, only) {
  const result = { sent: 0, dropped: 0, kept: 0 }
  sweepTemps(dataDir)
  if (!url) return { ...result, kept: outboxSize(dataDir).count }
  recoverStale(dataDir)
  clearSent(dataDir)
  const index = readIndex(dataDir)
  if (now < index.retryAt) return { ...result, kept: outboxSize(dataDir).count }
  const busy = posting.get(dataDir) ?? new Set()
  const names = waiting(dataDir).filter((name) => (only === undefined ? !busy.has(name) : name === only))
  for (const name of names) {
    // Only the pass whose rename succeeds posts the report; another process finds no file and skips it.
    const claimFile = claim(dataDir, name)
    if (claimFile === null) continue
    /** @type {Report} */
    let report
    try {
      report = JSON.parse(fs.readFileSync(claimFile, 'utf8'))
    } catch (err) {
      // A file cut short (a full disk, a kill while it was written) can never be sent: it is dropped. A read that
      // fails for another reason (a lock, a directory in its place) keeps it for the next pass.
      const cut = err instanceof SyntaxError
      release(claimFile, cut)
      if (cut) result.dropped++
      continue
    }
    let { status } = await sendReport(url, report, fetchImpl)
    // Too big with its log lines: it is posted again without them, as the crash path makes it. The file stays until
    // that answer, so a report is never dropped on a size the retry would have fitted.
    if (status === 413 && report.logLines?.length)
      status = (await sendReport(url, { ...report, logLines: [] }, fetchImpl)).status
    if (status === 202 || status === 400 || status === 413) {
      release(claimFile, true)
      if (status === 202) result.sent++
      else {
        result.dropped++
        // The collector refused it for good: a submit that is waiting on this report reports it as dropped.
        if (watched.has(name)) refused.add(name)
      }
      writeIndex(dataDir, { ...readIndex(dataDir), retryAt: 0, failures: 0 })
      continue
    }
    // Refused for now (429), no answer, or a server error: keep the rest and wait.
    release(claimFile, false)
    const failures = readIndex(dataDir).failures + 1
    const wait = Math.min(BACKOFF_MS * 2 ** (failures - 1), HOUR_MS)
    writeIndex(dataDir, { ...readIndex(dataDir), failures, retryAt: now + wait })
    break
  }
  result.kept = outboxSize(dataDir).count
  return result
}

/**
 * What a report does when it is made: nothing unless consent is on (a crash), or always (`explicit`: the
 * person pressed Send on a bug report, which is their own consent for that one). It is queued, then sent
 * now; a send that fails leaves it queued. A bug press sends its own report only: crash reports queued
 * earlier stay queued (they go with the next pass, which runs only while reports are on).
 * @param {string} dataDir
 * @param {ReturnType<typeof buildReport>} report
 * A report the collector refuses for good (too big even without its log lines, or not a report) is 'dropped': it is
 * not kept, and it is never reported as sent.
 * @param {{ url: string | null, fetch?: typeof fetch, now?: number, explicit?: boolean }} opts
 * @returns {Promise<{ state: 'off' } | { state: 'rate' } | { state: 'sent' } | { state: 'queued' } | { state: 'dropped' }>}
 */
export async function submit(dataDir, report, { url, fetch: fetchImpl, now = Date.now(), explicit = false }) {
  if (!explicit && !readConsent(dataDir)) return { state: 'off' }
  const queued = enqueue(dataDir, report, now)
  if (queued.ok !== true) return { state: 'rate' }
  const name = /** @type {{ name: string }} */ (queued).name
  watched.add(name)
  try {
    if (explicit) {
      // A bug press posts its own report at once: it does not wait behind a queue pass that is already running.
      const busy = posting.get(dataDir) ?? new Set()
      posting.set(dataDir, busy.add(name))
      try {
        await flushNow(dataDir, { url, fetch: fetchImpl, now }, name)
      } finally {
        busy.delete(name)
      }
    } else {
      await flush(dataDir, { url, fetch: fetchImpl, now })
    }
  } finally {
    watched.delete(name)
  }
  if (refused.delete(name)) return { state: 'dropped' }
  const file = path.join(outboxDir(dataDir), name)
  const waitingNow = fs.existsSync(file) || claimed(dataDir).some((n) => n.startsWith(`${name}.`))
  return { state: waitingNow ? 'queued' : 'sent' }
}

/**
 * The system a report comes from: the OS and its release, and the glibc this process runs on (Linux only, else
 * null). A person's machine is never named: only what the crash needs to be reproduced.
 * @returns {{ os: string, glibc: string | null }}
 */
export function systemFacts() {
  /** @type {{ header?: { glibcVersionRuntime?: string } } | undefined} */
  const report = process.platform === 'linux' ? /** @type {any} */ (process.report?.getReport()) : undefined
  const glibc = report?.header?.glibcVersionRuntime ?? null
  return { os: `${process.platform} ${os.release()}`, glibc }
}
