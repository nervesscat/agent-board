import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildReport,
  collectorUrl,
  enqueue,
  flush,
  installId,
  outboxSize,
  pending,
  readConsent,
  REPORTS_PER_HOUR,
  HOUR_MS,
  submit,
  writeConsent,
} from './app/reports.mjs'

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reports-outbox-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const report = (message = 'boom') =>
  buildReport({
    kind: 'crash',
    message,
    stack: 'Error: boom\n    at main (/home/alice/x.mjs:1:1)',
    logLines: ['a line'],
    version: '0.2.12',
    os: 'linux',
    glibc: '2.31',
    mode: 'local',
    installId: installId(dir),
    createdAt: '2026-12-13T10:00:00.000Z',
  })

/** A fetch that answers each call with the next status (the last one again). */
/** @param {...(number | 'network')} statuses */
function fetchAnswers(...statuses) {
  /** @type {{ url: string, body: any }[]} */
  const calls = []
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fn = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)]
    if (status === 'network') throw new TypeError('fetch failed')
    return new Response(null, { status })
  }
  return { fn, calls }
}

describe('consent', () => {
  it('is off until the person turns it on, and writes a small file in the data folder', () => {
    expect(readConsent(dir)).toBe(false)
    writeConsent(dir, true)
    expect(readConsent(dir)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'reports', 'settings.json'))).toBe(true)
    writeConsent(dir, false)
    expect(readConsent(dir)).toBe(false)
  })
})

describe('installId', () => {
  it('is 32 hex characters, made once and kept', () => {
    const id = installId(dir)
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(installId(dir)).toBe(id)
  })
})

describe('collectorUrl', () => {
  it('reads REPORTS_URL as an http or https origin, and null when it is missing or not one', () => {
    expect(collectorUrl({ REPORTS_URL: 'https://reports.example.com/' })).toBe('https://reports.example.com')
    expect(collectorUrl({})).toBeNull()
    expect(collectorUrl({ REPORTS_URL: 'ftp://x' })).toBeNull()
    expect(collectorUrl({ REPORTS_URL: 'not a url' })).toBeNull()
  })
})

describe('outbox', () => {
  it('writes one file per report, oldest first, and counts them in the index', () => {
    enqueue(dir, report('first'), 1_000)
    enqueue(dir, report('second'), 2_000)
    const names = pending(dir).map((p) => p.report.message)
    expect(names).toEqual(['first', 'second'])
    const size = outboxSize(dir)
    expect(size.count).toBe(2)
    expect(size.bytes).toBeGreaterThan(0)
  })

  it('refuses the 21st report of an install within an hour, and takes one again after the hour', () => {
    for (let i = 0; i < REPORTS_PER_HOUR; i++) expect(enqueue(dir, report(), 1_000 + i).ok).toBe(true)
    expect(enqueue(dir, report(), 5_000)).toEqual({ ok: false, reason: 'rate' })
    expect(enqueue(dir, report(), 1_000 + HOUR_MS + 1).ok).toBe(true)
  })
})

