// Bug and crash reports, shared by the desktop app's main process and the board server (both import
// this one file: the board through src/server/reports.ts, the desktop app beside it in app.asar). It holds
// the report's format, the scrubber every report passes before it is stored or sent, the consent switch,
// the outbox a report waits in when it cannot be sent, the rate limit and the sender. Nothing here reads
// or writes the database; the data folder (`<dataDir>/reports`) is the only place it touches.
import { createHash } from 'node:crypto'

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

/** Cuts `text` to `max` characters, with an ellipsis when it had to. */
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
    .replace(/^(\s*)authorization\s*:.*$/gim, '$1Authorization: [removed]')
    .replace(/^(\s*)(set-)?cookie\s*:.*$/gim, '$1$2Cookie: [removed]')
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [removed]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\/home\/[^/\s:'"()]+/g, '~')
    .replace(/\/Users\/[^/\s:'"()]+/g, '~')
    .replace(/\/root(?=[/\s:'"()]|$)/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s:'"()]+/g, '~')
    .replace(
      /(?<![a-z])(token|secret|password|passwd|api[_-]?key|key)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
      (_, name, sep) => `${name}${sep.includes(':') ? '=' : sep}[removed]`,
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
          /"(title|body|text|content|instructions|message|description)"\s*:\s*"(?:[^"\\]|\\.)*"/g,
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

/** A short text field, scrubbed and cut; an unset one is empty. */
function cuts(value, max) {
  return cut(scrubText(String(value ?? '')), max)
}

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
  const bad = (error) => ({ ok: false, status: 400, error })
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

/** The first line of a text. */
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
