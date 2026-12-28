import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GALLERY_SORTS } from '#/lib/fileKinds'
import { defaultLayout } from '#/lib/layout'
import type { NavPage } from '#/lib/scopePages'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-scope-'))
process.env.DATA_DIR = path.join(tmp, 'data')

let dbm: typeof import('#/db')
let features: typeof import('./features')
let handle: (request: Request) => Promise<Response>
/** Two projects that show every page, and one that hides the pages below. */
let a: number
let b: number
let hidden: number
const HIDDEN: NavPage[] = [
  'nav.prs',
  'nav.roadmap',
  'nav.previews',
  'nav.gallery',
  'nav.cleanup',
  'nav.daily',
]

const db = () => dbm.db
const s = () => dbm.schema

beforeAll(async () => {
  dbm = await import('#/db')
  features = await import('./features')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`. A bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? 'claude' : 'enrique'),
  )
  handle = (request) => guarded({ request })
  a = newProject('Alpha')
  b = newProject('beta')
  hidden = newProject('Hides')
  db()
    .update(s().projects)
    .set({ layout: defaultLayout().map((it) => ({ ...it, hidden: HIDDEN.includes(it.id as NavPage) })) })
    .where(eq(s().projects.id, hidden))
    .run()
})

/** A project, with a repo (whose checkout is not there) unless the test gives it its own. */
function newProject(name: string, opts: { repo?: boolean } = {}) {
  const { id } = db().insert(s().projects).values({ name }).returning().get()
  if (opts.repo !== false)
    db()
      .insert(s().repos)
      .values({ projectId: id, name: 'r', repoPath: path.join(tmp, `none-${id}`), baseBranch: 'main' })
      .run()
  return id
}
const drop = (id: number) => db().delete(s().projects).where(eq(s().projects.id, id)).run()
const ticket = (
  projectId: number,
  title: string,
  more: Partial<Parameters<typeof features.createTicket>[1]> = {},
) => features.createTicket(projectId, { title, ...more }, 'claude')
const touch = (id: number, updatedAt: string, rank: number | null = null) =>
  db().update(s().tickets).set({ updatedAt, rank }).where(eq(s().tickets.id, id)).run()

async function call(
  pathname: string,
  opts: { as?: 'agent' | 'human'; method?: string; body?: unknown } = {},
) {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}
const ids = (rows: { id: number }[]) => rows.map((r) => r.id)
const named = (...of: [number, string][]) => of.map(([id, name]) => ({ id, name }))

/** Every read that takes a scope, by the page that hides it (none: always shown). */
const READS: [string, NavPage | null][] = [
  ['/api/projects/:scope', null],
  ['/api/projects/:scope/tickets', null],
  ['/api/projects/:scope/push', null],
  ['/api/projects/:scope/jobs', null],
  ['/api/projects/:scope/notifications', null],
  ['/api/projects/:scope/prs', 'nav.prs'],
  ['/api/projects/:scope/roadmap', 'nav.roadmap'],
  ['/api/projects/:scope/previews', 'nav.previews'],
  ['/api/projects/:scope/gallery', 'nav.gallery'],
  ['/api/projects/:scope/cleanup', 'nav.cleanup'],
  ['/api/daily?projectId=:scope', 'nav.daily'],
]
/** The two that answer with no list of projects of their own. */
const OTHERS = ['/api/projects/:scope/tags', '/api/summary?projectId=:scope']
const at = (route: string, scope: string | number) => route.replace(':scope', String(scope))

describe('which projects a read answers for', () => {
  it.each(READS)('%s names them by name, and the ones that hide it', async (route, page) => {
    const { status, body } = await call(at(route, `${hidden},${b},${a},${b}`))
    expect(status).toBe(200)
    expect(body.errors).toEqual([])
    expect(body.leftOut).toEqual(page ? named([hidden, 'Hides']) : [])
    expect(body.projects).toHaveLength(page ? 2 : 3)
    expect(new Set(ids(body.projects))).toEqual(new Set(page ? [a, b] : [a, b, hidden]))
  })

  it.each(READS)('%s of all has every project', async (route, page) => {
    const { body } = await call(at(route, 'all'))
    expect(new Set(ids([...body.projects, ...body.leftOut]))).toEqual(new Set([a, b, hidden]))
    expect(ids(body.leftOut)).toEqual(page ? [hidden] : [])
  })

  it.each(READS.filter(([, page]) => page))('%s shows them all when all hide it', async (route) => {
    const also = newProject('Hides too')
    const layout = db().select().from(s().projects).where(eq(s().projects.id, hidden)).get()!.layout
    db().update(s().projects).set({ layout }).where(eq(s().projects.id, also)).run()
    const { body } = await call(at(route, `${hidden},${also}`))
    expect(ids(body.projects)).toEqual([hidden, also])
    expect(body.leftOut).toEqual([])
    drop(also)
  })

  it.each([...READS.map(([route]) => route), ...OTHERS])(
    '%s drops a project that is gone, and is a 404 when none is left',
    async (route) => {
      const gone = newProject('Gone')
      drop(gone)
      expect((await call(at(route, `${a},${gone}`))).status).toBe(200)
      expect(await call(at(route, `${gone},${gone + 1}`))).toEqual({
        status: 404,
        body: { error: 'projects not found' },
      })
      // One project's daily log never asked whether the project is there: it is empty.
      if (!route.includes('daily'))
        expect(await call(at(route, gone))).toEqual({ status: 404, body: { error: 'project not found' } })
    },
  )

  it.each([...READS.map(([route]) => route), ...OTHERS])('%s refuses what is no scope', async (route) => {
    for (const odd of ['0', '-3', 'x', `all,${a}`, `${a},`, `${a},x`, 'ALL', '1.5'])
      expect((await call(at(route, odd))).status, odd).toBe(400)
  })

  it('reads a list in any order, with repeats and an encoded comma', async () => {
    for (const scope of [`${b},${a}`, `${a},${b},${a}`, `${a}%2C${b}`])
      expect(ids((await call(`/api/projects/${scope}/tickets`)).body.projects)).toEqual([a, b])
    // The same project twice is that project, whose answer is the bare list.
    expect((await call(`/api/projects/${a},${a}/tickets`)).body).toBeInstanceOf(Array)
  })
})

describe('what is one project’s', () => {
  it('answers no write for a scope: 400, before anything is written', async () => {
    const source = fs.readFileSync(path.resolve('src/server/api.ts'), 'utf8')
    const routes = [...source.matchAll(/^api\.(post|put|patch|delete)\('(\/api\/projects\/:id[^']*)'/gm)]
      .map((m) => ({ method: m[1]!.toUpperCase(), route: m[2]! }))
      .filter((r) => !/previews\/stop$|tickets\/archive$/.test(r.route))
    expect(routes.length).toBeGreaterThan(40)
    // A body every one of them reads past, so what refuses is the project.
    const body = {
      title: 't', name: 'n', body: 'b', label: 'l', reason: 'r', request: 'r', color: 'gray', from: 'standard',
      kind: 'open', period: '2026-01-05', prompt: 'p', instructions: 'x', preset: 'standard', tags: {}, ids: [1],
      ticketIds: [1], items: [{ ticketId: 1, branch: 'x', kind: 'local', sha: 'a'.repeat(40) }], path: '/x',
      prNumber: 1, sha: 'abcdef1', verdict: 'ok', summaryMd: '', fixedIn: null, state: 'succeeded', agent: 'hunt',
      template: null, enabled: true, sections: { brief: 'b' }, ticketId: 1,
    } // prettier-ignore
    const rows = () =>
      db().get(sql`select (select count(*) from projects) p, (select count(*) from tickets) t,
        (select count(*) from stages) s, (select count(*) from activity) a, (select count(*) from agents) g,
        (select count(*) from project_notes) n, (select group_concat(instructions) from projects) i`)
    const before = rows()
    for (const { method, route } of routes)
      for (const scope of ['all', `${a},${b}`])
        for (const as of ['human', 'agent'] as const) {
          const url = route
            .replace(':id', scope)
            .replace(/:preset/, 'standard')
            .replace(/:\w+/g, '1')
          const { status } = await call(url, { method, body, as })
          // 403 where the caller may not write there at all, whichever project it names.
          expect([400, 403], `${method} ${url} as ${as}`).toContain(status)
          if (as === 'human' && !/archive-request|agent-cards/.test(route))
            expect(status, `${method} ${url}`).toBe(400)
        }
    expect(rows()).toEqual(before)
  })

  it('answers a read of one project as before: the bare list, without the combined head', async () => {
    for (const route of ['tickets', 'roadmap', 'jobs', 'prs'])
      expect((await call(`/api/projects/${a}/${route}`)).body, route).toBeInstanceOf(Array)
    for (const route of ['previews', 'gallery', 'cleanup', 'push', 'tags']) {
      const { body } = await call(`/api/projects/${a}/${route}`)
      for (const key of ['projects', 'leftOut', 'errors']) expect(body, route).not.toHaveProperty(key)
    }
    expect((await call(`/api/projects/${a}`)).body).toMatchObject({ id: a, name: 'Alpha', notes: [] })
    expect((await call(`/api/daily?projectId=${a}`)).body).not.toHaveProperty('reports')
    // A page one project hides still opens by its link.
    expect((await call(`/api/projects/${hidden}/roadmap`)).status).toBe(200)
  })
})

describe('the tickets of several projects', () => {
  let one: number
  let two: number
  const read = async (query = '') => (await call(`/api/projects/${one},${two}/tickets${query}`)).body
  const t: Record<string, number> = {}
  beforeAll(async () => {
    one = newProject('T one')
    two = newProject('T two')
    // The other's stages have the same keys under other meanings.
    const { listStages, createStage } = await import('./stages')
    listStages(two)
    db().update(s().stages).set({ name: 'Waiting', kind: 'blocked' })
      .where(sql`project_id = ${two} and key = 'todo'`).run() // prettier-ignore
    createStage(two, { name: 'Only here', kind: 'open' }, 'enrique')
    db()
      .insert(s().agents)
      .values({ projectId: two, name: 'Builder', instructions: '', createdBy: 'enrique' })
      .run()
    t.a1 = ticket(one, 'zebra one', { status: 'todo', tags: ['Bug'], assignee: 'builder' }).id
    t.a2 = ticket(one, 'second', { status: 'todo', body: 'a zebra in the text' }).id
    t.b1 = ticket(two, 'other zebra', { status: 'todo', tags: ['bug'], assignee: 'BUILDER' }).id
    t.b2 = ticket(two, 'fourth', { status: 'in_progress' }).id
    t.lane = ticket(two, 'a lane', { status: 'in_progress', parentId: t.b2 }).id
    t.old = ticket(two, 'put away zebra', { status: 'done' }).id
    features.archiveTicket(t.old, 'enrique')
    touch(t.a1, '2026-01-01T00:00:00.000Z')
    touch(t.a2, '2026-01-04T00:00:00.000Z')
    touch(t.b1, '2026-01-02T00:00:00.000Z')
    touch(t.b2, '2026-01-03T00:00:00.000Z')
    touch(t.lane, '2026-01-05T00:00:00.000Z')
  })

  it('are one list, last updated first, each with its project', async () => {
    const { items } = await read('?parent=root')
    expect(ids(items)).toEqual([t.a2, t.b2, t.b1, t.a1])
    expect(items.map((r: any) => r.projectId)).toEqual([one, two, two, one])
    expect(ids((await read()).items)[0]).toBe(t.lane)
  })

  it('have each row as its project’s own list has it', async () => {
    for (const query of ['', '?parent=root', '?archived=only', '?archived=include', '?tag=BUG', '?q=zebra']) {
      const { items } = await read(query)
      const own = [
        ...(await call(`/api/projects/${one}/tickets${query}`)).body,
        ...(await call(`/api/projects/${two}/tickets${query}`)).body,
      ]
      // The moment of the read aside, which is each read's own.
      const byId = (rows: any[]) =>
        rows.map((r) => ({ ...r, activity: { ...r.activity, now: 0 } })).sort((x, y) => x.id - y.id)
      expect(items.length, query).toBeGreaterThan(0)
      expect(byId(items), query).toEqual(byId(own))
    }
  })

  it('keep the placed tickets of a column in its own order, though the other project has its key too', async () => {
    touch(t.a1!, '2026-01-01T00:00:00.000Z', 1)
    const { items } = await read('?parent=root')
    const of = (id: number) => ids(items.filter((r: any) => r.projectId === id))
    expect(of(one)).toEqual([t.a1, t.a2])
    expect(of(two)).toEqual([t.b2, t.b1])
    touch(t.a1!, '2026-01-01T00:00:00.000Z')
  })

  it('read a stage and an agent’s name against their own project', async () => {
    expect(ids((await read('?status=waiting')).items)).toEqual([t.b1])
    expect(ids((await read('?status=open')).items)).toEqual([t.a2, t.a1])
    // An agent of the second project alone: its name in any casing there, as written in the other.
    expect(ids((await read('?assignee=builder')).items)).toEqual([t.b1, t.a1])
    expect(ids((await read('?assignee=Builder')).items)).toEqual([t.b1])
    const reserved = (await read()).items.filter((r: any) => r.reserved)
    expect(ids(reserved)).toEqual([t.b1])
  })

  it('search all of them, found by name first', async () => {
    const { items } = await read('?q=zebra')
    expect(items.map((r: any) => [r.id, r.match])).toEqual([
      [t.b1, 'title'],
      [t.a1, 'title'],
      [t.a2, 'body'],
    ])
    expect(ids((await read('?archived=only&q=zebra')).items)).toEqual([t.old])
  })

  it('carry their needs, met or not', async () => {
    db().insert(s().ticketNeeds).values({ ticketId: t.b1!, needsId: t.b2! }).run()
    const { items } = await read('?parent=root')
    expect(items.find((r: any) => r.id === t.b1).needs).toMatchObject([{ id: t.b2, merged: false }])
    expect(items.find((r: any) => r.id === t.a1).needs).toEqual([])
  })

  it('have one list of tags, each once, paged to the end', async () => {
    db()
      .update(s().projects)
      .set({ tagSuggestions: ['Alpha', 'Bug'] })
      .where(eq(s().projects.id, one))
      .run()
    db()
      .update(s().projects)
      .set({ tagSuggestions: ['alpha', 'Zed'] })
      .where(eq(s().projects.id, two))
      .run()
    const all: string[] = []
    let cursor = ''
    do {
      const page = (await call(`/api/projects/${one},${two}/tags?limit=1&cursor=${cursor}`)).body
      all.push(...page.tags)
      cursor = page.next ?? ''
    } while (cursor)
    expect(all.map((x) => x.toLowerCase()).sort()).toEqual(['alpha', 'bug', 'zed'])
    expect((await call(`/api/projects/${one},${two}/tags?q=zd`)).body.tags).toEqual(['Zed'])
  })

  it('archive exactly the ones counted, each in its project, and the human alone does it', async () => {
    const done = [one, one, two, two].map((p, i) => ticket(p, `finished ${i}`, { status: 'done' }).id)
    const back = ticket(two, 'moved back since', { status: 'in_progress' }).id
    const url = `/api/projects/${one},${two}/tickets/archive`
    const parts = [
      { projectId: one, status: 'done', ids: [done[0], done[2]] },
      { projectId: two, status: 'done', ids: [done[2], back] },
    ]
    expect((await call(url, { method: 'POST', body: { parts }, as: 'agent' })).status).toBe(403)
    expect((await call(url, { method: 'POST', body: { status: 'done' } })).status).toBe(400)
    const outside = [{ projectId: a, status: 'done', ids: [] }]
    expect((await call(url, { method: 'POST', body: { parts: outside } })).status).toBe(400)
    const archived = () =>
      ids(db().select().from(s().tickets).where(sql`archived_at is not null`).all()) // prettier-ignore
    expect(archived()).toEqual([t.old])
    const { status, body } = await call(url, { method: 'POST', body: { parts } })
    expect(status).toBe(200)
    expect(body).toMatchObject({ ids: [done[0], done[2]], errors: [] })
    expect(archived()).toEqual([t.old, done[0], done[2]])
    // A stage that is not a finished one refuses its own project's part alone.
    const mixed = await call(url, {
      method: 'POST',
      body: {
        parts: [
          { projectId: one, status: 'todo', ids: [t.a1] },
          { projectId: two, status: 'done', ids: [done[3]] },
        ],
      },
    })
    expect(mixed.body.ids).toEqual([done[3]])
    expect(mixed.body.errors).toMatchObject([{ projectId: one, project: 'T one' }])
  })
})

describe('the roadmap of several projects', () => {
  it('is one list, last updated first, with the rows each has on its own', async () => {
    const work = (p: number, title: string, day: string) => {
      const { id } = ticket(p, title, { status: 'in_progress', tasks: [{ text: 'Do', subtasks: ['x'] }] })
      touch(id, `2026-02-0${day}T00:00:00.000Z`)
      return id
    }
    const [a1, b1, a2] = [work(a, 'a1', '1'), work(b, 'b1', '2'), work(a, 'a2', '3')]
    ticket(b, 'lane of b1', { status: 'blocked', parentId: b1 })
    touch(b1!, '2026-02-02T00:00:00.000Z')
    work(hidden, 'not here', '4')
    const { items } = (await call('/api/projects/all/roadmap')).body
    const mine = items.filter((r: any) => [a1, b1, a2].includes(r.id))
    expect(ids(mine)).toEqual([a2, b1, a1])
    expect(items.some((r: any) => r.title === 'not here')).toBe(false)
    const own = [
      ...(await call(`/api/projects/${a}/roadmap`)).body,
      ...(await call(`/api/projects/${b}/roadmap`)).body,
    ]
    const plain = (r: any) => ({ ...r, work: undefined, lanes: r.lanes.map((l: any) => ({ ...l, work: 0 })) })
    for (const row of mine) {
      expect(plain(row)).toEqual(plain(own.find((r: any) => r.id === row.id)))
      for (const lane of row.lanes) expect(lane.projectId).toBe(row.projectId)
    }
    expect(mine[1].lanes).toHaveLength(1)
  })
})

describe('the gallery of several projects', () => {
  it('pages through their files in one order, whatever the sort, none twice and none missed', async () => {
    const [p, q] = [newProject('G one'), newProject('G two')]
    const kinds = ['image/png', 'application/pdf', 'video/mp4']
    const mine: number[] = []
    for (let i = 0; i < 24; i++) {
      const project = [p, q, hidden][i % 3]!
      const root = ticket(project, `files ${i}`)
      const owner = i % 4 ? root : ticket(project, `lane ${i}`, { parentId: root.id })
      const { id } = db()
        .insert(s().attachments)
        .values({
          // Names, sizes, kinds and times repeat across the projects: the ties go by id.
          name: `f${i % 5}`,
          mime: kinds[i % 2]!,
          size: (i % 4) * 100,
          storedAs: `scope-${i}`,
          uploadedBy: 'claude',
          ticketId: owner.id,
          createdAt: `2026-03-0${(i % 6) + 1}T00:00:00.000Z`,
        }) // prettier-ignore
        .returning()
        .get()
      if (project !== hidden) mine.push(id)
    }
    for (const sort of GALLERY_SORTS) {
      const whole = (await call(`/api/projects/${p},${q},${hidden}/gallery?sort=${sort}`)).body
      expect(new Set(ids(whole.items)), sort).toEqual(new Set(mine))
      expect(ids(whole.leftOut)).toEqual([hidden])
      const paged: any[] = []
      let cursor: string | null = ''
      while (cursor !== null) {
        const url: string = `/api/projects/${p},${q},${hidden}/gallery?sort=${sort}&limit=5&cursor=${cursor}`
        const { body } = await call(url)
        paged.push(...body.items)
        cursor = body.next
      }
      expect(ids(paged), sort).toEqual(ids(whole.items))
    }
    const { items } = (await call(`/api/projects/${p},${q}/gallery`)).body
    const own = (await call(`/api/projects/${q}/gallery`)).body.items
    expect(items.filter((f: any) => f.projectId === q)).toEqual(own)
    expect(items.some((f: any) => f.lane)).toBe(true)
  })
})

describe('the previews of several projects', () => {
  let server: http.Server
  let port: number
  beforeAll(async () => {
    server = http.createServer((_req, res) => res.end('ok'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  it('are one list, running first, and Stop all tries those of the projects shown alone', async () => {
    const workspace = (projectId: number, url: string, day: number) =>
      db()
        .insert(s().workspaces)
        .values({
          ticketId: ticket(projectId, 'previewed').id,
          name: 'w',
          path: '',
          branch: '',
          previewUrl: url,
          createdAt: `2026-04-0${day}T00:00:00.000Z`,
        }) // prettier-ignore
        .returning()
        .get().id
    const up = `http://127.0.0.1:${port}/`
    const down = 'http://127.0.0.1:9/'
    const rows = [workspace(a, down, 3), workspace(b, up, 1), workspace(a, up, 2), workspace(b, down, 4)]
    const out = workspace(hidden, up, 5)
    const { body } = await call('/api/projects/all/previews')
    expect(body.previews.map((p: any) => [p.workspace.id, p.projectId])).toEqual([
      [rows[2], a],
      [rows[1], b],
      [rows[3], b],
      [rows[0], a],
    ])
    expect(body).toMatchObject({ inUse: 0, limit: expect.any(Number) })

    const url = '/api/projects/all/previews/stop'
    expect((await call(url, { method: 'POST', as: 'agent' })).status).toBe(403)
    const stopped = (await call(url, { method: 'POST' })).body
    // Neither has a worktree the board may stop a server of: both say why, and the server still answers.
    expect(stopped.stopped).toEqual([])
    expect(stopped.skipped.map((r: any) => r.workspaceId).sort()).toEqual([rows[1], rows[2]])
    expect(JSON.stringify(stopped.skipped)).not.toContain(String(`"workspaceId":${out}`))
    expect((await fetch(up)).status).toBe(200)
  })
})

