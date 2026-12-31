import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Count the markdown parses a read makes: a summary or a list costs one parse per body it reads.
vi.mock('#/lib/markdownExcerpt', async (importOriginal) => {
  const real = await importOriginal<typeof import('#/lib/markdownExcerpt')>()
  return {
    ...real,
    excerptMarkdown: vi.fn(real.excerptMarkdown),
    inlineExcerpt: vi.fn(real.inlineExcerpt),
  }
})
vi.mock('#/lib/markdownPlain', async (importOriginal) => {
  const real = await importOriginal<typeof import('#/lib/markdownPlain')>()
  return { ...real, escapeMarkdown: vi.fn(real.escapeMarkdown) }
})

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-threads-'))
process.env.DATA_DIR = tmp

let features: typeof import('./features')
let excerpt: typeof import('#/lib/markdownExcerpt')
let plain: typeof import('#/lib/markdownPlain')
let pid: number

beforeAll(async () => {
  features = await import('./features')
  excerpt = await import('#/lib/markdownExcerpt')
  plain = await import('#/lib/markdownPlain')
  const dbm = await import('#/db')
  pid = dbm.db.insert(dbm.schema.projects).values({ name: 'threads' }).returning().get().id
  dbm.db
    .insert(dbm.schema.repos)
    .values({ projectId: pid, name: 'api', repoPath: '/r/api', baseBranch: 'main' })
    .run()
})

beforeEach(() => {
  vi.mocked(excerpt.excerptMarkdown).mockClear()
  vi.mocked(excerpt.inlineExcerpt).mockClear()
  vi.mocked(plain.escapeMarkdown).mockClear()
})

const parses = () => vi.mocked(excerpt.excerptMarkdown).mock.calls.length
// Setup writes parse bodies too (a post's log line): each read counts from its own call.
const resetParses = () => vi.mocked(excerpt.excerptMarkdown).mockClear()

const LONG = 'Some **markdown** body with a [link](https://example.com/x) and more words. '.repeat(30)

/** Two hours on: a ticket posted on a moment ago is live, one that has been quiet since is listed with its line. */
const later = () => ({ now: new Date(Date.now() + 2 * 60 * 60_000) })

describe('live work parses only the lines it shows', () => {
  it('gives a line only to the open tickets, not to every finished ticket of the project', async () => {
    const { getLiveWork } = await import('./liveWork')
    // Forty finished tickets, each with a long progress post, and one open ticket with one.
    for (let i = 0; i < 40; i++) {
      const t = features.createTicket(
        pid,
        { title: `done ${i}`, assignee: 'claude', status: 'done' },
        'claude',
      )
      features.postUpdate(t.id, `Step ${i}\n\n${LONG}`, [], 'claude')
    }
    const open = features.createTicket(
      pid,
      { title: 'still open', assignee: 'claude', status: 'in_progress' },
      'claude',
    )
    features.postUpdate(open.id, `Working on it\n\n${LONG}`, [], 'claude')

    resetParses()
    const live = getLiveWork(pid, later())

    expect(live.recentlyActive.map((r) => r.ticketId)).toEqual([open.id])
    expect(live.recentlyActive[0]!.state).toBe('Working on it')
    // Ten recent posts (one parse each) and the open ticket's line.
    expect(parses()).toBeLessThanOrEqual(12)
  })

  it('reads a line for the last ten quiet tickets, not for every silent one', async () => {
    const { getLiveWork } = await import('./liveWork')
    // Sixteen more open tickets with a progress post each, their agents silent since: all seventeen are listed, and at
    // most ten lines are read.
    for (let i = 0; i < 16; i++) {
      const t = features.createTicket(
        pid,
        { title: `open ${i}`, assignee: 'claude', status: 'in_progress' },
        'claude',
      )
      features.postUpdate(t.id, `Progress ${i}\n\n${LONG}`, [], 'claude')
    }

    resetParses()
    const live = getLiveWork(pid, later())

    expect(live.recentlyActive).toHaveLength(17)
    expect(live.recentlyActive.map((r) => r.state !== '')).toEqual(live.recentlyActive.map((_, i) => i < 10))
    // Ten recent posts and ten lines: twenty parses, where one per open ticket would be twenty-seven.
    expect(parses()).toBeLessThanOrEqual(20)
  })
})

