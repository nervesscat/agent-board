import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import type { CleanupReport } from './cleanup'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp
const repo = path.join(tmp, 'repo')

const gitIn =
  (cwd: string) =>
  (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commitIn = (cwd: string) => (file: string, text: string, msg: string) => {
  const git = gitIn(cwd)
  fs.writeFileSync(path.join(cwd, file), text)
  git('add', file)
  git('commit', '-q', '-m', msg)
  return git('rev-parse', 'HEAD')
}

/** A commit putting `file` with `text` on top of `from` (a ref or sha; none for a root) and moving `ref` to it. */
interface Commit {
  ref: string
  from?: string
  file: string
  text: string
  msg: string
}
/**
 * Makes `commits` in order in one git process, without touching any checkout (a git process per step
 * makes a test slow on Windows). Returns their shas, in the same order.
 */
const commitsIn = (cwd: string) => (commits: Commit[]) => {
  const marks = path.join(cwd, '.git', 'test-marks')
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}`
  const when = `${Math.floor(Date.now() / 1000)} +0000`
  const stream = commits.map((c, i) =>
    [
      `commit ${c.ref}`,
      `mark :${i + 1}`,
      `committer t <t@t> ${when}`,
      data(c.msg),
      ...(c.from ? [`from ${c.from}`] : []),
      `M 100644 inline ${c.file}`,
      data(c.text),
      '',
    ].join('\n'),
  )
  execFileSync('git', ['fast-import', '--quiet', `--export-marks=${marks}`], {
    cwd,
    input: stream.join(''),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const shas = new Map(
    fs
      .readFileSync(marks, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ') as [string, string]),
  )
  return commits.map((_, i) => shas.get(`:${i + 1}`)!)
}
const git = gitIn(repo)
const commit = commitIn(repo)

/**
 * dev ← fix/audit (the parent's branch) ← lanes:
 * - lane/merged: merged into fix/audit as is
 * - lane/rebased: cherry-picked onto fix/audit
 * - lane/edited: squashed into fix/audit with a tweak to the commit, same end result
 * - lane/unique: never landed
 * fix/audit itself is merged into dev.
 */
beforeAll(() => {
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'dev')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  commit('base.txt', 'base\n', 'base')
  git('checkout', '-q', '-b', 'fix/audit')
  commit('audit.txt', 'audit\n', 'audit')

  git('checkout', '-q', '-b', 'lane/merged')
  commit('merged.txt', 'merged\n', 'merged lane')
  git('checkout', '-q', 'fix/audit')
  git('merge', '-q', '--ff-only', 'lane/merged')

  git('checkout', '-q', '-b', 'lane/rebased', 'dev')
  commit('rebased.txt', 'rebased\n', 'rebased lane')
  git('checkout', '-q', 'fix/audit')
  git('cherry-pick', 'lane/rebased')

  git('checkout', '-q', '-b', 'lane/edited', 'dev')
  commit('edited.txt', 'first\n', 'edited lane 1')
  commit('edited.txt', 'second\n', 'edited lane 2')
  git('checkout', '-q', 'fix/audit')
  fs.writeFileSync(path.join(repo, 'edited.txt'), 'second\n')
  git('add', 'edited.txt')
  git('commit', '-q', '-m', 'edited lane, squashed')

  git('checkout', '-q', '-b', 'lane/unique', 'dev')
  commit('unique.txt', 'unique\n', 'unique lane')

  git('checkout', '-q', 'dev')
  git('merge', '-q', '--no-ff', '-m', 'merge fix/audit', 'fix/audit')
  git('worktree', 'add', '-q', path.join(tmp, 'wt-unique'), 'lane/unique')
  git('worktree', 'add', '-q', '-b', 'scratch', path.join(tmp, 'wt-scratch'), 'dev')
})

describe('branchReach', () => {
  it('tells merged, rebased, edited and unique work apart', async () => {
    const { branchReach } = await import('./git')
    const reach = (b: string, bases = ['fix/audit', 'dev']) => branchReach(repo, b, bases)
    expect(await reach('lane/merged')).toMatchObject({ state: 'merged', into: 'fix/audit' })
    expect(await reach('lane/rebased')).toMatchObject({ state: 'rebased', into: 'fix/audit', unique: [] })
    const edited = await reach('lane/edited')
    expect(edited).toMatchObject({ state: 'edited', into: 'fix/audit' })
    expect(edited!.unique.map((c) => c.subject)).toEqual(['edited lane 1', 'edited lane 2'])
    const unique = await reach('lane/unique')
    expect(unique).toMatchObject({ state: 'unique', into: 'fix/audit' })
    expect(unique!.unique.map((c) => c.subject)).toEqual(['unique lane'])
    // The parent's branch is in dev: the next link of the chain.
    expect(await reach('fix/audit', ['dev'])).toMatchObject({ state: 'merged', into: 'dev' })
    expect(await reach('lane/merged', ['nope', 'dev'])).toMatchObject({ state: 'merged', into: 'dev' })
  })
})

describe('workOf', () => {
  it('skips a repo row whose project was deleted after the row was read, instead of seeding stages for it', async () => {
    const { db, schema } = await import('#/db')
    const { workOf } = await import('./cleanup')
    const projectId = db.insert(schema.projects).values({ name: 'gone soon' }).returning().get().id
    const row = db
      .insert(schema.repos)
      .values({ projectId, name: 'repo', repoPath: repo, baseBranch: 'dev' })
      .returning()
      .get()
    // The report read its rows, then waited on git; the project is deleted meanwhile.
    db.delete(schema.projects).where(eq(schema.projects.id, projectId)).run()
    const kept: string[] = []
    expect(() => workOf([row], (name) => kept.push(name))).not.toThrow()
    expect(kept).toEqual([])
    expect(db.select().from(schema.stages).where(eq(schema.stages.projectId, projectId)).all()).toEqual([])
  })
})

describe('cleanupReport', () => {
  it('lists closed tickets with what they left behind, checked against their base chain', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { cleanupReport } = await import('./cleanup')
    const projectId = db.insert(schema.projects).values({ name: 'p' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'repo', repoPath: repo, baseBranch: 'dev' }).run()
    const parent = features.createTicket(
      projectId,
      { title: 'audit', branch: 'fix/audit', status: 'done', baseBranch: 'dev' },
      'claude',
    )
    const lane = (title: string, branch: string, status: string) =>
      features.createTicket(projectId, { title, branch, status, parentId: parent.id }, 'claude')
    lane('merged', 'lane/merged', 'done')
    lane('edited', 'lane/edited', 'cancelled')
    const unique = lane('unique', 'lane/unique', 'done')
    lane('open', 'lane/rebased', 'in_progress')
    features.addWorkspace(
      unique.id,
      { name: 'wt', branch: 'lane/unique', path: path.join(tmp, 'wt-unique') },
      'claude',
    )

    const report = await cleanupReport(projectId)
    const byTitle = Object.fromEntries(report.tickets.map((t) => [t.title, t]))
    expect(Object.keys(byTitle).sort()).toEqual(['audit', 'edited', 'merged', 'unique'])
    expect(byTitle.edited!.chain).toEqual(['fix/audit', 'dev'])
    expect(byTitle.audit!.branches[0]!.reach).toMatchObject({ state: 'merged', into: 'dev' })
    expect(byTitle.edited!.branches[0]!.reach?.state).toBe('edited')
    expect(byTitle.edited!.safe).toBe(true)
    expect(byTitle.unique!.safe).toBe(false)
    // git lists worktree paths with forward slashes, also on Windows.
    const worktrees = byTitle.unique!.branches[0]!.worktrees.map((w) => ({
      path: path.resolve(w.path),
      main: w.main,
    }))
    expect(worktrees).toEqual([{ path: path.join(tmp, 'wt-unique'), main: false }])
    expect(byTitle.merged!.branches[0]!.restore).toBe(
      `git branch lane/merged ${git('rev-parse', 'lane/merged')}`,
    )
    expect(report.untracked.map((w) => w.branch)).toEqual(['scratch'])
    expect(report.counts).toMatchObject({ tickets: 4, workspaces: 1, worktrees: 1, branches: 4, remote: 0 })

    const quick = await cleanupReport(projectId, { reach: false })
    expect(quick.tickets.every((t) => t.branches.every((b) => b.reach === null))).toBe(true)

    const g = await features.ticketGit(unique.id)
    expect(g.info.reach?.state).toBe('unique')
    expect(g.workspaces[0]!.info.reach?.state).toBe('unique')
    // Its worktree is on the ticket's own branch: as far from the ticket's base as the ticket, not from itself.
    expect(g.info.ahead).toBeGreaterThan(0)
    expect(g.workspaces[0]!.branch).toBe(g.branch)
    expect(g.workspaces[0]!.info).toMatchObject({ ahead: g.info.ahead, behind: g.info.behind })
  })

  it('names the servers linked on this machine at a worktree, which its removal stops', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { cleanupReport } = await import('./cleanup')
    const dir = path.join(tmp, 'linked')
    fs.mkdirSync(dir)
    const git = gitIn(dir)
    git('init', '-q', '-b', 'main')
    commitsIn(dir)([
      { ref: 'refs/heads/main', file: 'base.txt', text: 'base\n', msg: 'base' },
      { ref: 'refs/heads/feat/dev', from: 'refs/heads/main', file: 'dev.txt', text: 'dev\n', msg: 'dev' },
    ])
    const tree = path.join(tmp, 'linked-wt')
    git('worktree', 'add', '-q', tree, 'feat/dev')
    const projectId = db.insert(schema.projects).values({ name: 'linked' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'linked', repoPath: dir, baseBranch: 'main' }).run()
    const t = features.createTicket(projectId, { title: 'dev', branch: 'feat/dev', status: 'done' }, 'claude')
    const space = (name: string, at: string, previewUrl: string) =>
      features.addWorkspace(t.id, { name, branch: 'feat/dev', path: at, previewUrl }, 'claude')
    const dev = space('dev', tree, 'http://127.0.0.1:8360')
    // Off this machine: nothing the board could stop.
    space('deployed', tree, 'https://feat-dev.example.com')
    // On this machine, but registered at another folder: not this worktree's.
    space('elsewhere', path.join(tmp, 'elsewhere'), 'http://localhost:8361')

    const b = (await cleanupReport(projectId)).tickets[0]!.branches[0]!
    expect(b.worktrees.map((w) => ({ main: w.main, linked: w.linkedPreviews }))).toEqual([
      {
        main: false,
        linked: [{ workspaceId: dev.id, ticketId: t.id, url: 'http://127.0.0.1:8360', port: 8360 }],
      },
    ])
  })

  it('leaves out a link at a worktree the Stop may not act on for its workspace’s ticket', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { cleanupReport } = await import('./cleanup')
    const dir = path.join(tmp, 'apart')
    fs.mkdirSync(dir)
    const git = gitIn(dir)
    git('init', '-q', '-b', 'main')
    commitsIn(dir)([
      { ref: 'refs/heads/main', file: 'base.txt', text: 'base\n', msg: 'base' },
      { ref: 'refs/heads/feat/near', from: 'refs/heads/main', file: 'near.txt', text: 'near\n', msg: 'near' },
      { ref: 'refs/heads/feat/far', from: 'refs/heads/main', file: 'far.txt', text: 'far\n', msg: 'far' },
    ])
    const near = path.join(tmp, 'apart-near')
    git('worktree', 'add', '-q', near, 'feat/near')
    // A worktree of the repo, but not next to its main checkout: the Stop never acts on it.
    fs.mkdirSync(path.join(tmp, 'apart-away'))
    const far = path.join(tmp, 'apart-away', 'apart-far')
    git('worktree', 'add', '-q', far, 'feat/far')
    const project = (name: string, repoPath: string) => {
      const id = db.insert(schema.projects).values({ name }).returning().get().id
      db.insert(schema.repos).values({ projectId: id, name, repoPath, baseBranch: 'main' }).run()
      return id
    }
    const projectId = project('apart', dir)
    const ticket = (projectId: number, branch: string) =>
      features.createTicket(projectId, { title: branch, branch, status: 'done' }, 'claude')
    const space = (ticketId: number, at: string, previewUrl: string) =>
      features.addWorkspace(ticketId, { name: 'dev', path: at, previewUrl }, 'claude')
    const nearT = ticket(projectId, 'feat/near')
    const farT = ticket(projectId, 'feat/far')
    const listed = space(nearT.id, near, 'http://127.0.0.1:8370')
    space(farT.id, far, 'http://127.0.0.1:8371')
    // Another project on the same checkout: its workspace at the worktree is listed too.
    const same = space(ticket(project('apart same', dir), 'feat/same').id, near, 'http://127.0.0.1:8372')
    // Another project on a different checkout, next to the worktree: the worktree is not its repo's.
    const other = path.join(tmp, 'apart-other')
    fs.mkdirSync(other)
    gitIn(other)('init', '-q', '-b', 'main')
    space(ticket(project('apart other', other), 'feat/other').id, near, 'http://127.0.0.1:8373')

    const report = await cleanupReport(projectId)
    const linkedOf = (ticketId: number) =>
      report.tickets.find((t) => t.id === ticketId)!.branches[0]!.worktrees.map((w) => w.linkedPreviews)
    expect(linkedOf(farT.id)).toEqual([[]])
    expect(linkedOf(nearT.id)).toEqual([
      [
        { workspaceId: listed.id, ticketId: nearT.id, url: 'http://127.0.0.1:8370', port: 8370 },
        { workspaceId: same.id, ticketId: same.ticketId, url: 'http://127.0.0.1:8372', port: 8372 },
      ],
    ])
  })
})

describe('cleanupReport on detached worktrees', () => {
  const at = (name: string) => path.join(tmp, name)

  /**
   * A repo with main at a base commit and `commits` on top, its own checkout detached at `head`,
   * registered as a repo row of a new project. Returns the commits' shas, base first.
   */
  const detachedRepo = async (name: string, commits: Commit[], head = 'main') => {
    const { db, schema } = await import('#/db')
    const dir = path.join(tmp, name)
    const git = gitIn(dir)
    fs.mkdirSync(dir)
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    const shas = commitsIn(dir)([
      { ref: 'refs/heads/main', file: 'base.txt', text: 'base\n', msg: 'base' },
      ...commits,
    ])
    git('checkout', '-q', '--detach', head)
    const projectId = db.insert(schema.projects).values({ name }).returning().get().id
    const addRow = (row: string) =>
      db.insert(schema.repos).values({ projectId, name: row, repoPath: dir, baseBranch: 'main' }).run()
    addRow(name)
    return { dir, git, commits: commitsIn(dir), shas, projectId, addRow }
  }
  /** A branch's commit adding a file named after it, made from `from`. */
  const onto = (name: string, from: string, file: string, ref = `refs/heads/${name}`): Commit => ({
    ref,
    from,
    file,
    text: `${name}\n`,
    msg: name,
  })
  const report = async (projectId: number, opts?: { reach?: boolean }) =>
    (await import('./cleanup')).cleanupReport(projectId, opts)

  // The repo and tickets are made once; each test below goes on from where the one before left off.
  describe('accounts for a worktree checked out detached at a ticket branch commit', () => {
    let fixture: Awaited<ReturnType<typeof detachedRepo>>
    let sha: Record<
      'base' | 'reviewed' | 'ui' | 'remoteOnly' | 'both' | 'done' | 'other' | 'dangling',
      string
    >
    const detach = (name: string, commit: string) =>
      fixture.git('worktree', 'add', '-q', '--detach', at(name), commit)
    // git lists worktree paths with forward slashes, also on Windows.
    const untracked = (r: CleanupReport) => r.untracked.map((w) => path.resolve(w.path)).sort()
    const rows = (r: CleanupReport) =>
      Object.fromEntries(
        r.tickets.flatMap((t) =>
          t.branches.map((b) => [
            b.name,
            b.worktrees.map((w) => ({ path: path.resolve(w.path), main: w.main })),
          ]),
        ),
      )
    const stray = ['wt-dangling', 'wt-main', 'wt-other'].map(at).sort()
    const landed = [...stray, at('wt-tip')].sort()

    beforeAll(async () => {
      const features = await import('./features')
      // The way a workspace may be registered: other slashes, a trailing separator, and other case
      // where the file system ignores it (Windows; elsewhere it names another folder).
      const odd = (p: string) => {
        const s = `${p.replace(/\//g, '\\')}\\`
        return process.platform === 'win32' ? s.toUpperCase() : s
      }
      const main = 'refs/heads/main'
      fixture = await detachedRepo(
        'detached',
        [
          onto('feat/open', main, 'open.txt'),
          onto('feat/open-ui', 'refs/heads/feat/open', 'ui.txt'),
          // Only origin has it.
          onto('feat/remote', main, 'remote.txt', 'refs/remotes/origin/feat/remote'),
          // Origin's copy is the reviewed one; the local branch was started over elsewhere.
          onto('feat/both', main, 'both.txt', 'refs/remotes/origin/feat/both'),
          onto('feat/both', main, 'both-again.txt'),
          onto('feat/done', main, 'done.txt'),
          onto('feat/reg', main, 'reg.txt'),
          onto('unnamed', main, 'unnamed.txt'),
          onto('other', main, 'other.txt'),
        ],
        'other',
      )
      const [base, reviewed, ui, remoteOnly, both, , done, , , other] = fixture.shas
      // A commit on no branch at all.
      const dangling = fixture.git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'dangling')
      sha = { base, reviewed, ui, remoteOnly, both, done, other, dangling }

      detach('wt-tip', sha.reviewed)
      detach('wt-ui', sha.ui)
      detach('wt-remote', sha.remoteOnly)
      detach('wt-both', sha.both)
      detach('wt-done', sha.done)
      detach('wt-main', sha.base)
      detach('wt-other', sha.other)
      detach('wt-dangling', sha.dangling)
      detach('wt-reg-open', sha.other)
      fixture.git('worktree', 'add', '-q', at('wt-reg-closed'), 'unnamed')

      const { projectId } = fixture
      const ticket = (title: string, branch: string, status: string) =>
        features.createTicket(projectId, { title, branch, status, baseBranch: 'main' }, 'claude')
      const open = ticket('open', 'feat/open', 'in_progress')
      features.addWorkspace(
        open.id,
        { name: 'ui', branch: 'feat/open-ui', path: at('ui-elsewhere') },
        'claude',
      )
      features.addWorkspace(
        open.id,
        { name: 'review', branch: 'feat/open', path: odd(at('wt-reg-open')) },
        'claude',
      )
      ticket('remote', 'feat/remote', 'in_progress')
      ticket('both', 'feat/both', 'in_progress')
      ticket('done', 'feat/done', 'done')
      const reg = ticket('reg', 'feat/reg', 'done')
      features.addWorkspace(
        reg.id,
        { name: 'wt', branch: 'feat/reg', path: odd(at('wt-reg-closed')) },
        'claude',
      )
    })

    it('leaves untracked only the worktrees at no ticket’s own commit', async () => {
      const r = await report(fixture.projectId)
      expect(untracked(r)).toEqual(stray)
      const heads = Object.fromEntries(r.untracked.map((w) => [path.resolve(w.path), w]))
      // At main's tip: every ticket branch holds it, but so do their bases.
      expect(heads[at('wt-main')]).toMatchObject({ repo: 'detached', branch: null, head: sha.base })
      expect(heads[at('wt-other')]).toMatchObject({ branch: null, head: sha.other })
      expect(heads[at('wt-dangling')]).toMatchObject({ branch: null, head: sha.dangling })
      // The repo's own checkout is never a stray worktree, whatever it has checked out.
      expect(untracked(r)).not.toContain(path.resolve(fixture.dir))
      // A closed ticket lists the worktree reviewing its branch, and the one registered on it.
      expect(r.tickets.map((t) => t.title).sort()).toEqual(['done', 'reg'])
      expect(rows(r)).toEqual({
        'feat/done': [{ path: at('wt-done'), main: false }],
        'feat/reg': [{ path: at('wt-reg-closed'), main: false }],
      })
      expect(r.counts).toMatchObject({ tickets: 2, worktrees: 2, branches: 2, remote: 0 })
      expect(untracked(await report(fixture.projectId, { reach: false }))).toEqual(stray)
    })

    it('still accounts for it once the branch moved on after the review', async () => {
      fixture.commits([
        {
          ref: 'refs/heads/feat/open',
          from: sha.reviewed,
          file: 'open.txt',
          text: 'more\n',
          msg: 'after review',
        },
      ])
      expect(untracked(await report(fixture.projectId))).toEqual(stray)
      expect(untracked(await report(fixture.projectId, { reach: false }))).toEqual(stray)
    })

    it('leaves it untracked once the commit is in the base, no ticket’s own work any more', async () => {
      fixture.git('update-ref', 'refs/heads/main', 'feat/open')
      expect(untracked(await report(fixture.projectId))).toEqual(landed)
      expect(untracked(await report(fixture.projectId, { reach: false }))).toEqual(landed)
    })

    it('leaves a worktree whose head git cannot read untracked rather than failing the report', async () => {
      const missing = '1'.repeat(40)
      detach('wt-missing', sha.other)
      fs.writeFileSync(path.join(fixture.dir, '.git', 'worktrees', 'wt-missing', 'HEAD'), `${missing}\n`)
      const broken = await report(fixture.projectId)
      expect(untracked(broken)).toEqual([...landed, at('wt-missing')].sort())
      expect(broken.untracked.find((w) => path.resolve(w.path) === at('wt-missing'))?.head).toBe(missing)
    })
  })

  // The repo and ticket are made once; each test below goes on from where the one before left off.
  describe('lists a detached worktree several branches of a closed ticket hold under one of them', () => {
    let fixture: Awaited<ReturnType<typeof detachedRepo>>
    let tip: string
    const rows = (r: CleanupReport) =>
      Object.fromEntries(
        r.tickets.flatMap((t) =>
          t.branches.map((b) => [b.name, b.worktrees.map((w) => path.resolve(w.path))]),
        ),
      )
    const expectOnce = async (branch: string) => {
      for (const r of [await report(fixture.projectId), await report(fixture.projectId, { reach: false })]) {
        const other = branch === 'feat/x' ? 'feat/x-ui' : 'feat/x'
        expect(rows(r)).toEqual({ [branch]: [at('ff-wt')], [other]: [] })
        expect(r.counts.worktrees).toBe(1)
        expect(r.untracked).toEqual([])
      }
    }

    beforeAll(async () => {
      const features = await import('./features')
      fixture = await detachedRepo('detached-ff', [
        { ref: 'refs/heads/feat/x', from: 'refs/heads/main', file: 'x.txt', text: 'x\n', msg: 'x' },
        { ref: 'refs/heads/feat/x-ui', from: 'refs/heads/feat/x', file: 'ui.txt', text: 'ui\n', msg: 'ui' },
      ])
      tip = fixture.shas[2]
      // The workspace's sub-branch landed in the ticket's branch: both are at the same commit.
      fixture.git('update-ref', 'refs/heads/feat/x', tip)
      fixture.git('worktree', 'add', '-q', '--detach', at('ff-wt'), tip)

      const done = features.createTicket(
        fixture.projectId,
        { title: 'x', branch: 'feat/x', status: 'done', baseBranch: 'main' },
        'claude',
      )
      features.addWorkspace(
        done.id,
        { name: 'ui', branch: 'feat/x-ui', path: at('ff-ui-elsewhere') },
        'claude',
      )
    })

    it('under the ticket’s own branch when both tips are at it', async () => {
      await expectOnce('feat/x')
    })

    it('under the sub-branch once the ticket’s branch moved on', async () => {
      fixture.commits([
        { ref: 'refs/heads/feat/x', from: tip, file: 'x.txt', text: 'more\n', msg: 'after review' },
      ])
      await expectOnce('feat/x-ui')
    })

    it('under the ticket’s own branch again once both moved on and both hold it', async () => {
      fixture.commits([
        { ref: 'refs/heads/feat/x-ui', from: tip, file: 'ui.txt', text: 'more\n', msg: 'ui after review' },
      ])
      await expectOnce('feat/x')
    })
  })

  it('keeps an open ticket’s detached worktree tracked when two repo rows share its path', async () => {
    const features = await import('./features')
    const { git, shas, projectId, addRow } = await detachedRepo('detached-dup', [
      { ref: 'refs/heads/feat/o', from: 'refs/heads/main', file: 'o.txt', text: 'o\n', msg: 'o' },
    ])
    git('worktree', 'add', '-q', '--detach', at('dup-wt'), shas[1])
    // On the first row; the second, added below at the same path, has no tickets.
    features.createTicket(
      projectId,
      { title: 'o', branch: 'feat/o', status: 'in_progress', baseBranch: 'main' },
      'claude',
    )
    expect((await report(projectId)).untracked).toEqual([])

    addRow('detached-dup-again')
    expect((await report(projectId)).untracked).toEqual([])
    expect((await report(projectId, { reach: false })).untracked).toEqual([])
  })
})