describe('the notifications of several projects', () => {
  it('says whose each is, and names an alert about the board itself once', async () => {
    const { registerForTest } = await import('./alerts/registry')
    const jobs = await import('./jobs')
    const unregister = registerForTest({
      type: 'scope-test',
      module: null,
      idea: 0,
      group: 'work',
      label: 'Scope test',
      description: 'Two rows written by hand',
      scope: 'project',
      check: () => [],
    })
    const alert = (projectId: number | null) =>
      db()
        .insert(s().alerts)
        .values({ projectId, type: 'scope-test', severity: 'info', title: 't' })
        .returning()
        .get().id
    const [ofBoard, ofA] = [alert(null), alert(a)]
    const job = jobs.startJob({ kind: 'k', title: 'j', projectId: b, actor: 'claude', total: 1 }).id
    const feed = async (as: 'human' | 'agent') =>
      (await call(`/api/projects/${a},${b}/notifications`, { as })).body.items.map(
        (i: { key: string; project?: { id: number } }) => [i.key, i.project?.id],
      )
    try {
      const seen = await feed('human')
      expect(seen).toHaveLength(new Set(seen.map(([key]: [string]) => key)).size)
      expect(seen).toEqual(
        expect.arrayContaining([
          [`alert-${ofBoard}`, undefined],
          [`alert-${ofA}`, a],
          [`job-${job}`, b],
        ]),
      )
      // An agent sees its own jobs and no alerts, as in one project.
      expect((await feed('agent')).every(([key]: [string]) => !key.startsWith('alert-'))).toBe(true)
    } finally {
      unregister()
      db().delete(s().alerts).run()
      await call(`/api/jobs/${job}`, { method: 'DELETE' })
    }
  })
})

