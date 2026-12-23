// The desktop app's own crash reports (README: "Bug and crash reports"). A crash of the app or of its board
// server is made into a report and sent when the person turned reports on; with the switch off nothing is written
// and nothing is sent (the crash still goes to logs/desktop.log, as before). The format, the scrubber, the outbox and
// the sender are reports.mjs, shared with the board; the consent file and REPORTS_URL are the same ones the board reads.
import fs from 'node:fs'
import path from 'node:path'

import {
  buildReport,
  checkReport,
  collectorUrl,
  flush,
  installId,
  readConsent,
  submit,
  systemFacts,
} from './reports.mjs'

/** How much of a log file is read from its end: enough for the last hundred lines. */
const TAIL_BYTES = 256 * 1024

/**
 * The last lines of a text file, read from its end; none when it cannot be read.
 * @param {string} file
 * @returns {string[]}
 */
export function tailLines(file) {
  let fd
  try {
    const size = fs.statSync(file).size
    const length = Math.min(size, TAIL_BYTES)
    const buf = Buffer.alloc(length)
    fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, length, size - length)
    return buf.toString('utf8').split('\n').filter(Boolean)
  } catch {
    return []
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/**
 * Sends the reports waiting in the outbox when the person has reports on, so a crash queued while the collector did
 * not answer goes out at the next start, not only with the next crash. Never throws.
 * @param {{ dataDir: string, env: Record<string, string | undefined>, fetch?: typeof fetch }} opts
 */
export async function sendQueuedReports({ dataDir, env, fetch }) {
  try {
    if (!readConsent(dataDir)) return { state: 'off' }
    return await flush(dataDir, { url: collectorUrl(env), fetch })
  } catch {
    return { state: 'failed' }
  }
}

/**
 * Makes a crash report of the desktop app (or its board server) and sends it, when the switch is on. Never throws.
 * @param {{ dataDir: string, env: Record<string, string | undefined>, version: string, mode: string,
 *   message: string, stack: string, now?: number, fetch?: typeof fetch }} crash
 * @returns {Promise<{ state: string }>}
 */
export async function reportDesktopCrash({
  dataDir,
  env,
  version,
  mode,
  message,
  stack,
  now = Date.now(),
  fetch,
}) {
  try {
    if (!readConsent(dataDir)) return { state: 'off' }
    const facts = systemFacts()
    /** @param {string[]} logLines */
    const make = (logLines) =>
      checkReport(
        buildReport({
          kind: 'crash',
          message: String(message).split('\n')[0].trim() || 'unknown error',
          stack,
          logLines,
          version,
          os: facts.os,
          glibc: facts.glibc,
          mode,
          installId: installId(dataDir),
          createdAt: new Date(now).toISOString(),
        }),
      )
    // Over the body limit with its log lines (a long tail of structured lines): the report goes without them, as the board's does.
    let checked = make(tailLines(path.join(dataDir, 'logs', 'board.err.log')))
    if (!checked.ok && checked.status === 413) checked = make([])
    if (!checked.ok) return { state: 'invalid' }
    return await submit(dataDir, checked.report, { url: collectorUrl(env), fetch, now })
  } catch {
    return { state: 'failed' }
  }
}