describe('cleanupReport never calls a branch safe that is not', () => {
  const at = (name: string) => path.join(tmp, name)

  /**
   * A repo with `base` at a first commit and the branches of `commits`, all pushed to a bare origin
   * beside it but those `local` lists, registered as a repo row of a new project. Returns the commits'
   * shas, the base's first.
   */
  const pushedRepo = async (
    name: string,
    commits: Commit[],
    opts: { base?: string; local?: string[] } = {},
  ) => {
    const { db, schema } = await import('#/db')
    const base = opts.base ?? 'main'
    const dir = at(name)
    const origin = at(`${name}.git`)
    execFileSync('git', ['init', '-q', '--bare', '-b', base, origin], { stdio: 'ignore' })
    fs.mkdirSync(dir)
    const git = gitIn(dir)
    git('init', '-q', '-b', base)
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    git('remote', 'add', 'origin', origin)
    const shas = commitsIn(dir)([
      { ref: `refs/heads/${base}`, file: 'base.txt', text: 'base\n', msg: 'base' },
      ...commits,
    ])
    git('reset', '-q', '--hard')
    const branches = commits.filter((c) => c.ref.startsWith('refs/heads/')).map((c) => c.ref.slice(11))
    const pushed = [...new Set([base, ...branches])].filter((b) => !opts.local?.includes(b))
    git('push', '-q', 'origin', ...pushed)
    const projectId = db.insert(schema.projects).values({ name }).returning().get().id
    const repoId = db
      .insert(schema.repos)
      .values({ projectId, name, repoPath: dir, baseBranch: base })
      .returning()
      .get().id
    return { dir, origin, git, shas, projectId, repoId }
  }
  const report = async (projectId: number) => (await import('./cleanup')).cleanupReport(projectId)
  const branchOf = (r: CleanupReport, ticketId: number, name: string) =>
    r.tickets.find((t) => t.id === ticketId)?.branches.find((b) => b.name === name)
  const safe = (r: CleanupReport, ticketId: number) => r.tickets.find((t) => t.id === ticketId)?.safe
  const ticket = async (
    projectId: number,
    input: Parameters<(typeof import('./features'))['createTicket']>[1],
  ) => (await import('./features')).createTicket(projectId, input, 'claude')

  it('protects a branch that is its own base instead of calling it merged into origin’s copy', async () => {
    const { projectId } = await pushedRepo('self-base', [], { base: 'dev' })
    const t = await ticket(projectId, { title: 'on dev', branch: 'dev', baseBranch: 'dev', status: 'done' })
    const r = await report(projectId)
    const dev = branchOf(r, t.id, 'dev')!
    expect(dev.reach).toBeNull()
    expect(dev.protected).toMatch(/base/)
    expect(dev.can.local.ok).toBe(false)
    expect(dev.can.remote.ok).toBe(false)
    expect(safe(r, t.id)).toBe(false)
  })

  it('protects a closed lane’s branch that is its open parent’s', async () => {
    const { projectId } = await pushedRepo('lane-on-parent', [
      { ref: 'refs/heads/feat/p', from: 'refs/heads/main', file: 'p.txt', text: 'p\n', msg: 'p' },
    ])
    const parent = await ticket(projectId, { title: 'parent', branch: 'feat/p', status: 'in_progress' })
    const lane = await ticket(projectId, {
      title: 'lane',
      branch: 'feat/p',
      status: 'done',
      parentId: parent.id,
    })
    const r = await report(projectId)
    const b = branchOf(r, lane.id, 'feat/p')!
    expect(b.reach).toBeNull()
    expect(b.protected).toEqual(expect.any(String))
    expect(b.can.local.ok).toBe(false)
    expect(b.can.remote.ok).toBe(false)
    expect(safe(r, lane.id)).toBe(false)
  })

  it('protects a branch an open ticket also works on, and its worktree', async () => {
    const { projectId, git } = await pushedRepo('shared-branch', [])
    // A fresh branch: no commits of its own, so it reads merged.
    git('branch', 'feat/x', 'main')
    git('worktree', 'add', '-q', at('shared-wt'), 'feat/x')
    const done = await ticket(projectId, { title: 'done', branch: 'feat/x', status: 'done' })
    const open = await ticket(projectId, { title: 'open', branch: 'feat/x', status: 'in_progress' })
    const r = await report(projectId)
    expect(safe(r, done.id)).toBe(false)
    const b = branchOf(r, done.id, 'feat/x')!
    expect(b.protected).toContain(`#${open.id}`)
    expect(b.can.local.ok).toBe(false)
    expect(b.can.worktrees.ok).toBe(false)
  })

  it('protects a branch and a base a ticket in work uses in its second repo, not only in its first', async () => {
    const { db, schema } = await import('#/db')
    const features = await import('./features')
    const { projectId, repoId, git } = await pushedRepo('second-repo', [])
    // The ticket in work's first repo is front; back is its second, where it works on feat/x from integ.
    const frontDir = at('second-front')
    fs.mkdirSync(frontDir)
    gitIn(frontDir)('init', '-q', '-b', 'main')
    commitsIn(frontDir)([{ ref: 'refs/heads/main', file: 'front.txt', text: 'front\n', msg: 'front' }])
    const front = db
      .insert(schema.repos)
      .values({ projectId, name: 'front', repoPath: frontDir, baseBranch: 'main' })
      .returning()
      .get()
    git('branch', 'feat/x', 'main')
    git('branch', 'integ', 'main')
    git('worktree', 'add', '-q', at('second-wt'), 'feat/x')
    const done = await ticket(projectId, {
      title: 'done',
      status: 'done',
      repos: [{ repoId, branch: 'feat/x' }],
    })
    const integ = await ticket(projectId, {
      title: 'integ',
      status: 'done',
      repos: [{ repoId, branch: 'integ' }],
    })
    const open = await ticket(projectId, {
      title: 'open',
      status: 'in_progress',
      repos: [
        { repoId: front.id, branch: 'front-x' },
        { repoId, branch: 'feat/x', baseBranch: 'integ' },
      ],
    })
    features.addWorkspace(
      open.id,
      { name: 'back', branch: 'feat/x', path: at('second-wt'), repoId },
      'claude',
    )
    const r = await report(projectId)
    expect(safe(r, done.id)).toBe(false)
    const b = branchOf(r, done.id, 'feat/x')!
    expect(b.protected).toContain(`#${open.id}`)
    expect(b.can.local.ok).toBe(false)
    expect(b.can.worktrees.ok).toBe(false)
    expect(branchOf(r, integ.id, 'integ')!.protected).toContain(`#${open.id}`)
    expect(branchOf(r, integ.id, 'integ')!.can.local.ok).toBe(false)
  }, 60_000)

  /** A project over two pushed repos, front and back, with the back one's `commits`; feat/y in both. */
  const twoRepos = async (name: string, commits: Commit[] = []) => {
    const { db, schema } = await import('#/db')
    const y = (file: string): Commit => ({
      ref: 'refs/heads/feat/y',
      from: 'refs/heads/main',
      file,
      text: `${file}\n`,
      msg: `${file} work`,
    })
    const front = await pushedRepo(`${name}-front`, [y('front.txt')])
    const back = await pushedRepo(`${name}-back`, [y('back.txt'), ...commits])
    db.update(schema.repos).set({ projectId: front.projectId }).where(eq(schema.repos.id, back.repoId)).run()
    const merge = (r: typeof front, branch: string) => {
      r.git('merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch)
      r.git('push', '-q', 'origin', 'main')
    }
    return { front, back, projectId: front.projectId, merge }
  }

  it('lists a second repo’s branch and worktree with their own reach, and is safe once each repo has it', async () => {
    const features = await import('./features')
    const { front, back, projectId, merge } = await twoRepos('both')
    merge(front, 'feat/y')
    back.git('worktree', 'add', '-q', at('both-back-y'), 'feat/y')
    const t = await ticket(projectId, {
      title: 'both',
      status: 'done',
      repos: [
        { repoId: front.repoId, branch: 'feat/y' },
        { repoId: back.repoId, branch: 'feat/y' },
      ],
    })
    features.addWorkspace(
      t.id,
      { name: 'back', branch: 'feat/y', path: at('both-back-y'), repoId: back.repoId },
      'claude',
    )
    const read = async () => {
      const r = await report(projectId)
      const row = r.tickets.find((x) => x.id === t.id)!
      return { r, row, in: (id: number) => row.branches.filter((b) => b.repo?.id === id) }
    }
    const before = await read()
    expect(before.row.safe).toBe(false)
    expect(before.row.branches).toHaveLength(2)
    expect(before.in(front.repoId)).toMatchObject([
      { name: 'feat/y', local: front.shas[1], reach: { state: 'merged' }, worktrees: [] },
    ])
    expect(before.in(back.repoId)).toMatchObject([
      {
        name: 'feat/y',
        local: back.shas[1],
        reach: { state: 'unique', unique: [{ sha: back.shas[1], subject: 'back.txt work' }] },
        worktrees: [{ branch: 'feat/y', main: false }],
        can: { local: { ok: false }, remote: { ok: false }, worktrees: { ok: false } },
      },
    ])
    expect(before.r.counts).toMatchObject({ tickets: 1, worktrees: 1, branches: 2, remote: 2 })
    expect(before.r.untracked).toEqual([])
    merge(back, 'feat/y')
    const after = await read()
    expect(after.in(back.repoId)).toMatchObject([
      { reach: { state: 'merged' }, can: { worktrees: { ok: true } } },
    ])
    expect(after.row.safe).toBe(true)
  }, 60_000)

  it('judges a second repo’s branch against its base there, and lists a detached worktree at its commit', async () => {
    const { front, back, projectId, merge } = await twoRepos('own-base')
    merge(front, 'feat/y')
    // Back's work goes to integ, not to main; a review of it is checked out detached.
    back.git('branch', 'integ', 'feat/y')
    back.git('push', '-q', 'origin', 'integ')
    back.git('branch', 'other', 'main')
    back.git('worktree', 'add', '-q', '--detach', at('own-base-review'), 'feat/y')
    const on = (baseBranch: string) =>
      ticket(projectId, {
        title: baseBranch,
        status: 'done',
        repos: [
          { repoId: front.repoId, branch: 'feat/y' },
          { repoId: back.repoId, branch: 'feat/y', baseBranch },
        ],
      })
    const [landed, not] = [await on('integ'), await on('other')]
    const r = await report(projectId)
    const inBack = (id: number) =>
      r.tickets.find((x) => x.id === id)!.branches.find((b) => b.repo?.id === back.repoId)
    expect(inBack(landed.id)).toMatchObject({ reach: { state: 'merged', into: 'integ' } })
    expect(safe(r, landed.id)).toBe(true)
    expect(inBack(not.id)).toMatchObject({ reach: { state: 'unique', into: 'other' } })
    expect(inBack(not.id)!.worktrees.map((w) => path.basename(w.path))).toEqual(['own-base-review'])
    expect(safe(r, not.id)).toBe(false)
    expect(r.untracked).toEqual([])
  }, 60_000)

  it('leaves untracked a worktree on a branch that only another repo’s ticket has by that name', async () => {
    const { front, back, projectId } = await twoRepos('same-name')
    back.git('worktree', 'add', '-q', at('same-name-tree'), 'feat/y')
    await ticket(projectId, {
      title: 'front alone',
      status: 'done',
      repos: [{ repoId: front.repoId, branch: 'feat/y' }],
    })
    const r = await report(projectId)
    expect(r.tickets.flatMap((t) => t.branches.flatMap((b) => b.worktrees))).toEqual([])
    expect(r.untracked).toMatchObject([{ repo: 'same-name-back', branch: 'feat/y' }])
  }, 60_000)

  it('keeps a workspace’s branch in a repo its ticket no longer spans: listed when closed, protected in work', async () => {
    const features = await import('./features')
    const { front, back, projectId } = await twoRepos('dropped')
    back.git('worktree', 'add', '-q', at('dropped-tree'), 'feat/y')
    const make = async (title: string) => {
      const t = await ticket(projectId, {
        title,
        status: 'in_progress',
        repos: [{ repoId: front.repoId, branch: 'main-x' }, { repoId: back.repoId }],
      })
      features.addWorkspace(
        t.id,
        { name: 'back', branch: 'feat/y', path: at('dropped-tree'), repoId: back.repoId },
        'claude',
      )
      features.updateTicket(t.id, { repos: [{ repoId: front.repoId }] }, 'claude')
      return t
    }
    const closed = await make('closed')
    features.updateTicket(closed.id, { status: 'done' }, 'claude')
    const read = async () => {
      const r = await report(projectId)
      return r.tickets.find((x) => x.id === closed.id)!
    }
    const alone = await read()
    expect(alone.safe).toBe(false)
    expect(alone.branches).toMatchObject([
      { name: 'feat/y', repo: { id: back.repoId }, protected: null, reach: { state: 'unique' } },
    ])
    expect(alone.branches[0]!.worktrees).toHaveLength(1)
    const working = await make('in work')
    expect((await read()).branches[0]!.protected).toContain(`#${working.id}`)
  }, 60_000)

  it('removes a worktree whose branch is gone everywhere once its commit is in the base', async () => {
    const { projectId, repoId, git } = await pushedRepo('gone-preview', [
      { ref: 'refs/heads/cloud/x', from: 'refs/heads/main', file: 'x.txt', text: 'x\n', msg: 'cloud work' },
      { ref: 'refs/heads/stray', from: 'refs/heads/main', file: 's.txt', text: 's\n', msg: 'stray work' },
    ])
    git('merge', '-q', '--no-ff', '-m', 'merge cloud/x', 'cloud/x')
    const cloud = git('rev-parse', 'cloud/x')
    const stray = git('rev-parse', 'stray')
    git('worktree', 'add', '-q', '--detach', at('gone-wt'), cloud)
    git('worktree', 'add', '-q', '--detach', at('stray-wt'), stray)
    // The PR was merged and its branch deleted on origin, then pruned here: only the worktrees remain.
    git('branch', '-D', 'cloud/x')
    git('branch', '-D', 'stray')
    git('push', '-q', 'origin', ':cloud/x', ':stray')
    git('update-ref', '-d', 'refs/remotes/origin/cloud/x')
    git('update-ref', '-d', 'refs/remotes/origin/stray')
    const gone = await ticket(projectId, { title: 'preview', branch: 'cloud/x', status: 'done' })
    const strayTicket = await ticket(projectId, { title: 'stray', branch: 'stray', status: 'done' })
    const { addWorkspace } = await import('./features')
    addWorkspace(gone.id, { name: 'preview', branch: 'cloud/x', path: at('gone-wt'), repoId }, 'claude')
    addWorkspace(strayTicket.id, { name: 'stray', branch: 'stray', path: at('stray-wt'), repoId }, 'claude')

    const r = await report(projectId)
    const b = branchOf(r, gone.id, 'cloud/x')!
    expect(b.local).toBeNull()
    expect(b.remote).toBeNull()
    expect(b.worktrees).toHaveLength(1)
    expect(b.worktrees[0]!.protected).toBeNull()
    expect(b.can.worktrees.ok).toBe(true)
    expect(safe(r, gone.id)).toBe(true)
    // A commit no base holds stays kept, whatever is gone.
    const s = branchOf(r, strayTicket.id, 'stray')!
    expect(s.worktrees[0]!.protected).toContain('does not hold')
    expect(s.can.worktrees.ok).toBe(false)
    expect(safe(r, strayTicket.id)).toBe(false)
  }, 300_000)

  it('is not safe while a branch’s reach is unknown', async () => {
    const { db, schema } = await import('#/db')
    const { projectId, repoId, git } = await pushedRepo('no-base', [])
    git('branch', 'feat/lost', 'main')
    // Neither the ticket's base nor the repo's is a branch: nothing to compare against.
    db.update(schema.repos).set({ baseBranch: 'nowhere' }).where(eq(schema.repos.id, repoId)).run()
    const t = await ticket(projectId, { title: 'lost', branch: 'feat/lost', status: 'done' })
    const r = await report(projectId)
    expect(safe(r, t.id)).toBe(false)
    expect(branchOf(r, t.id, 'feat/lost')!.reach).toBeNull()
    expect(branchOf(r, t.id, 'feat/lost')!.can.local.ok).toBe(false)
  })

  it('leaves untracked a detached checkout of the base’s tip a branch was fast-forwarded into', async () => {
    const { projectId, git, shas } = await pushedRepo('ff-tip', [
      { ref: 'refs/heads/feat/done', from: 'refs/heads/main', file: 'd.txt', text: 'd\n', msg: 'd' },
    ])
    git('update-ref', 'refs/heads/main', shas[1]!)
    git('push', '-q', 'origin', 'main')
    git('worktree', 'add', '-q', '--detach', at('ff-tip-wt'), 'main')
    const t = await ticket(projectId, { title: 'done', branch: 'feat/done', status: 'done' })
    const r = await report(projectId)
    expect(r.untracked.map((w) => path.resolve(w.path))).toEqual([at('ff-tip-wt')])
    expect(branchOf(r, t.id, 'feat/done')?.worktrees ?? []).toEqual([])
  })

  it('protects a detached worktree an open ticket also claims', async () => {
    const { projectId, git, shas } = await pushedRepo('shared-detached', [
      { ref: 'refs/heads/feat/a', from: 'refs/heads/main', file: 'a.txt', text: 'a\n', msg: 'a' },
    ])
    git('branch', 'feat/b', shas[1]!)
    git('worktree', 'add', '-q', '--detach', at('shared-detached-wt'), shas[1]!)
    const done = await ticket(projectId, { title: 'done', branch: 'feat/a', status: 'done' })
    const open = await ticket(projectId, { title: 'open', branch: 'feat/b', status: 'in_progress' })
    const b = branchOf(await report(projectId), done.id, 'feat/a')!
    expect(b.worktrees.map((w) => path.resolve(w.path))).toEqual([at('shared-detached-wt')])
    expect(b.worktrees[0]!.protected).toContain(`#${open.id}`)
    expect(b.can.worktrees.ok).toBe(false)
  })

  it('judges origin’s copy by its own commits, and restores each copy that differs', async () => {
    const { projectId, git, shas } = await pushedRepo('origin-ahead', [
      { ref: 'refs/heads/feat/x', from: 'refs/heads/main', file: 'x.txt', text: 'x\n', msg: 'x' },
      { ref: 'refs/heads/feat/x', file: 'x.txt', text: 'more\n', msg: 'more on origin' },
    ])
    // origin has both commits; here the branch is back at the first one, which main took as is.
    git('update-ref', 'refs/heads/feat/x', shas[1]!)
    git('update-ref', 'refs/heads/main', shas[1]!)
    git('push', '-q', 'origin', 'main')
    const t = await ticket(projectId, { title: 'x', branch: 'feat/x', status: 'done' })
    const b = branchOf(await report(projectId), t.id, 'feat/x')!
    expect(b.local).toBe(shas[1])
    expect(b.remote).toBe(shas[2])
    expect(b.reach?.state).toBe('merged')
    expect(b.remoteReach?.state).toBe('unique')
    expect(b.can.local.ok).toBe(true)
    expect(b.can.remote.ok).toBe(false)
    expect(b.restore).toBe(`git branch feat/x ${shas[1]}`)
    expect(b.restoreRemote).toBe(`git push origin ${shas[2]}:refs/heads/feat/x`)
  })

  it('quotes a branch name a shell would read as more than a name in its restore commands', async () => {
    const { shellArg } = await import('./cleanup')
    expect(shellArg('lane/47')).toBe('lane/47')
    expect(shellArg('x;touch${IFS}y')).toBe(`'x;touch\${IFS}y'`)
    expect(shellArg("it's")).toBe(String.raw`'it'\''s'`)
  })

  it('knows one origin however its URL is written', async () => {
    const { remoteKey } = await import('./cleanup')
    const key = 'github.com/owner/repo'
    for (const url of [
      'https://github.com/owner/repo.git',
      'https://user@github.com/Owner/repo/',
      'git@github.com:owner/repo.git',
      'ssh://git@github.com/owner/repo',
    ])
      expect(remoteKey(url)).toBe(key)
    expect(remoteKey(String.raw`C:\work\origin.git`)).toBe('c:/work/origin')
    expect(remoteKey('https://github.com/owner/other')).not.toBe(key)
  })

  it('folds the case of paths only where the file system does', async () => {
    const { samePath } = await import('./cleanup')
    expect(samePath('/tmp/x/WT', '/tmp/x/wt', 'linux')).toBe(false)
    expect(samePath('/tmp/x/wt/', '/tmp/x/wt', 'linux')).toBe(true)
    expect(samePath('C:\\X\\WT\\', 'c:/x/wt', 'win32')).toBe(true)
  })

  it('says when git cannot read a repo instead of showing it clean', async () => {
    const { db, schema } = await import('#/db')
    const dir = at('not-a-repo')
    fs.mkdirSync(dir)
    const projectId = db.insert(schema.projects).values({ name: 'not-a-repo' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'nope', repoPath: dir, baseBranch: 'main' }).run()
    const t = await ticket(projectId, { title: 'gone', branch: 'feat/y', status: 'done' })
    const r = await report(projectId)
    expect(r.repos).toEqual([expect.objectContaining({ name: 'nope', error: expect.any(String) })])
    expect(safe(r, t.id) ?? false).toBe(false)
  })

  it('says git is not installed, and the fix, when the PATH has no git', async () => {
    const { db, schema } = await import('#/db')
    const dir = at('no-git')
    fs.mkdirSync(dir)
    const projectId = db.insert(schema.projects).values({ name: 'no-git' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'nogit', repoPath: dir, baseBranch: 'main' }).run()
    const t = await ticket(projectId, { title: 'gone', branch: 'feat/z', status: 'done' })
    const empty = at('empty-path')
    fs.mkdirSync(empty)
    const PATH = process.env.PATH
    process.env.PATH = empty
    let r: CleanupReport
    try {
      r = await report(projectId)
    } finally {
      process.env.PATH = PATH
    }
    const error = r.repos[0]!.error!
    expect(error).toMatch(
      /^git was not found on the board's PATH: install git \(https:\/\/git-scm\.com\/downloads\)/,
    )
    expect(error).not.toMatch(/ENOENT/)
    expect(safe(r, t.id) ?? false).toBe(false)
  })

  it('says a file at the repo path is not a folder, not that git is missing', async () => {
    const { db, schema } = await import('#/db')
    const file = at('a-file-not-a-repo')
    fs.writeFileSync(file, '')
    const projectId = db.insert(schema.projects).values({ name: 'file-repo' }).returning().get().id
    db.insert(schema.repos).values({ projectId, name: 'file', repoPath: file, baseBranch: 'main' }).run()
    const t = await ticket(projectId, { title: 'file', branch: 'feat/f', status: 'done' })
    const r = await report(projectId)
    const error = r.repos[0]!.error!
    expect(error).toMatch(`${file} is not a folder`)
    expect(error).not.toMatch(/not found|install git|ENOENT/)
    expect(safe(r, t.id) ?? false).toBe(false)
  })

  it.runIf(process.platform === 'win32')(
    'says a repo path too long for Windows to run git in is too long, not that git is missing',
    async () => {
      const { db, schema } = await import('#/db')
      let long = at('long')
      while (long.length <= 270) long = path.join(long, 'x'.repeat(40))
      fs.mkdirSync(long, { recursive: true })
      const projectId = db.insert(schema.projects).values({ name: 'long-repo' }).returning().get().id
      db.insert(schema.repos).values({ projectId, name: 'long', repoPath: long, baseBranch: 'main' }).run()
      const r = await report(projectId)
      const error = r.repos[0]!.error!
      expect(error).toMatch(/is too long a path for Windows to run git or gh in/)
      expect(error).not.toMatch(/not found|install git/)
    },
  )
})
