import fs from 'node:fs'
import path from 'node:path'

import appPackage from '../../desktop/app/package.json'
import * as shared from '../../desktop/app/reports.mjs'
import type { Report } from '../../desktop/app/reports.mjs'
import { config, logsDir } from './config'
import { HttpError } from './http'
import { errorStack } from './processLog'

// Bug and crash reports from this board (README: "Bug and crash reports"). The format, the scrubber, the outbox and
// the sender are desktop/app/reports.mjs, shared with the desktop app; this file adds what only the board knows: its
// data folder, its version, the tail of its error log, and the collector's address from REPORTS_URL.

export interface ReportsSettings {
  /** The person turned reports on (the Settings switch). */
  enabled: boolean
  /** REPORTS_URL names a collector. */
  configured: boolean
  /** Reports waiting to be sent. */
  queued: number
}

/** The mode a board's report says it came from. */
const MODE = 'board'
/** The most log lines a report carries, from the end of the board's error log. */
const TAIL_BYTES = 256 * 1024

/** The collector's origin, from the environment: null when REPORTS_URL is unset or not a web address. */
export function collectorUrl(): string | null {
  return shared.collectorUrl(process.env)
}

export function reportsSettings(): ReportsSettings {
  return {
    enabled: shared.readConsent(config.dataDir),
    configured: collectorUrl() !== null,
    queued: shared.outboxSize(config.dataDir).count,
  }
}

export function setReportsEnabled(enabled: boolean): ReportsSettings {
  shared.writeConsent(config.dataDir, enabled)
  return reportsSettings()
}

/** The end of the board's error log as lines (the scrubber keeps the last hundred). */
function recentLog(): string[] {
  const file = path.join(logsDir, 'board.err.log')
  let fd: number | undefined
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

/** A report from this board, scrubbed: what the person sees in the preview is what goes. */
function boardReport(input: {
  kind: 'crash' | 'bug'
  message: string
  title?: string
  stack?: string
}): Report {
  const facts = shared.systemFacts()
  const make = (logLines: string[]) =>
    shared.checkReport(
      shared.buildReport({
        ...input,
        stack: input.stack ?? '',
        logLines,
        version: appPackage.version,
        os: facts.os,
        glibc: facts.glibc,
        mode: MODE,
        installId: shared.installId(config.dataDir),
        createdAt: new Date().toISOString(),
      }),
    )
  let checked = make(recentLog())
  // Over the body limit with its log lines (a long stack and long lines): the report goes without them.
  if (!checked.ok && checked.status === 413) checked = make([])
  if (!checked.ok) throw new HttpError(400, checked.error)
  return checked.report
}

/**
 * The exact body a report would be sent with, scrubbed. The Settings page shows an example; the Report a bug
 * dialog shows what the person wrote.
 */
export function previewBody(input: { kind?: 'crash' | 'bug'; message?: string; title?: string }): Report {
  return boardReport({
    kind: input.kind ?? 'bug',
    message: input.message ?? 'An example: nothing is sent from this preview',
    title: input.title,
  })
}

/**
 * A bug the person wrote down, sent when they press Send. That press is their consent for this one report, so it
 * is sent with the switch off too, and the switch stays as it is. A send the collector does not take stays queued.
 */
export async function sendBugReport(
  input: { message: string; title?: string },
  opts: { fetch?: typeof fetch; now?: number } = {},
): Promise<{ state: 'sent' | 'queued' }> {
  const url = collectorUrl()
  if (!url) throw new HttpError(409, 'reports are not set up on this board: REPORTS_URL is not set')
  const result = await shared.submit(config.dataDir, boardReport({ kind: 'bug', ...input }), {
    url,
    fetch: opts.fetch,
    now: opts.now,
    explicit: true,
  })
  if (result.state === 'rate')
    throw new HttpError(429, `at most ${shared.REPORTS_PER_HOUR} reports an hour from this board`)
  if (result.state === 'off') throw new HttpError(500, 'the report was not made')
  if (result.state === 'dropped')
    throw new HttpError(
      422,
      'the collector refused this report, so it was not kept: it is too large or not a report',
    )
  return { state: result.state }
}

/**
 * A crash of the board, when the person turned reports on: written to the outbox and sent now. With the switch
 * off nothing is written and nothing is sent. Never throws.
 */
export async function captureCrash(
  err: unknown,
  opts: { fetch?: typeof fetch; now?: number } = {},
): Promise<{ state: 'off' | 'rate' | 'sent' | 'queued' | 'dropped' | 'failed' }> {
  if (!shared.readConsent(config.dataDir)) return { state: 'off' }
  try {
    // A value with no text form is still a crash: it is reported as an unknown error.
    let message = 'unknown error'
    try {
      message = (err instanceof Error ? err.message : String(err)).split('\n')[0].trim() || 'unknown error'
    } catch {
      // no text form: the report says so
    }
    return await shared.submit(
      config.dataDir,
      boardReport({ kind: 'crash', message, stack: errorStack(err) }),
      {
        url: collectorUrl(),
        fetch: opts.fetch,
        now: opts.now,
      },
    )
  } catch {
    // The outbox cannot be written: the crash is lost, and the hook that called this does not hear it again.
    return { state: 'failed' }
  }
}

/** Sends what waits in the outbox (at start, and each time the Bug Found job runs). */
export async function flushReports(opts: { fetch?: typeof fetch; now?: number } = {}) {
  return shared.flush(config.dataDir, { url: collectorUrl(), fetch: opts.fetch, now: opts.now })
}

/** Where a board's reports and outbox live, for the tests and the job. */
export const reportsRoot = () => config.dataDir
