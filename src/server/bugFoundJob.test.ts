import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-bug-found-'))
process.env.DATA_DIR = tmp

const COLLECTOR = 'https://reports.example.com'
const TOKEN = 'b'.repeat(40)

let dbm: typeof import('#/db')
let features: typeof import('./features')
let stages: typeof import('./stages')
let job: typeof import('./bugFoundJob')
let bugReports: typeof import('./bugReports')
let config: typeof import('./config').config

/**
 * A fake collector: its groups, and the answers to the announce calls. As the collector answers, the list has no
 * sample; a group's sample comes from its own read, `GET /api/groups/<id>`.
 */
function collector(opts: { groups: unknown[]; announce?: number[]; down?: boolean }) {
  const calls: { method: string; url: string; auth: string | null }[] = []
  let announce = 0
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url)
    const { pathname, searchParams } = new URL(href)
    const method = init?.method ?? 'GET'
    calls.push({
      method,
      url: href,
      auth: new Headers(init?.headers).get('authorization'),
    })
    if (opts.down) throw new TypeError('fetch failed')
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    if (pathname === '/api/groups' && searchParams.get('announced') === 'false')
      return json((opts.groups as { sample?: unknown }[]).map(({ sample: _sample, ...rest }) => rest))
    const one = /\/api\/groups\/([0-9a-f]{16})$/.exec(pathname)
    if (one && method === 'GET') {
      const found = (opts.groups as { id: string }[]).find((g) => g.id === one[1])
      return found ? json(found) : new Response(null, { status: 404 })
    }
    if (pathname.endsWith('/announced')) {
      const status = opts.announce?.[announce++] ?? 204
      return new Response(null, { status })
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch
  return { calls, fetchImpl }
}

/**
 * A fake collector two boards share: each board's announcements are its own, by the `board` its requests name, so
 * one board's announce hides the group from that board only.
 */
function sharedCollector(groups: { id: string; title: string }[]) {
  const marks = new Set<string>()
  const calls: { method: string; url: string }[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url))
    const method = init?.method ?? 'GET'
    calls.push({ method, url: String(url) })
    const board = searchParams.get('board') ?? ''
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    if (pathname === '/api/groups' && searchParams.get('announced') === 'false')
      return json(
        groups
          .filter((g) => !marks.has(`${board}|${g.id}`))
          .map((g) => {
            const { sample: _sample, ...listed } = group(g) as { sample?: unknown }
            return listed
          }),
      )
    const one = /\/api\/groups\/([0-9a-f]{16})$/.exec(pathname)
    if (one && method === 'GET') {
      const found = groups.find((g) => g.id === one[1])
      return found ? json(group(found)) : new Response(null, { status: 404 })
    }
    const mark = /\/api\/groups\/([0-9a-f]{16})\/announced$/.exec(pathname)
    if (mark && method === 'POST') {
      marks.add(`${board}|${mark[1]}`)
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const group = (over: Record<string, unknown> = {}) => ({
  id: '0123456789abcdef',
  kind: 'crash',
  title: 'Crash: GLIBC_2.33 not found',
  count: 3,
  firstSeen: '2026-12-10T08:00:00.000Z',
  lastSeen: '2026-12-12T09:30:00.000Z',
  versions: ['0.2.11', '0.2.12'],
  announced: false,
  sample: {
    kind: 'crash',
    message: 'Crash: GLIBC_2.33 not found',
    stack: 'Error: GLIBC_2.33 not found\n    at start (/home/alice/app/server.mjs:4:2)',
    os: 'linux 6.8.0',
    glibc: '2.31',
    mode: 'local',
  },
  ...over,
})

let pid = 0
beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  stages = await import('./stages')
  job = await import('./bugFoundJob')
  bugReports = await import('./bugReports')
  config = (await import('./config')).config
  ;(await import('./actors')).noteActor('human', 'human')
  pid = dbm.db.insert(dbm.schema.projects).values({ name: 'bug-found' }).returning().get().id
  dbm.db.insert(dbm.schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/bug-found' }).run()
  stages.createStage(pid, { name: 'Bug Found', kind: 'active' }, 'human')
})

