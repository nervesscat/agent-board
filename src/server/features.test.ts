import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq, sql } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CommentParent } from '#/lib/constants'
import { plainText } from '#/lib/markdownPlain'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp

let features: typeof import('./features')
let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let projectId: number
let otherRepo: number
beforeAll(async () => {
  features = await import('./features')
  const dbm = await import('#/db')
  db = dbm.db
  schema = dbm.schema
  projectId = db.insert(schema.projects).values({ name: 'p' }).returning().get().id
  db.insert(schema.repos).values({ projectId, name: 'api', repoPath: '/r/api', baseBranch: 'main' }).run()
  otherRepo = db
    .insert(schema.repos)
    .values({ projectId, name: 'web', repoPath: '/r/web', baseBranch: 'develop' })
    .returning()
    .get().id
})

describe('gist', () => {
  it('skips bare labels and keeps the first block as markdown', () => {
    expect(features.gist('**Evidence:**\n- webhook retries now back off\n- more')).toBe(
      'webhook retries now back off',
    )
    expect(features.gist('## Done\n\nShipped the `api` lane.')).toBe('**Done**')
    expect(features.gist('Notes:')).toBe('Notes:')
  })

  it('keeps a link whole, so a cut never leaves half a link target', () => {
    const g = features.gist(`${'word '.repeat(20)}[the log](https://example.com/${'p'.repeat(60)}) done`)
    expect(g).toBe(`${'word '.repeat(20)}[the log](https://example.com/${'p'.repeat(60)}) done`)
    expect(plainText(g)).toBe(`${'word '.repeat(20)}the log done`)
    expect(features.gist('see [the log](https://example.com/x)')).toBe('see [the log](https://example.com/x)')
  })

  it('reads the first line that reads as text: a rule or a lone image is passed over', () => {
    expect(features.gist('---\nReal text here')).toBe('Real text here')
    expect(features.gist('![](a.png)\nReal text here')).toBe('Real text here')
  })

  it('keeps an escaped marker as written, since the escape is read once', () => {
    const g = features.gist('Use \\*\\*kwargs\\*\\* here')
    expect(g).toBe('Use \\*\\*kwargs\\*\\* here')
    expect(plainText(g)).toBe('Use **kwargs** here')
  })
})