describe('flush', () => {
  it('sends oldest first and removes each one the collector takes (202)', async () => {
    enqueue(dir, report('a'), 1_000)
    enqueue(dir, report('b'), 2_000)
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['a', 'b'])
    expect(calls[0].url).toBe('https://c.example/api/reports')
    expect(result).toMatchObject({ sent: 2, kept: 0 })
    expect(outboxSize(dir).count).toBe(0)
  })

  it('drops a report the collector refuses for its shape or size (400, 413)', async () => {
    enqueue(dir, report('bad'), 1_000)
    const { fn } = fetchAnswers(400)
    await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(outboxSize(dir).count).toBe(0)
  })

  it('keeps a report when the send fails, and waits before the next try', async () => {
    enqueue(dir, report('a'), 1_000)
    const { fn, calls } = fetchAnswers('network')
    await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(outboxSize(dir).count).toBe(1)
    // Too soon: no call.
    await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_500 })
    expect(calls).toHaveLength(1)
    // After the backoff: tried again, and sent when the collector answers.
    const later = fetchAnswers(202)
    await flush(dir, { url: 'https://c.example', fetch: later.fn, now: 10_000 + 10 * 60_000 })
    expect(later.calls).toHaveLength(1)
    expect(outboxSize(dir).count).toBe(0)
  })

  it('keeps the report on a 429 from the collector', async () => {
    enqueue(dir, report('a'), 1_000)
    const { fn } = fetchAnswers(429)
    await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(outboxSize(dir).count).toBe(1)
  })

  it('drops a truncated outbox file and sends the rest, instead of failing every pass', async () => {
    enqueue(dir, report('whole'), 1_000)
    const cut = path.join(dir, 'reports', 'outbox', `${String(2_000).padStart(15, '0')}-aaaaaaaa.json`)
    fs.writeFileSync(cut, '{"kind":"crash","message":"half wri')
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['whole'])
    expect(result).toMatchObject({ sent: 1, kept: 0 })
    expect(fs.existsSync(cut)).toBe(false)
  })

  it('sends a report once when two passes run at the same time in this process', async () => {
    enqueue(dir, report('queued once'), 1_000)
    /** @type {string[]} */
    const posted = []
    /** @param {string | URL | Request} _url @param {RequestInit} [init] */
    const slow = async (_url, init) => {
      posted.push(JSON.parse(String(init?.body)).message)
      await new Promise((r) => setTimeout(r, 50))
      return new Response(null, { status: 202 })
    }
    const [a, b] = await Promise.all([
      flush(dir, { url: 'https://c.example', fetch: slow, now: 10_000 }),
      flush(dir, { url: 'https://c.example', fetch: slow, now: 10_000 }),
    ])
    expect(posted).toEqual(['queued once'])
    expect(a.sent + b.sent).toBe(1)
    expect(outboxSize(dir).count).toBe(0)
  })
})

describe('submit', () => {
  it('does nothing at all while consent is off: no file, no call', async () => {
    const { fn, calls } = fetchAnswers(202)
    const result = await submit(dir, report(), { url: 'https://c.example', fetch: fn })
    expect(result).toEqual({ state: 'off' })
    expect(calls).toHaveLength(0)
    expect(fs.existsSync(path.join(dir, 'reports', 'outbox'))).toBe(false)
  })

  it('sends a bug press alone: a crash queued while reports were on stays queued once they are off', async () => {
    writeConsent(dir, true)
    const failed = fetchAnswers('network')
    await submit(dir, report('crash while on'), { url: 'https://c.example', fetch: failed.fn, now: 1_000 })
    writeConsent(dir, false)
    const sent = fetchAnswers(202)
    const result = await submit(dir, report('bug pressed'), {
      url: 'https://c.example',
      fetch: sent.fn,
      explicit: true,
      now: 1_000 + 10 * 60_000,
    })
    expect(result).toMatchObject({ state: 'sent' })
    expect(sent.calls.map((c) => c.body.message)).toEqual(['bug pressed'])
    expect(outboxSize(dir).count).toBe(1)
  })

  it('queues and sends at once when consent is on, and keeps it queued when that fails', async () => {
    writeConsent(dir, true)
    const sent = fetchAnswers(202)
    expect(await submit(dir, report(), { url: 'https://c.example', fetch: sent.fn })).toMatchObject({
      state: 'sent',
    })
    const failed = fetchAnswers('network')
    expect(await submit(dir, report(), { url: 'https://c.example', fetch: failed.fn })).toMatchObject({
      state: 'queued',
    })
    expect(outboxSize(dir).count).toBe(1)
  })
})

describe('outbox entries that cannot be read', () => {
  it('a directory named like an entry does not stop the pass: the rest is sent and flush does not reject', async () => {
    enqueue(dir, report('sendable'), 1_000)
    fs.mkdirSync(path.join(dir, 'reports', 'outbox', `${String(2_000).padStart(15, '0')}-stuck.json`))
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['sendable'])
    expect(result).toMatchObject({ sent: 1 })
  })

  it('a read that fails for a reason other than a cut-short file keeps the report for the next pass', () => {
    enqueue(dir, report('keep me'), 1_000)
    const realRead = fs.readFileSync
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('resource busy'), { code: 'EBUSY' })
    })
    try {
      expect(pending(dir)).toEqual([])
    } finally {
      spy.mockRestore()
    }
    expect(fs.readFileSync).toBe(realRead)
    expect(pending(dir).map((p) => p.report.message)).toEqual(['keep me'])
  })
})

