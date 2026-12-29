import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildReport } from '../../desktop/app/reports.mjs'
import { createCollector, limiter, readConfig } from './collector.mjs'

const TOKEN = 'a'.repeat(40)
const DAY = 24 * 60 * 60 * 1000
const INSTALL = '0123456789abcdef0123456789abcdef'

let dir = ''
let clock = 0
let collector
let server
let base = ''

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-'))
  clock = Date.UTC(2026, 11, 13, 10)
  collector = createCollector({ dataDir: dir, pageToken: TOKEN, now: () => clock })
  server = http.createServer(collector.handle)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterEach(async () => {
  await new Promise((r) => server.close(r))
  collector.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A report as the desktop app or the board sends it. */
const report = (over = {}) =>
  buildReport({
    kind: 'crash',
    message: 'Cannot start: GLIBC_2.33 not found',
    stack: 'Error: boom\n    at startServer (/home/alice/app.mjs:4:2)',
    logLines: ['started'],
    version: '0.2.12',
    os: 'linux 6.8.0',
    glibc: '2.31',
    mode: 'local',
    installId: INSTALL,
    createdAt: new Date(clock).toISOString(),
    ...over,
  })

const post = (body, headers = {}) =>
  fetch(`${base}/api/reports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const bearer = { authorization: `Bearer ${TOKEN}` }

describe('POST /api/reports', () => {
  it('takes a report with 202 and its id, and keeps it under a group', async () => {
    const res = await post(report())
    expect(res.status).toBe(202)
    const { id } = await res.json()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const groups = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ kind: 'crash', count: 1, versions: ['0.2.12'] })
  })

  it('answers 400 for a body of the wrong shape, and 400 for text that is not JSON', async () => {
    expect((await post({ ...report(), kind: 'other' })).status).toBe(400)
    expect((await post('{not json')).status).toBe(400)
  })

  it('answers 413 for a body over 64 KB', async () => {
    const big = { ...report(), stack: 'x'.repeat(70 * 1024) }
    const res = await post(big)
    expect(res.status).toBe(413)
  })

  it('answers 429 for the 21st report of one install within an hour, and takes one again after it', async () => {
    for (let i = 0; i < 20; i++) expect((await post(report())).status).toBe(202)
    expect((await post(report())).status).toBe(429)
    clock += 60 * 60 * 1000 + 1
    expect((await post(report())).status).toBe(202)
  })

  it('answers 429 for the 61st report from one address within an hour, whatever the install', async () => {
    for (let i = 0; i < 60; i++) {
      const id = i.toString(16).padStart(32, '0')
      expect((await post(report({ installId: id }))).status).toBe(202)
    }
    expect((await post(report({ installId: 'f'.repeat(32) }))).status).toBe(429)
  })

  it('answers 429 to an address over its limit without reading its body', async () => {
    for (let i = 0; i < 60; i++) {
      const id = i.toString(16).padStart(32, '0')
      expect((await post(report({ installId: id }), { 'x-forwarded-for': '10.1.1.1' })).status).toBe(202)
    }
    // A request from the limited address with a 64 KB body: the collector answers at once and asks for none of it.
    // The body is made in 1 KB chunks on demand, so `taken` counts the chunks the collector asked for.
    let taken = 0
    const body = new Readable({
      read() {
        taken += 1
        this.push(taken <= 64 ? Buffer.alloc(1024, 0x7b) : null)
      },
    })
    const req = Object.assign(body, {
      method: 'POST',
      url: '/api/reports',
      headers: {
        'content-type': 'application/json',
        'content-length': String(64 * 1024),
        'x-forwarded-for': '10.1.1.1',
      },
    })
    const answer = await new Promise((resolve) => {
      const res = {
        headersSent: false,
        writeHead(status) {
          this.headersSent = true
          resolve(status)
          return this
        },
        setHeader() {},
        end() {},
      }
      collector.handle(req, res)
    })
    expect(taken).toBe(0)
    expect(answer).toBe(429)
  })

  it('answers 429 to an address over its hourly limit before it looks at the body', async () => {
    for (let i = 0; i < 60; i++) {
      const id = i.toString(16).padStart(32, '0')
      expect((await post(report({ installId: id }))).status).toBe(202)
    }
    // A body of the wrong shape would be a 400; the address is over its limit, so it is refused first.
    expect((await post({ ...report(), kind: 'other' })).status).toBe(429)
  })

  it('keeps the versions reported most recently when an old one is reported again before a new one', async () => {
    for (let i = 0; i < 20; i++) {
      const version = i === 0 ? '1.0.0' : `1.${i}.0`
      expect((await post(report({ version, installId: i.toString(16).padStart(32, '0') }))).status).toBe(202)
    }
    // 1.0.0 is reported again after 1.19.0, then 1.20.0 is new: the 20 most recent are 1.2.0 to 1.19.0, 1.0.0, 1.20.0.
    expect((await post(report({ version: '1.0.0', installId: 'a'.repeat(32) }))).status).toBe(202)
    expect((await post(report({ version: '1.20.0', installId: 'b'.repeat(32) }))).status).toBe(202)
    const [group] = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(group.versions).toHaveLength(20)
    expect(group.versions).toContain('1.0.0')
    expect(group.versions).not.toContain('1.1.0')
    expect(group.versions[18]).toBe('1.0.0')
    expect(group.versions[19]).toBe('1.20.0')
  })

  it('keeps a group sample of at most 4 KB, however large the report it came from', async () => {
    const logLines = Array.from({ length: 100 }, (_, i) => `line ${i} ${'z'.repeat(400)}`)
    expect((await post(report({ stack: 'x'.repeat(60 * 1024), logLines }))).status).toBe(202)
    const [{ id }] = collector.store.groups()
    expect(Buffer.byteLength(JSON.stringify(collector.store.group(id).sample))).toBeLessThanOrEqual(4096)
  })

  it('groups the same crash on two machines, counting both', async () => {
    await post(report())
    await post(report({ installId: 'f'.repeat(32), os: 'linux 6.9', version: '0.2.13' }))
    const groups = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
    expect(groups[0].versions.sort()).toEqual(['0.2.12', '0.2.13'])
  })
})

describe('a report the collector already took under its id', () => {
  it('is answered 202 again but stored once, so a claim that was posted twice counts once', async () => {
    const withId = { ...report(), reportId: 'c'.repeat(32) }
    const first = await post(withId)
    const again = await post(withId)
    expect(first.status).toBe(202)
    expect(again.status).toBe(202)
    expect(await again.json()).toEqual(await first.clone().json())
    expect(collector.stats()).toMatchObject({ reports: 1 })
    const [group] = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(group.count).toBe(1)
  })

  it('forgets an id after a day, which is past any claim window, and stores a report with it again', async () => {
    const withId = { ...report(), reportId: 'd'.repeat(32) }
    await post(withId)
    clock += 25 * 60 * 60 * 1000
    await post(withId)
    expect(collector.stats()).toMatchObject({ reports: 2 })
  })

  it('takes a report of another id, and a report with no id as before', async () => {
    await post({ ...report(), reportId: 'e'.repeat(32) })
    await post({ ...report(), reportId: 'f'.repeat(32) })
    await post(report())
    await post(report())
    expect(collector.stats()).toMatchObject({ reports: 4 })
  })

  it('refuses an id that is not 32 hex characters', async () => {
    expect((await post({ ...report(), reportId: 'not-an-id' })).status).toBe(400)
  })
})

describe('the page', () => {
  it('shows the login form without a session, and refuses a wrong token', async () => {
    const page = await fetch(`${base}/reports`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('name="token"')
    const bad = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'token=wrong',
      redirect: 'manual',
    })
    expect(bad.status).toBe(401)
  })

  it('sets an HttpOnly, SameSite=Strict session that is not the token, then lists the groups', async () => {
    await post(report())
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `token=${TOKEN}`,
      redirect: 'manual',
    })
    expect(login.status).toBe(303)
    const cookie = login.headers.get('set-cookie')
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/SameSite=Strict/)
    expect(cookie).not.toContain(TOKEN)
    const session = /reports_session=([^;]+)/.exec(cookie)?.[1]
    const list = await fetch(`${base}/reports`, { headers: { cookie: `reports_session=${session}` } })
    const html = await list.text()
    expect(list.status).toBe(200)
    expect(html).toContain('Crash: Cannot start: GLIBC_2.33 not found')
    expect(html).toContain('prefers-color-scheme')
    const detail = await fetch(`${base}/reports/${/reports\/([0-9a-f]{16})/.exec(html)?.[1]}`, {
      headers: { cookie: `reports_session=${session}` },
    })
    expect(detail.status).toBe(200)
    expect(await detail.text()).toContain('startServer')
  })

  it('escapes what a report says in the page', async () => {
    await post(report({ message: '<script>alert(1)</script>' }))
    const session = /reports_session=([^;]+)/.exec(
      (
        await fetch(`${base}/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: `token=${TOKEN}`,
          redirect: 'manual',
        })
      ).headers.get('set-cookie'),
    )?.[1]
    const html = await (
      await fetch(`${base}/reports`, { headers: { cookie: `reports_session=${session}` } })
    ).text()
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('machine endpoints', () => {
  it('need the token as a bearer header', async () => {
    expect((await fetch(`${base}/api/groups?announced=false`)).status).toBe(401)
    expect(
      (await fetch(`${base}/api/groups?announced=false`, { headers: { authorization: 'Bearer nope' } }))
        .status,
    ).toBe(401)
  })

  it('list the groups not yet turned into tickets, and mark one announced', async () => {
    await post(report())
    const [group] = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    const mark = await fetch(`${base}/api/groups/${group.id}/announced`, { method: 'POST', headers: bearer })
    expect(mark.status).toBe(204)
    expect(await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()).toEqual([])
    const all = await (await fetch(`${base}/api/groups`, { headers: bearer })).json()
    expect(all[0].announced).toBe(true)
  })

  it('lists groups without their samples, and reads one sample by its id', async () => {
    await post(report())
    const [group] = await (await fetch(`${base}/api/groups`, { headers: bearer })).json()
    expect(group).not.toHaveProperty('sample')
    const one = await fetch(`${base}/api/groups/${group.id}`, { headers: bearer })
    expect(one.status).toBe(200)
    expect((await one.json()).sample).toMatchObject({ os: 'linux 6.8.0', mode: 'local' })
    expect((await fetch(`${base}/api/groups/${'0'.repeat(16)}`, { headers: bearer })).status).toBe(404)
  })

  it('answers the health check without a token', async () => {
    const res = await fetch(`${base}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })
})

describe('retention, with a fake clock', () => {
  it('deletes reports older than the retention days on a sweep', async () => {
    await post(report())
    clock += 31 * DAY
    collector.sweep()
    expect(collector.stats()).toMatchObject({ reports: 0 })
    // The group stays, with its count: the history of how often it happened.
    const [group] = await (await fetch(`${base}/api/groups`, { headers: bearer })).json()
    expect(group.count).toBe(1)
  })

  it('deletes the oldest reports while the stored bytes are over the cap', async () => {
    const small = createCollector({
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'c2-')),
      pageToken: TOKEN,
      now: () => clock,
      maxBytes: 3000,
    })
    const body = (n) =>
      JSON.stringify(report({ message: `m${n} ${'y'.repeat(400)}`, installId: String(n).padStart(32, '0') }))
    for (let i = 0; i < 10; i++) small.store.insert(JSON.parse(body(i)), clock + i)
    small.sweep()
    const stats = small.stats()
    expect(stats.bytes).toBeLessThanOrEqual(3000)
    expect(stats.reports).toBeGreaterThan(0)
    expect(stats.reports).toBeLessThan(10)
    small.close()
  })
})

describe('the image build context', () => {
  it("leaves the operator's .env out, so the page token never enters the image", () => {
    const ignore = fs
      .readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
    const kept = (file) => !ignore.some((pattern) => path.matchesGlob(file, pattern))
    expect(kept('services/report-collector/.env')).toBe(false)
    expect(kept('.env')).toBe(false)
    expect(kept('services/report-collector/.env.example')).toBe(true)
  })

  it("leaves a collector's own data folder out at any depth, where its reports.db lives", () => {
    const ignore = fs
      .readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
    // A pattern excludes a folder and everything in it, so a file is out when any folder above it is.
    const excluded = (file) =>
      file.split('/').some((_, i, parts) => {
        const above = parts.slice(0, i + 1).join('/')
        return ignore.some((pattern) => path.matchesGlob(above, pattern))
      })
    expect(excluded('services/report-collector/data/reports.db')).toBe(true)
    expect(excluded('data/reports.db')).toBe(true)
    expect(excluded('services/report-collector/collector.mjs')).toBe(false)
    expect(excluded('services/report-collector/.env.example')).toBe(false)
  })
})

describe('the README tells how long reports are kept', () => {
  it('states the 30 days and the 500 MB the collector keeps', () => {
    const readme = fs.readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
    const from = readme.indexOf('## Bug and crash reports')
    const section = readme.slice(from, readme.indexOf('## Reviews', from))
    expect(from).toBeGreaterThan(-1)
    expect(section).toMatch(/30 days/)
    expect(section).toMatch(/500 MB/)
  })
})

describe('readConfig', () => {
  it('needs a page token of at least 32 characters', () => {
    expect(() => readConfig({})).toThrow(/REPORTS_PAGE_TOKEN/)
    expect(() => readConfig({ REPORTS_PAGE_TOKEN: 'short' })).toThrow(/32/)
  })

  it('reads the defaults: 30 days, 500 MB, port 8080', () => {
    const c = readConfig({ REPORTS_PAGE_TOKEN: TOKEN, DATA_DIR: '/tmp/x' })
    expect(c).toMatchObject({ retentionDays: 30, maxBytes: 500 * 1024 * 1024, port: 8080, dataDir: '/tmp/x' })
    expect(c.pageToken).toBe(TOKEN)
  })
})

describe('the cap holds on every accepted report, not only at the hourly sweep', () => {
  it('keeps the reports and the groups within the cap after each of a burst of posts', async () => {
    const cap = 6000
    const capped = createCollector({
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'c4-')),
      pageToken: TOKEN,
      now: () => clock,
      maxBytes: cap,
    })
    const capServer = http.createServer(capped.handle)
    await new Promise((r) => capServer.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${capServer.address().port}/api/reports`
    try {
      for (let i = 0; i < 12; i++) {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i + 1}` },
          body: JSON.stringify(
            report({ message: `m${i} ${'y'.repeat(1000)}`, installId: String(i).padStart(32, '0') }),
          ),
        })
        expect(res.status).toBe(202)
        const stats = capped.stats()
        expect(stats.bytes + stats.groupBytes).toBeLessThanOrEqual(cap)
      }
    } finally {
      await new Promise((r) => capServer.close(r))
      capped.close()
    }
  })
})

describe('the cap counts the groups, which keep a sample, not only the reports', () => {
  it('removes reports while the reports and the groups are over the cap, and keeps the groups', () => {
    const small = createCollector({
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'c3-')),
      pageToken: TOKEN,
      now: () => clock,
      maxBytes: 6000,
    })
    for (let i = 0; i < 10; i++) {
      const r = report({
        message: `${'abcdefghij'[i]} ${'y'.repeat(1000)}`,
        installId: String(i).padStart(32, '0'),
      })
      small.store.insert(JSON.parse(JSON.stringify(r)), clock + i)
    }
    small.sweep()
    expect(small.stats()).toMatchObject({ reports: 0, groups: 10 })
    small.close()
  })
})

describe("the cap counts the boards' marks of a group, and the cap holds on each mark (R6)", () => {
  it('keeps the reports, the groups and the marks within the cap after a burst of marks', async () => {
    const cap = 6000
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c6-'))
    const capped = createCollector({ dataDir, pageToken: TOKEN, now: () => clock, maxBytes: cap })
    const capServer = http.createServer(capped.handle)
    await new Promise((r) => capServer.listen(0, '127.0.0.1', r))
    const origin = `http://127.0.0.1:${capServer.address().port}`
    const auth = { authorization: `Bearer ${TOKEN}` }
    try {
      await fetch(`${origin}/api/reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report({ message: `Crash: marked ${'z'.repeat(300)}` })),
      })
      const [group] = await (await fetch(`${origin}/api/groups?announced=false`, { headers: auth })).json()
      for (let i = 0; i < 300; i++) {
        const board = i.toString(16).padStart(32, '0')
        const res = await fetch(`${origin}/api/groups/${group.id}/announced?board=${board}`, {
          method: 'POST',
          headers: auth,
        })
        expect(res.status).toBe(204)
      }
      // The bytes the store holds, read from the file: reports, group texts and the marks' text.
      const db = new DatabaseSync(path.join(dataDir, 'reports.db'))
      const { bytes } = db
        .prepare(
          `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM reports)
            + (SELECT COALESCE(SUM(LENGTH(CAST(title AS BLOB)) + LENGTH(CAST(versions AS BLOB)) + LENGTH(CAST(sample AS BLOB))), 0) FROM groups)
            + (SELECT COALESCE(SUM(LENGTH(group_id) + LENGTH(board)), 0) FROM board_announced) AS bytes`,
        )
        .get()
      db.close()
      expect(bytes).toBeLessThanOrEqual(cap)
    } finally {
      await new Promise((r) => capServer.close(r))
      capped.close()
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

describe('a board with an id marks its groups on the page too (R1)', () => {
  const BOARD = 'c3'.repeat(16)
  const pageCookie = async () => {
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `token=${TOKEN}`,
      redirect: 'manual',
    })
    return { cookie: `reports_session=${/reports_session=([^;]+)/.exec(login.headers.get('set-cookie'))[1]}` }
  }

  it('shows a group a board with an id has ticketed as on the board, on the list and on its page', async () => {
    await post(report())
    const [group] = await (
      await fetch(`${base}/api/groups?announced=false&board=${BOARD}`, { headers: bearer })
    ).json()
    const mark = await fetch(`${base}/api/groups/${group.id}/announced?board=${BOARD}`, {
      method: 'POST',
      headers: bearer,
    })
    expect(mark.status).toBe(204)
    const cookie = await pageCookie()
    expect(await (await fetch(`${base}/reports`, { headers: cookie })).text()).toContain('· on the board')
    expect(await (await fetch(`${base}/reports/${group.id}`, { headers: cookie })).text()).toContain(
      'On the board: yes',
    )
  })

  it('still shows a group the single flag marked as on the board, on the list and on its page', async () => {
    await post(report())
    const [group] = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    await fetch(`${base}/api/groups/${group.id}/announced`, { method: 'POST', headers: bearer })
    const cookie = await pageCookie()
    expect(await (await fetch(`${base}/reports`, { headers: cookie })).text()).toContain('· on the board')
    expect(await (await fetch(`${base}/reports/${group.id}`, { headers: cookie })).text()).toContain(
      'On the board: yes',
    )
  })

  it('shows a group no board has ticketed as not yet on the board', async () => {
    await post(report())
    const cookie = await pageCookie()
    const [group] = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(await (await fetch(`${base}/reports`, { headers: cookie })).text()).not.toContain('· on the board')
    expect(await (await fetch(`${base}/reports/${group.id}`, { headers: cookie })).text()).toContain(
      'On the board: not yet',
    )
  })
})

describe('limiter', () => {
  it('refuses a new address while its map is full, and forgets the addresses whose hour has passed', () => {
    let t = 0
    const lim = limiter(20, () => t)
    for (let i = 0; i < 50_000; i++) expect(lim.allow(`ip-${i}`)).toBe(true)
    expect(lim.allow('late')).toBe(false)
    t += 60 * 60 * 1000 + 1
    expect(lim.allow('later')).toBe(true)
  })

  it('still counts the hits of an address that is in the map', () => {
    let t = 0
    const lim = limiter(2, () => t)
    expect([lim.allow('a'), lim.allow('a'), lim.allow('a')]).toEqual([true, true, false])
  })
})

describe('an install id that is not 32 hex characters does not use up a limit', () => {
  it('refuses each such report for its shape (400) and never answers 429 for the install', async () => {
    const statuses = []
    for (let i = 0; i < 21; i++) {
      const body = JSON.stringify({ ...report(), installId: 'x'.repeat(60_000) })
      statuses.push((await post(body)).status)
    }
    expect(statuses.every((s) => s === 400)).toBe(true)
  })
})

/**
 * Writes `n` groups straight into a store file, with the store's own columns: group i has `versionsOf(i)` as its
 * version list and was last seen at clock + i (so the highest i is the newest).
 */
const seedGroups = (file, n, versionsOf) => {
  const db = new DatabaseSync(file)
  db.exec('BEGIN')
  const insert = db.prepare(
    'INSERT INTO groups (id, kind, title, first_seen, last_seen, count, versions, announced, sample) VALUES (?, ?, ?, ?, ?, 1, ?, 0, ?)',
  )
  for (let i = 0; i < n; i++) {
    insert.run(
      i.toString(16).padStart(16, '0'),
      'crash',
      `Crash ${i}`,
      clock + i,
      clock + i,
      JSON.stringify(versionsOf(i)),
      JSON.stringify({ stack: 'x'.repeat(3900) }),
    )
  }
  db.exec('COMMIT')
  db.close()
}

/** Twenty versions of 64 characters each, distinct per group: the longest list a group keeps. */
const longVersions = (i) => Array.from({ length: 20 }, (_, v) => `${i}.${v}`.padEnd(64, 'x'))

describe('the group list fits the heap the collector runs with', () => {
  it('lists at most 500 of 20,000 groups with 20 long versions each, under a 40 MB heap, for the page and the job', async () => {
    const { spawnSync } = await import('node:child_process')
    const { openStore } = await import('./collector.mjs')
    const file = path.join(dir, 'many.db')
    openStore(file).close()
    seedGroups(file, 20_000, longVersions)
    const script = [
      'const { openStore, JOB_BATCH } = await import(process.argv[1])',
      'const { listPage } = await import(process.argv[3])',
      'const s = openStore(process.argv[2])',
      'const rows = s.groups(null)',
      'const page = listPage(rows, 20000)',
      'const job = s.groups(false, JOB_BATCH)',
      'console.log(JSON.stringify({ rows: rows.length, page: page.length, job: job.length }))',
      's.close()',
    ].join('; ')
    const child = spawnSync(
      process.execPath,
      [
        '--max-old-space-size=40',
        '--input-type=module',
        '-e',
        script,
        new URL('./collector.mjs', import.meta.url).href,
        file,
        new URL('./pages.mjs', import.meta.url).href,
      ],
      { encoding: 'utf8' },
    )
    expect(child.stderr).not.toMatch(/heap/i)
    expect(child.status).toBe(0)
    const shown = JSON.parse(child.stdout.trim())
    expect(shown.rows).toBe(500)
    expect(shown.job).toBe(200)
  })
})

describe('the group list is bounded in what it lists', () => {
  it('shows the 20 most recent versions of a group, however many the store holds', async () => {
    const { openStore } = await import('./collector.mjs')
    const file = path.join(dir, 'versions.db')
    openStore(file).close()
    seedGroups(file, 1, (i) => Array.from({ length: 25 }, (_, v) => `${i}.${v}`))
    const store = openStore(file)
    const [group] = store.groups(null)
    expect(group.versions).toHaveLength(20)
    expect(group.versions[0]).toBe('0.5')
    expect(group.versions[19]).toBe('0.24')
    store.close()
  })

  it('lists 500 of the most recently seen groups, and the page says how many are not shown', async () => {
    const { openStore } = await import('./collector.mjs')
    const { listPage } = await import('./pages.mjs')
    const file = path.join(dir, 'pages.db')
    openStore(file).close()
    seedGroups(file, 501, () => ['0.2.12'])
    const store = openStore(file)
    const rows = store.groups(null)
    expect(rows).toHaveLength(500)
    expect(rows[0].title).toBe('Crash 500')
    expect(rows.some((g) => g.title === 'Crash 0')).toBe(false)
    expect(listPage(rows, 501)).toContain('500 of 501 groups')
    expect(listPage(rows, 501)).toContain('1 not shown')
    store.close()
  })

  it("answers the board's job a batch of 200 new groups a pass, and the next 200 in the pass after", async () => {
    const file = path.join(dir, 'reports.db')
    seedGroups(file, 250, () => ['0.2.12'])
    const first = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(first).toHaveLength(200)
    expect(first[0].title).toBe('Crash 249')
    for (const g of first) {
      const mark = await fetch(`${base}/api/groups/${g.id}/announced`, { method: 'POST', headers: bearer })
      expect(mark.status).toBe(204)
    }
    const second = await (await fetch(`${base}/api/groups?announced=false`, { headers: bearer })).json()
    expect(second).toHaveLength(50)
  })
})

describe('each board keeps its own list of announced groups (R5)', () => {
  const BOARD_A = 'a1'.repeat(16)
  const BOARD_B = 'b2'.repeat(16)
  const listFor = async (query) => (await fetch(`${base}/api/groups?${query}`, { headers: bearer })).json()
  const markFor = (id, query = '') =>
    fetch(`${base}/api/groups/${id}/announced${query}`, { method: 'POST', headers: bearer })

  it('gives two board ids the same new group, and one board announcing it does not hide it from the other', async () => {
    await post(report())
    const [group] = await listFor(`announced=false&board=${BOARD_A}`)
    expect(group).toBeDefined()
    expect((await markFor(group.id, `?board=${BOARD_A}`)).status).toBe(204)
    expect(await listFor(`announced=false&board=${BOARD_A}`)).toEqual([])
    const forB = await listFor(`announced=false&board=${BOARD_B}`)
    expect(forB.map((g) => g.id)).toEqual([group.id])
    expect(forB[0].announced).toBe(false)
    expect((await markFor(group.id, `?board=${BOARD_B}`)).status).toBe(204)
    expect(await listFor(`announced=false&board=${BOARD_B}`)).toEqual([])
  })

  it('lists a board the groups it has announced, and not the groups another board announced', async () => {
    await post(report({ message: 'Crash: only A' }))
    await post(report({ message: 'Crash: only B' }))
    const groups = await listFor(`announced=false&board=${BOARD_A}`)
    const [a, b] = groups
    await markFor(a.id, `?board=${BOARD_A}`)
    await markFor(b.id, `?board=${BOARD_B}`)
    expect((await listFor(`announced=true&board=${BOARD_A}`)).map((g) => g.id)).toEqual([a.id])
    expect((await listFor(`announced=true&board=${BOARD_B}`)).map((g) => g.id)).toEqual([b.id])
  })

  it('keeps the single flag for a request with no board id, as before', async () => {
    await post(report())
    const [group] = await listFor('announced=false')
    expect((await markFor(group.id)).status).toBe(204)
    expect(await listFor('announced=false')).toEqual([])
    expect(await listFor('announced=false&board=')).toEqual([])
    expect((await listFor(`announced=false&board=${BOARD_A}`)).map((g) => g.id)).toEqual([group.id])
  })

  it('answers a board id that is not 32 lowercase hex characters with 400', async () => {
    expect((await fetch(`${base}/api/groups?announced=false&board=../x`, { headers: bearer })).status).toBe(
      400,
    )
    await post(report())
    const [group] = await listFor('announced=false')
    expect((await markFor(group.id, '?board=nope')).status).toBe(400)
  })

  it("answers a board's job 200 new groups a pass, and the rest in the next pass", async () => {
    seedGroups(path.join(dir, 'reports.db'), 250, () => ['0.2.12'])
    const first = await listFor(`announced=false&board=${BOARD_A}`)
    expect(first).toHaveLength(200)
    for (const g of first) expect((await markFor(g.id, `?board=${BOARD_A}`)).status).toBe(204)
    expect(await listFor(`announced=false&board=${BOARD_A}`)).toHaveLength(50)
    expect(await listFor(`announced=false&board=${BOARD_B}`)).toHaveLength(200)
  })

  it('forgets the marks of a group the store drops, as it forgets the group', async () => {
    const { openStore } = await import('./collector.mjs')
    const store = openStore(path.join(dir, 'evict.db'), { maxGroups: 1 })
    store.insert(report({ message: 'Crash: first' }), 1000)
    const [first] = store.groups(false, 500, BOARD_A)
    store.markAnnounced(first.id, BOARD_A)
    store.insert(report({ message: 'Crash: second' }), 2000)
    store.insert(report({ message: 'Crash: first' }), 3000)
    expect(store.groups(false, 500, BOARD_A).map((g) => g.id)).toEqual([first.id])
    store.close()
  })
})

describe('the store keeps at most a bounded number of groups', () => {
  it('drops the least recently seen group when a new one would pass the bound', async () => {
    const { openStore } = await import('./collector.mjs')
    const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bound-')), 'r.db'), {
      maxGroups: 3,
    })
    const words = ['alpha', 'beta', 'gamma', 'delta']
    for (let i = 0; i < 4; i++) {
      store.insert(JSON.parse(JSON.stringify(report({ message: `${words[i]} failed here` }))), clock + i)
    }
    const titles = store.groups(null).map((g) => g.title)
    expect(titles).toHaveLength(3)
    expect(titles.some((t) => t.includes('alpha'))).toBe(false)
    expect(titles.some((t) => t.includes('delta'))).toBe(true)
    store.close()
  })
})

describe('the groups the Bug Found job reads are the crash groups still waiting for a ticket (R6)', () => {
  it('lists no bug report group, so newer bug report groups never push a crash group out of the limit', async () => {
    const { openStore } = await import('./collector.mjs')
    const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kind-')), 'r.db'))
    store.insert(report({ message: 'old crash' }), 1000)
    for (const [i, word] of ['alpha', 'beta', 'gamma'].entries()) {
      store.insert(report({ kind: 'bug', message: `It froze ${word}`, title: `It froze ${word}` }), 2000 + i)
    }
    expect(store.groups(false, 2).map((g) => g.kind)).toEqual(['crash'])
    expect(store.groups(false).map((g) => g.title)).toEqual(['Crash: old crash'])
    expect(store.groups(null)).toHaveLength(4)
    store.close()
  })
})

describe('the group page wraps a long unbroken title at a phone width', () => {
  it('lets the h1 break an unbroken run, so the page does not scroll sideways', async () => {
    const { detailPage } = await import('./pages.mjs')
    const title = 'x'.repeat(120)
    const html = detailPage({
      title,
      kind: 'crash',
      count: 1,
      firstSeen: '2026-12-13',
      lastSeen: '2026-12-13',
      versions: ['0.2.12'],
      announced: false,
      sample: { os: 'linux', glibc: null, mode: 'local' },
    })
    expect(html).toMatch(/h1 \{[^}]*overflow-wrap: anywhere/)
    expect(html).toContain(`<h1>${title}</h1>`)
  })
})

describe('the group page wraps a long unbroken detail value at a phone width', () => {
  it('lets the facts list break an unbroken OS value, so the page does not scroll sideways', async () => {
    const { detailPage } = await import('./pages.mjs')
    const html = detailPage({
      title: 'Crash: boom',
      kind: 'crash',
      count: 1,
      firstSeen: '2026-12-13',
      lastSeen: '2026-12-13',
      versions: ['0.2.12'],
      announced: false,
      sample: { os: 'o'.repeat(80), glibc: null, mode: 'local' },
    })
    expect(html).toMatch(/\.meta \{[^}]*overflow-wrap: anywhere/)
  })
})