describe('activity lines of a post', () => {
  /** The activity text of the newest post on a fresh ticket, as stored. */
  const postedText = (body: string) => {
    // Its own project: the lanes test below counts the tickets of the shared one.
    const pid = db.insert(schema.projects).values({ name: 'activity' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/activity' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'activity line', repoId }, 'me')
    features.postUpdate(t.id, body, [], 'claude')
    return db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((text) => text.includes(`#${t.id} activity line`) && text.includes('posted'))!
  }

  it('shows the first code line of a body that opens with a fence', () => {
    const text = postedText('```rust\nlet x = 1;\n```')
    expect(plainText(text)).toMatch(/: let x = 1;$/)
    expect(text).toMatch(/: `let x = 1;`$/)
  })

  it('keeps a ticket title as written in its activity line: a code span in a title stays a code span', () => {
    const pid = db.insert(schema.projects).values({ name: 'title line' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/title' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'Fix `kwargs`', repoId }, 'me')
    features.postUpdate(t.id, 'Looked at it.', [], 'claude')
    const text = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .filter((x) => x.includes(`#${t.id} Fix`))
    expect(text.length).toBeGreaterThan(1)
    // Both the creation line and the post's line show the title as written.
    for (const line of text) expect(plainText(line)).toContain('Fix `kwargs`')
  })

  it('keeps a URL in a title as written: its underscores and stars are not escaped', () => {
    const title = 'Deploy https://site.example/_frr_next/~a*b[c] and see [docs](https://x.example/_a_/b) now'
    const pid = db.insert(schema.projects).values({ name: 'url title' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/url' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title, repoId }, 'me')
    features.postUpdate(t.id, 'Looked at it.', [], 'claude')
    const lines = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .filter((x) => x.includes(`#${t.id} `))
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) {
      expect(line).toContain('https://site.example/_frr_next/~a*b[c]')
      expect(line).toContain('https://x.example/_a_/b')
      expect(plainText(line)).toContain(title)
    }
  })

  it('keeps a task text as written in the sentence that says it was completed', () => {
    const pid = db.insert(schema.projects).values({ name: 'task line' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/task' })
      .returning()
      .get().id
    const t = features.createTicket(
      pid,
      { title: 'task line', repoId, tasks: ['Run `pnpm test` and check'] },
      'me',
    )
    const task = db.select().from(schema.tasks).where(eq(schema.tasks.ticketId, t.id)).get()!
    features.updateTask(task.id, { done: true }, 'me')
    const line = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('completed'))!
    expect(plainText(line)).toBe('completed "Run `pnpm test` and check" on #' + t.id + ' task line')
  })

  it('keeps a task text as written in the reworded, flagged and cleared sentences', () => {
    const pid = db.insert(schema.projects).values({ name: 'task sentences' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/tasks' })
      .returning()
      .get().id
    const text = 'Run *x* _y_ `pnpm` [a](https://e.x) now'
    const next = 'Ship *it* `now`'
    const t = features.createTicket(pid, { title: 'task sentences', repoId, tasks: [text] }, 'me')
    const task = db.select().from(schema.tasks).where(eq(schema.tasks.ticketId, t.id)).get()!
    features.updateTask(task.id, { text: next }, 'me')
    features.updateTask(task.id, { blocked: true, blockedReason: 'waiting' }, 'me')
    features.updateTask(task.id, { blocked: false }, 'me')
    const lines = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
    const sentence = (start: string) => lines.find((x) => x.startsWith(start))!
    expect(plainText(sentence('reworded'))).toBe(`reworded "${text}" to "${next}" on #${t.id} task sentences`)
    expect(plainText(sentence('flagged'))).toBe(
      `flagged "${next}" as blocked on #${t.id} task sentences: waiting`,
    )
    expect(plainText(sentence('cleared'))).toBe(
      `cleared the blocked flag on "${next}" on #${t.id} task sentences`,
    )
  })

  it('keeps a PR title as written in the line that says its ticket was opened', async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const pid = db.insert(schema.projects).values({ name: 'pr title' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/pr-title' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 21,
        title: 'Fix `kwargs` *now*',
        url: 'https://github.com/acme/app/pull/21',
        author: 'ana',
        headRef: 'feat/21',
        baseRef: 'main',
        headSha: 'abc6def0123',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(pid, () => 'pending')
    const line = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.includes(`for PR #${pr.number}`))!
    expect(plainText(line)).toContain('for PR #21 Fix `kwargs` *now*')
  })

  it('keeps a stage name as written in the lines that add and rename it', async () => {
    const { db, schema } = await import('#/db')
    const stages = await import('./stages')
    const pid = db.insert(schema.projects).values({ name: 'stage names' }).returning().get().id
    const made = stages.createStage(pid, { name: '_x_ *ship* now', kind: 'active' }, 'me')
    stages.updateStage(pid, made.id, { name: '_y_ *done* now' }, 'me')
    const lines = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
    expect(plainText(lines.find((x) => x.startsWith('added the stage'))!)).toBe(
      'added the stage _x_ *ship* now',
    )
    expect(plainText(lines.find((x) => x.startsWith('updated the stage'))!)).toBe(
      'updated the stage _x_ *ship* now (renamed to _y_ *done* now)',
    )
  })

  it('keeps the names in the stage, tag, project and repo lines as written', async () => {
    const { db, schema } = await import('#/db')
    const stages = await import('./stages')
    const projects = await import('./projects')
    const repos = await import('./repos')
    const pid = db.insert(schema.projects).values({ name: 'lines' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/lines' })
      .returning()
      .get().id
    const stage = stages.createStage(pid, { name: '_x_ *ship* now', kind: 'active' }, 'me')
    const t = features.createTicket(pid, { title: 'lines', repoId }, 'me')
    features.updateTicket(t.id, { status: stage.key, tags: ['_t_', 'Fix `kwargs`'] }, 'me')
    const updated = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('updated ticket'))!
    expect(plainText(updated)).toContain('tags → _t_, Fix `kwargs`')
    expect(plainText(updated)).toContain('status To do → _x_ *ship* now')

    // Each change is named, and a write that changes nothing has no line.
    const count = () =>
      db.select().from(schema.activity).where(eq(schema.activity.projectId, pid)).all().length
    const before = count()
    features.updateTicket(t.id, { title: 'lines', complexity: 'mid', workflowPreset: null }, 'me')
    expect(count()).toBe(before)
    features.updateTicket(t.id, { complexity: 'high', workflowPreset: 'light' }, 'me')
    const last = db.select().from(schema.activity).where(eq(schema.activity.projectId, pid)).all().at(-1)!
    expect(plainText(last.text)).toBe(`updated ticket #${t.id} lines (complexity → high, workflow → Light)`)
    features.updateTicket(t.id, { workflowPreset: null }, 'me')
    expect(
      plainText(
        db.select().from(schema.activity).where(eq(schema.activity.projectId, pid)).all().at(-1)!.text,
      ),
    ).toContain("(workflow → the project's)")

    const other = projects.createProject({ name: '_p_ *q*' }, 'me')
    const linesOf = (id: number) =>
      db
        .select()
        .from(schema.activity)
        .where(eq(schema.activity.projectId, id))
        .all()
        .map((r) => plainText(r.text))
    expect(linesOf(other.id).some((x) => x.includes('_p_ *q*'))).toBe(true)
    projects.updateProject(other.id, { name: '_p2_ *r*' }, 'me')
    expect(linesOf(other.id).some((x) => x.includes('_p2_ *r*'))).toBe(true)

    const gone = db
      .insert(schema.repos)
      .values({ projectId: pid, name: '_r_ *old*', repoPath: '/r/gone' })
      .returning()
      .get()
    await repos.deleteRepoIn(pid, gone.id, 'me')
    const repoLine = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('removed repo'))!
    expect(plainText(repoLine)).toContain('_r_ *old*')
  })

  it('keeps a decision option label as written in its activity line', () => {
    const pid = db.insert(schema.projects).values({ name: 'decision label' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/decision' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'decision label', repoId }, 'me')
    const q = features.askDecision(
      t.id,
      { body: 'which?', options: [{ label: 'Y*e*s' }, { label: 'No' }] },
      'claude',
    )
    features.decide(q.id, 0, '', 'enrique')
    const line = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('decided'))!
    expect(plainText(line)).toBe(`decided "Y*e*s" on #${t.id} decision label`)
  })

  it('writes one line for a question, one for its answer, and a reply names its ticket', async () => {
    const pid = db.insert(schema.projects).values({ name: 'one line' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/one-line' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'One line', repoId }, 'me')
    const q = features.askDecision(
      t.id,
      { body: 'which?', options: [{ label: 'Yes' }, { label: 'No' }] },
      'claude',
    )
    features.decide(q.id, 0, 'After Monday', 'enrique')
    const reply = features.addComment({ parentType: 'update', parentId: q.id, body: 'Thanks' }, 'claude')
    features.editComment(reply.id, 'Thank you', 'claude')
    await features.deleteComment(reply.id, 'claude')
    const lines = db.select().from(schema.activity).where(eq(schema.activity.projectId, pid)).all()
    expect(lines.slice(1).map((r) => [plainText(r.text), r.refType, r.refId])).toEqual(
      [
        `asked for a decision on #${t.id} One line: which?`,
        `decided "Yes" on #${t.id} One line: After Monday`,
        `replied on #${t.id} One line: Thanks`,
        `edited a reply on #${t.id} One line`,
        `deleted a reply by claude on #${t.id} One line: Thank you`,
      ].map((text) => [text, 'ticket', t.id]),
    )
  })

  it('keeps a relayed decision label as written in its activity line', () => {
    const pid = db.insert(schema.projects).values({ name: 'decision line' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/decision-line' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'decision line', repoId }, 'me')
    const q = features.askDecision(
      t.id,
      { body: 'which?', options: [{ label: 'Y*e*s' }, { label: 'No' }] },
      'claude',
    )
    features.relayDecision(q.id, { option: 0, words: 'yes' }, 'claude', { agent: true })
    const line = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('relayed the decision'))!
    expect(plainText(line)).toBe(`relayed the decision "Y*e*s" on #${t.id} decision line: yes`)
  })

  it('keeps a decision label as written in the bold of the answers the post keeps', () => {
    const pid = db.insert(schema.projects).values({ name: 'decision body' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/decision-body' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'decision body', repoId }, 'me')
    const options = [{ label: 'Y*e*s' }, { label: 'No' }]
    const relayed = features.askDecision(t.id, { body: 'which?', options }, 'claude')
    features.relayDecision(relayed.id, { option: 0, words: 'yes' }, 'claude', { agent: true })
    const decided = features.askDecision(t.id, { body: 'which again?', options }, 'claude')
    features.decide(decided.id, 0, '', 'enrique')
    const [chat] = features.listComments('update', relayed.id)
    expect(plainText(chat!.body)).toMatch(/^Decided in chat: Y\*e\*s/)
    const [human] = features.listComments('update', decided.id)
    expect(plainText(human!.body)).toMatch(/^Decided: Y\*e\*s/)
  })

  it('stores a decision label as one line, so its reply is one paragraph', () => {
    const pid = db.insert(schema.projects).values({ name: 'one line label' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/one-line' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'one line label', repoId }, 'me')
    const q = features.askDecision(
      t.id,
      { body: 'which?', options: [{ label: 'Y*e*s\n\nZ' }, { label: 'No' }] },
      'claude',
    )
    expect(features.getPost(q.id)!.decision![0]!.label).toBe('Y*e*s Z')
    features.decide(q.id, 0, '', 'enrique')
    const [reply] = features.listComments('update', q.id)
    expect(reply!.body).not.toContain('\n\n')
    expect(plainText(reply!.body)).toBe('Decided: Y*e*s Z')
  })

  it('keeps a summary change as markdown: literal stars render as stars, bold as bold', () => {
    const pid = db.insert(schema.projects).values({ name: 'change line' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'api', repoPath: '/r/change' })
      .returning()
      .get().id
    const t = features.createTicket(pid, { title: 'change line', repoId }, 'me')
    features.setSummary(t.id, { body: 'The summary.', change: '2*3 = 6 and 4*5' }, 'claude')
    features.setSummary(t.id, { body: 'The summary again.', change: '**Fixed** 2*3 = 6' }, 'claude')
    const text = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
      .find((x) => x.startsWith('updated the summary of'))!
    expect(plainText(text)).toMatch(/: Fixed 2\*3 = 6$/)
    expect(text).toContain(': **Fixed** 2\\*3 = 6')
  })

  it('keeps an escaped marker: the stored line reads back as the body shows it', () => {
    const text = postedText('Use \\*\\*kwargs\\*\\* here')
    expect(plainText(text)).toMatch(/: Use \*\*kwargs\*\* here$/)
  })
})

describe('a new ticket over several repos', () => {
  it('makes the repo it names the primary, with that repo’s branch, as an update does', async () => {
    const { db, schema } = await import('#/db')
    // Its own project: the lanes test below expects the project to hold no tickets.
    const own = db.insert(schema.projects).values({ name: 'several repos' }).returning().get().id
    const api = db
      .insert(schema.repos)
      .values({ projectId: own, name: 'api', repoPath: '/r/several-api', baseBranch: 'main' })
      .returning()
      .get().id
    const web = db
      .insert(schema.repos)
      .values({ projectId: own, name: 'web', repoPath: '/r/several-web', baseBranch: 'develop' })
      .returning()
      .get().id
    const named = features.createTicket(
      own,
      {
        title: 'named primary',
        repoId: web,
        branch: 'feat/web',
        repos: [{ repoId: api, branch: 'feat/api' }, { repoId: web }],
      },
      'me',
    )
    expect(named.repoId).toBe(web)
    expect(named.branch).toBe('feat/web')
    expect(named.baseBranch).toBe('develop')
    const full = features.getTicketFull(named.id)
    expect(full.repos.map((r) => [r.repoId, r.branch, r.primary])).toEqual([
      [web, 'feat/web', true],
      [api, 'feat/api', false],
    ])

    // Without a branch of its own, the named repo's branch from the list.
    const fromList = features.createTicket(
      own,
      {
        title: 'list branch',
        repoId: web,
        repos: [
          { repoId: api, branch: 'feat/api' },
          { repoId: web, branch: 'feat/web' },
        ],
      },
      'me',
    )
    expect(fromList.repoId).toBe(web)
    expect(fromList.branch).toBe('feat/web')

    // The first repo, when it is the one named, is as it was.
    const first = features.createTicket(
      own,
      { title: 'first primary', repoId: api, repos: [{ repoId: api, branch: 'feat/api' }, { repoId: web }] },
      'me',
    )
    expect(first.repoId).toBe(api)
    expect(first.branch).toBe('feat/api')

    // A repoId the list does not name is refused, and no ticket is left behind.
    const before = features.listTickets(own, { archived: 'include' }).length
    expect(() =>
      features.createTicket(
        own,
        { title: 'stray', repoId: 999, repos: [{ repoId: api }, { repoId: web }] },
        'me',
      ),
    ).toThrow(/repoId: repo 999 is not one of the repos listed/)
    expect(features.listTickets(own, { archived: 'include' }).length).toBe(before)
  })
})

describe('lanes', () => {
  it('branch off the parent, roll progress up and count by status', () => {
    expect(features.listTickets(projectId)).toEqual([])
    const parent = features.createTicket(
      projectId,
      { title: 'checkout', branch: 'feat/checkout', repoId: otherRepo - 1, tasks: ['plan'] },
      'me',
    )
    const api = features.createTicket(
      projectId,
      { title: 'api', parentId: parent.id, tasks: ['a', 'b'], status: 'in_progress' },
      'claude',
    )
    const web = features.createTicket(
      projectId,
      { title: 'web', parentId: parent.id, repoId: otherRepo },
      'codex',
    )
    const hooks = features.createTicket(
      projectId,
      { title: 'webhooks', parentId: api.id, tasks: ['c'] },
      'claude',
    )

    // Same repo: off the parent's branch. Other repo: that repo's base. Nested: off the lane's base.
    expect(api.baseBranch).toBe('feat/checkout')
    expect(api.repoId).toBe(parent.repoId)
    expect(web.baseBranch).toBe('develop')
    expect(hooks.baseBranch).toBe('feat/checkout')

    const [task] = features.getTicketFull(hooks.id).tasks
    features.updateTask(task!.id, { done: true }, 'claude')

    const top = features.listTickets(projectId, { parentId: null })
    expect(top.map((t) => t.id)).toEqual([parent.id])
    expect(top[0]!.progress).toEqual({ done: 0, total: 1 })
    expect(top[0]!.rollup).toEqual({ done: 1, total: 4 })
    expect(top[0]!.lanes).toEqual({
      total: 2,
      byStage: { in_progress: 1, todo: 1 },
    })

    features.postUpdate(hooks.id, 'signature check in', [], 'claude')
    const full = features.getTicketFull(hooks.id)
    expect(full.ancestors.map((a) => a.id)).toEqual([parent.id, api.id])

    const p = features.getTicketFull(parent.id)
    expect(p.lanes.map((l) => l.id).sort()).toEqual([api.id, web.id].sort())
    expect(p.updates).toEqual([])
    expect(features.getTicketFull(parent.id, { laneUpdates: true }).updates[0]!.lane).toEqual({
      id: hooks.id,
      title: 'webhooks',
    })
    // A sub-lane's update is the newest news of the lane above it.
    expect(p.lanes.find((l) => l.id === api.id)!.lastUpdate).toMatchObject({ text: 'signature check in' })
  })

  it('refuse a parent from another project', async () => {
    const { db, schema } = await import('#/db')
    const other = db.insert(schema.projects).values({ name: 'q' }).returning().get().id
    db.insert(schema.repos).values({ projectId: other, name: 'x', repoPath: '/r/x' }).run()
    const t = features.createTicket(other, { title: 'elsewhere' }, 'me')
    expect(() =>
      features.createTicket(projectId, { title: 'x', parentId: t.id, repoId: otherRepo }, 'me'),
    ).toThrow(/not in project/)
  })

  it("show their workspaces in the parent's git panel, tagged with the lane", async () => {
    const parent = features.createTicket(projectId, { title: 'panel', repoId: otherRepo }, 'me')
    const lane = features.createTicket(projectId, { title: 'lane', parentId: parent.id }, 'me')
    const sub = features.createTicket(projectId, { title: 'sub', parentId: lane.id }, 'me')
    features.addWorkspace(parent.id, { name: 'main-wt' }, 'me')
    features.addWorkspace(sub.id, { name: 'sub-wt', branch: 'feat/sub' }, 'codex')
    const git = await features.ticketGit(parent.id)
    expect(git.workspaces.map((w) => [w.name, w.lane?.id ?? null])).toEqual([
      ['main-wt', null],
      ['sub-wt', sub.id],
    ])
    expect((await features.ticketGit(sub.id)).workspaces.map((w) => w.lane)).toEqual([null])
  })

  it('carry a preview link agents set, change and clear', async () => {
    const t = features.createTicket(projectId, { title: 'preview', repoId: otherRepo }, 'me')
    expect(() =>
      features.addWorkspace(t.id, { name: 'wt', previewUrl: 'javascript:alert(1)' }, 'codex'),
    ).toThrow(/http/)
    const ws = features.addWorkspace(t.id, { name: 'wt', previewUrl: 'http://localhost:47101' }, 'codex')
    expect(ws.previewUrl).toBe('http://localhost:47101')
    expect(features.getTicketFull(t.id).workspaces.map((w) => w.previewUrl)).toEqual([
      'http://localhost:47101',
    ])
    expect(features.setWorkspacePreview(ws.id, 'http://example.com:3000', 'codex').previewUrl).toBe(
      'http://example.com:3000',
    )
    // Only links on this machine are checked.
    await expect(features.workspacePreview(ws.id)).rejects.toThrow(/localhost/)
    expect(() => features.setWorkspacePreview(ws.id, 'ftp://localhost', 'codex')).toThrow(/http/)
    expect(features.setWorkspacePreview(ws.id, null, 'codex').previewUrl).toBe('')
    // Without a link nothing is checked; the board says whether it could run one (no path: no).
    expect(await features.workspacePreview(ws.id)).toMatchObject({
      running: false,
      url: '',
      managed: null,
      cannotStart: 'the workspace has no local path',
    })
    expect(() => features.setWorkspacePreview(999_999, '', 'codex')).toThrow(/not found/)
  })

  it("carry the human's verdict on a ticket; disapproving cancels, taking it back reopens", () => {
    const a = features.createTicket(projectId, { title: 'a', repoId: otherRepo, tasks: ['x'] }, 'claude')
    const b = features.createTicket(projectId, { title: 'b', repoId: otherRepo, tasks: ['y'] }, 'claude')

    expect(features.setVerdict(a.id, 'approved', 'enrique')).toMatchObject({
      approvedBy: 'enrique',
      disapprovedAt: null,
    })

    const rejected = features.setVerdict(b.id, 'disapproved', 'enrique')
    expect(rejected).toMatchObject({ status: 'cancelled', disapprovedBy: 'enrique', approvedAt: null })

    // Switching straight to approved clears the disapproval and reopens it.
    expect(features.setVerdict(b.id, 'approved', 'enrique')).toMatchObject({
      status: 'todo',
      disapprovedAt: null,
      approvedBy: 'enrique',
    })
    // An undo puts back the stage and the call the ticket had before.
    features.updateTicket(b.id, { status: 'review' }, 'claude')
    features.setVerdict(b.id, 'disapproved', 'enrique')
    expect(features.setVerdict(b.id, 'approved', 'enrique', { reopenTo: 'review' })).toMatchObject({
      status: 'review',
      approvedBy: 'enrique',
    })
    features.setVerdict(a.id, null, 'enrique')
    expect(features.getTicket(a.id)).toMatchObject({ approvedAt: null, approvedBy: '', status: 'todo' })
  })

  it('a reopened ticket is no longer disapproved, and a second disapproval cancels it again', () => {
    const c = features.createTicket(projectId, { title: 'c', repoId: otherRepo, tasks: ['z'] }, 'claude')
    features.updateTicket(c.id, { status: 'review' }, 'claude')
    expect(features.setVerdict(c.id, 'disapproved', 'enrique')).toMatchObject({
      status: 'cancelled',
      disapprovedBy: 'enrique',
    })
    // The human reopens it: no disapproval is left on work in progress.
    features.updateTicket(c.id, { status: 'in_progress' }, 'enrique')
    expect(features.getTicket(c.id)).toMatchObject({
      status: 'in_progress',
      disapprovedAt: null,
      disapprovedBy: '',
    })
    // The agent hands it off again: still not disapproved.
    features.updateTicket(c.id, { status: 'review' }, 'claude')
    expect(features.getTicket(c.id)).toMatchObject({ status: 'review', disapprovedAt: null })
    expect(features.setVerdict(c.id, 'disapproved', 'enrique')).toMatchObject({
      status: 'cancelled',
      disapprovedBy: 'enrique',
    })
  })

  it('refuse a verdict on a lane: its stage is the call', () => {
    const parent = features.createTicket(projectId, { title: 'lane verdicts', repoId: otherRepo }, 'me')
    const a = features.createTicket(projectId, { title: 'a', parentId: parent.id, tasks: ['x'] }, 'claude')
    const b = features.createTicket(projectId, { title: 'b', parentId: parent.id, tasks: ['y'] }, 'claude')
    for (const verdict of ['approved', 'disapproved', null] as const)
      expect(() => features.setVerdict(a.id, verdict, 'enrique')).toThrow(/judged by its stage/)
    expect(features.getTicket(a.id)).toMatchObject({ status: 'todo', approvedAt: null, disapprovedAt: null })

    // Cancelling and moving on stages is how a lane is dropped or accepted.
    features.updateTicket(b.id, { status: 'cancelled' }, 'enrique')
    const row = features.listTickets(projectId).find((t) => t.id === parent.id)!
    expect(row.lanes).toEqual({ total: 2, byStage: { cancelled: 1, todo: 1 } })
    // The cancelled lane's task is no longer part of the work.
    expect(row.rollup).toEqual({ done: 0, total: 1 })
    for (const lane of features.getTicketFull(parent.id).lanes)
      for (const key of ['approvedAt', 'approvedBy', 'disapprovedAt', 'disapprovedBy'])
        expect(lane).not.toHaveProperty(key)
  })

  it('carry tags: cleaned up, filterable in any casing', () => {
    expect(features.cleanTags(['  High ', 'high', '', 'Forms  UI', 'x'.repeat(50)])).toEqual([
      'High',
      'Forms UI',
      'x'.repeat(40),
    ])
    const parent = features.createTicket(projectId, { title: 'audit', repoId: otherRepo }, 'me')
    const a = features.createTicket(projectId, { title: 'a', parentId: parent.id, tags: ['High'] }, 'claude')
    const b = features.createTicket(projectId, { title: 'b', parentId: parent.id, tags: ['Low'] }, 'claude')
    features.updateTicket(b.id, { tags: ['Cosmetic', 'cosmetic', 'Forms'] }, 'claude')
    expect(features.getTicket(b.id).tags).toEqual(['Cosmetic', 'Forms'])
    const tagged = (tag: string) =>
      features.listTickets(projectId, { parentId: parent.id, tag }).map((t) => t.id)
    expect(tagged('high')).toEqual([a.id])
    expect(tagged('FORMS')).toEqual([b.id])
    expect(tagged('Low')).toEqual([])
  })

  it('go with the ticket, or move up a level with keepLanes', async () => {
    const a = features.createTicket(projectId, { title: 'a', repoId: otherRepo }, 'me')
    const b = features.createTicket(projectId, { title: 'b', parentId: a.id }, 'me')
    const c = features.createTicket(projectId, { title: 'c', parentId: b.id }, 'me')
    await features.deleteTicket(b.id, 'me', { keepLanes: true })
    expect(features.getTicket(c.id).parentId).toBe(a.id)
    await features.deleteTicket(a.id, 'me')
    expect(() => features.getTicket(c.id)).toThrow()
  })
})

describe('the agent loop', () => {
  // A project of its own, so the other tests' tickets do not show up in its lists.
  let pid: number
  let repoId: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'loop' }).returning().get().id
    repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/app', githubRepo: 'acme/app' })
      .returning()
      .get().id
  })

  it('shares tickets: an agent claims one, another can take it over', () => {
    const t = features.createTicket(pid, { title: 'claim me' }, 'enrique')
    expect(features.claimTicket(t.id, 'claude', { branch: 'feat/claim' })).toMatchObject({
      assignee: 'claude',
      status: 'in_progress',
      branch: 'feat/claim',
    })
    // Claiming again is harmless; another agent claiming or self-assigning takes it over.
    expect(features.claimTicket(t.id, 'claude').assignee).toBe('claude')
    expect(features.claimTicket(t.id, 'codex').assignee).toBe('codex')
    expect(features.updateTicket(t.id, { assignee: 'claude' }, 'claude', { agent: true }).assignee).toBe(
      'claude',
    )
    // The human reassigning from the UI.
    expect(features.updateTicket(t.id, { assignee: 'codex' }, 'enrique').assignee).toBe('codex')
    features.updateTicket(t.id, { status: 'done' }, 'enrique')
    expect(() => features.claimTicket(t.id, 'codex')).toThrow(/is done \(Done\)/)
  })

  it('filters tickets by status, assignee and text', () => {
    const a = features.createTicket(
      pid,
      { title: 'Stripe webhooks', status: 'blocked', assignee: 'claude' },
      'me',
    )
    const b = features.createTicket(pid, { title: 'b', body: 'retry the WEBHOOK', status: 'todo' }, 'me')
    const ids = (f: import('./features').TicketFilter) => features.listTickets(pid, f).map((t) => t.id)
    expect(ids({ status: ['blocked'] })).toEqual([a.id])
    expect(ids({ status: ['todo'], assignee: '' })).toEqual([b.id])
    expect(ids({ q: 'webhook' }).sort()).toEqual([a.id, b.id].sort())
    expect(ids({ q: 'webhook', assignee: 'claude' })).toEqual([a.id])
  })

  it('rewords and removes tasks, logging both', async () => {
    const { dailyReport, today } = await import('./daily')
    const t = features.createTicket(pid, { title: 'plan', tasks: ['a', 'b'] }, 'me')
    const [a, b] = features.getTicketFull(t.id).tasks
    features.updateTask(a!.id, { text: 'a, properly' }, 'claude')
    features.deleteTask(b!.id, 'claude')
    expect(features.getTicketFull(t.id).tasks.map((x) => x.text)).toEqual(['a, properly'])
    expect(features.listTickets(pid).find((x) => x.id === t.id)!.progress).toEqual({ done: 0, total: 1 })
    const texts = JSON.stringify(dailyReport(today(), pid))
    expect(texts).toContain('reworded \\"a\\" to \\"a, properly\\"')
    expect(texts).toContain('removed \\"b\\"')
  })

  it('shows thread counts on the ticket and its posts, and the threads waiting on an agent', () => {
    const t = features.createTicket(pid, { title: 'threads', assignee: 'claude' }, 'enrique')
    const u = features.postUpdate(t.id, 'first pass done', [], 'claude')
    const other = features.createTicket(pid, { title: 'not mine', assignee: 'codex' }, 'enrique')
    features.addComment({ parentType: 'ticket', parentId: other.id, body: 'hi codex' }, 'enrique')

    expect(features.listOpenThreads(pid, 'claude')).toEqual([])
    // The human answers under the update: the agent owns it, so it waits on the agent.
    features.addComment({ parentType: 'update', parentId: u.id, body: 'looks off on mobile' }, 'enrique')
    features.addComment({ parentType: 'update', parentId: u.id, body: 'see the header' }, 'enrique')
    const full = features.getTicketFull(t.id)
    // The ticket's own thread is its posts.
    expect(full.thread).toMatchObject({ count: 1, lastAuthor: 'claude' })
    expect(full.updates[0]!.thread).toMatchObject({ count: 2, lastAuthor: 'enrique' })
    expect(features.listOpenThreads(pid, 'claude')).toMatchObject([
      { parentType: 'update', parentId: u.id, ticketId: t.id, waiting: 2, last: { text: 'see the header' } },
    ])

    // Answering closes it; a new word from the human reopens it with one waiting.
    features.addComment({ parentType: 'update', parentId: u.id, body: 'fixed' }, 'claude')
    expect(features.listOpenThreads(pid, 'claude')).toEqual([])
    features.addComment({ parentType: 'update', parentId: u.id, body: 'thanks' }, 'enrique')
    expect(features.listOpenThreads(pid, 'claude')).toMatchObject([{ waiting: 1 }])
    // Codex's thread is codex's.
    expect(features.listOpenThreads(pid, 'codex')).toMatchObject([
      { parentType: 'ticket', parentId: other.id },
    ])
  })

  it('keeps one feed of posts: progress or discussion, with replies under each', () => {
    const t = features.createTicket(pid, { title: 'one feed', assignee: 'claude' }, 'enrique')
    const step = features.postUpdate(t.id, 'did X', [], 'claude')
    expect(step.progress).toBe(true)
    // A comment on the ticket is a post, not progress; with replyTo it is a reply under that post.
    const question = features.addComment({ parentType: 'ticket', parentId: t.id, body: 'why X?' }, 'enrique')
    expect(question).toMatchObject({ ticketId: t.id, progress: false, author: 'enrique' })
    const answer = features.addComment(
      { parentType: 'ticket', parentId: t.id, replyTo: question.id, body: 'because Y' },
      'claude',
    )
    expect(answer).toMatchObject({ parentType: 'update', parentId: question.id, replyTo: null })
    const elsewhere = features.createTicket(pid, { title: 'elsewhere' }, 'enrique')
    expect(() =>
      features.addComment(
        { parentType: 'ticket', parentId: elsewhere.id, replyTo: question.id, body: 'x' },
        'claude',
      ),
    ).toThrow(/is not on ticket/)

    const full = features.getTicketFull(t.id)
    expect(full.updates.map((u) => [u.body, u.progress, u.thread.count])).toEqual([
      ['why X?', false, 1],
      ['did X', true, 0],
    ])
    expect(full.thread).toMatchObject({ count: 2, lastAuthor: 'enrique' })
    expect(features.listComments('ticket', t.id).map((c) => [c.body, 'progress' in c && c.progress])).toEqual(
      [
        ['did X', true],
        ['why X?', false],
      ],
    )
  })

  it('takes a question off the threads once it is answered, by a decision or by a reply under it', () => {
    const t = features.createTicket(pid, { title: 'answered', assignee: 'claude' }, 'enrique')
    const card = features.askDecision(
      t.id,
      { body: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }] },
      'claude',
    )
    const forHuman = () => features.listHumanThreads(pid, ['enrique']).filter((th) => th.ticketId === t.id)
    expect(forHuman()).toEqual([])
    features.decide(card.id, 0, '', 'enrique')
    expect(forHuman()).toEqual([])

    // A plain question the human answers with a reply under it.
    const question = features.postUpdate(t.id, 'Should drafts be included?', [], 'claude', {
      progress: false,
    })
    expect(forHuman()).toMatchObject([{ parentType: 'ticket', parentId: t.id }])
    features.addComment({ parentType: 'update', parentId: question.id, body: 'drafts too' }, 'enrique')
    expect(forHuman()).toEqual([])
    features.addComment({ parentType: 'update', parentId: question.id, body: 'thanks' }, 'claude')

    // The human's post that the agent answers under it leaves the agent's threads.
    const ask = features.addComment(
      { parentType: 'ticket', parentId: t.id, body: 'make header bigger' },
      'enrique',
    )
    const forAgent = () =>
      features
        .listOpenThreads(pid, 'claude')
        .filter((th) => th.parentType === 'ticket' && th.parentId === t.id)
    expect(forAgent()).toMatchObject([{ parentType: 'ticket', parentId: t.id, last: { author: 'enrique' } }])
    features.addComment({ parentType: 'ticket', parentId: t.id, replyTo: ask.id, body: 'done' }, 'claude')
    expect(forAgent()).toEqual([])
  })

  it('keeps an earlier question waiting when only a later one is answered', () => {
    const t = features.createTicket(pid, { title: 'two questions', assignee: 'claude' }, 'enrique')
    const first = features.postUpdate(t.id, 'Should drafts be included?', [], 'claude', { progress: false })
    const second = features.postUpdate(t.id, 'Which colour?', [], 'claude', { progress: false })
    features.addComment({ parentType: 'update', parentId: second.id, body: 'blue' }, 'enrique')
    const forHuman = () => features.listHumanThreads(pid, ['enrique']).filter((th) => th.ticketId === t.id)
    expect(forHuman()).toMatchObject([{ parentType: 'ticket', parentId: t.id, last: { id: first.id } }])

    // The same for the agent: the human's later post is answered, the earlier one still waits on the agent.
    const hFirst = features.postUpdate(t.id, 'first human post', [], 'enrique', { progress: false })
    const hSecond = features.postUpdate(t.id, 'second human post', [], 'enrique', { progress: false })
    features.addComment({ parentType: 'update', parentId: hSecond.id, body: 'noted' }, 'claude')
    const forAgent = () =>
      features
        .listOpenThreads(pid, 'claude')
        .filter((th) => th.parentType === 'ticket' && th.parentId === t.id)
    expect(forAgent()).toMatchObject([{ parentType: 'ticket', parentId: t.id, last: { id: hFirst.id } }])
  })

  it("does not wait on an earlier question once the reply under the answer post is the caller's own", () => {
    const t = features.createTicket(pid, { title: 'own answer', assignee: 'claude' }, 'enrique')
    // The human's question, answered by the agent's post that is answered under by a reply from each in turn.
    const question = features.postUpdate(t.id, 'Should drafts be included?', [], 'claude', {
      progress: false,
    })
    const forHuman = () => features.listHumanThreads(pid, ['enrique']).filter((th) => th.ticketId === t.id)
    expect(forHuman()).toMatchObject([{ parentType: 'ticket', parentId: t.id, last: { id: question.id } }])
    const answer = features.postUpdate(t.id, 'Yes, include drafts', [], 'enrique', { progress: false })
    expect(forHuman()).toEqual([])
    features.addComment(
      { parentType: 'update', parentId: answer.id, body: 'done, drafts included' },
      'claude',
    )
    expect(forHuman()).toMatchObject([{ parentType: 'update', parentId: answer.id }])
    features.addComment({ parentType: 'update', parentId: answer.id, body: 'thanks' }, 'enrique')
    expect(forHuman()).toEqual([])

    // The same for the agent, on a ticket of its own: the human's post is answered by the agent's post, which the human
    // replies under and the agent replies under in turn.
    const tabs = features.createTicket(pid, { title: 'tabs', assignee: 'claude' }, 'enrique')
    const ask = features.postUpdate(tabs.id, 'Please use tabs, not spaces', [], 'enrique', {
      progress: false,
    })
    const forAgent = () => features.listOpenThreads(pid, 'claude').filter((th) => th.ticketId === tabs.id)
    expect(forAgent()).toMatchObject([{ parentType: 'ticket', parentId: tabs.id, last: { id: ask.id } }])
    const done = features.postUpdate(tabs.id, 'Done: tabs everywhere', [], 'claude', { progress: false })
    expect(forAgent()).toEqual([])
    features.addComment(
      { parentType: 'update', parentId: done.id, body: 'Thanks, also the tests?' },
      'enrique',
    )
    expect(forAgent()).toMatchObject([{ parentType: 'update', parentId: done.id }])
    features.addComment({ parentType: 'update', parentId: done.id, body: 'Yes, the tests too' }, 'claude')
    expect(forAgent()).toEqual([])
  })

  it("counts only progress posts as a lane's last update", () => {
    const parent = features.createTicket(pid, { title: 'parent' }, 'enrique')
    const lane = features.createTicket(pid, { title: 'lane', parentId: parent.id }, 'claude')
    features.postUpdate(lane.id, 'built the form', [], 'claude')
    features.postUpdate(lane.id, 'which colour?', [], 'claude', { progress: false })
    expect(features.getTicketFull(parent.id).lanes[0]!.lastUpdate).toMatchObject({ text: 'built the form' })
  })

  it('lets the author or the human edit and delete a post or reply, nobody else', async () => {
    const t = features.createTicket(pid, { title: 'edits' }, 'enrique')
    const p = features.postUpdate(t.id, 'first draft', [], 'claude')
    expect(() => features.editPost(p.id, { body: 'mine now' }, 'codex')).toThrow(/only claude or the human/)
    const edited = features.editPost(p.id, { body: 'second draft' }, 'claude')
    expect(edited.body).toBe('second draft')
    expect(edited.editedAt).toBeTruthy()
    // Flipping the mark alone is not an edit of the text.
    expect(features.editPost(p.id, { progress: false }, 'enrique', { human: true })).toMatchObject({
      progress: false,
      editedAt: edited.editedAt,
    })
    const r = features.addComment({ parentType: 'update', parentId: p.id, body: 'nice' }, 'enrique')
    features.addComment({ parentType: 'update', parentId: p.id, replyTo: r.id, body: 'thanks' }, 'claude')
    await expect(features.deleteComment(r.id, 'claude')).rejects.toThrow(/only enrique or the human/)
    expect(features.editComment(r.id, 'very nice', 'enrique').body).toBe('very nice')
    await features.deleteComment(r.id, 'enrique')
    expect(features.listComments('update', p.id)).toEqual([])
    // Deleting a post takes its replies with it.
    features.addComment({ parentType: 'update', parentId: p.id, body: 'one more' }, 'enrique')
    await features.deletePost(p.id, 'enrique', { human: true })
    expect(features.getTicketFull(t.id).updates).toEqual([])
    expect(features.listComments('update', p.id)).toEqual([])
  })

  it("puts a question on an agent's ticket in its threads until it answers on the ticket", () => {
    const t = features.createTicket(pid, { title: 'ask me', assignee: 'claude' }, 'enrique')
    features.postUpdate(t.id, 'started', [], 'claude')
    features.addComment({ parentType: 'ticket', parentId: t.id, body: 'can you also do Y?' }, 'enrique')
    expect(features.listOpenThreads(pid, 'claude').filter((th) => th.ticketId === t.id)).toMatchObject([
      { parentType: 'ticket', parentId: t.id, waiting: 1, last: { author: 'enrique' } },
    ])
    features.addComment({ parentType: 'ticket', parentId: t.id, body: 'yes, on it' }, 'claude')
    expect(features.listOpenThreads(pid, 'claude').filter((th) => th.ticketId === t.id)).toEqual([])
  })

  it("keeps files with a ticket's instructions, with local paths, until removed or the ticket goes", async () => {
    const uploads = await import('./uploads')
    const { db, schema } = await import('#/db')
    const t = features.createTicket(pid, { title: 'with files' }, 'enrique')
    const a = await uploads.saveBase64('spec.md', Buffer.from('# spec').toString('base64'), 'enrique')
    const b = await uploads.saveBase64('mock.png', Buffer.from([0x89, 0x50]).toString('base64'), 'enrique')
    const files = features.attachToTicket(t.id, [a.id, b.id], 'enrique')
    expect(files.map((x) => [x.name, Boolean(x.path)])).toEqual([
      ['spec.md', true],
      ['mock.png', true],
    ])
    // A file already on something else is refused.
    expect(() => features.attachToTicket(t.id, [a.id], 'enrique')).toThrow(/already attached/)
    await features.removeTicketFile(t.id, a.id, 'enrique')
    expect(features.getTicketFull(t.id).attachments.map((x) => x.name)).toEqual(['mock.png'])
    const other = features.createTicket(pid, { title: 'other' }, 'enrique')
    await expect(features.removeTicketFile(other.id, b.id, 'enrique')).rejects.toThrow(/not found/)
    // Deleting the ticket takes its files' rows with it.
    await features.deleteTicket(t.id, 'enrique')
    expect(db.select().from(schema.attachments).where(eq(schema.attachments.id, b.id)).get()).toBeUndefined()
  })

  it('takes the bytes of a deleted post, reply, ticket or removed file off the store with its row', async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const onDisk = (storedAs: string) => fs.existsSync(fileStore.localPath(storedAs))
    const file = (name: string) => uploads.saveBase64(name, Buffer.from(name).toString('base64'), 'enrique')
    const t = features.createTicket(pid, { title: 'files go with it' }, 'enrique')
    const instructions = await file('instructions.md')
    features.attachToTicket(t.id, [instructions.id], 'enrique')
    const shot = await file('post-shot.png')
    features.postUpdate(t.id, 'with a shot', [shot.id], 'claude')
    const postId = features.getTicketFull(t.id).updates.find((u) => u.body === 'with a shot')!.id
    const note = await file('reply-note.txt')
    features.addComment(
      { parentType: 'update', parentId: postId, body: 'with a note', attachmentIds: [note.id] },
      'enrique',
    )
    expect([onDisk(shot.storedAs), onDisk(note.storedAs)]).toEqual([true, true])
    await features.deletePost(postId, 'enrique', { human: true })
    expect([onDisk(shot.storedAs), onDisk(note.storedAs)]).toEqual([false, false])
    expect(onDisk(instructions.storedAs)).toBe(true)
    await features.removeTicketFile(t.id, instructions.id, 'enrique')
    expect(onDisk(instructions.storedAs)).toBe(false)
    const gone = features.createTicket(pid, { title: 'deleted with its file' }, 'enrique')
    const spec = await file('gone-spec.md')
    features.attachToTicket(gone.id, [spec.id], 'enrique')
    await features.deleteTicket(gone.id, 'enrique')
    expect(onDisk(spec.storedAs)).toBe(false)
  })

  it('takes the file of a deleted reply, and of the replies under it, off the store', async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const onDisk = (storedAs: string) => fs.existsSync(fileStore.localPath(storedAs))
    const t = features.createTicket(pid, { title: 'replies with files' }, 'enrique')
    features.postUpdate(t.id, 'a post for replies', [], 'claude')
    const postId = features.getTicketFull(t.id).updates.find((u) => u.body === 'a post for replies')!.id
    const r = features.addComment({ parentType: 'update', parentId: postId, body: 'parent reply' }, 'enrique')
    const nested = await uploads.saveBase64('nested.txt', Buffer.from('nested').toString('base64'), 'enrique')
    features.addComment(
      { parentType: 'update', parentId: postId, replyTo: r.id, body: 'nested', attachmentIds: [nested.id] },
      'claude',
    )
    await features.deleteComment(r.id, 'enrique')
    expect(onDisk(nested.storedAs)).toBe(false)
  })

  it('leaves no reply pointing at a reply whose files are still being removed', async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const t = features.createTicket(pid, { title: 'a reply deleted while another comes in' }, 'enrique')
    features.postUpdate(t.id, 'a post under which the reply goes', [], 'claude')
    const postId = features
      .getTicketFull(t.id)
      .updates.find((u) => u.body === 'a post under which the reply goes')!.id
    const file = await uploads.saveBase64('slow-reply.txt', Buffer.from('slow').toString('base64'), 'enrique')
    const r = features.addComment(
      { parentType: 'update', parentId: postId, body: 'a reply', attachmentIds: [file.id] },
      'enrique',
    )
    // A store that takes time to remove a file: a reply to r comes in while the file is removed.
    const removeFile = fileStore.delete.bind(fileStore)
    let late = false
    const slow = vi.spyOn(fileStore, 'delete').mockImplementation(async (key) => {
      if (!late) {
        late = true
        features.addComment(
          { parentType: 'update', parentId: postId, replyTo: r.id, body: 'answer that came too late' },
          'claude',
        )
      }
      await removeFile(key)
    })
    try {
      await features.deleteComment(r.id, 'enrique')
    } finally {
      slow.mockRestore()
    }
    expect(late).toBe(true)
    expect(features.listComments('update', postId)).toEqual([])
  })

  it("leaves no reply pointing at a deleted reply when it comes in while a nested reply's files are removed", async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const t = features.createTicket(pid, { title: 'a thread deleted while a reply comes in' }, 'enrique')
    const postId = features.postUpdate(t.id, 'a post whose thread goes', [], 'claude').id
    const reply = (body: string, replyTo?: number, attachmentIds?: number[]) =>
      features.addComment({ parentType: 'update', parentId: postId, replyTo, body, attachmentIds }, 'enrique')
    const root = reply('a reply with no file')
    const file = await uploads.saveBase64(
      'nested-slow.txt',
      Buffer.from('slow').toString('base64'),
      'enrique',
    )
    reply('nested, with a file', root.id, [file.id])
    // The nested reply's file is removed in a later round than the root's: the answer to the root comes in then.
    const removeFile = fileStore.delete.bind(fileStore)
    let late = false
    const slow = vi.spyOn(fileStore, 'delete').mockImplementation(async (key) => {
      if (!late) reply('an answer to the root reply', root.id)
      late = true
      await removeFile(key)
    })
    try {
      await features.deleteComment(root.id, 'enrique')
    } finally {
      slow.mockRestore()
    }
    expect(late).toBe(true)
    expect(features.listComments('update', postId)).toEqual([])
  })

  it("takes the files of the replies under a deleted ticket's posts off the store", async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const onDisk = (storedAs: string) => fs.existsSync(fileStore.localPath(storedAs))
    const t = features.createTicket(pid, { title: 'replies of a deleted ticket' }, 'enrique')
    features.postUpdate(t.id, 'a post of a ticket that goes', [], 'claude')
    const postId = features
      .getTicketFull(t.id)
      .updates.find((u) => u.body === 'a post of a ticket that goes')!.id
    const reply = await uploads.saveBase64(
      'deleted-reply.txt',
      Buffer.from('reply').toString('base64'),
      'enrique',
    )
    const r = features.addComment(
      { parentType: 'update', parentId: postId, body: 'a reply', attachmentIds: [reply.id] },
      'enrique',
    )
    const nested = await uploads.saveBase64(
      'nested-reply.txt',
      Buffer.from('nested').toString('base64'),
      'enrique',
    )
    features.addComment(
      { parentType: 'update', parentId: postId, replyTo: r.id, body: 'nested', attachmentIds: [nested.id] },
      'claude',
    )
    expect([onDisk(reply.storedAs), onDisk(nested.storedAs)]).toEqual([true, true])
    await features.deleteTicket(t.id, 'enrique')
    expect([onDisk(reply.storedAs), onDisk(nested.storedAs)]).toEqual([false, false])
  })

  it('takes the files of a deleted project off the store', async () => {
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const projects = await import('./projects')
    const own = db.insert(schema.projects).values({ name: 'going' }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId: own, name: 'going', repoPath: '/r/going', baseBranch: 'main' })
      .run()
    const t = features.createTicket(own, { title: 'in a project that goes' }, 'enrique')
    const spec = await uploads.saveBase64(
      'project-spec.md',
      Buffer.from('spec').toString('base64'),
      'enrique',
    )
    features.attachToTicket(t.id, [spec.id], 'enrique')
    features.postUpdate(t.id, 'a post in the project', [], 'claude')
    const postId = features.getTicketFull(t.id).updates.find((u) => u.body === 'a post in the project')!.id
    const note = await uploads.saveBase64(
      'project-note.txt',
      Buffer.from('note').toString('base64'),
      'enrique',
    )
    features.addComment(
      { parentType: 'update', parentId: postId, body: 'a note', attachmentIds: [note.id] },
      'enrique',
    )
    expect(fs.existsSync(fileStore.localPath(spec.storedAs))).toBe(true)
    expect(fs.existsSync(fileStore.localPath(note.storedAs))).toBe(true)
    await projects.deleteProject(own, 'enrique')
    expect(fs.existsSync(fileStore.localPath(spec.storedAs))).toBe(false)
    expect(fs.existsSync(fileStore.localPath(note.storedAs))).toBe(false)
  })

  it('creates a ticket with files, and creates nothing when one of them cannot be attached', async () => {
    const uploads = await import('./uploads')
    const a = await uploads.saveBase64('shot.png', Buffer.from([0x89, 0x50]).toString('base64'), 'enrique')
    const t = features.createTicket(pid, { title: 'born with files', attachmentIds: [a.id] }, 'enrique')
    expect(features.getTicketFull(t.id).attachments.map((x) => x.name)).toEqual(['shot.png'])
    const before = features.listTickets(pid).length
    expect(() =>
      features.createTicket(pid, { title: 'reuses a file', attachmentIds: [a.id] }, 'enrique'),
    ).toThrow(/already attached/)
    expect(() =>
      features.createTicket(pid, { title: 'no such file', attachmentIds: [999_999] }, 'enrique'),
    ).toThrow(/not found/)
    expect(features.listTickets(pid)).toHaveLength(before)
  })

  it('the spec step card carries two decisive questions on two options, one recommended, and is accepted', () => {
    const t = features.createTicket(pid, { title: 'two decisive questions', assignee: 'claude' }, 'enrique')
    features.claimTicket(t.id, 'claude')
    // One card for the spec step: every question with its two readings in the body, and two options.
    // Four reading options with two recommended would be refused: the board allows one recommended option.
    const body = [
      'Q1, which db? Reading A (recommended): SQLite. Reading B: Postgres.',
      'Q2, which cache? Reading A: none. Reading B (recommended): Redis.',
    ].join('\n')
    const options = [
      { label: 'Take every recommended reading', recommended: true },
      { label: 'Answer each question in the reply' },
    ]
    const card = features.askDecision(t.id, { body, options }, 'claude')
    expect(card).toMatchObject({
      decision: [
        { label: 'Take every recommended reading', recommended: true },
        { label: 'Answer each question in the reply' },
      ],
    })
    expect(features.getTicket(t.id).status).toBe('blocked')
  })

  it('asks the human for a decision: blocks the ticket, and unblocks it once nothing is left open', () => {
    const t = features.createTicket(pid, { title: 'decide me', assignee: 'claude' }, 'enrique')
    features.claimTicket(t.id, 'claude')
    const options = [
      { label: 'Postgres', detail: 'one more service to run' },
      { label: 'SQLite', recommended: true },
    ]
    expect(() => features.askDecision(t.id, { body: 'which db?', options: [options[0]!] }, 'claude')).toThrow(
      /2 to 5/,
    )
    expect(() =>
      features.askDecision(
        t.id,
        { body: 'which db?', options: options.map((o) => ({ ...o, recommended: true })) },
        'claude',
      ),
    ).toThrow(/at most one/)

    const q1 = features.askDecision(t.id, { body: 'which db?', options }, 'claude')
    const q2 = features.askDecision(t.id, { body: 'which cache?', options }, 'claude')
    expect(q1).toMatchObject({
      progress: false,
      decision: [{ label: 'Postgres' }, { label: 'SQLite', recommended: true }],
    })
    expect(features.getTicket(t.id).status).toBe('blocked')
    expect(features.listTickets(pid, { q: 'decide me' })[0]!.decisions).toBe(2)

    // Deciding one: answered as a reply under the card; the other keeps the ticket blocked.
    expect(() => features.decide(q1.id, 5, '', 'enrique')).toThrow(/no option 5/)
    features.decide(q1.id, 1, 'keep it simple', 'enrique')
    expect(features.getPost(q1.id)).toMatchObject({ decidedOption: 1, decidedBy: 'enrique' })
    expect(features.listComments('update', q1.id).map((c) => c.body)).toEqual([
      'Decided: **SQLite**\n\nkeep it simple',
    ])
    expect(features.getTicket(t.id).status).toBe('blocked')
    // The agent sees the answer waiting on it.
    expect(features.listOpenThreads(pid, 'claude').some((th) => th.parentId === q1.id)).toBe(true)

    features.decide(q2.id, 0, '', 'enrique')
    expect(features.getTicket(t.id).status).toBe('in_progress')
    expect(features.listTickets(pid, { q: 'decide me' })[0]!.decisions).toBe(0)
    // Changing an answer says so.
    features.decide(q2.id, 1, '', 'enrique')
    expect(features.listComments('update', q2.id).at(-1)!.body).toBe('Changed the decision to: **SQLite**')
    // A plain post is not a decision.
    const plain = features.postUpdate(t.id, 'just a note', [], 'claude')
    expect(() => features.decide(plain.id, 0, '', 'enrique')).toThrow(/not a decision/)
    // block: false leaves the stage alone.
    features.askDecision(t.id, { body: 'naming?', options, block: false }, 'claude')
    expect(features.getTicket(t.id).status).toBe('in_progress')
  })

  it("records the orchestrator's relay of an answer given in the chat, which the human's own answer replaces", async () => {
    const { db, schema } = await import('#/db')
    // What a refused call says: its status, code and message.
    const refusal = (call: () => unknown) => {
      try {
        call()
      } catch (err) {
        const e = err as { status?: number; code?: string; message: string }
        return { status: e.status, code: e.code, message: e.message }
      }
      throw new Error('the call went through')
    }
    const relay = (
      postId: number,
      input: { option: number; words: string; as?: string },
      actor = 'claude',
      agent = true,
    ) => features.relayDecision(postId, input, actor, { agent })
    const options = [{ label: 'Postgres' }, { label: 'SQLite', recommended: true }]
    const t = features.createTicket(pid, { title: 'relayed answer', status: 'in_progress' }, 'enrique')
    const q1 = features.askDecision(t.id, { body: 'which db?', options }, 'claude')
    const q2 = features.askDecision(t.id, { body: 'which cache?', options }, 'claude')
    const plain = features.postUpdate(t.id, 'just a note', [], 'claude')
    // A plain post reads the defaults: no relay.
    expect(features.getPost(plain.id)).toMatchObject({ relayedBy: '', relayedText: '' })

    // Refused, and nothing changes: a human caller, any call with as, blank or over-long words, an option
    // the card lacks, a post that is not a decision.
    expect(refusal(() => relay(q1.id, { option: 1, words: 'SQLite' }, 'enrique', false))).toMatchObject({
      status: 403,
      message: 'only a connected agent relays a decision: the human answers the card',
    })
    expect(refusal(() => relay(q1.id, { option: 1, words: 'SQLite', as: 'builder' }))).toMatchObject({
      status: 403,
      message: "a decision is relayed by the orchestrator, not as one of the project's agents",
    })
    expect(refusal(() => relay(q1.id, { option: 1, words: ' \n ' }))).toMatchObject({ status: 400 })
    expect(refusal(() => relay(q1.id, { option: 1, words: 'x'.repeat(5_001) }))).toMatchObject({
      status: 400,
    })
    expect(refusal(() => relay(q1.id, { option: 5, words: 'SQLite' }))).toMatchObject({
      status: 400,
      message: 'no option 5; there are 2',
    })
    expect(refusal(() => relay(plain.id, { option: 0, words: 'Postgres' }))).toMatchObject({
      status: 400,
      message: `post ${plain.id} is not a decision`,
    })
    expect(features.getPost(q1.id)).toMatchObject({ decidedAt: null, decidedOption: null, relayedBy: '' })

    // Accepted: the card is decided with the pick, relayed by the caller, the words trimmed and kept as given.
    const row = relay(q1.id, { option: 1, words: '  SQLite, as the notes say  ' })
    expect(row).toMatchObject({
      decidedOption: 1,
      decidedBy: '',
      relayedBy: 'claude',
      relayedText: 'SQLite, as the notes say',
    })
    expect(row.decidedAt).not.toBeNull()
    // Its reply is under the card, by the orchestrator; the activity line says what was relayed.
    expect(features.listComments('update', q1.id).map((c) => [c.author, c.body])).toEqual([
      ['claude', 'Decided in chat: **SQLite**\n\nSQLite, as the notes say'],
    ])
    expect(
      db
        .select()
        .from(schema.activity)
        .where(eq(schema.activity.projectId, pid))
        .all()
        .map((r) => r.text),
    ).toContain(`relayed the decision "SQLite" on #${t.id} relayed answer: SQLite, as the notes say`)
    // The second card is still open, so the ticket stays blocked.
    expect(features.getTicket(t.id).status).toBe('blocked')

    // Decided: a second answer is refused with its code, and the first one stands.
    expect(refusal(() => relay(q1.id, { option: 0, words: 'Postgres' }))).toMatchObject({
      status: 409,
      code: 'decided',
    })
    expect(features.getPost(q1.id)).toMatchObject({
      decidedOption: 1,
      relayedText: 'SQLite, as the notes say',
    })

    // The human answers the second card: nothing is open any more, so the ticket resumes. Their own
    // answer carries no relay.
    features.decide(q2.id, 0, '', 'enrique')
    expect(features.getPost(q2.id)).toMatchObject({ decidedBy: 'enrique', relayedBy: '', relayedText: '' })
    expect(features.getTicket(t.id).status).toBe('in_progress')

    // The human changes the relayed answer on the card: the card shows only their decision now.
    features.decide(q1.id, 0, 'Postgres after all', 'enrique')
    expect(features.getPost(q1.id)).toMatchObject({
      decidedOption: 0,
      decidedBy: 'enrique',
      relayedBy: '',
      relayedText: '',
    })
    expect(features.listComments('update', q1.id).map((c) => c.body)).toEqual([
      'Decided in chat: **SQLite**\n\nSQLite, as the notes say',
      'Changed the decision to: **Postgres**\n\nPostgres after all',
    ])

    // A relay on the only open card unblocks the ticket, as the human's answer does.
    const solo = features.createTicket(pid, { title: 'one relayed card', status: 'in_progress' }, 'enrique')
    const soloQ = features.askDecision(solo.id, { body: 'which?', options }, 'claude')
    expect(features.getTicket(solo.id).status).toBe('blocked')
    relay(soloQ.id, { option: 0, words: 'Postgres' })
    expect(features.getTicket(solo.id).status).toBe('in_progress')

    // Either order: the human answers one of two cards, the relay the other.
    const pair = features.createTicket(pid, { title: 'two cards', status: 'in_progress' }, 'enrique')
    const pairA = features.askDecision(pair.id, { body: 'a?', options }, 'claude')
    const pairB = features.askDecision(pair.id, { body: 'b?', options }, 'claude')
    features.decide(pairA.id, 0, '', 'enrique')
    expect(features.getTicket(pair.id).status).toBe('blocked')
    relay(pairB.id, { option: 1, words: 'SQLite' })
    expect(features.getTicket(pair.id).status).toBe('in_progress')
  })

  it('links a ticket to its PR both ways, by number or by branch', async () => {
    const { db, schema } = await import('#/db')
    const prs = await import('./prs')
    const reviews = await import('./reviews')
    const now = new Date().toISOString()
    const pr = (number: number, headRef: string) => ({
      projectId: pid,
      repoId,
      number,
      title: `pr ${number}`,
      url: `https://github.com/acme/app/pull/${number}`,
      author: 'claude',
      headRef,
      baseRef: 'main',
      headSha: `abc${number}def0123`,
      updatedAt: now,
      fetchedAt: now,
    })
    db.insert(schema.prs)
      .values([pr(7, 'feat/seven'), pr(8, 'feat/eight')])
      .run()

    const byNumber = features.createTicket(pid, { title: 'seven', branch: 'other', prNumber: 7 }, 'claude')
    const byBranch = features.createTicket(pid, { title: 'eight', branch: 'feat/eight' }, 'claude')
    const outside = features.createTicket(pid, { title: 'nine', prNumber: 9 }, 'claude')
    reviews.postResult(pid, { prNumber: 7, sha: 'abc7def0123', verdict: 'SHIP', summaryMd: 'ok' }, 'claude')

    expect(features.getTicketFull(byNumber.id).pr).toMatchObject({
      number: 7,
      linkedBy: 'prNumber',
      queue: { status: 'pending' },
      latestReview: { verdict: 'SHIP', fresh: true },
    })
    expect(features.getTicketFull(byBranch.id).pr).toMatchObject({ number: 8, linkedBy: 'branch' })
    expect(features.getTicketFull(outside.id).pr).toMatchObject({
      number: 9,
      url: 'https://github.com/acme/app/pull/9',
      queue: null,
    })

    // Without a GitHub slug the queue has no repo to refresh, so listPrs reads only what is stored.
    db.update(schema.repos).set({ githubRepo: null }).where(eq(schema.repos.id, repoId)).run()
    const queue = await prs.listPrs(pid)
    expect(queue.find((p) => p.number === 7)!.tickets.map((t) => t.id)).toEqual([byNumber.id])
    expect(queue.find((p) => p.number === 8)!.tickets.map((t) => t.id)).toEqual([byBranch.id])

    expect(reviews.listResults(pid, 20, { prNumber: 7, sha: 'abc7def' })).toHaveLength(1)
    expect(reviews.listResults(pid, 20, { prNumber: 7, sha: 'fff0000' })).toHaveLength(0)
  })

  it('gives attachments a path an agent can open', async () => {
    const uploads = await import('./uploads')
    const file = path.join(tmp, 'shot.png')
    fs.writeFileSync(file, 'png')
    const a = await uploads.saveFromPath(file, 'enrique')
    const view = uploads.attachmentView(a, 'kali-linux')
    expect(fs.readFileSync(view.path, 'utf8')).toBe('png')
    expect(view.url).toBe(`/api/uploads/${a.id}`)
    expect(view.windowsPath).toBe(`\\\\wsl.localhost\\kali-linux${view.path.replace(/\//g, '\\')}`)
    expect(uploads.attachmentView(a, '')).not.toHaveProperty('windowsPath')
  })
})

describe("the project's agents", () => {
  let pid: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'crew' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'site', repoPath: '/r/site' }).run()
  })

  it("stores a ticket given to an agent under the agent's own name, so the agent's list finds it", async () => {
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'Builder', instructions: 'Build it.' }, 'enrique')
    // Given in another casing at create and at update: both are stored as the agent's name.
    const given = features.createTicket(pid, { title: 'given to builder', assignee: 'builder' }, 'enrique')
    const updated = features.createTicket(pid, { title: 'moved to builder' }, 'enrique')
    features.updateTicket(updated.id, { assignee: 'builder' }, 'enrique')
    expect(features.getTicketFull(given.id)).toMatchObject({ assignee: 'Builder', reserved: true })
    expect(features.getTicketFull(updated.id)).toMatchObject({ assignee: 'Builder', reserved: true })
    expect(
      features
        .listTickets(pid, { assignee: 'Builder' })
        .map((t) => t.id)
        .sort(),
    ).toEqual([given.id, updated.id].sort())
  })

  it("takes a session named like one of the project's agents for that agent when it claims", async () => {
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'Smith', instructions: 'Forge it.' }, 'enrique')
    agents.createAgent(pid, { name: 'Tailor' }, 'enrique')
    // Its own claim, then the same ticket again with its branch: no `as` asked for.
    const t = features.createTicket(pid, { title: 'forge a key' }, 'enrique')
    expect(features.claimTicket(t.id, 'smith')).toMatchObject({ assignee: 'smith', status: 'in_progress' })
    expect(features.claimTicket(t.id, 'smith', { branch: 'feat/key' })).toMatchObject({
      assignee: 'smith',
      branch: 'feat/key',
    })
    expect(features.getTicketFull(t.id)).toMatchObject({ reserved: true, agent: { name: 'Smith' } })

    // One the human reserved for the agent is the session's to take, and its workers', for the agent.
    const given = features.createTicket(pid, { title: 'forge a lock', assignee: 'Smith' }, 'enrique')
    expect(features.claimTicket(given.id, 'smith/worker-1').assignee).toBe('Smith')
    expect(features.claimTicket(given.id, 'smith').assignee).toBe('smith')
    // A shared ticket a worker claims stays the worker's own.
    const shared = features.createTicket(pid, { title: 'sweep the forge' }, 'enrique')
    expect(features.claimTicket(shared.id, 'smith/worker-1').assignee).toBe('smith/worker-1')
    // The list finds both under the name whoami gives the session, and under the agent's.
    for (const assignee of ['smith', 'Smith'])
      expect(
        features
          .listTickets(pid, { assignee })
          .map((x) => x.id)
          .sort(),
      ).toEqual([t.id, given.id].sort())

    // Another agent's ticket stays that agent's, `as` still says who the session works as, and nobody
    // else gets in by a name that only starts or ends the same, the human included.
    const other = features.createTicket(pid, { title: 'sew a coat', assignee: 'Tailor' }, 'enrique')
    expect(() => features.claimTicket(other.id, 'smith')).toThrow(/claim it with as: "Tailor"/)
    expect(features.claimTicket(other.id, 'smith', { as: 'tailor' }).assignee).toBe('Tailor')
    expect(() => features.claimTicket(t.id, 'smith', { as: 'Tailor' })).toThrow(
      /reserved for Smith, not Tailor/,
    )
    for (const name of ['smithy', 'codex/smith', 'codex'])
      expect(() => features.claimTicket(t.id, name)).toThrow(/claim it with as: "Smith"/)
    expect(() => features.claimTicket(t.id, 'smith', { agent: false })).toThrow(/claim it with as: "Smith"/)

    // Renamed or removed, the agent takes the tickets along whichever spelling they carry.
    const smith = agents.findAgent(pid, 'smith')!
    agents.updateAgent(smith.id, { name: 'Farrier' }, 'enrique')
    expect([t.id, given.id].map((id) => features.getTicket(id).assignee)).toEqual(['Farrier', 'Farrier'])
    agents.deleteAgent(smith.id, 'enrique')
    expect([t.id, given.id].map((id) => features.getTicket(id).assignee)).toEqual(['', ''])
  })

  it("reserves a ticket assigned to one of the project's agents", async () => {
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'Reviewer', instructions: 'Review like a hawk.' }, 'enrique')
    // The human assigns it (any casing); the ticket carries the agent's name and instructions.
    const t = features.createTicket(pid, { title: 'review the auth flow' }, 'enrique')
    features.updateTicket(t.id, { assignee: 'reviewer' }, 'enrique')
    const full = features.getTicketFull(t.id)
    expect(full).toMatchObject({ assignee: 'Reviewer', reserved: true })
    expect(full.agent).toMatchObject({ name: 'Reviewer', instructions: 'Review like a hawk.' })
    expect(features.listTickets(pid, { q: 'auth flow' })[0]!.reserved).toBe(true)

    // No other agent takes it, as itself or as another agent, and agents cannot reassign it.
    agents.createAgent(pid, { name: 'Writer' }, 'enrique')
    expect(() => features.claimTicket(t.id, 'codex')).toThrow(
      /reserved for Reviewer: claim it with as: "Reviewer"/,
    )
    expect(() => features.claimTicket(t.id, 'codex', { as: 'Writer' })).toThrow(
      /reserved for Reviewer, not Writer/,
    )
    expect(() => features.updateTicket(t.id, { assignee: 'codex' }, 'codex', { agent: true })).toThrow(
      /only the human reassigns it/,
    )
    expect(() => features.claimTicket(t.id, 'codex', { as: 'nobody' })).toThrow(
      /not one of this project's agents/,
    )

    // Any connected agent works it as the reviewer; its posts carry the reviewer's name, via the agent.
    expect(features.claimTicket(t.id, 'codex', { as: 'reviewer' })).toMatchObject({
      assignee: 'Reviewer',
      status: 'in_progress',
    })
    expect(features.postUpdate(t.id, 'looked at it', [], 'codex', { as: 'Reviewer' })).toMatchObject({
      author: 'Reviewer',
      via: 'codex',
    })

    // The human can still hand it to anyone; a rename carries the reservation along, a removal frees it.
    const r = agents.findAgent(pid, 'reviewer')!
    agents.updateAgent(r.id, { name: 'Auditor' }, 'enrique')
    expect(features.getTicket(t.id).assignee).toBe('Auditor')
    agents.deleteAgent(r.id, 'enrique')
    expect(features.getTicketFull(t.id)).toMatchObject({ assignee: '', reserved: false, agent: null })
  })

  it("validates the project's agents' names", async () => {
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'qa-bot' }, 'enrique')
    expect(() => agents.createAgent(pid, { name: 'QA-Bot' }, 'enrique')).toThrow(
      /already has an agent called/,
    )
    expect(() => agents.createAgent(pid, { name: 'two words' }, 'enrique')).toThrow(/letters, digits/)
    expect(agents.mentions('ask @QA-bot and @qa-bot, not me@mail.com or @@x')).toEqual(['qa-bot'])
  })

  it('lists the threads waiting on one of the project agents for whoever answers as it', async () => {
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'Designer' }, 'enrique')
    const t = features.createTicket(pid, { title: 'new logo' }, 'enrique')
    features.addComment(
      { parentType: 'ticket', parentId: t.id, body: '@designer can you take a look?' },
      'enrique',
    )
    const waiting = () => features.listOpenThreads(pid, 'codex').filter((th) => th.ticketId === t.id)
    expect(waiting()).toMatchObject([{ as: 'Designer', waiting: 1, last: { author: 'enrique' } }])
    // A human cannot speak as an agent through the API, but a connected agent answering as it clears the thread.
    features.addComment({ parentType: 'ticket', parentId: t.id, body: 'On it.', as: 'Designer' }, 'codex')
    expect(waiting()).toEqual([])
    // Someone replying to the agent puts it back on the list.
    features.addComment({ parentType: 'ticket', parentId: t.id, body: 'thanks!' }, 'enrique')
    expect(waiting()).toMatchObject([{ as: 'Designer', waiting: 1 }])
  })
})