beforeEach(() => {
  fs.rmSync(path.join(tmp, 'reports'), { recursive: true, force: true })
  process.env.REPORTS_URL = COLLECTOR
  process.env.REPORTS_TOKEN = TOKEN
  bugReports.setReportsEnabled(true)
})

/** The tickets of the project in the Bug Found stage, by title. */
const bugFoundTickets = () =>
  features
    .listTickets(pid)
    .filter((t) => t.status === 'bug_found')
    .map((t) => t.title)

describe('the Bug Found job', () => {
  it('does nothing while the switch is off', async () => {
    bugReports.setReportsEnabled(false)
    const { calls, fetchImpl } = collector({ groups: [group()] })
    const run = await job.runBugFound({ fetch: fetchImpl })
    expect(run.state).toBe('off')
    expect(calls).toHaveLength(0)
  })

  it('does nothing when the collector or its token is not configured', async () => {
    delete process.env.REPORTS_URL
    expect((await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })).state).toBe('unconfigured')
    process.env.REPORTS_URL = COLLECTOR
    delete process.env.REPORTS_TOKEN
    expect((await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })).state).toBe('unconfigured')
    process.env.REPORTS_TOKEN = TOKEN
  })

  it('makes one ticket per new group in Bug Found, tagged Bug, and marks it announced', async () => {
    const { calls, fetchImpl } = collector({ groups: [group()] })
    const run = await job.runBugFound({ fetch: fetchImpl })
    expect(run).toMatchObject({ state: 'done', created: 1, announced: 1 })
    expect(calls.find((c) => c.url.includes('/api/groups?announced=false'))?.auth).toBe(`Bearer ${TOKEN}`)
    expect(calls.find((c) => c.method === 'POST')?.url).toMatch(
      new RegExp(`^${COLLECTOR}/api/groups/0123456789abcdef/announced\\?board=[0-9a-f]{32}$`),
    )
    expect(bugFoundTickets()).toContain('Crash: GLIBC_2.33 not found')
    const ticket = features.listTickets(pid).find((t) => t.title === 'Crash: GLIBC_2.33 not found')!
    expect(features.getTicket(ticket.id).tags).toEqual(['Bug'])
    expect(features.getTicket(ticket.id).status).toBe('bug_found')
  })

  it('puts the count, the versions, the system and a scrubbed stack in the body', async () => {
    const { fetchImpl } = collector({ groups: [group({ id: 'aaaaaaaaaaaaaaaa', title: 'Crash: other' })] })
    await job.runBugFound({ fetch: fetchImpl })
    const ticket = features.listTickets(pid).find((t) => t.title === 'Crash: other')!
    const body = features.getTicket(ticket.id).body ?? ''
    expect(body).toContain('3 reports')
    expect(body).toContain('0.2.11, 0.2.12')
    expect(body).toContain('glibc 2.31')
    expect(body).toContain('at start (~/app/server.mjs:4:2)')
    expect(body).not.toContain('alice')
  })

  it('does not make a second ticket for a group it made one for, even when the announce failed', async () => {
    const id = 'bbbbbbbbbbbbbbbb'
    const first = await job.runBugFound({
      fetch: collector({ groups: [group({ id, title: 'Crash: once' })], announce: [500] }).fetchImpl,
    })
    expect(first).toMatchObject({ state: 'done', created: 1, announced: 0 })
    const second = await job.runBugFound({
      fetch: collector({ groups: [group({ id, title: 'Crash: once' })] }).fetchImpl,
    })
    expect(second).toMatchObject({ created: 0, announced: 1 })
    expect(bugFoundTickets().filter((t) => t === 'Crash: once')).toHaveLength(1)
  })

  it('keeps going without throwing when the collector cannot be reached', async () => {
    const run = await job.runBugFound({ fetch: collector({ groups: [], down: true }).fetchImpl })
    expect(run.state).toBe('unreachable')
    expect(run.error).toMatch(/unreachable|could not/i)
  })

  it("reads a new group's sample by its own request, and never reads the list with samples", async () => {
    const { calls, fetchImpl } = collector({
      groups: [group({ id: 'cccccccccccccccc', title: 'Crash: own' })],
    })
    await job.runBugFound({ fetch: fetchImpl })
    expect(calls.map((c) => c.url)).toContain(`${COLLECTOR}/api/groups/cccccccccccccccc`)
    const ticket = features.listTickets(pid).find((t) => t.title === 'Crash: own')!
    expect(features.getTicket(ticket.id).body).toContain('at start (~/app/server.mjs:4:2)')
  })

  it('stops the pass, makes no ticket, when the list of groups made into tickets cannot be read', async () => {
    fs.mkdirSync(path.join(tmp, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'reports', 'ticketed.json'), '["dddddddddddddddd"')
    const before = bugFoundTickets().length
    const run = await job.runBugFound({
      fetch: collector({ groups: [group({ id: 'eeeeeeeeeeeeeeee', title: 'Crash: unreadable' })] }).fetchImpl,
    })
    expect(run.state).toBe('failed')
    expect(bugFoundTickets()).toHaveLength(before)
    expect(bugFoundTickets()).not.toContain('Crash: unreadable')
  })
})