describe('the jobs of several projects', () => {
  it('are the human’s all, and an agent’s its own', async () => {
    const jobs = await import('./jobs')
    const start = (projectId: number, actor: string) =>
      jobs.startJob({ kind: 'k', title: 't', projectId, actor, total: 1 }).id
    const [x, y, z] = [start(a, 'claude'), start(b, 'codex'), start(b, 'claude')]
    const outside = newProject('Elsewhere')
    start(outside, 'claude')
    const read = async (as: 'agent' | 'human') =>
      ids((await call(`/api/projects/${a},${b}/jobs`, { as })).body.items)
    expect(await read('human')).toEqual([z, y, x])
    expect(await read('agent')).toEqual([z, x])
    drop(outside)
  })
})

describe('Home and the day of several projects', () => {
  it('have the notes and the live work of all their blocks in one read each', async () => {
    const [p, q, other] = [newProject('N one'), newProject('N two'), newProject('N three')]
    for (const [id, label] of [[p, 'P'], [q, 'Q'], [other, 'O']] as const)
      db().insert(s().projectNotes).values({ projectId: id, label, body: '', createdBy: 'claude', position: 0 }).run() // prettier-ignore
    const notes = (await call(`/api/projects/${p},${q}/notes`)).body
    expect(notes.items.map((n: any) => [n.projectId, n.label])).toEqual([[p, 'P'], [q, 'Q']]) // prettier-ignore
    const live = (await call(`/api/projects/${p},${q}/live-work`)).body
    expect(live.items.map((l: any) => l.projectId)).toEqual([p, q])
    const { now: _, ...own } = (await call(`/api/projects/${p}/live-work`)).body
    expect(live.items[0]).toMatchObject(own)
  })

  it('have a block for each picked project, and every one without a choice', async () => {
    const blocks = async (query: string) =>
      (await call(`/api/summary${query}`)).body.projects.map((p: any) => p.project.id)
    expect(await blocks(`?projectId=${b},${a}`)).toEqual([a, b])
    expect(await blocks(`?projectId=${b}`)).toEqual([b])
    expect(new Set(await blocks('?projectId=all'))).toEqual(new Set(await blocks('')))
    expect(await blocks('')).toEqual(expect.arrayContaining([a, b, hidden]))
  })

  it('have the day’s activity of the picked projects, and where each report that is on stands', async () => {
    const [p, q] = [newProject('D one'), newProject('D two')]
    const day = '2026-05-06'
    const line = (projectId: number | null, text: string) =>
      db().insert(s().activity)
        .values({ projectId, actor: 'claude', kind: 'ticket', text, createdAt: `${day}T12:00:00.000Z` }).run() // prettier-ignore
    line(p, 'in one')
    line(q, 'in two')
    line(hidden, 'hidden')
    line(null, 'the board')
    const report = { cadence: 'weekly' as const, enabled: true, since: '2026-05-04' }
    db().insert(s().reportSettings).values({ projectId: q, ...report }).run() // prettier-ignore
    const read = async () => (await call(`/api/daily?date=${day}&projectId=${p},${q},${hidden}`)).body
    const before = await read()
    expect(before.activity.map((r: any) => [r.text, r.projectId, r.project])).toEqual([
      ['in one', p, 'D one'],
      ['in two', q, 'D two'],
    ])
    expect(before.reports).toMatchObject([
      {
        projectId: q,
        project: 'D two',
        enabled: true,
        cadence: 'weekly',
        period: '2026-05-04',
        postedAt: null,
      },
    ])
    expect(before.reports[0].status).not.toBe('done')
    db().insert(s().reports)
      .values({ projectId: q, cadence: 'weekly', period: '2026-05-04', body: 'r', author: 'claude' }).run() // prettier-ignore
    expect((await read()).reports[0]).toMatchObject({
      status: 'done',
      versions: 1,
      postedAt: expect.any(String),
    })
    // The same state as its own list of reports says.
    const own = (await call(`/api/projects/${q}/reports?from=${day}&to=${day}`)).body.periods[0]
    const { status, due, label, versions } = (await read()).reports[0]
    expect({ status, due, label, versions }).toEqual({
      status: own.status, due: own.due, label: own.label, versions: own.versions,
    }) // prettier-ignore
    // A project that makes no reports is listed for one it has, and only in that period.
    db().insert(s().reports)
      .values({ projectId: p, cadence: 'daily', period: day, body: 'r', author: 'claude' }).run() // prettier-ignore
    const both = (await read()).reports
    expect(both.map((r: any) => [r.projectId, r.enabled, r.status])).toEqual([[p, false, 'done'], [q, true, 'done']]) // prettier-ignore
    const other = (await call(`/api/daily?date=2026-04-29&projectId=${p},${q}`)).body
    expect(other.reports).toEqual([])
    expect((await call(`/api/daily?date=nonsense&projectId=all`)).status).toBe(400)
    // Without a project it is the whole board's day, as before.
    expect((await call(`/api/daily?date=${day}`)).body.activity).toHaveLength(4)
  })
})