describe('thread reads parse only the bodies they return', () => {
  it('does not build a title or an excerpt for a post no thread returns', () => {
    // Forty tickets, each with a long post by claude and nothing waiting on human.
    for (let i = 0; i < 40; i++) {
      const t = features.createTicket(pid, { title: `ticket ${i}`, assignee: 'claude' }, 'claude')
      features.postUpdate(t.id, `# Notes ${i}\n\n${LONG}`, [], 'claude')
    }
    // One thread waits on human: a discussion post by claude on human's ticket (not a progress report).
    const mine = features.createTicket(pid, { title: 'human ticket', assignee: 'human' }, 'claude')
    features.postUpdate(mine.id, `# For human\n\n${LONG}`, [], 'claude', { progress: false })

    vi.mocked(plain.escapeMarkdown).mockClear()
    resetParses()
    const threads = features.listHumanThreads(pid, ['human'])

    expect(threads.map((th) => th.ticketId)).toEqual([mine.id])
    // Two parses per returned thread at most: its title and its last post's gist.
    expect(parses()).toBeLessThanOrEqual(2 * threads.length)
    expect(vi.mocked(plain.escapeMarkdown).mock.calls.length).toBeLessThanOrEqual(threads.length)
  })

  it('keeps the title and the gist of a returned post as they were', () => {
    const t = features.createTicket(pid, { title: 'Titled', assignee: 'claude' }, 'claude')
    const u = features.postUpdate(t.id, '**Ship** the *fix* now\n\nmore', [], 'claude')
    features.addComment({ parentType: 'update', parentId: u.id, body: 'can you look' }, 'human')

    const [th] = features.listOpenThreads(pid, 'claude').filter((x) => x.parentId === u.id)
    expect(th).toMatchObject({
      parentType: 'update',
      // The gist keeps the marks it can show inline, and writes emphasis in its own form.
      title: `post on #${t.id} Titled: **Ship** the _fix_ now`,
      last: { text: 'can you look' },
    })
  })

  it('builds nothing for a thread the caller leaves out, and only the one it keeps', () => {
    const tickets = Array.from({ length: 30 }, (_, i) =>
      features.createTicket(pid, { title: `kept? ${i}`, assignee: 'human' }, 'claude'),
    )
    for (const t of tickets) features.postUpdate(t.id, LONG, [], 'claude', { progress: false })
    const keep = tickets[7]!

    resetParses()
    expect(features.listHumanThreads(pid, ['human'], () => false)).toEqual([])
    expect(parses()).toBe(0)

    resetParses()
    const got = features.listHumanThreads(pid, ['human'], (_last, ticketId) => ticketId === keep.id)
    expect(got.map((th) => th.ticketId)).toEqual([keep.id])
    expect(parses()).toBeLessThanOrEqual(2)
  })

  it("builds nothing for the threads older than a poll's cursor", () => {
    for (let i = 0; i < 30; i++) {
      const t = features.createTicket(pid, { title: `poll ${i}`, assignee: 'claude' }, 'claude')
      const u = features.postUpdate(t.id, LONG, [], 'claude', { progress: false })
      features.addComment({ parentType: 'update', parentId: u.id, body: 'and yours?' }, 'human')
    }

    // Nothing is newer than a cursor a minute ahead: no thread is built, so no body is parsed.
    const ahead = new Date(Date.now() + 60_000).toISOString()
    resetParses()
    expect(features.myThreads(pid, 'claude', ahead).threads).toEqual([])
    expect(parses()).toBe(0)

    // Without a cursor every thread is read, as before.
    expect(features.myThreads(pid, 'claude').threads.length).toBeGreaterThanOrEqual(30)
    expect(parses()).toBeGreaterThanOrEqual(30)
  })

  it('reads the pending instruction changes only while their page is shown', async () => {
    const dbm = await import('#/db')
    const projects = await import('./projects')
    const instructions = await import('./instructionsHistory')
    const summary = await import('./summary')
    const p = dbm.db.insert(dbm.schema.projects).values({ name: 'instructions' }).returning().get().id
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: p, name: 'api', repoPath: '/r/instructions', baseBranch: 'main' })
      .run()
    instructions.setInstructions(p, LONG, { name: 'orch', role: 'orchestrator' })

    const shown = summary.getSummary(p, { humans: [] }).projects[0]!.needsYou.instructionChanges
    expect(shown).toHaveLength(1)
    expect(vi.mocked(excerpt.inlineExcerpt).mock.calls.length).toBeGreaterThanOrEqual(1)

    projects.updateProject(p, { layout: [{ id: 'nav.instructions', area: 'nav', hidden: true }] }, 'human')
    vi.mocked(excerpt.inlineExcerpt).mockClear()
    const hidden = summary.getSummary(p, { humans: [] }).projects[0]!.needsYou.instructionChanges
    expect(hidden).toEqual([])
    expect(vi.mocked(excerpt.inlineExcerpt).mock.calls.length).toBe(0)
  })
})