describe('the Bug Found job makes at most 20 tickets a day, and says what they are', () => {
  it('leaves the rest for the next day, and says in each ticket that its text came from the public and is untrusted', async () => {
    // The tickets this file made earlier are moved out of the last day, so the count starts at none.
    dbm.db
      .update(dbm.schema.tickets)
      .set({ createdAt: '2000-01-01T00:00:00.000Z' })
      .where(eq(dbm.schema.tickets.createdBy, 'reports'))
      .run()
    const groups = Array.from({ length: 21 }, (_, i) =>
      group({ id: (0x2000 + i).toString(16).padStart(16, '0'), title: `Bulk ${i}` }),
    )
    const first = await job.runBugFound({ fetch: collector({ groups }).fetchImpl })
    expect(first).toMatchObject({ state: 'done', created: 20 })
    const second = await job.runBugFound({ fetch: collector({ groups }).fetchImpl })
    expect(second).toMatchObject({ state: 'done', created: 0 })
    dbm.db
      .update(dbm.schema.tickets)
      .set({ createdAt: '2000-01-01T00:00:00.000Z' })
      .where(eq(dbm.schema.tickets.createdBy, 'reports'))
      .run()
    const third = await job.runBugFound({ fetch: collector({ groups }).fetchImpl })
    expect(third).toMatchObject({ state: 'done', created: 1 })
    const ticket = features.listTickets(pid).find((t) => t.title === 'Bulk 0')!
    expect(features.getTicket(ticket.id).body).toMatch(/public collector/i)
    expect(features.getTicket(ticket.id).body).toMatch(/untrusted/i)
  })
})

