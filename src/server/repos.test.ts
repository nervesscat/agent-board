import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp

let repos: typeof import('./repos')
let features: typeof import('./features')
let prTickets: typeof import('./prTickets')
let projects: typeof import('./projects')
beforeAll(async () => {
  repos = await import('./repos')
  features = await import('./features')
  prTickets = await import('./prTickets')
  projects = await import('./projects')
})

describe('deleteRepo', () => {
  it('takes the files of its PR tickets off the store with them', async () => {
    const { db, schema } = await import('#/db')
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const projectId = db.insert(schema.projects).values({ name: 'repo files' }).returning().get().id
    const repo = db
      .insert(schema.repos)
      .values({
        projectId,
        name: 'only',
        repoPath: '/r/repo-files',
        baseBranch: 'main',
        githubRepo: 'acme/only',
      })
      .returning()
      .get()
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId,
        repoId: repo.id,
        number: 9,
        title: 'nine',
        url: 'https://github.com/acme/only/pull/9',
        author: 'ana',
        headRef: 'feat/nine',
        baseRef: 'main',
        headSha: 'def5678',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    prTickets.openPrTickets(projectId, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    const shot = await uploads.saveBase64('pr-shot.png', Buffer.from('shot').toString('base64'), 'ana')
    features.attachToTicket(own.id, [shot.id], 'claude')
    features.postUpdate(own.id, 'a post of the PR ticket', [], 'claude')
    const postId = features
      .getTicketFull(own.id)
      .updates.find((u) => u.body === 'a post of the PR ticket')!.id
    const note = await uploads.saveBase64('pr-note.txt', Buffer.from('note').toString('base64'), 'ana')
    features.addComment(
      { parentType: 'update', parentId: postId, body: 'a note', attachmentIds: [note.id] },
      'ana',
    )
    expect(fs.existsSync(fileStore.localPath(shot.storedAs))).toBe(true)
    expect(fs.existsSync(fileStore.localPath(note.storedAs))).toBe(true)
    await repos.deleteRepo(repo.id, 'enrique')
    expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, own.id)).get()).toBeUndefined()
    expect(fs.existsSync(fileStore.localPath(shot.storedAs))).toBe(false)
    expect(fs.existsSync(fileStore.localPath(note.storedAs))).toBe(false)
  })

  it("takes the repo's PR tickets with its PR rows, and keeps its feature tickets with no repo", async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'repo removal' }).returning().get().id
    const [one, two] = ['one', 'two'].map((name) =>
      db
        .insert(schema.repos)
        .values({
          projectId,
          name,
          repoPath: `/r/removal-${name}`,
          baseBranch: 'main',
          githubRepo: `acme/${name}`,
        })
        .returning()
        .get(),
    )
    const now = new Date().toISOString()
    // The same PR number in both repos: each PR has a ticket of its own.
    const [prOne, prTwo] = [one, two].map((repo) =>
      db
        .insert(schema.prs)
        .values({
          projectId,
          repoId: repo.id,
          number: 5,
          title: `five in ${repo.name}`,
          url: `https://github.com/acme/${repo.name}/pull/5`,
          author: 'ana',
          headRef: `feat/${repo.name}`,
          baseRef: 'main',
          headSha: 'abc1234',
          updatedAt: now,
          fetchedAt: now,
        })
        .returning()
        .get(),
    )
    prTickets.openPrTickets(projectId, () => 'pending')
    const ownOne = db.select().from(schema.tickets).where(eq(schema.tickets.prId, prOne.id)).get()!
    const ownTwo = db.select().from(schema.tickets).where(eq(schema.tickets.prId, prTwo.id)).get()!
    features.addWorkspace(ownOne.id, { name: 'review' }, 'claude')
    const ownPost = features.postUpdate(ownOne.id, 'a post on the PR ticket', [], 'enrique')
    const ownReply = features.addComment(
      { parentType: 'update', parentId: ownPost.id, body: 'a reply' },
      'enrique',
    )
    const feature = features.createTicket(projectId, { title: 'feature in one', repoId: one.id }, 'claude')

    await repos.deleteRepo(one.id, 'enrique')

    // The removed repo's PR row, its ticket and that ticket's workspace are gone; the other repo's PR and ticket stay.
    expect(db.select().from(schema.prs).where(eq(schema.prs.id, prOne.id)).get()).toBeUndefined()
    expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, ownOne.id)).get()).toBeUndefined()
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, ownReply.id)).get()).toBeUndefined()
    expect(
      db.select().from(schema.workspaces).where(eq(schema.workspaces.ticketId, ownOne.id)).all(),
    ).toEqual([])
    expect(db.select().from(schema.prs).where(eq(schema.prs.id, prTwo.id)).get()).toMatchObject({ number: 5 })
    expect(db.select().from(schema.tickets).where(eq(schema.tickets.id, ownTwo.id)).get()).toMatchObject({
      prId: prTwo.id,
    })
    // No PR ticket reads as a feature ticket: not in the list, not in the project's count.
    expect(features.listTickets(projectId).map((t) => t.id)).toEqual([feature.id])
    expect(projects.listProjects().find((p) => p.id === projectId)!.counts).toEqual({
      tickets: 1,
      openPrs: 1,
    })
    // The feature ticket of the removed repo stays, with no repo, as a repo's removal has always left it.
    expect(features.getTicket(feature.id)).toMatchObject({ repoId: null })
  })
})

