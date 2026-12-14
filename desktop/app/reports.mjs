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
 * Removes what must never leave the machine from a text: authorization and cookie headers, bearer tokens,
 * e-mail addresses, the name in a home folder (`~` instead), values of secret-named settings and long
 * secret-looking strings. Each rule is one replacement, so the same text always scrubs the same way.
 * @param {string} text
 * @returns {string}
 */
export function scrubText(text) {
  return text
    .replace(/^([ \t]*)authorization[ \t]*:.*$/gim, '$1Authorization: [removed]')
    .replace(/^([ \t]*)(set-)?cookie[ \t]*:.*$/gim, '$1$2Cookie: [removed]')
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [removed]')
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
    .replace(/\/home\/(?:(?:[^/\s:'"()]+ )+[^/\s:'"()]+(?=\/)|[^/\s:'"()]+)/g, '~')
    .replace(/\/Users\/(?:(?:[^/\s:'"()]+ )+[^/\s:'"()]+(?=\/)|[^/\s:'"()]+)/g, '~')
    .replace(/\/root(?=[/\s:'"()]|$)/g, '~')
    .replace(
      /[A-Za-z]:[\\/]+users[\\/]+(?:(?:[^\\/\s:'"()]+ )+[^\\/\s:'"()]+(?=[\\/])|[^\\/\s:'"()]+)/gi,
      '~',
    )
    .replace(
      /(token|secret|password|passwd|api[_-]?key|key)(["']?\s*[:=]\s*)("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|["']?[^\s"',;&]+)/gi,
      (match, name, sep, value) => {
        if (/^(["']?)\[removed\]\1$/.test(value)) return match
        const quote = /^(["'])[\s\S]*\1$/.test(value) ? value[0] : ''
        return `${name}${sep.includes(':') ? '=' : sep}${quote}[removed]${quote}`
      },
    )
    .replace(/[A-Za-z0-9_-]{32,}/g, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? '[secret]' : run))
}

/**
 * The lines of a log, the last LOG_LINES of them, each scrubbed and cut. A JSON line's text fields (title,
 * body and the like) are blanked: a ticket's words never leave the machine, whatever they were logged with.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function scrubLines(lines) {
  return lines
    .slice(-LOG_LINES)
    .map((line) =>
      cut(
        scrubText(String(line)).replace(
          /"(title|body|text|content|instructions|message|description)"\s*:\s*"(?:[^"\\]|\\.)*"?/g,
          '"$1":"[removed]"',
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
 */
export function buildReport(input) {
  const report = {
    kind: input.kind,
    message: cut(scrubText(String(input.message ?? '')), MESSAGE_MAX),
    stack: cut(scrubText(String(input.stack ?? '')), STACK_MAX),
    logLines: scrubLines(input.logLines ?? []),
    version: cuts(input.version, VERSION_MAX),
    os: cuts(input.os, OS_MAX),
    glibc: input.glibc ? cuts(input.glibc, 32) : null,
    mode: String(input.mode ?? ''),
    installId: String(input.installId ?? ''),
    createdAt: String(input.createdAt ?? ''),
  }
  if (input.kind === 'bug' && input.title) {
    const title = cut(scrubText(String(input.title)), TITLE_MAX)
    if (title) Object.assign(report, { title })
  }
  return report
}

/**
 * A short text field, scrubbed and cut; an unset one is empty.
 * @param {unknown} value
 * @param {number} max
 */
function cuts(value, max) {
  return cut(scrubText(String(value ?? '')), max)
}

/** @param {string} text */
const isoTime = (text) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(text) && !Number.isNaN(Date.parse(text))

/**
 * Whether `input` is a report the collector takes, and the report it stores (scrubbed again). Refused with
 * the HTTP status the collector answers: 413 for a body over MAX_BODY_BYTES, 400 for a bad shape.
 * @param {unknown} input
 * @returns {{ ok: true, report: ReturnType<typeof buildReport> } | { ok: false, status: number, error: string }}
 */
export function checkReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { ok: false, status: 400, error: 'the body is not a report object' }
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_BODY_BYTES)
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
  return { ok: true, report: buildReport(/** @type {never} */ (r)) }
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

/** @typedef {ReturnType<typeof buildReport>} Report */

/** Most reports the outbox keeps; past it the oldest waiting one goes. */
export const MAX_QUEUED = 100
/** How long one send may take before it counts as failed. */
const SEND_TIMEOUT_MS = 15_000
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

/** How many reports wait and how many bytes they take (the Settings page shows it). */
/** @param {string} dataDir */
export function outboxSize(dataDir) {
  const names = waiting(dataDir)
  const bytes = names.reduce(
    (/** @type {number} */ sum, n) => sum + fs.statSync(path.join(outboxDir(dataDir), n)).size,
    0,
  )
  return { count: names.length, bytes }
}

/**
 * Writes a report to the outbox, unless this install already queued REPORTS_PER_HOUR in the last hour. Returns
 * the file's name when it was written.
 * @param {string} dataDir
 * @param {ReturnType<typeof buildReport>} report
 * @param {number} [now]
 * @returns {{ ok: true, name: string } | { ok: false, reason: 'rate' }}
 */
/**
 * @param {string} dataDir
 * @param {Report} report
 * @param {number} [now]
 */
export function enqueue(dataDir, report, now = Date.now()) {
  const index = readIndex(dataDir)
  const recent = index.recent.filter((/** @type {number} */ t) => now - t < HOUR_MS)
  if (recent.length >= REPORTS_PER_HOUR) return { ok: false, reason: 'rate' }
  const name = `${String(now).padStart(15, '0')}-${randomBytes(4).toString('hex')}.json`
  fs.mkdirSync(outboxDir(dataDir), { recursive: true })
  fs.writeFileSync(path.join(outboxDir(dataDir), name), `${JSON.stringify(report)}\n`)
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
  if (!url) return { ...result, kept: outboxSize(dataDir).count }
  const index = readIndex(dataDir)
  if (now < index.retryAt) return { ...result, kept: outboxSize(dataDir).count }
  const busy = posting.get(dataDir) ?? new Set()
  const due = pending(dataDir).filter((p) => (only === undefined ? !busy.has(p.name) : p.name === only))
  for (const { name, report } of due) {
    const { status } = await sendReport(url, report, fetchImpl)
    if (status === 202 || status === 400 || status === 413) {
      fs.rmSync(path.join(outboxDir(dataDir), name), { force: true })
      if (status === 202) result.sent++
      else result.dropped++
      writeIndex(dataDir, { ...readIndex(dataDir), retryAt: 0, failures: 0 })
      continue
    }
    // Refused for now (429), no answer, or a server error: keep the rest and wait.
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
 * @param {{ url: string | null, fetch?: typeof fetch, now?: number, explicit?: boolean }} opts
 * @returns {Promise<{ state: 'off' } | { state: 'rate' } | { state: 'sent' } | { state: 'queued' }>}
 */
export async function submit(dataDir, report, { url, fetch: fetchImpl, now = Date.now(), explicit = false }) {
  if (!explicit && !readConsent(dataDir)) return { state: 'off' }
  const queued = enqueue(dataDir, report, now)
  if (queued.ok !== true) return { state: 'rate' }
  const name = /** @type {{ name: string }} */ (queued).name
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
  return { state: fs.existsSync(path.join(outboxDir(dataDir), name)) ? 'queued' : 'sent' }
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