describe('the Bug Found job timer', () => {
  it('logs the error of a pass that fails, so a broken list of tickets is seen', async () => {
    fs.mkdirSync(path.join(tmp, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'reports', 'ticketed.json'), '["dddddddddddddddd"')
    vi.useFakeTimers()
    const errors: unknown[][] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args)
    })
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      if (String(url).includes('/api/groups?announced=false'))
        return new Response(JSON.stringify([group({ id: 'ffffffffffffffff' })]), {
          headers: { 'content-type': 'application/json' },
        })
      return new Response(JSON.stringify(group({ id: 'ffffffffffffffff' })), {
        headers: { 'content-type': 'application/json' },
      })
    })
    try {
      const stop = job.startBugFoundJob()
      await vi.advanceTimersByTimeAsync(60_000)
      stop()
      expect(errors.some((args) => String(args[0]).includes('bug found job'))).toBe(true)
    } finally {
      spy.mockRestore()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('started again in the same process, as a reload of vite dev does, takes over from the first', async () => {
    vi.useFakeTimers()
    let listCalls = 0
    let answer = () => {}
    vi.stubGlobal('fetch', (url: string | URL | Request) => {
      if (!String(url).includes('/api/groups?announced=false')) return Promise.reject(new Error('down'))
      listCalls++
      return new Promise<Response>((resolve) => (answer = () => resolve(Response.json([]))))
    })
    try {
      // Nobody calls the first one's stop: a reload runs the plugins again without closing the old app.
      job.startBugFoundJob()
      await vi.advanceTimersByTimeAsync(300)
      let stop = job.startBugFoundJob()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(listCalls).toBe(1)
      // Started again while that pass still waits on the collector: no second pass beside it.
      stop = job.startBugFoundJob()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(listCalls).toBe(1)
      answer()
      await vi.advanceTimersByTimeAsync(job.BUG_FOUND_EVERY_MS)
      expect(listCalls).toBe(2)
      answer()
      await vi.advanceTimersByTimeAsync(0)
      stop()
      await vi.advanceTimersByTimeAsync(2 * job.BUG_FOUND_EVERY_MS)
      expect(listCalls).toBe(2)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('does not start a second pass while the first still waits on the collector', async () => {
    vi.useFakeTimers()
    let listCalls = 0
    vi.stubGlobal('fetch', (url: string | URL | Request) => {
      if (String(url).includes('/api/groups?announced=false')) listCalls++
      return new Promise<Response>(() => {})
    })
    try {
      const stop = job.startBugFoundJob()
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.advanceTimersByTimeAsync(2 * job.BUG_FOUND_EVERY_MS + 1)
      expect(listCalls).toBe(1)
      stop()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('a Report a bug the collector did not take waits for a pass that can send it', () => {
  it('is sent by a pass with no new groups, once reports are on and the collector is set up', async () => {
    const T = Date.now()
    const refuses = (async () => new Response(null, { status: 503 })) as typeof fetch
    const queued = await bugReports.sendBugReport(
      { message: 'queued-words-marker' },
      { fetch: refuses, now: T },
    )
    expect(queued.state).toBe('queued')
    const posted: string[] = []
    const { fetchImpl: collectorFetch } = collector({ groups: [] })
    const accepts = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/reports')) {
        posted.push(String(init?.body))
        return new Response(null, { status: 202 })
      }
      return collectorFetch(url, init)
    }) as typeof fetch
    // A minute of backoff has passed (the refused send waited for it), and no group is new.
    await job.runBugFound({ fetch: accepts, now: T + 2 * 60 * 60 * 1000 })
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('queued-words-marker')
  })

  it('says in the dialog that it is sent once reports are on and the collector is set up', async () => {
    const en = JSON.parse(fs.readFileSync(new URL('../i18n/locales/en.json', import.meta.url), 'utf8'))
    const text: string = en.settings.board.reports.queued
    expect(text).toContain('once reports are on')
    expect(text).toContain('the collector is set up')
  })
})

describe('a board has its own id at the collector, so boards that share one collector each make their tickets (R5)', () => {
  const GROUP = 'a1a1a1a1a1a1a1a1'
  const idFile = (dir: string) => path.join(dir, 'reports', 'board-id')
  // The file is JSON: the id, the data folder it was made for and the host it was made on.
  const readId = (dir: string) => (JSON.parse(fs.readFileSync(idFile(dir), 'utf8')) as { id: string }).id

  it('two boards on one collector each make a ticket for the same new group', async () => {
    const boardA = config.dataDir
    const boardB = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-board-b-'))
    const shared = sharedCollector([{ id: GROUP, title: 'Crash: on both boards' }])
    try {
      expect(await job.runBugFound({ fetch: shared.fetchImpl })).toMatchObject({
        state: 'done',
        created: 1,
        announced: 1,
      })
      config.dataDir = boardB
      bugReports.setReportsEnabled(true)
      expect(await job.runBugFound({ fetch: shared.fetchImpl })).toMatchObject({
        state: 'done',
        created: 1,
        announced: 1,
      })
      const ids = [readId(boardA), readId(boardB)]
      expect(ids[0]).toMatch(/^[0-9a-f]{32}$/)
      expect(ids[1]).toMatch(/^[0-9a-f]{32}$/)
      expect(ids[0]).not.toBe(ids[1])
    } finally {
      config.dataDir = boardA
      fs.rmSync(boardB, { recursive: true, force: true })
    }
    expect(bugFoundTickets().filter((t) => t === 'Crash: on both boards')).toHaveLength(2)
  })

  it('is made once, kept in the data folder, and sent with the list and with each announce', async () => {
    const { calls, fetchImpl } = collector({ groups: [group({ id: GROUP, title: 'Crash: own id' })] })
    expect((await job.runBugFound({ fetch: fetchImpl })).state).toBe('done')
    const id = readId(config.dataDir)
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(calls.find((c) => c.url.includes('/api/groups?announced=false'))?.url).toContain(`board=${id}`)
    expect(calls.find((c) => c.method === 'POST')?.url).toBe(
      `${COLLECTOR}/api/groups/${GROUP}/announced?board=${id}`,
    )
    await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
    expect(readId(config.dataDir)).toBe(id)
  })

  it('gives a copied data folder its own id, and the folder that made the id keeps it (R4)', async () => {
    const boardA = config.dataDir
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-copy-'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const idA = readId(boardA)
      expect(idA).toMatch(/^[0-9a-f]{32}$/)
      // A whole-folder copy of the data folder carries A's id file, which names A's folder.
      fs.cpSync(path.join(boardA, 'reports'), path.join(copy, 'reports'), { recursive: true })
      config.dataDir = copy
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const idCopy = readId(copy)
      expect(idCopy).toMatch(/^[0-9a-f]{32}$/)
      expect(idCopy).not.toBe(idA)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(1)
      // The copy keeps its new id on the next pass, with no further line.
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      expect(readId(copy)).toBe(idCopy)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(1)
      config.dataDir = boardA
      expect(readId(boardA)).toBe(idA)
    } finally {
      config.dataDir = boardA
      log.mockRestore()
      fs.rmSync(copy, { recursive: true, force: true })
    }
  })

  it('gives a data folder whose id file was made on another host a new id, and keeps its id on the same host (R2)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-host-'))
    const boardA = config.dataDir
    const hostname = vi.spyOn(os, 'hostname').mockReturnValue('host-a')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      config.dataDir = dir
      bugReports.setReportsEnabled(true)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const idA = readId(dir)
      expect(idA).toMatch(/^[0-9a-f]{32}$/)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      expect(readId(dir)).toBe(idA)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(0)
      // The same folder, at the same path, on another machine: its id file was made on host-a.
      hostname.mockReturnValue('host-b')
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const idB = readId(dir)
      expect(idB).toMatch(/^[0-9a-f]{32}$/)
      expect(idB).not.toBe(idA)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(1)
    } finally {
      config.dataDir = boardA
      hostname.mockRestore()
      log.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the id of a data folder whose path ends in a space, pass after pass (R3)', async () => {
    const dir = `${fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-space-'))} `
    fs.mkdirSync(dir, { recursive: true })
    const boardA = config.dataDir
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      config.dataDir = dir
      bugReports.setReportsEnabled(true)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const id = readId(dir)
      expect(id).toMatch(/^[0-9a-f]{32}$/)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      expect(readId(dir)).toBe(id)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(0)
    } finally {
      config.dataDir = boardA
      log.mockRestore()
      fs.rmSync(dir.trimEnd(), { recursive: true, force: true })
    }
  })

  it('replaces a legacy id file that holds a bare id with a new id, once, with one log line', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-legacy-'))
    const boardA = config.dataDir
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      config.dataDir = dir
      bugReports.setReportsEnabled(true)
      fs.mkdirSync(path.join(dir, 'reports'), { recursive: true })
      fs.writeFileSync(idFile(dir), `${GROUP}${GROUP}\n`)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      const id = readId(dir)
      expect(id).not.toBe(`${GROUP}${GROUP}`)
      expect(id).toMatch(/^[0-9a-f]{32}$/)
      expect(log.mock.calls.filter((c) => String(c[0]).includes('board id'))).toHaveLength(1)
      await job.runBugFound({ fetch: collector({ groups: [] }).fetchImpl })
      expect(readId(dir)).toBe(id)
    } finally {
      config.dataDir = boardA
      log.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops the pass when the id file is the old two-line form, which is not JSON', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-two-line-'))
    const boardA = config.dataDir
    try {
      config.dataDir = dir
      bugReports.setReportsEnabled(true)
      fs.mkdirSync(path.join(dir, 'reports'), { recursive: true })
      fs.writeFileSync(idFile(dir), `${GROUP}${GROUP}\n${dir}\n`)
      const { calls, fetchImpl } = collector({
        groups: [group({ id: 'b2b2b2b2b2b2b2b2', title: 'Crash: two lines' })],
      })
      expect(await job.runBugFound({ fetch: fetchImpl })).toMatchObject({ state: 'failed' })
      expect(calls).toHaveLength(0)
    } finally {
      config.dataDir = boardA
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops the pass, asks the collector for nothing, when the board id file holds no board id', async () => {
    fs.mkdirSync(path.join(tmp, 'reports'), { recursive: true })
    fs.writeFileSync(idFile(tmp), 'not-a-board-id\n')
    const before = bugFoundTickets().length
    const { calls, fetchImpl } = collector({
      groups: [group({ id: 'b1b1b1b1b1b1b1b1', title: 'Crash: no id' })],
    })
    const run = await job.runBugFound({ fetch: fetchImpl })
    expect(run.state).toBe('failed')
    expect(calls.filter((c) => c.url.includes('/api/groups'))).toHaveLength(0)
    expect(bugFoundTickets()).toHaveLength(before)
  })
})

