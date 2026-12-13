import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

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

/** A fake collector: its groups, and the answers to the announce calls. */
function collector(opts: { groups: unknown[]; announce?: number[]; down?: boolean }) {
  const calls: { method: string; url: string; auth: string | null }[] = []
  let announce = 0
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url)
    const method = init?.method ?? 'GET'
    calls.push({
      method,
      url: href,
      auth: new Headers(init?.headers).get('authorization'),
    })
    if (opts.down) throw new TypeError('fetch failed')
    if (href.endsWith('/api/groups?announced=false'))
      return new Response(JSON.stringify(opts.groups), { headers: { 'content-type': 'application/json' } })
    if (href.endsWith('/announced')) {
      const status = opts.announce?.[announce++] ?? 204
      return new Response(null, { status })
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
    expect(calls.find((c) => c.url.endsWith('/api/groups?announced=false'))?.auth).toBe(`Bearer ${TOKEN}`)
    expect(calls.find((c) => c.method === 'POST')?.url).toBe(
      `${COLLECTOR}/api/groups/0123456789abcdef/announced`,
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
})
