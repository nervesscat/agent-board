import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as crashReport from './app/crashReport.mjs'
import { pending, writeConsent } from './app/reports.mjs'

const { reportDesktopCrash, tailLines } = crashReport

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-crash-'))
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'logs', 'board.err.log'), 'first line\nBearer abc123def456ghi789 used\n')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** A fetch that records each POST and answers 202. */
function recorder() {
  /** @type {{ url: string, body: any }[]} */
  const calls = []
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return new Response(null, { status: 202 })
  }
  return { calls, fetchImpl }
}

const crash = (over = {}) => ({
  dataDir: dir,
  env: { REPORTS_URL: 'https://reports.example.com' },
  version: '0.2.12',
  mode: 'desktop-local',
  message: 'The board could not start: GLIBC_2.33 not found',
  stack: 'Error: GLIBC_2.33 not found\n    at start (/home/alice/app.mjs:3:1)',
  now: Date.UTC(2026, 11, 13),
  ...over,
})

describe('a crash in the desktop app', () => {
  it('writes nothing and sends nothing while the person has not turned reports on', async () => {
    const { calls, fetchImpl } = recorder()
    const result = await reportDesktopCrash({ ...crash(), fetch: fetchImpl })
    expect(result).toEqual({ state: 'off' })
    expect(calls).toHaveLength(0)
    expect(fs.existsSync(path.join(dir, 'reports', 'outbox'))).toBe(false)
  })

  it('is still sent, without its log lines, when the lines make the report too big', async () => {
    writeConsent(dir, true)
    // Each line is 500 characters, every other one a quote: escaped in JSON, a hundred of them pass 64 KB.
    const line = Array.from({ length: 500 }, (_, i) => (i % 2 === 0 ? '"' : 'a')).join('')
    fs.writeFileSync(path.join(dir, 'logs', 'board.err.log'), `${Array(100).fill(line).join('\n')}\n`)
    const { calls, fetchImpl } = recorder()
    const result = await reportDesktopCrash({ ...crash(), fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls).toHaveLength(1)
    expect(calls[0].body).toMatchObject({ kind: 'crash', logLines: [] })
  })

  it('is sent with the version, the mode, the scrubbed stack and the last log lines, when on', async () => {
    writeConsent(dir, true)
    const { calls, fetchImpl } = recorder()
    const result = await reportDesktopCrash({ ...crash(), fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].url).toBe('https://reports.example.com/api/reports')
    expect(calls[0].body).toMatchObject({ kind: 'crash', version: '0.2.12', mode: 'desktop-local' })
    expect(calls[0].body.stack).toContain('at start (~/app.mjs:3:1)')
    expect(calls[0].body.logLines.join('\n')).toContain('Bearer [removed]')
    expect(JSON.stringify(calls[0].body)).not.toContain('alice')
  })

  it('stays in the outbox when the collector cannot be reached', async () => {
    writeConsent(dir, true)
    const down = async () => {
      throw new TypeError('fetch failed')
    }
    expect((await reportDesktopCrash({ ...crash(), fetch: down })).state).toBe('queued')
    expect(
      fs
        .readdirSync(path.join(dir, 'reports', 'outbox'))
        .filter((n) => n.endsWith('.json') && n !== 'index.json'),
    ).toHaveLength(1)
  })

  it('is sent, not refused, when its message is only spaces', async () => {
    writeConsent(dir, true)
    const { calls, fetchImpl } = recorder()
    const result = await reportDesktopCrash({ ...crash({ message: '   ' }), fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].body.message).toBe('unknown error')
  })

  it('is not sent when no collector is configured, and stays queued for when one is', async () => {
    writeConsent(dir, true)
    const { calls, fetchImpl } = recorder()
    const result = await reportDesktopCrash({ ...crash(), env: {}, fetch: fetchImpl })
    expect(result.state).toBe('queued')
    expect(calls).toHaveLength(0)
  })
})

describe('tailLines', () => {
  it('returns the last lines of a file, and none for a missing file', () => {
    const file = path.join(dir, 'many.log')
    fs.writeFileSync(file, Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n'))
    const lines = tailLines(file)
    expect(lines.at(-1)).toBe('line 299')
    expect(lines.length).toBeLessThanOrEqual(300)
    expect(tailLines(path.join(dir, 'nope.log'))).toEqual([])
  })
})

describe("the desktop app's crash monitor", () => {
  it('does not throw on a value with no text form, so the process ends as it would without it', () => {
    // main.mjs runs Electron when it loads, so the monitor and errorText are taken from its source and run here.
    const source = fs.readFileSync(new URL('./app/main.mjs', import.meta.url), 'utf8')
    const errorTextSource = /** @type {RegExpExecArray} */ (
      /function errorText\(err\) \{[\s\S]*?\n\}\n/.exec(source)
    )[0]
    const monitorSource = /** @type {RegExpExecArray} */ (
      /process\.on\('uncaughtExceptionMonitor',[\s\S]*?\n\}\)\n/.exec(source)
    )[0]
    /** @type {string[]} */
    const reported = []
    const seen = /** @type {{ monitor: ((err: unknown) => void) | undefined }} */ ({ monitor: undefined })
    const fakeProcess = {
      /** @param {string} name @param {(err: unknown) => void} listener */
      on(name, listener) {
        if (name === 'uncaughtExceptionMonitor') seen.monitor = listener
      },
    }
    /** @param {string} message */
    const reportCrash = (message) => {
      reported.push(message)
      return Promise.resolve()
    }
    new Function('process', 'reportCrash', `${errorTextSource}\n${monitorSource}`)(fakeProcess, reportCrash)
    expect(seen.monitor).toBeTypeOf('function')
    const listener = /** @type {(err: unknown) => void} */ (seen.monitor)
    expect(() => listener(Object.create(null))).not.toThrow()
    listener(new Error('boom'))
    // A value with no text form is a crash too: it is reported as an unknown error, before the real one.
    expect(reported).toEqual(['unknown error', 'boom'])
  })
})

describe('the outbox at the start of the desktop app', () => {
  it('sends a report that was queued while the collector did not answer, when the app starts', async () => {
    writeConsent(dir, true)
    const down = async () => {
      throw new TypeError('fetch failed')
    }
    expect((await reportDesktopCrash({ ...crash(), fetch: down })).state).toBe('queued')
    expect(pending(dir)).toHaveLength(1)
    const { calls, fetchImpl } = recorder()
    const result = await crashReport.sendQueuedReports({
      dataDir: dir,
      env: { REPORTS_URL: 'https://reports.example.com' },
      fetch: fetchImpl,
    })
    expect(result).toMatchObject({ sent: 1, kept: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0].body).toMatchObject({ kind: 'crash' })
    expect(pending(dir)).toHaveLength(0)
  })

  it('sends nothing at the start while the person has reports off', async () => {
    const { calls, fetchImpl } = recorder()
    const result = await crashReport.sendQueuedReports({
      dataDir: dir,
      env: { REPORTS_URL: 'https://reports.example.com' },
      fetch: fetchImpl,
    })
    expect(result).toEqual({ state: 'off' })
    expect(calls).toHaveLength(0)
  })

  it('is started by main.mjs once the board answers, with the settings of the app', () => {
    const source = fs.readFileSync(new URL('./app/main.mjs', import.meta.url), 'utf8')
    expect(source).toMatch(/ready = true\n[^]*?sendQueuedReports\(\{ dataDir: settings\.dataDir/)
  })

  it('is also sent when the app starts in remote mode, through the same call as the local start (R4)', () => {
    // main.mjs runs Electron when it loads, so startConnect is taken from its source. sendQueuedReports checks the
    // switch itself, so with reports off the remote start sends nothing, as the local one does.
    const source = fs.readFileSync(new URL('./app/main.mjs', import.meta.url), 'utf8')
    const connect = /** @type {RegExpExecArray} */ (
      /async function startConnect\(\) \{[\s\S]*?\n\}\n/.exec(source)
    )[0]
    expect(connect).toMatch(
      /void sendQueuedReports\(\{ dataDir: settings\.dataDir, env: settings\.serverEnv \}\)/,
    )
  })
})