describe('what each project holds', () => {
  it('is a row per project: agents, workflow, repos, folders, and the last change of the instructions', async () => {
    const [p, q] = [newProject('H one', { repo: false }), newProject('H two', { repo: false })]
    db().update(s().projects).set({ kinds: ['music'], principalKind: 'music' }).where(eq(s().projects.id, q)).run() // prettier-ignore
    const agents = await import('./projectAgents')
    agents.createAgent(p, { name: 'builder', instructions: 'long words' }, 'enrique')
    db()
      .insert(s().repos)
      .values({ projectId: p, name: 'api', repoPath: '/r/scope', baseBranch: 'main' })
      .run()
    for (const id of [p, q])
      db()
        .insert(s().projectFolders)
        .values({ projectId: id, name: 'work', path: `/f/${id}`, position: 0 })
        .run()
    const { setInstructions } = await import('./instructionsHistory')
    setInstructions(p, 'first', { name: 'enrique', role: 'human' })
    setInstructions(p, 'then', { name: 'claude', role: 'orchestrator' })
    const { items } = (await call(`/api/projects/${p},${q}`)).body
    expect(items).toMatchObject([
      {
        id: p,
        projectId: p,
        name: 'H one',
        agents: [{ name: 'builder', avatarUrl: null }],
        workflow: { id: 'standard', name: 'Standard', custom: false },
        repos: [{ name: 'api', projectId: p }],
        folders: [],
        instructions: { empty: false, changedBy: 'claude', changedAt: expect.any(String) },
      },
      {
        id: q,
        agents: [],
        repos: [],
        folders: [{ name: 'work', path: `/f/${q}` }],
        instructions: { empty: true, changedAt: null, changedBy: null },
      },
    ])
    expect(JSON.stringify(items)).not.toContain('long words')
    // A menu page leaves out the project that does not have it; a name that is no page is refused.
    const page = (await call(`/api/projects/${p},${q}?page=nav.repositories`)).body
    expect([ids(page.items), ids(page.leftOut)]).toEqual([[p], [q]])
    expect((await call(`/api/projects/${p},${q}?page=nope`)).status).toBe(400)
  })

  it('comes with the project list: each project’s layout, kinds and stages', async () => {
    const { listStages } = await import('./stages')
    const list = (await call('/api/projects')).body
    for (const p of list) {
      expect(p.layout.length).toBeGreaterThan(0)
      expect(p.kinds.length).toBeGreaterThan(0)
      expect(p.stages).toEqual(
        listStages(p.id).map(({ key, name, kind, color }) => ({ key, name, kind, color })),
      )
    }
  })
})