describe('a bug press does not wait behind a running queue pass', () => {
  it('sends its own report at once while a queue pass is still waiting on the collector', async () => {
    writeConsent(dir, true)
    enqueue(dir, report('queued earlier'), 1_000)
    let release = () => {}
    const blocked = new Promise((r) => {
      release = () => r(new Response(null, { status: 202 }))
    })
    const queuePass = flush(dir, { url: 'https://c.example', fetch: () => blocked, now: 10_000 })
    const sent = fetchAnswers(202)
    const bug = submit(dir, report('bug pressed'), {
      url: 'https://c.example',
      fetch: sent.fn,
      explicit: true,
      now: 10_000,
    })
    const winner = await Promise.race([
      bug.then(() => 'bug press done'),
      new Promise((r) => setTimeout(() => r('still waiting'), 2_000)),
    ])
    release()
    await queuePass
    await bug
    expect(winner).toBe('bug press done')
    expect(sent.calls.map((c) => c.body.message)).toEqual(['bug pressed'])
  })
})

describe('two processes that share one outbox', () => {
  const url = 'https://c.example'
  const outbox = () => path.join(dir, 'reports', 'outbox')
  const delay = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))

  it('post each queued report once when two processes flush it at the same time', async () => {
    for (let i = 0; i < 8; i++) enqueue(dir, report(`r${i}`), 1_000 + i)
    // Two copies of the module, as two processes have: each with its own in-memory pass queue.
    // reports.mjs imports only Node's own modules, so a copy in the test folder is a module of its own.
    const load = async (/** @type {string} */ tag) => {
      const copy = path.join(dir, `${tag}.mjs`)
      fs.copyFileSync(new URL('./app/reports.mjs', import.meta.url), copy)
      return import(pathToFileURL(copy).href)
    }
    const desktop = await load('desktop')
    const board = await load('board')
    /** @type {string[]} */
    const posted = []
    /** @param {string | URL | Request} _url @param {RequestInit} [init] */
    const slow = async (_url, init) => {
      posted.push(JSON.parse(String(init?.body)).message)
      await delay(40)
      return new Response(null, { status: 202 })
    }
    await Promise.all([
      desktop.flush(dir, { url, fetch: slow, now: 10_000 }),
      board.flush(dir, { url, fetch: slow, now: 10_000 }),
    ])
    expect(posted.slice().sort()).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'])
    expect(outboxSize(dir).count).toBe(0)
  })

  it('a claim left by a pass that crashed is sent again once it is ten minutes old', async () => {
    enqueue(dir, report('crashed mid-send'), 1_000)
    const json = fs.readdirSync(outbox()).find((n) => n.endsWith('.json'))
    const claim = path.join(outbox(), `${json}.sending`)
    fs.renameSync(path.join(outbox(), /** @type {string} */ (json)), claim)
    const old = new Date(Date.now() - 11 * 60_000)
    fs.utimesSync(claim, old, old)
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['crashed mid-send'])
    expect(result).toMatchObject({ sent: 1, kept: 0 })
    expect(fs.readdirSync(outbox()).filter((n) => n.includes('.sending'))).toEqual([])
  })

  it('a claim that a pass made just now is left alone by the next pass', async () => {
    enqueue(dir, report('in flight'), 1_000)
    const json = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.json')))
    fs.renameSync(path.join(outbox(), json), path.join(outbox(), `${json}.sending`))
    const { fn, calls } = fetchAnswers(202)
    await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls).toHaveLength(0)
    expect(fs.readdirSync(outbox()).filter((n) => n !== 'index.json')).toEqual([`${json}.sending`])
  })

  it('a send that fails gives the report back to the outbox as a .json file for the next pass', async () => {
    enqueue(dir, report('retry me'), 1_000)
    const { fn } = fetchAnswers('network')
    await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(fs.readdirSync(outbox()).filter((n) => n.includes('.sending'))).toEqual([])
    expect(pending(dir).map((p) => p.report.message)).toEqual(['retry me'])
  })
})