describe('PR reviews', () => {
  it('close as done when approved, cancelled when disapproved', async () => {
    const { db, schema } = await import('#/db')
    const pid = db.insert(schema.projects).values({ name: 'reviews' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/reviews' }).run()
    const queue = features.createTicket(pid, { title: 'Review queue', tags: ['PR'] }, 'claude')
    const ok = features.createTicket(
      pid,
      { title: 'PR #7: retries', parentId: queue.id, tags: ['pr'], prNumber: 7, status: 'review' },
      'claude',
    )
    const bad = features.createTicket(
      pid,
      { title: 'PR #8: login', parentId: queue.id, tags: ['PR'], prNumber: 8, status: 'review' },
      'claude',
    )
    expect(features.setVerdict(ok.id, 'approved', 'enrique').status).toBe('done')
    expect(features.setVerdict(bad.id, 'disapproved', 'enrique').status).toBe('cancelled')
    // Taking the approval back returns it to review; a plain ticket in review moves to Approved.
    expect(features.setVerdict(ok.id, null, 'enrique').status).toBe('review')
    const plain = features.createTicket(pid, { title: 'feature', status: 'review' }, 'me')
    expect(features.setVerdict(plain.id, 'approved', 'enrique').status).toBe('approved')
  })
})

describe('PR threads are gone', () => {
  it('refuse writes and reads on a PR, and no list shows the comments it once had', async () => {
    const { db, schema } = await import('#/db')
    const { HttpError } = await import('./http')
    const pid = db.insert(schema.projects).values({ name: 'old pr threads' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/old-pr-threads' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 3,
        title: 'old',
        url: 'https://github.com/acme/app/pull/3',
        author: 'ana',
        headRef: 'feat/3',
        baseRef: 'main',
        headSha: 'abc3def0123',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    // A comment from before the change, under the PR's id: the row stays as it is.
    const oldParent = 'pr' as unknown as CommentParent
    const old = db
      .insert(schema.comments)
      .values({ parentType: oldParent, parentId: pr.id, author: 'ana', body: 'Is CI green?' })
      .returning()
      .get()

    const refused = (f: () => unknown) => expect(f).toThrow(HttpError)
    refused(() => features.listComments(oldParent, pr.id))
    refused(() => features.addComment({ parentType: oldParent, parentId: pr.id, body: 'yes' }, 'enrique'))
    refused(() => features.editComment(old.id, 'changed', 'ana'))
    await expect(features.deleteComment(old.id, 'ana')).rejects.toThrow(HttpError)
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, old.id)).get()).toEqual(old)
    expect(features.listOpenThreads(pid, 'ana')).toEqual([])
    expect(features.listHumanThreads(pid, ['enrique'])).toEqual([])
  })
})

describe('PR tickets', () => {
  it('stay out of the feature lists and counts, and nothing a feature does changes their PR, repo or branch', async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const projects = await import('./projects')
    const stagesMod = await import('./stages')
    const pid = db.insert(schema.projects).values({ name: 'pr ticket lists' }).returning().get().id
    const [repo, other] = db
      .insert(schema.repos)
      .values([
        { projectId: pid, name: 'app', repoPath: '/r/pr-lists', baseBranch: 'main' },
        { projectId: pid, name: 'web', repoPath: '/r/pr-lists-web', baseBranch: 'main' },
      ])
      .returning()
      .all()
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId: repo!.id,
        number: 5,
        title: 'five',
        url: 'https://github.com/acme/app/pull/5',
        author: 'ana',
        headRef: 'feat/5',
        baseRef: 'main',
        headSha: 'abc5def0123',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    const feature = features.createTicket(pid, { title: 'feature', repoId: repo!.id }, 'claude')
    prTickets.openPrTickets(pid, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    expect(own).toMatchObject({
      title: 'PR #5: five',
      status: 'todo',
      prNumber: 5,
      repoId: repo!.id,
      branch: '',
    })

    // The lists and the counts leave it out; the ticket's own read keeps it.
    expect(features.listTickets(pid).map((t) => t.id)).toEqual([feature.id])
    expect(features.listTickets(pid, { parentId: null }).map((t) => t.id)).toEqual([feature.id])
    expect(features.listTickets(pid, { archived: 'include' }).map((t) => t.id)).toEqual([feature.id])
    expect(features.listTickets(pid, { archived: 'only' })).toEqual([])
    expect(features.getTicket(own.id).id).toBe(own.id)
    expect(features.getTicketFull(own.id)).toMatchObject({ id: own.id, pr: { number: 5 } })
    expect(stagesMod.stageCounts(pid)).toEqual({ todo: 1 })
    expect(stagesMod.stageCounts(pid, { prTickets: true })).toEqual({ todo: 2 })
    expect(projects.listProjects().find((p) => p.id === pid)!.counts.tickets).toBe(1)

    // No lane under it, no approval, no new PR, repo or branch: its PR is the one it was opened for.
    expect(() => features.createTicket(pid, { title: 'lane', parentId: own.id }, 'claude')).toThrow(
      'no lanes',
    )
    expect(() => features.setVerdict(own.id, 'approved', 'enrique')).toThrow('reviewed on the PR queue')
    expect(() => features.updateTicket(own.id, { prNumber: 6 }, 'claude')).toThrow('cannot change')
    expect(() => features.updateTicket(own.id, { repoId: other!.id }, 'claude')).toThrow('cannot change')
    expect(() => features.updateTicket(own.id, { branch: 'feat/5' }, 'claude')).toThrow(
      'no branch of its own',
    )
    expect(() => features.claimTicket(own.id, 'claude', { branch: 'feat/5' })).toThrow('no branch of its own')
    // Claiming it keeps its stage; its title still changes.
    expect(features.claimTicket(own.id, 'claude')).toMatchObject({ status: 'todo', assignee: 'claude' })
    expect(features.updateTicket(own.id, { title: 'PR #5: five (renamed)' }, 'claude').title).toBe(
      'PR #5: five (renamed)',
    )

    // A stage's removal counts them: they must be moved first.
    const todo = stagesMod.listStages(pid).find((s) => s.key === 'todo')!
    expect(() => stagesMod.deleteStage(pid, todo.id, {}, 'enrique')).toThrow('2 tickets in To do')
  })

  it('are taken over by a feature ticket that names their PR, unless they are done or cancelled', async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const pid = db.insert(schema.projects).values({ name: 'takeover' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/takeover' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const stored = (number: number) =>
      db
        .insert(schema.prs)
        .values({
          projectId: pid,
          repoId,
          number,
          title: `pr ${number}`,
          url: `https://github.com/acme/app/pull/${number}`,
          author: 'ana',
          headRef: `feat/${number}`,
          baseRef: 'main',
          headSha: 'abc6def0123',
          updatedAt: now,
          fetchedAt: now,
        })
        .returning()
        .get()
    const six = stored(6)
    const seven = stored(7)
    const eight = stored(8)
    prTickets.openPrTickets(pid, () => 'pending')
    const ownOf = (pr: { id: number }) =>
      db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    // 7 is done already: a feature ticket naming it leaves its ticket alone.
    features.updateTicket(ownOf(seven).id, { status: 'done' }, 'enrique')

    // By branch, when the ticket is made; by number, when it is claimed with its branch.
    const named = features.createTicket(pid, { title: 'six `kwargs`', branch: 'feat/6' }, 'claude')
    const claimed = features.createTicket(pid, { title: 'eight' }, 'claude')
    features.createTicket(pid, { title: 'seven', prNumber: 7 }, 'claude')
    features.claimTicket(claimed.id, 'claude', { branch: 'feat/8' })

    expect(ownOf(six)).toMatchObject({ status: 'cancelled', archivedAt: null })
    // The title is read back with its backticks: a title is a name, not markup.
    const takeover = features.getTicketFull(ownOf(six).id).updates.map((u) => plainText(u.body))
    expect(takeover).toEqual([
      `PR #6 has a feature ticket now, #${named.id} six \`kwargs\`, so this ticket is cancelled.`,
    ])
    expect(ownOf(eight)).toMatchObject({ status: 'cancelled' })
    expect(ownOf(seven)).toMatchObject({ status: 'done' })
    expect(features.getTicketFull(ownOf(seven).id).updates).toEqual([])
  })

  it('are taken over by a feature ticket that names their PR in another of its repos, made, edited or claimed', async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const pid = db.insert(schema.projects).values({ name: 'takeover other repo' }).returning().get().id
    const [app, web] = ['app', 'web'].map(
      (name) =>
        db
          .insert(schema.repos)
          .values({ projectId: pid, name, repoPath: `/r/takeover-other-${name}` })
          .returning()
          .get().id,
    )
    const now = new Date().toISOString()
    const stored = (repoId: number, number: number) =>
      db
        .insert(schema.prs)
        .values({
          projectId: pid,
          repoId,
          number,
          title: `pr ${number}`,
          url: `https://github.com/acme/web/pull/${number}`,
          author: 'ana',
          headRef: `feat/${number}`,
          baseRef: 'main',
          headSha: 'abc7def0123',
          updatedAt: now,
          fetchedAt: now,
        })
        .returning()
        .get()
    const made = stored(web!, 2)
    const edited = stored(web!, 3)
    const claimed = stored(web!, 4)
    prTickets.openPrTickets(pid, () => 'pending')
    const ownOf = (pr: { id: number }) =>
      db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!

    // Its primary is app, with no PR of its own: the PR in web is named by the ticket's other repo alone.
    features.createTicket(
      pid,
      { title: 'made', repos: [{ repoId: app! }, { repoId: web!, prNumber: 2 }] },
      'claude',
    )
    expect(ownOf(made)).toMatchObject({ status: 'cancelled' })

    const edit = features.createTicket(pid, { title: 'edited', repoId: app! }, 'claude')
    features.updateTicket(edit.id, { repos: [{ repoId: app! }, { repoId: web!, prNumber: 3 }] }, 'claude')
    expect(ownOf(edited)).toMatchObject({ status: 'cancelled' })

    const claim = features.createTicket(pid, { title: 'claimed', repoId: app! }, 'claude')
    features.claimTicket(claim.id, 'claude', {
      repos: [
        { repoId: app!, branch: 'feat/5' },
        { repoId: web!, branch: 'feat/4' },
      ],
    })
    expect(ownOf(claimed)).toMatchObject({ status: 'cancelled' })
  })

  it("cannot be deleted: the next refresh would open its PR's ticket again", async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const { HttpError } = await import('./http')
    const pid = db.insert(schema.projects).values({ name: 'pr ticket delete' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/pr-ticket-delete' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 12,
        title: 'twelve',
        url: 'https://github.com/acme/app/pull/12',
        author: 'ana',
        headRef: 'feat/12',
        baseRef: 'main',
        headSha: 'abc12def0123',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(pid, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!

    let refusal: unknown
    try {
      await features.deleteTicket(own.id, 'enrique')
    } catch (err) {
      refusal = err
    }
    expect(refusal).toBeInstanceOf(HttpError)
    expect(refusal).toMatchObject({
      status: 409,
      message: "PR #12's ticket cannot be deleted: archive it instead",
    })
    expect(features.getTicket(own.id).prId).toBe(pr.id)
    // The PR's refresh keeps the one ticket it has: it does not open another.
    prTickets.openPrTickets(pid, () => 'pending')
    expect(db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).all()).toHaveLength(1)
  })

  it('goes back to To do when a decision on it is answered, not to In progress', async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const pid = db.insert(schema.projects).values({ name: 'pr ticket decide' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/pr-ticket-decide' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 13,
        title: 'thirteen',
        url: 'https://github.com/acme/app/pull/13',
        author: 'ana',
        headRef: 'feat/13',
        baseRef: 'main',
        headSha: 'abc13def0123',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(pid, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    expect(own.status).toBe('todo')

    // The agent asks the human: the ticket is blocked until the answer.
    const q = features.askDecision(
      own.id,
      { body: 'which way?', options: [{ label: 'A' }, { label: 'B' }] },
      'claude',
    )
    expect(features.getTicket(own.id).status).toBe('blocked')
    features.decide(q.id, 0, '', 'enrique')
    expect(features.getTicket(own.id).status).toBe('todo')
  })

  it("stays in Blocked when a decision on an on-hold PR's ticket is answered", async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const pid = db.insert(schema.projects).values({ name: 'pr ticket decide hold' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/pr-ticket-decide-hold' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 14,
        title: 'fourteen',
        url: 'https://github.com/acme/app/pull/14',
        author: 'ana',
        headRef: 'feat/14',
        baseRef: 'main',
        headSha: 'abc14def0123',
        hold: true,
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(pid, () => 'on_hold')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    expect(own.status).toBe('blocked')

    const q = features.askDecision(
      own.id,
      { body: 'hold or drop?', options: [{ label: 'Hold' }, { label: 'Drop' }] },
      'claude',
    )
    features.decide(q.id, 1, '', 'enrique')
    expect(features.getTicket(own.id).status).toBe('blocked')
  })

  it("falls back to In progress when the project has no stage for its PR's status", async () => {
    const { db, schema } = await import('#/db')
    const prTickets = await import('./prTickets')
    const stagesMod = await import('./stages')
    const pid = db.insert(schema.projects).values({ name: 'pr ticket decide gone' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: '/r/pr-ticket-decide-gone' })
      .returning()
      .get().id
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: pid,
        repoId,
        number: 15,
        title: 'fifteen',
        url: 'https://github.com/acme/app/pull/15',
        author: 'ana',
        headRef: 'feat/15',
        baseRef: 'main',
        headSha: 'abc15def0123',
        reviewStage: 'reviewed',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(pid, () => 'reviewed')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    expect(own.status).toBe('review')
    // Every review stage becomes a done stage: no stage is left of the kind the PR's status gives.
    for (const review of stagesMod.listStages(pid).filter((s) => s.kind === 'review'))
      stagesMod.updateStage(pid, review.id, { kind: 'done' }, 'enrique')

    const q = features.askDecision(
      own.id,
      { body: 'which way?', options: [{ label: 'A' }, { label: 'B' }] },
      'claude',
    )
    features.decide(q.id, 0, '', 'enrique')
    expect(features.getTicket(own.id).status).toBe('in_progress')
  })
})

describe('custom stages', () => {
  let stages: typeof import('./stages')
  let pid: number
  beforeAll(async () => {
    stages = await import('./stages')
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'stages' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/stages' }).run()
  })
  const keys = () => stages.listStages(pid).map((s) => s.key)

  it('start from the defaults, with new tickets in To do', async () => {
    expect(keys()).toEqual([
      'backlog',
      'todo',
      'in_progress',
      'blocked',
      'review',
      'approved',
      'done',
      'cancelled',
    ])
    const t = features.createTicket(pid, { title: 'first' }, 'me')
    expect(t.status).toBe('todo')
    await features.deleteTicket(t.id, 'me')
  })

  it('replace the defaults with a layout of their own', () => {
    for (const s of stages.listStages(pid)) if (s.key !== 'todo') stages.deleteStage(pid, s.id, {}, 'enrique')
    expect(() => stages.deleteStage(pid, stages.listStages(pid)[0]!.id, {}, 'enrique')).toThrow(
      /at least one/,
    )
    const add = (name: string, kind: import('#/lib/constants').StageKind) =>
      stages.createStage(pid, { name, kind }, 'enrique')
    add('Ideas', 'open')
    const build = add('Build', 'active')
    add('QA review', 'review')
    add('Ship', 'done')
    add('Dropped', 'cancelled')
    // Renaming keeps the key; the old To do becomes Spec, moved after Ideas.
    const todo = stages.listStages(pid).find((s) => s.key === 'todo')!
    stages.updateStage(pid, todo.id, { name: 'Spec' }, 'enrique')
    const byKey = new Map(stages.listStages(pid).map((s) => [s.key, s.id]))
    const order = ['ideas', 'todo', 'build', 'qa_review', 'ship', 'dropped']
    expect(() => stages.reorderStages(pid, [build.id], 'enrique')).toThrow(/every stage/)
    stages.reorderStages(
      pid,
      order.map((k) => byKey.get(k)!),
      'enrique',
    )
    expect(stages.listStages(pid).map((s) => s.name)).toEqual([
      'Ideas',
      'Spec',
      'Build',
      'QA review',
      'Ship',
      'Dropped',
    ])
    expect(add('Build', 'active').key).toBe('build_2')
  })

  it('resolve keys, names and kinds, and keep the rules by kind', () => {
    const t = features.createTicket(pid, { title: 'feature' }, 'me')
    // The last open stage is where new tickets start.
    expect(t.status).toBe('todo')
    expect(features.createTicket(pid, { title: 'idea', status: 'Ideas' }, 'me').status).toBe('ideas')
    expect(() => features.createTicket(pid, { title: 'x', status: 'nowhere' }, 'me')).toThrow(
      /no stage "nowhere"/,
    )
    expect(features.claimTicket(t.id, 'claude').status).toBe('build')
    expect(features.updateTicket(t.id, { status: 'review' }, 'claude').status).toBe('qa_review')
    expect(features.updateTicket(t.id, { status: 'qa review' }, 'claude').status).toBe('qa_review')
    const ids = (status: string[]) =>
      features
        .listTickets(pid, { status })
        .map((x) => x.title)
        .sort()
    expect(ids(['open'])).toEqual(['idea'])
    expect(ids(['review'])).toEqual(['feature'])
    features.setVerdict(t.id, 'disapproved', 'enrique')
    expect(features.getTicket(t.id).status).toBe('dropped')
    features.setVerdict(t.id, null, 'enrique', { reopenTo: 'qa_review' })
    expect(features.getTicket(t.id).status).toBe('qa_review')
    features.updateTicket(t.id, { status: 'Ship' }, 'enrique')
    expect(() => features.claimTicket(t.id, 'codex')).toThrow(/is done \(Ship\)/)
  })

  it("move a deleted stage's tickets where they are told", () => {
    const ship = stages.listStages(pid).find((s) => s.key === 'ship')!
    expect(() => stages.deleteStage(pid, ship.id, {}, 'enrique')).toThrow(/1 ticket in Ship/)
    expect(() => stages.deleteStage(pid, ship.id, { moveTo: 'ship' }, 'enrique')).toThrow(/no other stage/)
    stages.deleteStage(pid, ship.id, { moveTo: 'dropped' }, 'enrique')
    expect(features.listTickets(pid, { status: ['dropped'] }).map((t) => t.title)).toEqual(['feature'])
    expect(keys()).not.toContain('ship')
  })
})

describe('the Approved stage', () => {
  let stages: typeof import('./stages')
  let pid: number
  beforeAll(async () => {
    stages = await import('./stages')
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'approved' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/approved' }).run()
  })

  it('comes after In review in the default stages, with a stage kind of its own', () => {
    const all = stages.listStages(pid)
    expect(all.map((s) => s.key)).toEqual([
      'backlog',
      'todo',
      'in_progress',
      'blocked',
      'review',
      'approved',
      'done',
      'cancelled',
    ])
    expect(all.find((s) => s.key === 'approved')).toMatchObject({ name: 'Approved', kind: 'approved' })
    // A status given as a kind lands in the first stage of that kind: `review` in In review, `approved` in Approved.
    expect(stages.firstOfKind(all, 'review')!.key).toBe('review')
    expect(stages.resolveStage(all, 'review').key).toBe('review')
    expect(stages.resolveStage(all, 'approved').key).toBe('approved')
    // `done` is the first done stage, the board's own finishing the last (Release before Done).
    const withRelease = [
      ...all.slice(0, 6),
      { ...all[6]!, key: 'release', name: 'Release', kind: 'done' as const },
      ...all.slice(6),
    ]
    expect(stages.firstOfKind(withRelease, 'done')!.key).toBe('release')
    expect(stages.lastOfKind(withRelease, 'done')!.key).toBe('done')
    expect(stages.lastOfKind(all, 'approved')!.key).toBe('approved')
    expect(stages.lastOfKind(all, 'open')!.key).toBe('todo')
  })

  it("moves a ticket in review there on the human's approval, and back on an undo", () => {
    const t = features.createTicket(pid, { title: 'ship it', status: 'review' }, 'claude')
    expect(features.setVerdict(t.id, 'approved', 'enrique')).toMatchObject({
      status: 'approved',
      approvedBy: 'enrique',
    })
    // Board and lists read it like any stage: its column holds it and counts it.
    expect(features.listTickets(pid, { status: ['approved'] }).map((x) => x.id)).toEqual([t.id])
    expect(stages.stageCounts(pid).approved).toBe(1)
    // Taking the call back returns it to the review column it came from.
    expect(features.setVerdict(t.id, null, 'enrique')).toMatchObject({
      status: 'review',
      approvedAt: null,
    })
    // An approval elsewhere moves nothing: only a ticket in a review stage goes to Approved.
    const todo = features.createTicket(pid, { title: 'later' }, 'me')
    expect(features.setVerdict(todo.id, 'approved', 'enrique')).toMatchObject({
      status: 'todo',
      approvedBy: 'enrique',
    })
  })

  it('moves nothing when the project has no Approved stage', async () => {
    const { db, schema } = await import('#/db')
    const other = db.insert(schema.projects).values({ name: 'no approved' }).returning().get().id
    db.insert(schema.repos).values({ projectId: other, name: 'app', repoPath: '/r/no-approved' }).run()
    const approved = stages.listStages(other).find((s) => s.key === 'approved')!
    stages.deleteStage(other, approved.id, {}, 'enrique')
    const t = features.createTicket(other, { title: 'still in review', status: 'review' }, 'claude')
    expect(features.setVerdict(t.id, 'approved', 'enrique').status).toBe('review')
  })
})

describe('the archive', () => {
  let pid: number
  let cleanup: typeof import('./cleanup')
  beforeAll(async () => {
    cleanup = await import('./cleanup')
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'archive' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/archive' }).run()
  })
  const titles = (filter: import('./features').TicketFilter = {}) =>
    features
      .listTickets(pid, filter)
      .map((t) => t.title)
      .sort()

  it('shows a title in an archive request with its backticks', async () => {
    const { db, schema } = await import('#/db')
    // Its own project: the tests below count the tickets of this one.
    const own = db.insert(schema.projects).values({ name: 'archive ask' }).returning().get().id
    db.insert(schema.repos).values({ projectId: own, name: 'app', repoPath: '/r/ask' }).run()
    const t = features.createTicket(own, { title: 'Fix `kwargs`', status: 'done' }, 'me')
    features.requestArchive([t.id], { projectId: own }, 'claude')
    const ask = db
      .select()
      .from(schema.updates)
      .where(eq(schema.updates.ticketId, t.id))
      .all()
      .find((u) => u.body.startsWith('Archive #'))!
    expect(plainText(ask.body)).toContain(`#${t.id} Fix \`kwargs\` (Done)`)
  })

  it('refuses a question on an archived ticket, which Needs you would never show', async () => {
    const { db, schema } = await import('#/db')
    // Its own project: the tests above count the archived tickets of this one.
    const own = db.insert(schema.projects).values({ name: 'archived question' }).returning().get().id
    db.insert(schema.repos).values({ projectId: own, name: 'app', repoPath: '/r/archived-question' }).run()
    const shipped = features.createTicket(own, { title: 'asked after archive', status: 'done' }, 'me')
    features.archiveTicket(shipped.id, 'enrique')
    const question = { body: 'ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }
    expect(() => features.askDecision(shipped.id, question, 'claude')).toThrow(/is archived/)
    expect(() => features.askDecision(shipped.id, { ...question, block: false }, 'claude')).toThrow(
      /is archived/,
    )
    // Nothing was stored and the ticket stayed where it was.
    const after = features.getTicketFull(shipped.id)
    expect(after.status).toBe('done')
    expect(after.updates.some((u) => u.body === 'ship it?')).toBe(false)
  })

  it('refuses a new lane under an archived ticket or lane, as a merge does', async () => {
    const { db, schema } = await import('#/db')
    // Its own project: the tests above count the archived tickets of this one.
    const own = db.insert(schema.projects).values({ name: 'lane under archived' }).returning().get().id
    db.insert(schema.repos).values({ projectId: own, name: 'app', repoPath: '/r/lane-archived' }).run()
    const shipped = features.createTicket(own, { title: 'shipped', status: 'done' }, 'me')
    const lane = features.createTicket(own, { title: 'shipped lane', parentId: shipped.id }, 'claude')
    features.archiveTicket(shipped.id, 'enrique')
    // A lane is archived with its ticket: one opened under it would be on no list and never archived.
    expect(() => features.createTicket(own, { title: 'late lane', parentId: shipped.id }, 'claude')).toThrow(
      /ticket \d+ is archived/,
    )
    expect(() => features.createTicket(own, { title: 'late sub', parentId: lane.id }, 'claude')).toThrow(
      /is archived/,
    )
    expect(features.listTickets(own, { archived: 'include' }).map((t) => t.title)).toEqual([
      'shipped',
      'shipped lane',
    ])
  })

  it('archives one done ticket with its lanes, and restores them', () => {
    const shipped = features.createTicket(pid, { title: 'shipped', status: 'done' }, 'me')
    const lane = features.createTicket(pid, { title: 'shipped lane', parentId: shipped.id }, 'claude')
    const sub = features.createTicket(pid, { title: 'shipped sub', parentId: lane.id }, 'claude')
    const open = features.createTicket(pid, { title: 'open' }, 'me')

    // Only finished top-level tickets: a lane goes with its ticket.
    expect(() => features.archiveTicket(open.id, 'enrique')).toThrow(/only done or cancelled/)
    expect(() => features.archiveTicket(lane.id, 'enrique')).toThrow(/is a lane/)

    const archived = features.archiveTicket(shipped.id, 'enrique')
    expect(archived.archivedAt).not.toBeNull()
    expect(archived.archivedBy).toBe('enrique')
    for (const id of [lane.id, sub.id]) expect(features.getTicket(id).archivedBy).toBe('enrique')
    expect(titles()).toEqual(['open'])
    expect(titles({ archived: 'only' })).toEqual(['shipped', 'shipped lane', 'shipped sub'])
    expect(titles({ archived: 'include', parentId: null })).toEqual(['open', 'shipped'])
    // Its page still opens, lanes and all.
    const full = features.getTicketFull(shipped.id)
    expect(full.archivedAt).toBe(archived.archivedAt)
    expect(full.lanes.map((l) => l.id)).toEqual([lane.id])
    // Nobody picks up an archived lane.
    expect(() => features.claimTicket(lane.id, 'codex')).toThrow(/archived/)

    features.restoreTicket(shipped.id, 'enrique')
    for (const id of [shipped.id, lane.id, sub.id]) {
      expect(features.getTicket(id).archivedAt).toBeNull()
      expect(features.getTicket(id).archivedBy).toBe('')
    }
    expect(titles()).toEqual(['open', 'shipped', 'shipped lane', 'shipped sub'])
    expect(titles({ archived: 'only' })).toEqual([])
  })

  it("archives every ticket in one done stage, that stage's only", async () => {
    const { db, schema } = await import('#/db')
    const { createStage } = await import('./stages')
    createStage(pid, { name: 'Released', kind: 'done' }, 'enrique')
    for (const t of features.listTickets(pid, { parentId: null })) await features.deleteTicket(t.id, 'me')
    const a = features.createTicket(pid, { title: 'a', status: 'done', branch: 'feat/a' }, 'me')
    const aLane = features.createTicket(pid, { title: 'a lane', parentId: a.id, status: 'review' }, 'me')
    features.createTicket(pid, { title: 'b', status: 'done' }, 'me')
    features.createTicket(pid, { title: 'released', status: 'Released' }, 'me')
    features.createTicket(pid, { title: 'dropped', status: 'cancelled' }, 'me')
    features.createTicket(pid, { title: 'review', status: 'review' }, 'me')

    expect(() => features.archiveStage(pid, 'review', 'enrique')).toThrow(/not a done or cancelled/)
    const res = features.archiveStage(pid, 'done', 'enrique')
    expect(res.stage).toBe('done')
    expect(res.ids).toHaveLength(2)
    expect(features.getTicket(aLane.id).archivedAt).not.toBeNull()
    expect(titles({ parentId: null })).toEqual(['dropped', 'released', 'review'])
    expect(titles({ archived: 'only' })).toEqual(['a', 'a lane', 'b'])
    // Again: nothing left in that stage.
    expect(features.archiveStage(pid, 'done', 'enrique').ids).toEqual([])
    expect(features.archiveStage(pid, 'Released', 'enrique').ids).toHaveLength(1)

    // Under a filter the board sends the tickets it shows: the hidden one in the same stage stays.
    const shown = features.createTicket(pid, { title: 'shown', status: 'done' }, 'me')
    const hidden = features.createTicket(pid, { title: 'hidden', status: 'done' }, 'me')
    expect(features.archiveStage(pid, 'done', 'enrique', [shown.id]).ids).toEqual([shown.id])
    expect(features.getTicket(hidden.id).archivedAt).toBeNull()
    expect(features.archiveStage(pid, 'done', 'enrique', []).ids).toEqual([])
    expect(features.archiveStage(pid, 'done', 'enrique').ids).toEqual([hidden.id])

    const log = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.projectId, pid))
      .all()
      .map((r) => r.text)
    expect(log).toContain(`archived 2 tickets from Done (#${res.ids.join(', #')}), with 1 lane`)

    // Archived work is still finished work for the cleanup report, whatever stage a lane was in.
    const report = await cleanup.cleanupReport(pid, { reach: false })
    expect(report.tickets).toEqual([])
    features.addWorkspace(aLane.id, { name: 'wt', branch: 'lane/a' }, 'claude')
    expect((await cleanup.cleanupReport(pid, { reach: false })).tickets.map((t) => t.id)).toEqual([aLane.id])
  })

  it("is the human's: agents get 403", async () => {
    const { api } = await import('./api')
    const t = features.createTicket(pid, { title: 'agent try', status: 'done' }, 'me')
    const call = (path: string, body?: unknown) =>
      api.handle(
        new Request(`http://board${path}`, {
          method: 'POST',
          headers: { authorization: 'Bearer token-of-x', 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        'claude',
      )
    for (const [path, body] of [
      [`/api/tickets/${t.id}/archive`],
      [`/api/tickets/${t.id}/restore`],
      [`/api/projects/${pid}/tickets/archive`, { status: 'done' }],
    ] as const)
      await expect(call(path, body)).rejects.toMatchObject({ status: 403 })
    expect(features.getTicket(t.id).archivedAt).toBeNull()
  })
})

describe('the go-ahead, put back and taken back', () => {
  it('a new approval after a move out of Approved puts the ticket back there', async () => {
    const { db, schema } = await import('#/db')
    const pid = db.insert(schema.projects).values({ name: 'go-ahead' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/go-ahead' }).run()
    const t = features.createTicket(pid, { title: 'again', status: 'review' }, 'claude')
    expect(features.setVerdict(t.id, 'approved', 'enrique').status).toBe('approved')
    features.updateTicket(t.id, { status: 'review' }, 'enrique')
    expect(features.setVerdict(t.id, 'approved', 'enrique')).toMatchObject({
      status: 'approved',
      approvedBy: 'enrique',
    })
  })

  it('taking the call back leaves a ticket in another review stage where it is', async () => {
    const { db, schema } = await import('#/db')
    const stages = await import('./stages')
    const pid = db.insert(schema.projects).values({ name: 'qa-review' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/qa-review' }).run()
    const approved = stages.listStages(pid).find((s) => s.key === 'approved')!
    stages.deleteStage(pid, approved.id, {}, 'enrique')
    const qa = stages.createStage(pid, { name: 'QA', kind: 'review' }, 'enrique')
    const t = features.createTicket(pid, { title: 'in qa', status: qa.key }, 'claude')
    // No Approved stage: the approval moves nothing, and taking it back moves nothing either.
    expect(features.setVerdict(t.id, 'approved', 'enrique').status).toBe(qa.key)
    expect(features.setVerdict(t.id, null, 'enrique')).toMatchObject({ status: qa.key, approvedAt: null })
  })
})

describe('the go-ahead after the stages change', () => {
  it('a take-back leaves a ticket where it is once its stage is no longer of kind approved', async () => {
    const { db, schema } = await import('#/db')
    const stages = await import('./stages')
    const pid = db.insert(schema.projects).values({ name: 'kind-change' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/kind-change' }).run()
    const approved = stages.listStages(pid).find((s) => s.key === 'approved')!
    const t = features.createTicket(pid, { title: 'changed kind', status: 'review' }, 'claude')
    expect(features.setVerdict(t.id, 'approved', 'enrique').status).toBe('approved')
    stages.updateStage(pid, approved.id, { kind: 'active' }, 'enrique')
    expect(features.setVerdict(t.id, null, 'enrique')).toMatchObject({ status: 'approved', approvedAt: null })
  })
})

describe('the approved kind and the last done stage', () => {
  async function project(name: string, layout: { key: string; name: string; kind: string }[]) {
    const { db, schema } = await import('#/db')
    const pid = db.insert(schema.projects).values({ name }).returning().get().id
    db.insert(schema.repos)
      .values({ projectId: pid, name: 'app', repoPath: `/r/${name}` })
      .run()
    // The stages are written before anything reads them, so the default ones are never made.
    db.insert(schema.stages)
      .values(
        layout.map((l, position) => ({
          ...l,
          kind: l.kind as never,
          color: 'gray' as const,
          projectId: pid,
          position,
        })),
      )
      .run()
    return pid
  }

  it('approves into the first approved-kind stage whatever its key, and takes the call back out of it', async () => {
    const pid = await project('approved-key', [
      { key: 'todo', name: 'To do', kind: 'open' },
      { key: 'review', name: 'In review', kind: 'review' },
      { key: 'go', name: 'Go ahead', kind: 'approved' },
      { key: 'done', name: 'Done', kind: 'done' },
    ])
    const t = features.createTicket(pid, { title: 'ship it', status: 'review' }, 'claude')
    const go = features.setVerdict(t.id, 'approved', 'enrique')
    expect(go.status).toBe('go')
    // Moved out by hand, approving again puts it back; taking the call back returns it to review.
    features.updateTicket(t.id, { status: 'review' }, 'enrique')
    expect(features.setVerdict(t.id, 'approved', 'enrique').status).toBe('go')
    expect(features.setVerdict(t.id, null, 'enrique')).toMatchObject({ status: 'review', approvedAt: null })
  })

  it('finishes a PR review in the last done stage, while a status of done is the first', async () => {
    const { stageOf } = await import('./stages')
    const stages = await import('./stages')
    const pid = await project('last-done', [
      { key: 'todo', name: 'To do', kind: 'open' },
      { key: 'review', name: 'In review', kind: 'review' },
      { key: 'approved', name: 'Approved', kind: 'approved' },
      { key: 'release', name: 'Release', kind: 'done' },
      { key: 'shipped', name: 'Shipped', kind: 'done' },
    ])
    const said = features.createTicket(pid, { title: 'merged', status: 'done' }, 'claude')
    expect(said.status).toBe('release')
    const pr = features.createTicket(pid, { title: 'PR review', status: 'review', tags: ['PR'] }, 'claude')
    const closed = features.setVerdict(pr.id, 'approved', 'enrique')
    expect(closed.status).toBe('shipped')
    expect(stageOf(stages.listStages(pid), closed.status).kind).toBe('done')
    // Taking it back reopens it into the first review stage.
    expect(features.setVerdict(pr.id, null, 'enrique').status).toBe('review')
  })

  it("puts a PR's own ticket in the first review stage and, once merged, in the last done stage", async () => {
    const { prTicketStage } = await import('./prTickets')
    const stages = await import('./stages')
    const pid = await project('pr-tickets', [
      { key: 'todo', name: 'To do', kind: 'open' },
      { key: 'approved', name: 'Approved', kind: 'approved' },
      { key: 'review', name: 'In review', kind: 'review' },
      { key: 'release', name: 'Release', kind: 'done' },
      { key: 'done', name: 'Done', kind: 'done' },
    ])
    const all = stages.listStages(pid)
    // Approved before In review (a reorder) is never where a review lands: it is not of kind review.
    expect(prTicketStage(all, 'reviewed')!.key).toBe('review')
    expect(prTicketStage(all, 'done')!.key).toBe('done')
  })

  it('lists only review-kind tickets for a status of review, and Approved ones for approved', async () => {
    const pid = await project('status-filter', [
      { key: 'todo', name: 'To do', kind: 'open' },
      { key: 'review', name: 'In review', kind: 'review' },
      { key: 'approved', name: 'Approved', kind: 'approved' },
    ])
    const waiting = features.createTicket(pid, { title: 'waiting', status: 'review' }, 'claude')
    const go = features.createTicket(pid, { title: 'go', status: 'approved' }, 'claude')
    expect(features.listTickets(pid, { status: ['review'] }).map((t) => t.id)).toEqual([waiting.id])
    expect(features.listTickets(pid, { status: ['approved'] }).map((t) => t.id)).toEqual([go.id])
  })
})

describe('the replies of a deleted ticket or project', () => {
  it('a ticket’s replies, and those under its lanes’ posts, are gone with it, and another ticket’s stay', async () => {
    const t = features.createTicket(projectId, { title: 'thread goes', repoId: otherRepo }, 'enrique')
    const lane = features.createTicket(
      projectId,
      { title: 'lane goes', parentId: t.id, repoId: otherRepo },
      'enrique',
    )
    const post = features.postUpdate(t.id, 'a post', [], 'enrique')
    const laneRow = features.postUpdate(lane.id, 'a lane post', [], 'enrique')
    const reply = features.addComment(
      { parentType: 'update', parentId: post.id, body: 'reply goes' },
      'enrique',
    )
    const laneReply = features.addComment(
      { parentType: 'update', parentId: laneRow.id, body: 'lane reply goes' },
      'enrique',
    )
    const kept = features.createTicket(projectId, { title: 'thread stays', repoId: otherRepo }, 'enrique')
    const keptPost = features.postUpdate(kept.id, 'kept post', [], 'enrique')
    const keptReply = features.addComment(
      { parentType: 'update', parentId: keptPost.id, body: 'reply stays' },
      'enrique',
    )

    await features.deleteTicket(t.id, 'enrique')

    const left = db
      .select({ id: schema.comments.id })
      .from(schema.comments)
      .all()
      .map((c) => c.id)
    expect(left).not.toContain(reply.id)
    expect(left).not.toContain(laneReply.id)
    expect(left).toContain(keptReply.id)
  })

  it('a project’s replies are gone with it, and another project’s stay', async () => {
    const projects = await import('./projects')
    const doomed = db.insert(schema.projects).values({ name: 'doomed replies' }).returning().get().id
    const keep = db.insert(schema.projects).values({ name: 'kept replies' }).returning().get().id
    const repo = (project: number) =>
      db
        .insert(schema.repos)
        .values({ projectId: project, name: 'app', repoPath: `/r/replies-${project}`, baseBranch: 'main' })
        .returning()
        .get().id
    const t = features.createTicket(doomed, { title: 'doomed thread', repoId: repo(doomed) }, 'enrique')
    const post = features.postUpdate(t.id, 'doomed post', [], 'enrique')
    const reply = features.addComment(
      { parentType: 'update', parentId: post.id, body: 'doomed reply' },
      'enrique',
    )
    const other = features.createTicket(keep, { title: 'kept thread', repoId: repo(keep) }, 'enrique')
    const otherPost = features.postUpdate(other.id, 'kept post', [], 'enrique')
    const otherReply = features.addComment(
      { parentType: 'update', parentId: otherPost.id, body: 'kept reply' },
      'enrique',
    )

    await projects.deleteProject(doomed, 'enrique')

    const left = db
      .select({ id: schema.comments.id })
      .from(schema.comments)
      .all()
      .map((c) => c.id)
    expect(left).not.toContain(reply.id)
    expect(left).toContain(otherReply.id)
  })

  it('a project with more posts than SQLite takes as variables can still be deleted', async () => {
    const projects = await import('./projects')
    const big = db.insert(schema.projects).values({ name: 'very large replies' }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId: big, name: 'app', repoPath: `/r/replies-${big}`, baseBranch: 'main' })
      .returning()
      .get().id
    const t = features.createTicket(big, { title: 'very large thread', repoId }, 'enrique')
    // More rows than SQLite's bound-variable limit (32766): a list of their ids in one statement would fail.
    db.run(sql`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 33000)
      INSERT INTO updates (ticket_id, author, body) SELECT ${t.id}, 'enrique', 'x' FROM n
    `)

    await projects.deleteProject(big, 'enrique')

    expect(db.select().from(schema.projects).where(eq(schema.projects.id, big)).all()).toEqual([])
  }, 120000)
})

describe('a reply that asks an agent by its name', () => {
  let pid: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'ask by name' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/ask' }).run()
    const agents = await import('./projectAgents')
    agents.createAgent(pid, { name: 'Builder' }, 'enrique')
    agents.createAgent(pid, { name: 'Writer' }, 'enrique')
  })

  it('gives the thread to the agent the reply names, not to an earlier agent that owns the post', () => {
    const t = features.createTicket(pid, { title: 'docs' }, 'enrique')
    // codex posts as Builder: Builder owns the post, and comes first by name.
    const post = features.postUpdate(t.id, 'built the form', [], 'codex', { as: 'Builder' })
    features.addComment(
      { parentType: 'update', parentId: post.id, body: '@Writer please write the docs for this' },
      'enrique',
    )
    expect(features.listOpenThreads(pid, 'codex').filter((th) => th.parentId === post.id)).toMatchObject([
      { parentType: 'update', parentId: post.id, as: 'Writer', last: { author: 'enrique' } },
    ])
  })

  it('gives a reply under a post the connected agent made as itself to the agent it names', () => {
    const t = features.createTicket(pid, { title: 'own post' }, 'enrique')
    const own = features.postUpdate(t.id, 'my own note', [], 'codex')
    features.addComment({ parentType: 'update', parentId: own.id, body: '@Writer over to you' }, 'enrique')
    expect(features.listOpenThreads(pid, 'codex').filter((th) => th.parentId === own.id)).toMatchObject([
      { as: 'Writer' },
    ])
    // A reply that names no agent under the connected agent's own post stays its own, as before.
    const plain = features.postUpdate(t.id, 'another note', [], 'codex')
    features.addComment({ parentType: 'update', parentId: plain.id, body: 'thanks' }, 'enrique')
    expect(features.listOpenThreads(pid, 'codex').filter((th) => th.parentId === plain.id)).toMatchObject([
      { as: null },
    ])
  })

  it('keeps a reply that also names the connected agent with it, not with an agent it merely mentions', () => {
    const t = features.createTicket(pid, { title: 'named too' }, 'enrique')
    const own = features.postUpdate(t.id, 'my own note', [], 'codex')
    features.addComment(
      { parentType: 'update', parentId: own.id, body: '@codex please redo this, @Writer found a bug in it' },
      'enrique',
    )
    expect(features.listOpenThreads(pid, 'codex').filter((th) => th.parentId === own.id)).toMatchObject([
      { as: null, last: { author: 'enrique' } },
    ])
    const again = features.postUpdate(t.id, 'a second note', [], 'codex')
    features.addComment(
      { parentType: 'update', parentId: again.id, body: '@codex fix what @Writer reported in this post' },
      'enrique',
    )
    expect(features.listOpenThreads(pid, 'codex').filter((th) => th.parentId === again.id)).toMatchObject([
      { as: null },
    ])
  })
})

describe('a search for text the reader sees', () => {
  let pid: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'search spacing' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'site', repoPath: '/r/spacing' }).run()
  })

  it('finds a body by the spaces of its code block, as drawn or as one space', () => {
    const code = features.createTicket(
      pid,
      { title: 'retries', body: 'Use this:\n\n```\nconst  retries = 3\n```' },
      'enrique',
    )
    const found = (q: string) => features.listTickets(pid, { q }).map((t) => t.id)
    expect(found('const  retries')).toEqual([code.id])
    expect(found('const retries')).toEqual([code.id])
    // Literal matching stays: other text is not found.
    expect(found('const retries = 4')).toEqual([])
  })

  it('finds a post or a reply by its spaces too', () => {
    const t = features.createTicket(pid, { title: 'a post with spacing' }, 'enrique')
    const post = features.postUpdate(t.id, 'The table:\n\n```\nweb   47100\n```', [], 'claude')
    features.addComment({ parentType: 'update', parentId: post.id, body: 'and  web  2' }, 'enrique')
    expect(features.listTickets(pid, { q: 'web 47100' }).map((x) => x.id)).toEqual([t.id])
    expect(features.listTickets(pid, { q: 'and web 2' }).map((x) => x.id)).toEqual([t.id])
  })
})

describe('a tag cut to the longest the board keeps', () => {
  let pid: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'long tags' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'site', repoPath: '/r/long-tags' }).run()
  })

  it('ends with no space and keeps each character whole, and is found by the tag it was kept as', () => {
    const spaced = features.cleanTags(['Waiting for the designers to answer our question'])
    expect(spaced).toEqual(['Waiting for the designers to answer our'])
    // Counted in units, as the page counts them: an emoji that would be cut in half is dropped whole, not split.
    const emoji = features.cleanTags(['Launch checklist for the new release!!!\u{1F680} and more'])
    expect(emoji).toEqual(['Launch checklist for the new release!!!'])
    // An emoji that fits within the 40 units is kept whole.
    const fits = features.cleanTags(['Launch checklist for the new release!!\u{1F680} and more'])
    expect(fits).toEqual(['Launch checklist for the new release!!\u{1F680}'])
    expect(fits[0]!.length).toBe(40)

    const t = features.createTicket(pid, { title: 'long tag', tags: spaced }, 'enrique')
    expect(features.listTickets(pid, { tag: spaced[0] }).map((x) => x.id)).toEqual([t.id])
    expect(features.getTicketFull(t.id).tags).toEqual(spaced)
    // The same cut on an update.
    features.updateTicket(t.id, { tags: ['Waiting for the designers to answer our question'] }, 'enrique')
    expect(features.getTicketFull(t.id).tags).toEqual(spaced)
  })
})

describe('threads that follow a board note', () => {
  let pid: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'board notes' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/board-notes' }).run()
  })

  it("does not count the board's note under an answered card as a word waiting on the human", () => {
    const t = features.createTicket(pid, { title: 'resume after a card', assignee: 'claude' }, 'enrique')
    const card = features.askDecision(
      t.id,
      { body: 'Which colour?', options: [{ label: 'red' }, { label: 'blue' }] },
      'claude',
    )
    features.decide(card.id, 0, '', 'enrique')
    features.addComment({ parentType: 'update', parentId: card.id, body: 'Decided: **red**' }, 'enrique')
    features.addComment(
      { parentType: 'update', parentId: card.id, body: 'Continuing: the board started true in app-x.' },
      'board',
    )
    expect(features.listHumanThreads(pid, ['enrique']).filter((th) => th.ticketId === t.id)).toEqual([])
  })
})

