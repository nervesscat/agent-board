import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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

  it('sends a report the collector takes only without its log lines when it is too big with them, and keeps it until then', async () => {
    const big = { ...report('big'), logLines: Array.from({ length: 60 }, () => 'x'.repeat(1500)) }
    enqueue(dir, big, 1_000)
    /** @type {{ size: number, body: any }[]} */
    const seen = []
    /** @param {string | URL | Request} _url @param {RequestInit} [init] */
    const fn = async (_url, init) => {
      const text = String(init?.body)
      seen.push({ size: Buffer.byteLength(text), body: JSON.parse(text) })
      return new Response(null, { status: Buffer.byteLength(text) > 65536 ? 413 : 202 })
    }
    const result = await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(seen.map((c) => c.size > 65536)).toEqual([true, false])
    expect(seen[1].body.logLines).toEqual([])
    expect(seen[1].body.reportId).toBe(seen[0].body.reportId)
    expect(result).toMatchObject({ sent: 1, dropped: 0, kept: 0 })
    expect(outboxSize(dir).count).toBe(0)
  })

  it('a 413 from the collector is never reported as sent: the report is dropped, and submit says so', async () => {
    writeConsent(dir, true)
    const refused = fetchAnswers(413)
    const bug = await submit(dir, report('too big'), {
      url: 'https://c.example',
      fetch: refused.fn,
      explicit: true,
    })
    expect(bug).toEqual({ state: 'dropped' })
    expect(outboxSize(dir).count).toBe(0)
    const crash = await submit(dir, report('too big'), {
      url: 'https://c.example',
      fetch: fetchAnswers(413).fn,
    })
    expect(crash).toEqual({ state: 'dropped' })
    expect(outboxSize(dir).count).toBe(0)
  })

  it('keeps a report refused as too big when its retry without log lines fails, and says it is queued', async () => {
    const big = { ...report('big'), logLines: Array.from({ length: 60 }, () => 'x'.repeat(1500)) }
    enqueue(dir, big, 1_000)
    const { fn, calls } = fetchAnswers(413, 429)
    const result = await flush(dir, { url: 'https://c.example', fetch: fn, now: 10_000 })
    expect(calls).toHaveLength(2)
    expect(result).toMatchObject({ sent: 0, dropped: 0, kept: 1 })
    expect(outboxSize(dir).count).toBe(1)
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

/** The host tag a claim's name carries (see claim in reports.mjs): a hash of this machine's name. */
const hostTag = createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8)
/** The pid of a process that has exited: its pid is not running. */
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid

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

  it('a claim left by a pass whose process is gone is sent again at once', async () => {
    enqueue(dir, report('crashed mid-send'), 1_000)
    const json = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.json')))
    fs.renameSync(path.join(outbox(), json), path.join(outbox(), `${json}.${deadPid()}.${hostTag}.sending`))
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

describe('the failures found in review round 6', () => {
  const url = 'https://c.example'
  const outbox = () => path.join(dir, 'reports', 'outbox')
  const isReport = (/** @type {unknown} */ p) =>
    String(p).startsWith(outbox()) && String(p).endsWith('.json') && !String(p).endsWith('index.json')

  it('R3: a report being written is neither claimed nor dropped by a pass, and a completed write is sent once', async () => {
    const realWrite = fs.writeFileSync
    /** @type {string[][]} */
    const seen = []
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, opts) => {
      // The writer of a report: its file in the outbox, under the report's name or a temporary one beside it.
      const writer = isReport(file) || String(file).endsWith('.json.tmp')
      if (!writer || !String(file).startsWith(outbox())) return realWrite(file, data, opts)
      // A writer that has opened its file and written half of it; the rest comes after the pass below.
      const text = String(data)
      const half = Math.floor(text.length / 2)
      realWrite(file, text.slice(0, half), opts)
      seen.push(fs.readdirSync(outbox()).filter((n) => n.endsWith('.json') && n !== 'index.json'))
      const fd = fs.openSync(/** @type {string} */ (file), 'a')
      try {
        fs.writeSync(fd, text.slice(half))
      } finally {
        fs.closeSync(fd)
      }
    })
    try {
      enqueue(dir, report('being written'), 1_000)
    } finally {
      spy.mockRestore()
    }
    expect(seen).toEqual([[]])
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['being written'])
    expect(result).toMatchObject({ sent: 1, dropped: 0 })
    expect(outboxSize(dir).count).toBe(0)
  })

  it('R4: a claim that cannot be removed after a 202 is not posted again by the next pass', async () => {
    enqueue(dir, report('posted once'), 1_000)
    const realRm = fs.rmSync
    const first = fetchAnswers(202)
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (String(p).endsWith('.sending')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return realRm(p, o)
    })
    try {
      await flush(dir, { url, fetch: first.fn, now: 10_000 })
    } finally {
      spy.mockRestore()
    }
    expect(first.calls).toHaveLength(1)
    // Ten minutes on, whatever claim the first pass left is old enough to be taken back.
    const old = new Date(Date.now() - 11 * 60_000)
    for (const n of fs.readdirSync(outbox()))
      if (n.endsWith('.sending')) fs.utimesSync(path.join(outbox(), n), old, old)
    const second = fetchAnswers(202)
    await flush(dir, { url, fetch: second.fn, now: 10_000 + 11 * 60_000 })
    expect(second.calls).toHaveLength(0)
    expect(fs.readdirSync(outbox()).filter((n) => n !== 'index.json')).toEqual([])
  })

  it('R4: a sent marker whose removal keeps failing is never posted, and goes once the removal works', async () => {
    enqueue(dir, report('sent marker'), 1_000)
    const realRm = fs.rmSync
    const first = fetchAnswers(202)
    const failRm = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (String(p).endsWith('.sending') || String(p).endsWith('.sent'))
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return realRm(p, o)
    })
    try {
      await flush(dir, { url, fetch: first.fn, now: 10_000 })
      const stuck = fetchAnswers(202)
      await flush(dir, { url, fetch: stuck.fn, now: 10_000 })
      expect(stuck.calls).toHaveLength(0)
    } finally {
      failRm.mockRestore()
    }
    const later = fetchAnswers(202)
    await flush(dir, { url, fetch: later.fn, now: 10_000 })
    expect(later.calls).toHaveLength(0)
    expect(fs.readdirSync(outbox()).filter((n) => n !== 'index.json')).toEqual([])
  })

  it('R5: the outbox count skips a report another process removes between its listing and its size read', () => {
    enqueue(dir, report('a'), 1_000)
    enqueue(dir, report('b'), 2_000)
    const realStat = fs.statSync
    const realRm = fs.rmSync
    let removed = false
    const spy = vi.spyOn(fs, 'statSync').mockImplementation((p, o) => {
      if (!removed && isReport(p)) {
        removed = true
        realRm(String(p))
      }
      return realStat(p, o)
    })
    try {
      const size = outboxSize(dir)
      expect(size.count).toBe(1)
      expect(size.bytes).toBeGreaterThan(0)
    } finally {
      spy.mockRestore()
    }
  })

  it('R7: a claim whose pass died after its post began is sent by the next pass, not ten minutes later', async () => {
    enqueue(dir, report('crashed after the post began'), 1_000)
    const json = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.json')))
    const claim = path.join(outbox(), `${json}.${deadPid()}.${hostTag}.sending`)
    fs.renameSync(path.join(outbox(), json), claim)
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['crashed after the post began'])
    expect(result).toMatchObject({ sent: 1, kept: 0 })
  })
})