describe('the reads parse only the rows they show, in the summary, the inbox and live work', () => {
  it('reads no thread of a finished ticket for the summary, and keeps the one of a ticket that asks', async () => {
    const dbm = await import('#/db')
    const summary = await import('./summary')
    const p = dbm.db.insert(dbm.schema.projects).values({ name: 'summary rows' }).returning().get().id
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: p, name: 'api', repoPath: '/r/rows', baseBranch: 'main' })
      .run()
    for (let i = 0; i < 20; i++) {
      const t = features.createTicket(
        p,
        { title: `finished ${i}`, assignee: 'human', status: 'done' },
        'claude',
      )
      features.postUpdate(t.id, LONG, [], 'claude', { progress: false })
    }
    const shown = features.createTicket(
      p,
      { title: 'in progress', assignee: 'human', status: 'in_progress' },
      'claude',
    )
    features.postUpdate(shown.id, `Question\n\n${LONG}`, [], 'claude', { progress: false })

    resetParses()
    const { needsYou } = summary.getSummary(p, { humans: ['human'] }).projects[0]!
    expect(needsYou.threads.map((th) => th.ticketId)).toEqual([shown.id])
    // The shown thread is built, and its last line is read when the summary is serialised, not here.
    expect(parses()).toBeLessThanOrEqual(1)
  })

  it('builds no thread the PR queue holds back while its page is hidden, and the cursor does not pass it', async () => {
    const dbm = await import('#/db')
    const projects = await import('./projects')
    const p = dbm.db.insert(dbm.schema.projects).values({ name: 'held reviews' }).returning().get().id
    projects.updateProject(p, { layout: [{ id: 'nav.prs', area: 'nav', hidden: true }] }, 'human')
    for (let i = 0; i < 20; i++) {
      const review = dbm.db
        .insert(dbm.schema.reviewResults)
        .values({ projectId: p, prNumber: 100 + i, sha: 'abc1234', verdict: 'approve', author: 'claude' })
        .returning()
        .get()
      features.addComment({ parentType: 'review', parentId: review.id, body: LONG }, 'human')
    }

    resetParses()
    expect(features.myThreads(p, 'claude')).toEqual({ cursor: null, threads: [] })
    expect(parses()).toBe(0)
  })

  it('reads no line for a ticket that has a summary line, only for the one that has none', async () => {
    const { getLiveWork } = await import('./liveWork')
    const dbm = await import('#/db')
    const p = dbm.db.insert(dbm.schema.projects).values({ name: 'live lines' }).returning().get().id
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: p, name: 'api', repoPath: '/r/lines', baseBranch: 'main' })
      .run()
    for (let i = 0; i < 16; i++) {
      const t = features.createTicket(
        p,
        { title: `summed ${i}`, assignee: 'claude', status: 'in_progress' },
        'claude',
      )
      features.setSummary(t.id, { body: `Plan ${i}\n\n${LONG}` }, 'claude')
      features.postUpdate(t.id, `Progress ${i}\n\n${LONG}`, [], 'claude')
    }

    resetParses()
    const live = getLiveWork(p, later())
    expect(live.recentlyActive.length).toBeGreaterThan(0)
    expect(live.recentlyActive.every((r) => r.state.startsWith('Plan '))).toBe(true)
    // The ten recent posts, and no progress post for a ticket that has its summary line.
    expect(parses()).toBeLessThanOrEqual(12)
  })
})

describe('the inbox check reads the title of each thread it returns, not its last line', () => {
  it('parses one body per returned thread (its title), not two', () => {
    for (let i = 0; i < 30; i++) {
      const t = features.createTicket(pid, { title: `inbox ${i}`, assignee: 'claude' }, 'claude')
      const u = features.postUpdate(t.id, LONG, [], 'claude', { progress: false })
      features.addComment({ parentType: 'update', parentId: u.id, body: LONG }, 'human')
    }

    resetParses()
    const inbox = features.checkInbox(pid, 'claude')
    expect(inbox.count).toBeGreaterThanOrEqual(30)
    // check_inbox returns no text: each thread costs its title's parse, and no last-line parse.
    expect(parses()).toBeLessThanOrEqual(inbox.count)
  })
})

describe('the summary builds no PR-queue thread while the PR queue is hidden', () => {
  it("reads no PR ticket's thread, and shows none, while nav.prs is hidden", async () => {
    const dbm = await import('#/db')
    const projects = await import('./projects')
    const summary = await import('./summary')
    const { eq } = await import('drizzle-orm')
    const p = dbm.db.insert(dbm.schema.projects).values({ name: 'hidden prs' }).returning().get().id
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: p, name: 'api', repoPath: '/r/hidden', baseBranch: 'main' })
      .run()
    projects.updateProject(p, { layout: [{ id: 'nav.prs', area: 'nav', hidden: true }] }, 'human')
    const pr = dbm.db
      .insert(dbm.schema.prs)
      .values({
        projectId: p,
        number: 77,
        title: 'A pull request',
        url: 'https://example.com/pull/77',
        author: 'claude',
        headRef: 'feature',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      })
      .returning()
      .get()
    // In progress: its stage asks the human, so only the hidden PR queue keeps its thread out.
    const t = features.createTicket(
      p,
      { title: 'PR ticket', assignee: 'human', status: 'in_progress' },
      'claude',
    )
    dbm.db.update(dbm.schema.tickets).set({ prId: pr.id }).where(eq(dbm.schema.tickets.id, t.id)).run()
    // A PR ticket's thread is its PR author's, so the human must have spoken in it, and someone else answer last.
    const post = features.postUpdate(t.id, LONG, [], 'claude', { progress: false })
    features.addComment({ parentType: 'update', parentId: post.id, body: 'a question' }, 'human')
    features.addComment({ parentType: 'update', parentId: post.id, body: 'an answer' }, 'claude')

    resetParses()
    const { needsYou } = summary.getSummary(p, { humans: ['human'] }).projects[0]!
    expect(needsYou.threads).toEqual([])
    // Its post's title would be one parse: none is made while the queue is hidden.
    expect(parses()).toBe(0)
  })
})