describe('deleteRepo and the review results of its PRs', () => {
  it("takes the removed repo's review results with it: another repo's PR with the same number has none", async () => {
    const { db, schema } = await import('#/db')
    const reviews = await import('./reviews')
    const projectId = db.insert(schema.projects).values({ name: 'review removal' }).returning().get().id
    const [one, two] = ['one', 'two'].map((name) =>
      db
        .insert(schema.repos)
        .values({ projectId, name, repoPath: `/r/review-removal-${name}`, baseBranch: 'main' })
        .returning()
        .get(),
    )
    // A verdict on one's PR #5; two's PR #5 has none.
    reviews.postResult(
      projectId,
      { prNumber: 5, sha: 'abc1234', verdict: 'SHIP', summaryMd: '', repoId: one.id },
      'claude',
    )
    expect(reviews.listResults(projectId, 100, { prNumber: 5, repoId: two.id })).toEqual([])
    await repos.deleteRepo(one.id, 'enrique')
    expect(reviews.listResults(projectId, 100, { prNumber: 5, repoId: two.id })).toEqual([])
  })
})

describe('the comments under the review results of a removed repo or project', () => {
  it.each(['repo', 'project'])('go with the %s, and so do their files', async (what) => {
    const { db, schema } = await import('#/db')
    const reviews = await import('./reviews')
    const uploads = await import('./uploads')
    const { fileStore } = await import('./storage')
    const projectId = db
      .insert(schema.projects)
      .values({ name: `review comments of a ${what}` })
      .returning()
      .get().id
    const repo = db
      .insert(schema.repos)
      .values({ projectId, name: 'one', repoPath: `/r/review-comments-${what}`, baseBranch: 'main' })
      .returning()
      .get()
    const result = reviews.postResult(
      projectId,
      { prNumber: 5, sha: 'abc1234', verdict: 'SHIP', summaryMd: '', repoId: repo.id },
      'claude',
    )
    const log = await uploads.saveBase64('log.txt', Buffer.from('log').toString('base64'), 'enrique')
    const comment = features.addComment(
      { parentType: 'review', parentId: result.id, body: 'the log', attachmentIds: [log.id] },
      'enrique',
    )
    expect(fs.existsSync(fileStore.localPath(log.storedAs))).toBe(true)
    if (what === 'repo') await repos.deleteRepo(repo.id, 'enrique')
    else await projects.deleteProject(projectId, 'enrique')
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, comment.id)).all()).toEqual([])
    expect(fs.existsSync(fileStore.localPath(log.storedAs))).toBe(false)
  })
})