describe('the failures found in review round 7', () => {
  const url = 'https://c.example'
  const outbox = () => path.join(dir, 'reports', 'outbox')
  const delay = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))
  const ago = (/** @type {number} */ ms) => new Date(Date.now() - ms)

  it('R3: a write whose rename fails leaves no temporary file in the outbox', () => {
    const realRename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('.json')) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return realRename(from, to)
    })
    try {
      expect(() => enqueue(dir, report('torn write'), 1_000)).toThrow('EIO')
    } finally {
      spy.mockRestore()
    }
    expect(fs.readdirSync(outbox()).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('R3: a pass removes a temporary file a crash left behind once it is ten minutes old, and keeps a newer one', async () => {
    fs.mkdirSync(outbox(), { recursive: true })
    const old = path.join(outbox(), '000000000001000-aaaaaaaa.json.tmp')
    const fresh = path.join(outbox(), '000000000002000-bbbbbbbb.json.tmp')
    fs.writeFileSync(old, '{"kind":"cra')
    fs.writeFileSync(fresh, '{"kind":"cra')
    fs.utimesSync(old, ago(11 * 60_000), ago(11 * 60_000))
    const { fn } = fetchAnswers(202)
    await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })

  it('R4: each report carries a random id, made once and kept in its outbox file, and posted with it', async () => {
    enqueue(dir, report('with an id'), 1_000)
    const file = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.json')))
    const id = JSON.parse(fs.readFileSync(path.join(outbox(), file), 'utf8')).reportId
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    const { fn, calls } = fetchAnswers(202)
    await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.reportId)).toEqual([id])
  })

  it('R5: a claim held by a live process is kept when its file time is a minute old, even when a bug press runs', async () => {
    enqueue(dir, report('A'), 1_000)
    let letGo = () => {}
    const held = new Promise((r) => {
      letGo = () => r(undefined)
    })
    /** @type {string[]} */
    const posted = []
    /** @param {string | URL | Request} _url @param {RequestInit} [init] */
    const fetchSome = async (_url, init) => {
      const message = JSON.parse(String(init?.body)).message
      posted.push(message)
      if (message === 'A') await held
      return new Response(null, { status: 202 })
    }
    const pass = flush(dir, { url, fetch: fetchSome, now: 10_000 })
    for (let i = 0; i < 400 && !posted.includes('A'); i++) await delay(5)
    const claim = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.sending')))
    fs.utimesSync(path.join(outbox(), claim), ago(60_000), ago(60_000))
    await submit(dir, report('B'), { url, fetch: fetchSome, now: 10_000, explicit: true })
    letGo()
    await pass
    await flush(dir, { url, fetch: fetchSome, now: 10_000 })
    expect(posted.filter((m) => m === 'A')).toHaveLength(1)
    expect(outboxSize(dir).count).toBe(0)
  })

  it('R5: a claim by a process that has exited is given back at once, whatever its file time', async () => {
    enqueue(dir, report('left by a dead process'), 1_000)
    const json = /** @type {string} */ (fs.readdirSync(outbox()).find((n) => n.endsWith('.json')))
    fs.renameSync(path.join(outbox(), json), path.join(outbox(), `${json}.${deadPid()}.${hostTag}.sending`))
    const { fn, calls } = fetchAnswers(202)
    const result = await flush(dir, { url, fetch: fn, now: 10_000 })
    expect(calls.map((c) => c.body.message)).toEqual(['left by a dead process'])
    expect(result).toMatchObject({ sent: 1, kept: 0 })
  })
})