describe('leftovers of several projects, and a project that fails', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      encoding: 'utf8',
    })
  let good: number
  let broken: number
  let bad: number
  let merged: number
  beforeAll(() => {
    const repo = path.join(tmp, 'repo')
    fs.mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'root')
    git(repo, 'branch', 'finished')
    good = newProject('C good', { repo: false })
    broken = newProject('C no checkout', { repo: false })
    bad = newProject('C unreadable')
    const add = (projectId: number, repoPath: string) =>
      db().insert(s().repos).values({ projectId, name: 'r', repoPath, baseBranch: 'main' }).returning().get().id // prettier-ignore
    const repoId = add(good, repo)
    add(broken, path.join(tmp, 'nowhere'))
    merged = ticket(good, 'finished', { status: 'done', repoId, branch: 'finished', baseBranch: 'main' }).id
    // A row of the project the board cannot read: whatever reads its tickets fails.
    const { id } = ticket(bad, 'unreadable', { status: 'in_progress' })
    db().run(sql`update tickets set tags = 'not json' where id = ${id}`)
  })
  afterAll(() => drop(bad))

  it('are one report, each leftover with its project, and the checkout git cannot read is named', async () => {
    const { body } = await call(`/api/projects/${good},${broken}/cleanup`)
    const own = (await call(`/api/projects/${good}/cleanup`)).body
    expect(body.tickets).toEqual(own.tickets)
    expect(body.tickets).toMatchObject([{ id: merged, projectId: good, branches: [{ name: 'finished' }] }])
    expect(body.counts).toEqual(own.counts)
    expect(body.uploads).toEqual(own.uploads)
    expect(body.repos).toMatchObject([
      { projectId: good, error: null },
      { projectId: broken, error: expect.stringContaining('does not exist') },
    ])
    expect((await call(`/api/projects/${good},${broken}/cleanup?reach=0`)).body.uploads).toBeNull()
  })

  it('leave the others on the page when one cannot be read, and name it', async () => {
    const error = { projectId: bad, project: 'C unreadable', error: 'internal error, see the server log' }
    const cleanup = (await call(`/api/projects/${good},${bad}/cleanup`)).body
    expect(cleanup.errors).toEqual([error])
    expect(ids(cleanup.tickets)).toEqual([merged])
    const summary = (await call(`/api/summary?projectId=${good},${bad}`)).body
    expect(summary.errors).toEqual([error])
    expect(summary.projects.map((p: any) => p.project.id)).toEqual([good])
    const push = (await call(`/api/projects/${good},${bad}/push`)).body
    expect(push.errors).toEqual([error])
    expect(push.repos).toHaveLength(1)
    // On its own it is an error, as before.
    expect((await call(`/api/projects/${bad}/cleanup`)).status).toBe(500)
  })
})