describe('POST /api/repos', () => {
  it('takes a body written by hand with \\\\ separators and stores the path exactly', async () => {
    const { db, schema } = await import('#/db')
    const projectId = db.insert(schema.projects).values({ name: 'backslash paths' }).returning().get().id
    // Backslash separators on every OS: Windows' own, else a folder name holding them (legal there).
    const repoPath =
      process.platform === 'win32'
        ? path.join(tmp, 'backslash', 'Python', 'x')
        : path.join(tmp, ['backslash', 'Python', 'x'].join(String.fromCharCode(0x5c)))
    fs.mkdirSync(repoPath, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repoPath })
    // Escaped by hand, as a client writing JSON text does: each backslash doubled, nothing else changed.
    const escaped = repoPath.replaceAll('\\', '\\\\')
    const body = `{"projectId":${projectId},"repoPath":"${escaped}"}`
    expect(body).toContain(String.raw`\\`)

    const created = await call('POST', '/api/repos', body)
    expect(created.status, await created.clone().text()).toBe(201)
    expect(((await created.json()) as { repoPath: string }).repoPath).toBe(repoPath)
    const listed = (await (await call('GET', '/api/repos')).json()) as {
      projectId: number
      repoPath: string
    }[]
    expect(listed.filter((r) => r.projectId === projectId).map((r) => r.repoPath)).toEqual([repoPath])
  })

  it('refuses a second repo of a name the project has, added or renamed to, in any casing', async () => {
    const { db, schema } = await import('#/db')
    const [one, other] = ['same names', 'other names'].map(
      (name) => db.insert(schema.projects).values({ name }).returning().get().id,
    )
    const repoPath = path.join(tmp, 'same-name', 'shop')
    fs.mkdirSync(repoPath, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repoPath })
    const add = (projectId: number, name?: string) =>
      call('POST', '/api/repos', JSON.stringify({ projectId, repoPath, name }))
    const row = async (res: Response) => (await res.json()) as { id: number; name: string; error: string }

    // Named by its folder, then the same checkout again with no name, or its name typed.
    expect((await row(await add(one!))).name).toBe('shop')
    for (const name of [undefined, 'shop', ' Shop ']) {
      const again = await add(one!, name)
      expect(again.status).toBe(409)
      expect((await row(again)).error).toMatch(/^this project already has a repo named shop/)
    }
    // Another name, and another project, take the same checkout.
    const second = await row(await add(one!, 'shop-two'))
    expect((await add(other!)).status).toBe(201)
    const rename = (name: string) => call('PATCH', `/api/repos/${second.id}`, JSON.stringify({ name }))
    expect((await rename('shop')).status).toBe(409)
    expect((await rename('shop-two')).status).toBe(200)
    expect((await rename('shop-three')).status).toBe(200)
    expect(repos.listRepos(one!).map((r) => r.name)).toEqual(['shop', 'shop-three'])
  })

  it("refuses a body with a bad escape, saying the parser's reason", async () => {
    // A body after a shell collapsed \\ to \: \c is no JSON escape.
    const res = await call('POST', '/api/repos', String.raw`{"projectId":1,"repoPath":"C:\code"}`)
    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toMatch(/^body must be JSON: .*escaped character/i)
  })
})

/** A call through the routes as the API serves them, with `body` sent as these exact bytes. */
async function call(method: string, pathname: string, body?: string) {
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
    api.handle(request, actor),
  )
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body,
  })
  return handle({ request, actor: 'enrique' })
}

describe("a repo moved to another project takes its tickets' history with them", () => {
  it('the timeline, send-backs and run reports are the new project’s, and survive the old project’s delete', async () => {
    const { db, schema } = await import('#/db')
    const from = db.insert(schema.projects).values({ name: 'history from' }).returning().get().id
    const to = db.insert(schema.projects).values({ name: 'history to' }).returning().get().id
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/history-api', baseBranch: 'main' })
      .returning()
      .get()
    const t = features.createTicket(
      from,
      { title: 'history', repoId: api.id, status: 'in_progress' },
      'enrique',
    )
    features.updateTicket(t.id, { status: 'review' }, 'enrique')
    db.insert(schema.ticketSendBacks)
      .values({ ticketId: t.id, projectId: from, fromStage: 'review', toStage: 'in_progress', by: 'enrique' })
      .run()
    db.insert(schema.runReports)
      .values({ projectId: from, ticketId: t.id, agent: 'builder', author: 'builder', sections: {} })
      .run()
    db.insert(schema.workflowChanges)
      .values({ projectId: from, ticketId: t.id, changedBy: 'enrique', role: 'human' })
      .run()
    const history = () => ({
      events: db.select().from(schema.ticketEvents).where(eq(schema.ticketEvents.ticketId, t.id)).all(),
      sendBacks: db
        .select()
        .from(schema.ticketSendBacks)
        .where(eq(schema.ticketSendBacks.ticketId, t.id))
        .all(),
      runReports: db.select().from(schema.runReports).where(eq(schema.runReports.ticketId, t.id)).all(),
      workflowChanges: db
        .select()
        .from(schema.workflowChanges)
        .where(eq(schema.workflowChanges.ticketId, t.id))
        .all(),
    })
    const before = history()
    expect(before.events.length).toBeGreaterThan(0)

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')
    const moved = history()
    expect(moved.events.map((e) => e.projectId)).toEqual(moved.events.map(() => to))
    expect(moved.sendBacks.map((s) => s.projectId)).toEqual([to])
    expect(moved.runReports.map((r) => r.projectId)).toEqual([to])
    expect(moved.workflowChanges.map((w) => w.projectId)).toEqual([to])

    await projects.deleteProject(from, 'enrique')
    expect(history()).toEqual(moved)
    expect(features.getTicket(t.id)).toMatchObject({ projectId: to })
  })
})

