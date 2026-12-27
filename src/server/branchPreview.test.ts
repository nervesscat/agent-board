import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { PreviewRunner, Proc } from './runs'

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-')))
process.env.DATA_DIR = path.join(tmp, 'data')

let runs: typeof import('./runs')
let rc: typeof import('./runConfig')
let features: typeof import('./features')
let branchPreview: typeof import('./branchPreview')
let dbm: typeof import('#/db')
let projectId: number

beforeAll(async () => {
  runs = await import('./runs')
  rc = await import('./runConfig')
  features = await import('./features')
  branchPreview = await import('./branchPreview')
  dbm = await import('#/db')
  projectId = dbm.db.insert(dbm.schema.projects).values({ name: 'shop' }).returning().get().id
}, 120_000)

/** Every process runs on, and a preview answers at once: the board's own runner is not wanted here. */
const runner: PreviewRunner = {
  spawn(): Proc {
    return { pid: undefined, exited: new Promise<number | null>(() => {}) }
  },
  async killTree() {},
  killTreeSync() {},
  async isFree() {
    return true
  },
  async listening(port) {
    return [`127.0.0.1:${port}`]
  },
  async answers() {
    return true
  },
  async copyData() {},
}

afterEach(async () => {
  for (const r of runs.activeRuns()) await runs.stopRun(r.workspaceId, r.runId, 'test over', 'test')
  runs.setPreviewRunner(null)
  dbm.db.delete(dbm.schema.settings).where(eq(dbm.schema.settings.key, 'previewLimit')).run()
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** A bare origin and a checkout of it: `main` pushed, and `feat/x` pushed with one commit. */
function checkout(name: string) {
  const dir = fs.mkdtempSync(path.join(tmp, `${name}-`))
  const origin = path.join(dir, 'origin.git')
  const repo = path.join(dir, 'repo')
  fs.mkdirSync(origin)
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  git(repo, 'remote', 'add', 'origin', origin)
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'push', '-q', 'origin', 'main')
  git(repo, 'checkout', '-q', '-b', 'feat/x')
  commitAndPush(repo, 'one.txt', 'one')
  git(repo, 'checkout', '-q', 'main')
  return repo
}

function commitAndPush(repo: string, file: string, text: string) {
  git(repo, 'checkout', '-q', 'feat/x')
  fs.writeFileSync(path.join(repo, file), `${text}\n`)
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', text)
  git(repo, 'push', '-q', 'origin', 'feat/x')
  const head = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', 'main')
  return head
}

const setLimit = (n: number) =>
  dbm.db
    .insert(dbm.schema.settings)
    .values({ key: 'previewLimit', value: n })
    .onConflictDoUpdate({ target: dbm.schema.settings.key, set: { value: n } })
    .run()

describe('a branch preview moved to a new head', () => {
  it('replaces its running preview even when the limit was lowered below what runs', async () => {
    runs.setPreviewRunner(runner)
    const repoPath = checkout('limit')
    const repo = dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId, name: 'limit', repoPath, githubRepo: null })
      .returning()
      .get()
    // A folder of a worktree of the repo, where the job runs (what the board checks for a workspace).
    const jobDir = path.join(path.dirname(repoPath), 'job-wt')
    fs.mkdirSync(jobDir, { recursive: true })
    fs.writeFileSync(
      path.join(jobDir, '.git'),
      `gitdir: ${path.join(repoPath, '.git', 'worktrees', 'job-wt')}\n`,
    )
    const web = rc.createRunConfig(
      repo.id,
      {
        name: 'Web',
        type: 'preview',
        install: '',
        build: '',
        start: 'node server.js',
        env: {},
        port: null,
        copyData: false,
        healthPath: '/',
      },
      'enrique',
    )
    const worker = rc.createRunConfig(
      repo.id,
      {
        name: 'Worker',
        type: 'job',
        install: '',
        build: '',
        start: 'node worker.js',
        env: {},
        port: null,
        copyData: false,
        healthPath: '',
      },
      'enrique',
    )
    const mine = features.createTicket(
      projectId,
      { title: 'branch preview', status: 'in_progress', repoId: repo.id, branch: 'feat/x' },
      'claude',
    )
    const other = features.createTicket(
      projectId,
      { title: 'a job', status: 'in_progress', repoId: repo.id, branch: 'feat/other' },
      'claude',
    )
    const otherWs = features.addWorkspace(
      other.id,
      { name: 'job', branch: 'feat/other', path: jobDir },
      'claude',
    )
    runs.startRun(otherWs.id, worker.id, 'claude')
    await vi.waitFor(() => expect(runs.runState(otherWs.id, worker.id)?.status).toBe('running'), {
      timeout: 60_000,
    })

    const first = await branchPreview.previewBranch(mine.id, { branch: 'feat/x' }, 'claude')
    await vi.waitFor(() => expect(runs.runState(first.workspace.id, web.id)?.status).toBe('running'), {
      timeout: 60_000,
    })

    // The person lowers the limit to 1 while both run, then the branch gets a new commit.
    setLimit(1)
    const head = commitAndPush(repoPath, 'two.txt', 'two')
    const second = await branchPreview.previewBranch(mine.id, { branch: 'feat/x' }, 'claude')
    expect(second.sha).toBe(head)
    expect(second.preview).toMatchObject({ status: 'building' })
    await vi.waitFor(() => expect(runs.runState(second.workspace.id, web.id)?.status).toBe('running'), {
      timeout: 60_000,
    })
    expect(runs.activeRuns().filter((r) => r.workspaceId === second.workspace.id)).toHaveLength(1)
  }, 240_000)
})

describe('the folder of a branch preview', () => {
  it('gives two branches with no Latin letters a folder each', () => {
    const { branchSlug, previewWorktreePath } = branchPreview
    expect(branchSlug('修复')).not.toBe(branchSlug('登录'))
    expect(branchSlug('修复')).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(previewWorktreePath('/code/app', '修复')).not.toBe(previewWorktreePath('/code/app', '登录'))
  })

  it('keeps the plain name of a branch made of Latin letters, digits and dashes', () => {
    expect(branchPreview.branchSlug('feat/login')).toBe('feat-login')
    expect(branchPreview.previewWorktreePath('/code/app', 'feat/login')).toBe('/code/app-preview-feat-login')
  })

  it('tells apart two non-Latin branches that share their Latin part', () => {
    expect(branchPreview.branchSlug('fix-修复')).not.toBe(branchPreview.branchSlug('fix-登录'))
  })
})