describe('threads of a renamed agent', () => {
  let pid: number
  let agents: typeof import('./projectAgents')
  beforeAll(async () => {
    agents = await import('./projectAgents')
  })
  beforeEach(() => {
    pid = db.insert(schema.projects).values({ name: 'renames' }).returning().get().id
    db.insert(schema.repos).values({ projectId: pid, name: 'app', repoPath: '/r/renames' }).run()
    for (const name of ['Critic', 'Tester']) agents.createAgent(pid, { name }, 'enrique')
  })

  const rename = (from: string, to: string) =>
    agents.updateAgent(agents.findAgent(pid, from)!.id, { name: to }, 'enrique')
  const ticket = () => features.createTicket(pid, { title: 'the layout' }, 'enrique').id
  const under = (postId: number, body: string, who: string, as?: string) =>
    features.addComment({ parentType: 'update', parentId: postId, body, as }, who)
  /** What waits in a connected agent's threads, its inbox checked to say the same. */
  const waiting = (who = 'codex') => {
    const { threads } = features.myThreads(pid, who)
    const inbox = features.checkInbox(pid, who)
    expect(inbox.count).toBe(threads.length)
    expect(inbox.threads.map((t) => [t.parentType, t.parentId, t.as])).toEqual(
      threads.map((t) => [t.parentType, t.parentId, t.as]),
    )
    return threads
      .sort((a, b) => a.parentType.localeCompare(b.parentType) || a.parentId - b.parentId)
      .map((t) => [t.parentType, t.parentId, t.as, t.waiting])
  }

  it('keeps a reply under its post waiting for it, by its new name, until it is answered', () => {
    const post = features.postUpdate(ticket(), 'looks odd to me', [], 'codex', { as: 'Critic' }).id
    under(post, 'which part?', 'enrique')
    expect(waiting()).toEqual([['update', post, 'Critic', 1]])
    rename('Critic', 'Judge')
    for (const who of ['codex', 'claude']) expect(waiting(who)).toEqual([['update', post, 'Judge', 1]])
    under(post, 'the header', 'codex', 'Judge')
    expect(waiting()).toEqual([])
    under(post, 'and the footer?', 'enrique')
    expect(waiting()).toEqual([['update', post, 'Judge', 1]])
  })

  it('takes an answer under the old name as its own, and a question after it as new', () => {
    const post = features.postUpdate(ticket(), 'looks odd to me', [], 'codex', { as: 'Critic' }).id
    under(post, 'which part?', 'enrique')
    // Another connected agent may have given the answer: it is the agent's all the same.
    under(post, 'the header', 'claude', 'Critic')
    rename('Critic', 'Judge')
    for (const who of ['codex', 'claude']) expect(waiting(who)).toEqual([])
    under(post, 'and the footer?', 'enrique')
    expect(waiting()).toEqual([['update', post, 'Judge', 1]])
  })

  it('follows it where it only spoke, in a feed and under a post of another', () => {
    const t = ticket()
    const plan = features.postUpdate(t, 'a plan', [], 'enrique').id
    under(plan, 'too long', 'codex', 'Critic')
    under(plan, 'what to cut?', 'enrique')
    features.postUpdate(t, 'a shorter plan', [], 'codex', { as: 'Critic' })
    features.postUpdate(t, 'and the dates?', [], 'enrique')
    rename('Critic', 'Judge')
    expect(waiting()).toEqual([
      ['ticket', t, 'Judge', 1],
      ['update', plan, 'Judge', 1],
    ])
  })

  it('keeps a question that asked it by its old name', () => {
    const t = ticket()
    features.postUpdate(t, '@Critic what do you think?', [], 'enrique')
    // Under a post of another agent too: it goes to the one the question names, not to the post's.
    const post = features.postUpdate(ticket(), 'it runs', [], 'codex', { as: 'Tester' }).id
    under(post, '@critic is it good?', 'enrique')
    rename('Critic', 'Judge')
    expect(waiting()).toEqual([
      ['ticket', t, 'Judge', 1],
      ['update', post, 'Judge', 1],
    ])
  })

  it('follows a name through two renames, and one with an underscore', () => {
    const post = features.postUpdate(ticket(), 'looks odd to me', [], 'codex', { as: 'Critic' }).id
    under(post, 'which part?', 'enrique')
    rename('Critic', 'judge_')
    rename('judge_', 'Referee')
    expect(waiting()).toEqual([['update', post, 'Referee', 1]])
    // Back to the first name.
    rename('Referee', 'Critic')
    expect(waiting()).toEqual([['update', post, 'Critic', 1]])
  })

  it('tells it from a new agent that was given its old name', () => {
    const at = (postId: number, createdAt: string) =>
      db.update(schema.updates).set({ createdAt }).where(eq(schema.updates.id, postId)).run()
    const old = features.postUpdate(ticket(), 'looks odd to me', [], 'codex', { as: 'Critic' }).id
    at(old, '2026-01-01T10:00:00.000Z')
    under(old, 'which part?', 'enrique')
    rename('Critic', 'Judge')
    agents.createAgent(pid, { name: 'Critic' }, 'enrique')
    const fresh = features.postUpdate(ticket(), 'looks fine to me', [], 'codex', { as: 'Critic' }).id
    at(fresh, '2099-01-01T10:00:00.000Z')
    under(fresh, 'all of it?', 'enrique')
    expect(waiting()).toEqual([
      ['update', old, 'Judge', 1],
      ['update', fresh, 'Critic', 1],
    ])
    // The new one's word under the old post is no answer of the renamed one's.
    const word = under(old, 'I agree', 'codex', 'Critic')
    db.update(schema.comments)
      .set({ createdAt: '2099-01-01T10:00:00.000Z' })
      .where(eq(schema.comments.id, word.id))
      .run()
    expect(waiting()).toContainEqual(['update', old, 'Judge', 2])
  })

  it('leaves a question to another agent with that agent, whatever the renamed one said under it', () => {
    const t = ticket()
    const question = features.postUpdate(t, '@Tester please run the suite', [], 'enrique').id
    under(question, 'worth a run', 'codex', 'Critic')
    expect(waiting()).toEqual([['ticket', t, 'Tester', 1]])
    rename('Critic', 'Judge')
    expect(waiting()).toEqual([['ticket', t, 'Tester', 1]])
  })

  it('leaves the threads of another agent that posts through the same connected agent', () => {
    const post = features.postUpdate(ticket(), 'it runs', [], 'codex', { as: 'Tester' }).id
    under(post, 'on a phone?', 'enrique')
    under(post, 'yes', 'codex', 'Tester')
    under(post, 'and a tablet?', 'enrique')
    // A reply an agent made under its connected agent's own post waits for the connected agent.
    const own = features.postUpdate(ticket(), 'done', [], 'codex').id
    under(own, 'the footer is off', 'codex', 'Critic')
    const before = waiting()
    expect(before).toEqual([
      ['update', post, 'Tester', 1],
      ['update', own, null, 1],
    ])
    rename('Critic', 'Judge')
    expect(waiting()).toEqual(before)
  })

  it('leaves a post without a connected agent, and the threads of a removed agent, as they were', () => {
    const own = features.postUpdate(ticket(), 'my own note', [], 'codex').id
    under(own, 'thanks', 'enrique')
    // Posted by a session of that name itself: it still waits for that session.
    const session = features.postUpdate(ticket(), 'a note', [], 'Critic').id
    under(session, 'which one?', 'enrique')
    const removed = features.postUpdate(ticket(), 'it runs', [], 'codex', { as: 'Tester' }).id
    under(removed, 'on a phone?', 'enrique')
    agents.deleteAgent(agents.findAgent(pid, 'Tester')!.id, 'enrique')
    rename('Critic', 'Judge')
    expect(waiting()).toEqual([['update', own, null, 1]])
    expect(waiting('Critic')).toEqual([['update', session, null, 1]])
  })

  it('does not change what waits on the human, who sees each word under the name it was written with', () => {
    const t = ticket()
    const post = features.postUpdate(t, 'a plan', [], 'enrique').id
    under(post, 'too long', 'codex', 'Critic')
    const mine = () => features.listHumanThreads(pid, ['enrique']).map((th) => [th.parentId, th.last.author])
    expect(mine()).toEqual([[post, 'Critic']])
    rename('Critic', 'Judge')
    expect(mine()).toEqual([[post, 'Critic']])
  })
})