describe('the lanes of a repo moved to another project', () => {
  const repoIn = (
    db: typeof import('#/db').db,
    schema: typeof import('#/db').schema,
    projectId: number,
    name: string,
  ) =>
    db
      .insert(schema.repos)
      .values({ projectId, name, repoPath: `/r/lanes-${name}`, baseBranch: 'main' })
      .returning()
      .get()

  it('a lane on the moved repo, whose parent stays, becomes a top-level ticket of the project it moved to, and deleting the project it left keeps it', async () => {
    const { db, schema } = await import('#/db')
    const from = db.insert(schema.projects).values({ name: 'lanes from' }).returning().get().id
    const to = db.insert(schema.projects).values({ name: 'lanes to' }).returning().get().id
    const web = repoIn(db, schema, from, 'web')
    const api = repoIn(db, schema, from, 'api')
    const parent = features.createTicket(from, { title: 'parent', repoId: web.id }, 'enrique')
    const lane = features.createTicket(
      from,
      { title: 'lane', repoId: api.id, parentId: parent.id },
      'enrique',
    )
    expect(lane.parentId).toBe(parent.id)

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')
    expect(features.getTicket(lane.id)).toMatchObject({ projectId: to, parentId: null })
    expect(features.getTicket(parent.id)).toMatchObject({ projectId: from })

    await projects.deleteProject(from, 'enrique')
    expect(features.getTicket(lane.id)).toMatchObject({ projectId: to, parentId: null })
  })

  it('a lane that stays in its project, whose parent moves to another, becomes top-level in the project it stays in', async () => {
    const { db, schema } = await import('#/db')
    const from = db.insert(schema.projects).values({ name: 'lanes stay' }).returning().get().id
    const to = db.insert(schema.projects).values({ name: 'lanes arrive' }).returning().get().id
    const web = repoIn(db, schema, from, 'web-stay')
    const api = repoIn(db, schema, from, 'api-stay')
    const parent = features.createTicket(from, { title: 'parent moves', repoId: web.id }, 'enrique')
    const lane = features.createTicket(
      from,
      { title: 'lane stays', repoId: api.id, parentId: parent.id },
      'enrique',
    )

    await repos.updateRepo(web.id, { projectId: to }, 'enrique')
    expect(features.getTicket(parent.id)).toMatchObject({ projectId: to })
    expect(features.getTicket(lane.id)).toMatchObject({ projectId: from, parentId: null })
  })
})