describe('the Bug Found job makes tickets for crash groups only (R6)', () => {
  it('makes no ticket and no announce for a bug report group, and still makes one for a crash group', async () => {
    const { calls, fetchImpl } = collector({
      groups: [
        group({ id: 'bbbbbbbbbbbbbbbb', kind: 'bug', title: 'Bug report: It froze when I saved' }),
        group({ id: 'cccccccccccccccc', title: 'Crash: only crash' }),
      ],
    })
    const run = await job.runBugFound({ fetch: fetchImpl })
    expect(run).toMatchObject({ state: 'done', created: 1 })
    expect(bugFoundTickets()).toContain('Crash: only crash')
    expect(bugFoundTickets()).not.toContain('Bug report: It froze when I saved')
    expect(calls.some((c) => c.url.includes('bbbbbbbbbbbbbbbb'))).toBe(false)
  })
})

describe('the Bug Found ticket body carries the title a sender typed, and says what its reports are (R7, R9)', () => {
  it('puts the scrubbed title a sender gave in the body, and leaves the ticket title as the group title (R7)', async () => {
    const { fetchImpl } = collector({
      groups: [
        group({
          id: 'dddddddddddddddd',
          title: 'Crash: typed title case',
          sample: { ...(group().sample as object), title: 'Login broken for jane@example.org' },
        }),
      ],
    })
    await job.runBugFound({ fetch: fetchImpl })
    const ticket = features.listTickets(pid).find((t) => t.title === 'Crash: typed title case')!
    expect(ticket.title).toBe('Crash: typed title case')
    expect(features.getTicket(ticket.id).body ?? '').toContain(
      'Title given by the sender: Login broken for [email]',
    )
  })

  it('says a bug report was sent by the person on purpose, and not that it came from people who turned reports on (R9)', () => {
    const body = job.bodyOf(group({ kind: 'bug', count: 1 }))
    expect(body).toContain('1 bug report the person chose to send.')
    expect(body).not.toContain('turned reports on')
  })

  it('says a crash group came from people who turned reports on', () => {
    expect(job.bodyOf(group({ count: 3 }))).toContain('3 reports from people who turned reports on.')
  })
})