describe('a ticket moved with its repo, in a stage the project it moves to lacks', () => {
  it('lands in the first stage of its kind there, and keeps a stage the project has with the same key and kind', async () => {
    const { db, schema } = await import('#/db')
    const projectsMod = await import('./projects')
    const stagesMod = await import('./stages')
    const from = projectsMod.createProject({ name: 'stage map from' }, 'enrique').id
    const to = projectsMod.createProject({ name: 'stage map to' }, 'enrique').id
    const qa = stagesMod.createStage(from, { name: 'QA', kind: 'active' }, 'enrique')
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/stage-map-api', baseBranch: 'main' })
      .returning()
      .get()
    const inQa = features.createTicket(from, { title: 'in QA', repoId: api.id, status: qa.key }, 'enrique')
    const inReview = features.createTicket(
      from,
      { title: 'in review', repoId: api.id, status: 'review' },
      'enrique',
    )

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')

    const toStages = stagesMod.listStages(to)
    expect(toStages.map((s) => s.key)).toContain(features.getTicket(inQa.id).status)
    expect(features.getTicket(inQa.id)).toMatchObject({ projectId: to, status: 'in_progress' })
    expect(features.getTicket(inReview.id)).toMatchObject({ projectId: to, status: 'review' })
  })

  it('is in the stage history as the board’s move out of the stage it left', async () => {
    const { db, schema } = await import('#/db')
    const projectsMod = await import('./projects')
    const stagesMod = await import('./stages')
    const { stageHistoryOf } = await import('./stageHistory')
    const from = projectsMod.createProject({ name: 'stage history from' }, 'enrique').id
    const to = projectsMod.createProject({ name: 'stage history to' }, 'enrique').id
    const qa = stagesMod.createStage(from, { name: 'QA', kind: 'active' }, 'enrique')
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/stage-history-api', baseBranch: 'main' })
      .returning()
      .get()
    const inQa = features.createTicket(from, { title: 'in QA', repoId: api.id, status: qa.key }, 'enrique')

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')

    const now = features.getTicket(inQa.id).status
    expect(stageHistoryOf(inQa.id).at(-1)).toMatchObject({
      from: qa.key,
      to: now,
      by: 'enrique',
      how: 'board',
    })
  })

  it('a stage with the same key but another kind there is not kept: the ticket lands in the first stage of its kind', async () => {
    const { db, schema } = await import('#/db')
    const projectsMod = await import('./projects')
    const stagesMod = await import('./stages')
    const from = projectsMod.createProject({ name: 'same key from' }, 'enrique').id
    const to = projectsMod.createProject({ name: 'same key to' }, 'enrique').id
    const qa = stagesMod.createStage(from, { name: 'QA', kind: 'active' }, 'enrique')
    const reviewQa = stagesMod.createStage(to, { name: 'QA', kind: 'review' }, 'enrique')
    expect(reviewQa.key).toBe(qa.key)
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/same-key-api', baseBranch: 'main' })
      .returning()
      .get()
    const inQa = features.createTicket(from, { title: 'in QA', repoId: api.id, status: qa.key }, 'enrique')

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')

    expect(features.getTicket(inQa.id)).toMatchObject({ projectId: to, status: 'in_progress' })
  })
})

describe('an approved ticket moved to a project with no approved stage', () => {
  it('lands in a stage that is not approved, and the approval is taken back', async () => {
    const { db, schema } = await import('#/db')
    const projectsMod = await import('./projects')
    const stagesMod = await import('./stages')
    const from = projectsMod.createProject({ name: 'approved map from' }, 'enrique').id
    const to = projectsMod.createProject({ name: 'approved map to' }, 'enrique').id
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/approved-map-api', baseBranch: 'main' })
      .returning()
      .get()
    const t = features.createTicket(
      from,
      { title: 'approved', repoId: api.id, status: 'approved' },
      'enrique',
    )
    db.update(schema.tickets)
      .set({ approvedAt: new Date().toISOString(), approvedBy: 'enrique' })
      .where(eq(schema.tickets.id, t.id))
      .run()
    const approved = stagesMod.listStages(to).find((s) => s.kind === 'approved')!
    stagesMod.deleteStage(to, approved.id, { moveTo: 'done' }, 'enrique')

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')

    const moved = features.getTicket(t.id)
    expect(moved).toMatchObject({ projectId: to, approvedAt: null, approvedBy: '' })
    expect(stagesMod.listStages(to).find((s) => s.key === moved.status)?.kind).not.toBe('approved')
  })

  it('a done ticket that was approved loses the approval when moved to a project with no done stage', async () => {
    const { db, schema } = await import('#/db')
    const projectsMod = await import('./projects')
    const stagesMod = await import('./stages')
    const from = projectsMod.createProject({ name: 'done map from' }, 'enrique').id
    const to = projectsMod.createProject({ name: 'done map to' }, 'enrique').id
    const api = db
      .insert(schema.repos)
      .values({ projectId: from, name: 'api', repoPath: '/r/done-map-api', baseBranch: 'main' })
      .returning()
      .get()
    const t = features.createTicket(from, { title: 'done', repoId: api.id, status: 'review' }, 'enrique')
    features.setVerdict(t.id, 'approved', 'enrique')
    features.updateTicket(t.id, { status: 'done' }, 'enrique')
    for (const done of stagesMod.listStages(to).filter((s) => s.kind === 'done'))
      stagesMod.deleteStage(to, done.id, {}, 'enrique')

    await repos.updateRepo(api.id, { projectId: to }, 'enrique')

    const moved = features.getTicket(t.id)
    expect(moved).toMatchObject({ projectId: to, approvedAt: null, approvedBy: '' })
    expect(stagesMod.listStages(to).find((s) => s.key === moved.status)?.kind).not.toBe('done')
  })
})
