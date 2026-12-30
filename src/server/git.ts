import { type ExecFileOptions, execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { HttpError } from './http'
import { nextTurn, slices } from './turns'

/**
 * The board writes to git and GitHub only for the Cleanup deletes: `removeWorktree`, `deleteLocalBranch`,
 * `deleteOriginBranch` and `closePr`, each run once the human confirmed it on the Cleanup page (an agent may
 * ask for a landed local branch alone) and the server checked it all again (`cleanupActions.ts`), and for a
 * branch preview (`branchPreview.ts`): `fetchOriginBranch`, `addDetachedWorktree` and `checkoutDetached`,
 * which only ever make or move a detached worktree of the board's own and never a branch. Every
 * other command here is a read, but for `fetchOrigin`, which only refreshes the checkout's copy of
 * origin's branches: the allowlist below is the whole vocabulary, and nothing else in the codebase
 * spawns `git` or `gh` but the check of the host's tools (`hostTools.ts`: `--version` and
 * `gh auth status`, both reads).
 */

const execFileAsync = promisify(execFile)

/** The longest folder Windows starts a program in: `cwd`, its closing `\` and the NUL fit MAX_PATH (260). */
const WIN_MAX_CWD = 258

/**
 * The folder a command here starts in: `cwd` resolved, so a trailing separator or a `.` or `..` in a
 * repo's path as it was typed never reaches Windows, which measures the folder as it is given. The
 * length check measures this same path.
 */
export const startDir = (cwd: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? path.win32.resolve(cwd) : path.resolve(cwd)

/**
 * A folder too long for Windows to start a program in. Node does not refuse one: the spawn fails as
 * `spawn git ENOENT`, which would read as git (or gh) not being installed, and its pipes then throw
 * ENOTCONN where nothing can catch it, which takes the server down. So no command here starts in one;
 * each starts in `startDir(cwd)`, the path measured here.
 */
export function cwdTooLong(cwd: string, platform: NodeJS.Platform = process.platform): HttpError | null {
  if (platform !== 'win32' || startDir(cwd, platform).length <= WIN_MAX_CWD) return null
  return new HttpError(
    409,
    `${cwd} is too long a path for Windows to run git or gh in (over ${WIN_MAX_CWD} characters): ` +
      'move the checkout to a shorter path',
  )
}

/** The folder to start a command in (`startDir`), once it fits. */
function assertCwdFits(cwd: string): string {
  const tooLong = cwdTooLong(cwd)
  if (tooLong) throw tooLong
  return startDir(cwd)
}

/**
 * A command run in `cwd` failed to start because of that folder: Node reports a `cwd` it cannot start
 * the binary in (gone, or a file in its place) as the binary's own `spawn git ENOENT` (ENOTDIR for a
 * file on POSIX), which would read as git (or gh) not being installed (`toolProblem`). This says what
 * is really wrong with the folder instead; null for any other failure, or when the folder is fine.
 */
export function folderGone(err: unknown, cwd: string): HttpError | null {
  const e = err as { code?: unknown; syscall?: unknown } | null
  // POSIX names a file in the folder's place ENOTDIR; Windows says ENOENT of every folder it cannot use.
  if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) return null
  if (typeof e.syscall !== 'string' || !e.syscall.startsWith('spawn')) return null
  const cannotOpen = (code: unknown) =>
    new HttpError(409, `${cwd} cannot be opened (${String(code)}): check the repo's folder`)
  let stat: fs.Stats
  try {
    stat = fs.statSync(cwd)
  } catch (statErr) {
    const code = (statErr as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      return new HttpError(409, `${cwd} does not exist: the repo's folder was moved or deleted`)
    return cannotOpen(code)
  }
  if (!stat.isDirectory())
    return new HttpError(409, `${cwd} is not a folder: the repo's path names a file, not its checkout`)
  try {
    fs.opendirSync(cwd).closeSync()
  } catch (openErr) {
    return cannotOpen((openErr as { code?: unknown }).code)
  }
  return null
}

type RunOptions = ExecFileOptions & { cwd: string; encoding?: BufferEncoding; input?: string }

async function run(file: string, args: string[], { input, ...opts }: RunOptions) {
  const cwd = assertCwdFits(opts.cwd)
  try {
    const running = execFileAsync(file, args, { ...opts, cwd, encoding: opts.encoding ?? 'utf8' })
    if (input !== undefined) {
      // A command that fails before it read all of it closes the pipe: its exit says why.
      running.child.stdin?.on('error', () => {})
      running.child.stdin?.end(input)
    }
    return await running
  } catch (err) {
    throw folderGone(err, opts.cwd) ?? err
  }
}

/** How many git reads run at once. */
const GIT_AT_ONCE = 6
const waiting: (() => void)[] = []
let reading = 0
let starting = false

/**
 * Starting a process holds the server's thread for as long as the fork takes (longer the more memory the
 * server uses), so a burst of starts in one turn of the event loop answers nothing until the last. Each
 * git read waits for its turn here instead: one start per turn of the loop (at once, when none started in
 * this one), `GIT_AT_ONCE` at a time. The newest goes first: the Cleanup report asks thousands at once, and a
 * page's few reads would otherwise wait for all of them. Nothing goes by the order: what must follow another
 * read (or a write) awaits it.
 */
function startNext() {
  if (starting || reading >= GIT_AT_ONCE || !waiting.length) return
  starting = true
  reading++
  waiting.pop()!()
  void nextTurn().then(() => {
    starting = false
    startNext()
  })
}

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => {
    waiting.push(resolve)
    startNext()
  })
  try {
    return await work()
  } finally {
    reading--
    startNext()
  }
}

async function git(
  cwd: string,
  args: string[],
  opts: Pick<RunOptions, 'encoding' | 'input' | 'maxBuffer' | 'env'> = {},
): Promise<string> {
  const { stdout } = await inTurn(() =>
    run('git', args, { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...opts }),
  )
  return stdout.trim()
}

/**
 * What a git command in a linked worktree runs with: its git folder named, as `git worktree remove` names it
 * to look for changes. Git then takes it as asked for and does not refuse a folder another user owns (the
 * board and the agents may run as two users): the repository that lists the worktree is trusted already.
 * Nothing for a main checkout, where git keeps its own check.
 */
function insideWorktree(worktreePath: string): { env?: NodeJS.ProcessEnv } {
  const file = path.join(worktreePath, '.git')
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return {}
  return { env: { ...process.env, GIT_DIR: file, GIT_WORK_TREE: worktreePath } }
}

/** For one read about many branches: their whole answer in one output. */
const MANY_BUFFER = 64 * 1024 * 1024

async function gh<T>(cwd: string, args: string[]): Promise<T> {
  const { stdout } = await run('gh', args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  return JSON.parse(stdout) as T
}

export function assertRepo(repoPath: string) {
  if (!fs.existsSync(repoPath)) throw new HttpError(400, `${repoPath} does not exist`)
  if (!fs.existsSync(`${repoPath}/.git`)) throw new HttpError(400, `${repoPath} is not a git checkout`)
}

export async function repoNameWithOwner(repoPath: string): Promise<string | null> {
  try {
    const r = await gh<{ nameWithOwner: string }>(repoPath, ['repo', 'view', '--json', 'nameWithOwner'])
    return r.nameWithOwner
  } catch {
    return null
  }
}

/**
 * What GitHub calls the repo `slug` (`owner/name`) of `host` now: a renamed or transferred one answers with its new
 * name. Null when GitHub has no such repo for this login; throws when it cannot say (signed out, or out of reach).
 */
export async function githubRepoNow(repoPath: string, host: string, slug: string): Promise<string | null> {
  try {
    const r = await gh<{ full_name?: string }>(repoPath, ['api', '--hostname', host, `repos/${slug}`])
    return r.full_name ?? null
  } catch (err) {
    // Gone, blocked, or closed to this login: an answer about that repo. A rate limit is a 403 too, and is none.
    const said = err instanceof Error ? err.message : ''
    if (/HTTP (403|404|451)\b/.test(said) && !/rate limit/i.test(said)) return null
    throw err
  }
}

export async function currentGithubLogin(repoPath: string): Promise<string | null> {
  try {
    const r = await gh<{ login: string }>(repoPath, ['api', 'user'])
    return r.login
  } catch {
    return null
  }
}

/** A check run (GitHub Actions and apps) or a commit status, as `statusCheckRollup` lists them. */
export type GhCheck =
  | {
      __typename: 'CheckRun'
      name: string
      workflowName?: string
      status: string
      conclusion: string
      detailsUrl: string
      startedAt: string
    }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string; startedAt: string }

export interface GhPr {
  number: number
  title: string
  url: string
  author: { login: string }
  headRefName: string
  /** The owner of the repository the head branch is in: a fork's owner for a PR from a fork. */
  headRepositoryOwner?: { login: string } | null
  /** The head branch is in another repository than the base's (a PR from a fork). */
  isCrossRepository?: boolean
  baseRefName: string
  headRefOid: string
  isDraft: boolean
  reviewDecision: string
  mergeable: string
  mergeStateStatus: string
  statusCheckRollup: GhCheck[] | null
  updatedAt: string
  /** When it was merged; null while open (and for one closed without merging). */
  mergedAt: string | null
  reviews: { author: { login: string }; state: string; submittedAt: string; commit?: { oid: string } }[]
  /** Reviews asked for and not given yet: a user (`login`) or a team (`slug`). */
  reviewRequests: { __typename?: string; login?: string; slug?: string }[]
  /** Its conversation's comments (not review comments): where "CI run locally: green on <sha>" is said. */
  comments: { author: { login: string }; body: string; createdAt: string }[]
}

/** A PR of the queue, with the searches that found it. */
export interface MyGhPr extends GhPr {
  /** My review is requested (directly or through a team). */
  requested: boolean
  /** I am one of its assignees. */
  assigned: boolean
  /** One of the four searches found it; false for a PR only the plain list of open PRs found. */
  involvesMe: boolean
}

const PR_FIELDS =
  'number,title,url,author,headRefName,headRepositoryOwner,isCrossRepository,baseRefName,headRefOid,isDraft,reviewDecision,mergeable,mergeStateStatus,statusCheckRollup,updatedAt,mergedAt,reviews,reviewRequests,comments'

/** How many PRs one search returns: open ones, and the recently merged ones. */
const OPEN_LIMIT = 100
const MERGED_LIMIT = 30

/**
 * The PRs I am in: the ones I authored (agents push with my account), the ones where my review was
 * requested, the ones I already reviewed, and the ones assigned to me. Open ones, and the ones of the
 * same searches merged on or after `mergedSince` (a date, YYYY-MM-DD), at most `MERGED_LIMIT` per
 * search: the queue keeps them a while after they land, never the repo's whole history. One more call
 * lists the repo's open PRs without a search (All PRs): one only that call finds is not mine
 * (`involvesMe` false). It returns the `OPEN_LIMIT` most recent, so beyond that an older open PR
 * of someone else is not in All PRs; the ones that involve me are still found by the searches.
 */
export async function listMyPrs(repoPath: string, opts: { mergedSince: string }): Promise<MyGhPr[]> {
  const searches = ['author:@me', 'review-requested:@me', 'reviewed-by:@me', 'assignee:@me'] as const
  const queries = [
    ...searches.map((search) => ({ search, state: 'open', limit: OPEN_LIMIT, query: search })),
    ...searches.map((search) => ({
      search,
      state: 'merged',
      limit: MERGED_LIMIT,
      query: `${search} merged:>=${opts.mergedSince}`,
    })),
  ]
  const [found, everyOpen] = await Promise.all([
    Promise.all(
      queries.map((q) =>
        gh<GhPr[]>(repoPath, [
          'pr',
          'list',
          '--state',
          q.state,
          '--limit',
          String(q.limit),
          '--search',
          q.query,
          '--json',
          PR_FIELDS,
        ]),
      ),
    ),
    gh<GhPr[]>(repoPath, [
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      String(OPEN_LIMIT),
      '--json',
      PR_FIELDS,
    ]),
  ])
  const byNumber = new Map<number, MyGhPr>()
  found.forEach((prs, i) => {
    for (const pr of prs) {
      const seen = byNumber.get(pr.number) ?? { ...pr, requested: false, assigned: false, involvesMe: true }
      if (queries[i]!.search === 'review-requested:@me') seen.requested = true
      if (queries[i]!.search === 'assignee:@me') seen.assigned = true
      byNumber.set(pr.number, seen)
    }
  })
  for (const pr of everyOpen)
    if (!byNumber.has(pr.number))
      byNumber.set(pr.number, { ...pr, requested: false, assigned: false, involvesMe: false })
  return [...byNumber.values()]
}

/** A PR's state on GitHub, with its merge time when it is merged (null when it is not, or unknown). */
export interface PrStatus {
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  mergedAt: string | null
}

/** A PR's state on GitHub, or null when GitHub cannot say (the read failed). */
export async function prStateOf(repoPath: string, number: number): Promise<PrStatus | null> {
  try {
    const r = await gh<{ state: string; mergedAt: string | null }>(repoPath, [
      'pr',
      'view',
      String(number),
      '--json',
      'state,mergedAt',
    ])
    if (r.state !== 'OPEN' && r.state !== 'CLOSED' && r.state !== 'MERGED') return null
    return { state: r.state, mergedAt: r.mergedAt }
  } catch {
    return null
  }
}

/** Whether a PR was merged: one that left the queue may also have been closed or unassigned. */
export async function prMerged(repoPath: string, number: number): Promise<boolean> {
  return (await prStateOf(repoPath, number))?.state === 'MERGED'
}

export interface BranchInfo {
  exists: boolean
  sha: string | null
  subject: string | null
  authoredAt: string | null
  ahead: number | null
  behind: number | null
}

/** A branch that is neither here nor on origin (or no branch at all). */
export const NO_BRANCH: BranchInfo = {
  exists: false,
  sha: null,
  subject: null,
  authoredAt: null,
  ahead: null,
  behind: null,
}

/** A commit's subject and when it was authored. */
export async function commitSummary(repoPath: string, sha: string) {
  // --no-show-signature: a person's log.showSignature would print the check before the subject.
  const line = await git(repoPath, ['log', '-1', '--no-show-signature', '--format=%s%x1f%aI', sha, '--'])
  const [subject = '', authoredAt = ''] = line.split('\x1f')
  return { subject, authoredAt }
}

/** The local branch's head commit, or null when there is no such branch here. */
export async function branchHead(repoPath: string, branch: string): Promise<string | null> {
  if (!branch) return null
  return git(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).catch(
    () => null,
  )
}

/** How many commits the local branch has that `sha` does not; null when either is unknown here. */
export async function commitsSince(repoPath: string, branch: string, sha: string): Promise<number | null> {
  if (!branch || !sha) return null
  const out = await git(repoPath, ['rev-list', '--count', `${sha}..refs/heads/${branch}`]).catch(() => null)
  return out === null ? null : Number(out)
}

export interface Worktree {
  path: string
  branch: string | null
  head: string | null
  /** Set when it is locked (`git worktree lock`): git keeps it until it is unlocked. */
  locked?: true
  /**
   * What it is in the middle of on `branch` (`rebase in progress`, `bisect in progress`): git lists it
   * detached meanwhile, yet holds the branch as checked out there.
   */
  busy?: string
  /**
   * The branches a stopped `git rebase --update-refs` here will move. Git holds each as checked out in
   * this worktree too, though the worktree is on none of them.
   */
  updates?: string[]
}

export async function listWorktrees(repoPath: string): Promise<Worktree[]> {
  const out = await git(repoPath, ['worktree', 'list', '--porcelain'])
  const trees: Worktree[] = []
  let current: Worktree | null = null
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), branch: null, head: null }
      trees.push(current)
    } else if (current && line.startsWith('HEAD ')) current.head = line.slice(5)
    else if (current && line.startsWith('branch ')) current.branch = line.slice(7).replace('refs/heads/', '')
    else if (current && (line === 'locked' || line.startsWith('locked '))) current.locked = true
  }
  await Promise.all(
    trees
      .filter((tree) => !tree.branch)
      .map(async (tree) => {
        const busy = await busyWith(tree.path)
        if (busy) Object.assign(tree, busy)
      }),
  )
  return trees
}

/**
 * What a worktree git lists detached is busy with, and the branches it holds checked out there
 * (`branch_checked_out`): a rebase (`git rebase`, or `git am` that names a branch), a bisect started on
 * a branch, or a rebase with `--update-refs`, which will move the branches it lists. Deleting one of
 * them would break `git rebase --continue` or `git bisect reset`. Read from the worktree's own git
 * folder; null when it is busy with none, or that cannot be read.
 */
async function busyWith(worktreePath: string): Promise<Pick<Worktree, 'branch' | 'busy' | 'updates'> | null> {
  const dir = await gitDirOf(worktreePath)
  if (!dir) return null
  const read = (file: string) =>
    fs.promises.readFile(path.join(dir, file), 'utf8').then(
      (text) => text.trim(),
      () => '',
    )
  // Three lines per branch: its refname, then its sha before the rebase and its sha after it.
  const updates = (await read('rebase-merge/update-refs'))
    .split('\n')
    .filter((_, i) => i % 3 === 0)
    .filter((ref) => ref.startsWith('refs/heads/'))
    .map((ref) => ref.slice(11))
  for (const file of ['rebase-merge/head-name', 'rebase-apply/head-name']) {
    const name = await read(file)
    if (name.startsWith('refs/heads/')) return { branch: name.slice(11), busy: 'rebase in progress', updates }
  }
  // The branch bisect started on, as git wrote it: its name with `refs/heads/` removed, or a commit's
  // sha when it started detached.
  const start = await read('BISECT_START')
  if (start && !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(start))
    return { branch: start, busy: 'bisect in progress', updates }
  return updates.length ? { branch: null, busy: 'rebase in progress', updates } : null
}

/** A worktree's own git folder: its `.git` folder, or where its `.git` file points; null when neither. */
async function gitDirOf(worktreePath: string): Promise<string | null> {
  const dotGit = path.join(worktreePath, '.git')
  const stat = await fs.promises.stat(dotGit).catch(() => null)
  if (!stat) return null
  if (stat.isDirectory()) return dotGit
  const text = await fs.promises.readFile(dotGit, 'utf8').catch(() => '')
  const to = /^gitdir: (.+)$/m.exec(text)?.[1]?.trim()
  // A relative one is relative to the worktree (`worktree.useRelativePaths`).
  return to ? path.resolve(worktreePath, to) : null
}

export async function listBranches(repoPath: string): Promise<string[]> {
  // refs/heads only: `git branch` also prints a detached HEAD as a line of its own.
  const out = await git(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/heads'])
  return out ? out.split('\n').map((ref) => ref.slice('refs/heads/'.length)) : []
}

export interface Refs {
  /** Local branch → sha. */
  local: Map<string, string>
  /** Branch on origin → sha, as of the last fetch. */
  remote: Map<string, string>
  /** Local branch that is a symbolic ref (an alias, such as `trunk` for `main`) → the branch it points at. */
  symrefs: Map<string, string>
}

export async function listRefs(repoPath: string): Promise<Refs> {
  const out = await git(repoPath, [
    'for-each-ref',
    // The last field is what a symbolic ref points at: empty for any other ref.
    '--format=%(refname) %(objectname) %(symref)',
    'refs/heads',
    'refs/remotes/origin',
  ])
  const refs: Refs = { local: new Map(), remote: new Map(), symrefs: new Map() }
  for (const line of out ? out.split('\n') : []) {
    const [name, sha, target] = line.split(' ')
    if (name!.startsWith('refs/heads/')) {
      refs.local.set(name!.slice(11), sha!)
      if (target) refs.symrefs.set(name!.slice(11), target.replace(/^refs\/heads\//, ''))
    } else if (name !== 'refs/remotes/origin/HEAD') refs.remote.set(name!.slice(20), sha!)
  }
  return refs
}

/**
 * The branches whose history holds commit `sha`, named as `baseRefs` names them: a local branch by its
 * name (its full refname when that starts with `origin/` or `refs/`), origin's as `origin/<name>`.
 * Throws when `sha` is no commit here.
 */
export async function refsContaining(repoPath: string, sha: string): Promise<Set<string>> {
  const out = await git(repoPath, [
    'for-each-ref',
    '--contains',
    sha,
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes/origin',
  ])
  const names = new Set<string>()
  for (const name of out ? out.split('\n') : []) {
    // A local branch called `origin/<x>` or `refs/<x>` keeps its full refname, as `localRef` names it.
    if (name.startsWith('refs/heads/origin/') || name.startsWith('refs/heads/refs/')) names.add(name)
    else if (name.startsWith('refs/heads/')) names.add(name.slice(11))
    else if (name !== 'refs/remotes/origin/HEAD') names.add(`origin/${name.slice(20)}`)
  }
  return names
}

/**
 * Brings the remote-tracking refs (`origin/*`) up to date, dropping the ones gone from origin. It
 * never touches a local branch, a worktree or origin itself, never prompts for credentials, and gives
 * up after `timeoutMs`.
 */
export async function fetchOrigin(repoPath: string, timeoutMs: number): Promise<void> {
  await run('git', ['fetch', '--prune', '--quiet', 'origin'], {
    cwd: repoPath,
    windowsHide: true,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  })
}

const NO_PROMPT = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }

/** Whether `branch` is a branch name git takes (`git check-ref-format --branch`), never an option. */
export async function validBranchName(repoPath: string, branch: string): Promise<boolean> {
  if (!branch || branch.startsWith('-') || branch !== branch.trim()) return false
  return git(repoPath, ['check-ref-format', '--branch', branch]).then(
    () => true,
    () => false,
  )
}

/**
 * Refreshes `origin/<branch>` alone, from origin, and returns the commit it is at; null when origin has
 * no such branch. Like `fetchOrigin` it touches no local branch or worktree and never prompts.
 */
export async function fetchOriginBranch(
  repoPath: string,
  branch: string,
  timeoutMs: number,
): Promise<string | null> {
  const ref = `refs/remotes/origin/${branch}`
  try {
    await run('git', ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:${ref}`], {
      cwd: repoPath,
      windowsHide: true,
      timeout: timeoutMs,
      env: NO_PROMPT,
    })
  } catch (err) {
    if (/couldn't find remote ref|could not find remote ref/i.test(gitSaid(err))) return null
    throw err
  }
  return (
    (await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '')) || null
  )
}

/** A new worktree at `worktreePath`, detached at `sha`: no branch is made or checked out. */
export async function addDetachedWorktree(
  repoPath: string,
  worktreePath: string,
  sha: string,
): Promise<void> {
  await git(repoPath, ['worktree', 'add', '--detach', '--', worktreePath, sha])
}

/** Moves a detached worktree to `sha` (`git checkout --detach`); git refuses when that would lose a change. */
export async function checkoutDetached(worktreePath: string, sha: string): Promise<void> {
  await git(worktreePath, ['checkout', '--quiet', '--detach', sha])
}

/** The worktree's HEAD: its branch (`refs/heads/<name>`), or null when it is detached. */
export async function headBranch(worktreePath: string): Promise<string | null> {
  return (await git(worktreePath, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')) || null
}

/** The commit the worktree is at. */
export async function headSha(worktreePath: string): Promise<string> {
  return git(worktreePath, ['rev-parse', 'HEAD'], insideWorktree(worktreePath))
}

/** Origin's default branch (`refs/remotes/origin/HEAD`); null when the checkout does not know it. */
export async function originHead(repoPath: string): Promise<string | null> {
  const ref = await git(repoPath, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).catch(() => '')
  return ref.startsWith('refs/remotes/origin/') ? ref.slice(20) : null
}

/** Where origin is (`git remote get-url origin`); null when the checkout has no origin. */
export async function originUrl(repoPath: string): Promise<string | null> {
  return (await git(repoPath, ['remote', 'get-url', 'origin']).catch(() => '')) || null
}

/** Whether commit `a` is in `b`'s history (`a` itself included). */
export function isAncestor(repoPath: string, a: string, b: string): Promise<boolean> {
  return git(repoPath, ['merge-base', '--is-ancestor', a, b]).then(
    () => true,
    () => false,
  )
}

/**
 * What removing a worktree would lose: its changed and untracked files as `git status` lists them, not
 * the ignored ones, whatever the repository's or the user's config says `git status` shows; else the
 * edits it never lists, to files marked skip-worktree or assume-unchanged (`markedChanges`).
 */
export async function worktreeChanges(worktreePath: string): Promise<string[]> {
  const out = await git(
    worktreePath,
    [
      // A read: no refreshed index written back, so the overrides below never reach it.
      '--no-optional-locks',
      // Neither a cache nor a file monitor that missed a change answers for what is there.
      '-c',
      'core.untrackedCache=false',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.ignoreStat=false',
      'status',
      '--porcelain',
      // Untracked files whatever status.showUntrackedFiles says. `normal` lists an untracked folder as
      // one line, not every file in it: one is enough to keep the worktree.
      '--untracked-files=normal',
      // Submodules whatever diff.ignoreSubmodules or submodule.<name>.ignore says.
      '--ignore-submodules=none',
    ],
    insideWorktree(worktreePath),
  )
  return out ? out.split('\n') : markedChanges(worktreePath)
}

/** What was never committed in a worktree: its only copy. */
export interface Uncommitted {
  /** How many files, each file of an untracked folder counted. */
  count: number
  /** The first few, as git names them. */
  files: string[]
  /** Which files, and each one's size and time: another edit since gives another key. */
  key: string
}

/** How many changed files are looked at on disk for the key, and how many are named. */
const KEYED_FILES = 5000
const NAMED_FILES = 5

/** What removing a worktree would lose (`worktreeChanges`), counted and named; null when nothing. */
export async function uncommittedIn(worktreePath: string): Promise<Uncommitted | null> {
  if (!(await worktreeChanges(worktreePath)).length) return null
  const out = await git(
    worktreePath,
    [
      '--no-optional-locks',
      ...['core.untrackedCache=false', 'core.fsmonitor=false', 'core.ignoreStat=false'].flatMap((c) => [
        '-c',
        c,
      ]),
      'status',
      '--porcelain',
      '-z',
      // A first line that is no file: the output is trimmed, and a file's may start with a space.
      '--branch',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    { maxBuffer: MANY_BUFFER, ...insideWorktree(worktreePath) },
  )
  const listed = out.split('\0').filter((entry) => entry && !entry.startsWith('## '))
  // And the edits git leaves out of its list, in files marked so, `<path> (<mark>)`.
  const marked = await markedChanges(worktreePath)
  const entries = [...listed, ...marked]
  const names = [...listed.map((e) => e.slice(3)), ...marked.map((e) => e.replace(/ \([^()]*\)$/, ''))]
  const hash = createHash('sha1')
  entries.forEach((entry, i) => {
    hash.update(`${entry}\0`)
    if (i >= KEYED_FILES) return
    try {
      const at = fs.lstatSync(`${worktreePath}/${names[i]}`)
      hash.update(`${at.size} ${at.mtimeMs}\0`)
    } catch {
      hash.update('gone\0')
    }
  })
  return { count: entries.length, files: names.slice(0, NAMED_FILES), key: hash.digest('hex') }
}

/** How many files marked skip-worktree or assume-unchanged that are there a removal checks, at most. */
const MARKED_LIMIT = 1000

/**
 * Edits `git status` never lists: to a tracked file marked skip-worktree (`S`) or assume-unchanged (a
 * lowercase tag), each as `<path> (<mark>)`. A marked file that is not there, as in a sparse checkout,
 * loses nothing. One that is there is compared with its index entry as git hashes it, with its
 * attributes' filters. More of them than `MARKED_LIMIT` are not checked: that answers as a change, and
 * so does one there whose name is not UTF-8.
 */
async function markedChanges(worktreePath: string): Promise<string[]> {
  // Each folder's names, read once: the marked files of a sparse checkout are many, their folders few.
  const listings = new Map<string, { names: Set<string>; lower: Set<string> } | null>()
  const there = (file: string) => {
    const slash = file.lastIndexOf('/')
    const dir = file.slice(0, slash + 1)
    let listing = listings.get(dir)
    if (listing === undefined) {
      try {
        const names = fs.readdirSync(`${worktreePath}/${dir}`)
        listing = { names: new Set(names), lower: new Set(names.map((n) => n.toLowerCase())) }
      } catch {
        listing = null
      }
      listings.set(dir, listing)
    }
    const name = file.slice(slash + 1)
    if (!listing?.lower.has(name.toLowerCase())) return false
    // Named in another case: there only where names ignore case.
    return listing.names.has(name) || fs.existsSync(`${worktreePath}/${file}`)
  }
  const marked: { file: string; mode: string; sha: string; mark: string }[] = []
  // Marked files whose name is not UTF-8 (Linux takes any bytes): text cannot name them, so they are
  // not compared. One that is there counts as changed, named as git quotes it.
  const unnamed: string[] = []
  let count = 0
  await gitEntries(worktreePath, ['ls-files', '-v', '-s', '-z'], (entry) => {
    // `<tag> <mode> <sha> <stage>\t<path>`
    const tag = String.fromCharCode(entry[0]!)
    if (tag !== 'S' && tag === tag.toUpperCase()) return
    const tab = entry.indexOf(0x09)
    const name = entry.subarray(tab + 1)
    const file = name.toString('utf8')
    const mark =
      tag === 'S' ? 'skip-worktree' : tag === 's' ? 'skip-worktree, assume-unchanged' : 'assume-unchanged'
    if (!Buffer.from(file, 'utf8').equals(name)) {
      const at = Buffer.concat([Buffer.from(`${worktreePath}/`), name])
      if (!fs.lstatSync(at, { throwIfNoEntry: false }) || ++count > MARKED_LIMIT) return
      return void unnamed.push(`${quoted(name)} (${mark})`)
    }
    if (!there(file) || ++count > MARKED_LIMIT) return
    const [, mode = '', sha = ''] = entry.subarray(0, tab).toString('utf8').split(' ')
    marked.push({ file, mode, sha, mark })
  })
  if (count > MARKED_LIMIT)
    return [`${count} files marked skip-worktree or assume-unchanged, too many to check for edits`]
  const changed: typeof marked = []
  const hashed: typeof marked = []
  for (const m of marked) {
    const file = `${worktreePath}/${m.file}`
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    if (stat.isFile() && m.mode !== '160000') hashed.push(m)
    else if (stat.isSymbolicLink() && m.mode === '120000') {
      // A link's blob is its target.
      const target = Buffer.from(fs.readlinkSync(file))
      const hash = createHash(m.sha.length === 64 ? 'sha256' : 'sha1')
      if (hash.update(`blob ${target.length}\0`).update(target).digest('hex') !== m.sha) changed.push(m)
    }
    // A folder or a link where a file was, a submodule: not what the index holds.
    else changed.push(m)
  }
  if (hashed.length) {
    const cwd = assertCwdFits(worktreePath)
    // `--stdin-paths` reads a path a line, and unquotes one that starts with a quote.
    const line = (p: string) =>
      p.startsWith('"') || /[\n\r]/.test(p)
        ? `"${p.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`
        : p
    const out = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'git',
        ['hash-object', '--stdin-paths'],
        { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...insideWorktree(worktreePath) },
        (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
      )
      child.stdin?.end(hashed.map((m) => line(m.file)).join('\n') + '\n')
    })
    const shas = out.trim().split('\n')
    hashed.forEach((m, i) => shas[i] !== m.sha && changed.push(m))
  }
  return [...unnamed, ...changed.map((m) => `${m.file} (${m.mark})`)]
}

/** A file name as git quotes one (`core.quotePath`): a byte that is not plain ASCII as `\ooo`. */
const quoted = (name: Buffer) =>
  `"${[...name]
    .map((b) =>
      b === 0x22 || b === 0x5c
        ? `\\${String.fromCharCode(b)}`
        : b >= 0x20 && b < 0x7f
          ? String.fromCharCode(b)
          : `\\${b.toString(8).padStart(3, '0')}`,
    )
    .join('')}"`

/**
 * The files git tracks at these paths of the worktree (relative to it, with `/`), or under them, each
 * handed to `each` as git lists it; each path is taken literally, never as a pattern, in any case.
 * The listing is read as it comes, never held whole: a folder of any number of files answers.
 */
export async function eachTrackedFile(
  worktreePath: string,
  paths: string[],
  each: (file: string) => void,
): Promise<void> {
  const pathspecs = paths.map((p) => `:(literal,icase)${p}`)
  // Some at a time: a command line has a length limit (32k characters on Windows).
  while (pathspecs.length) {
    let length = 0
    let n = 0
    while (n < pathspecs.length && (n === 0 || length + pathspecs[n]!.length < 16_000))
      length += pathspecs[n++]!.length + 1
    await gitEntries(worktreePath, ['ls-files', '-z', '--', ...pathspecs.splice(0, n)], (entry) =>
      each(entry.toString('utf8')),
    )
  }
}

/**
 * A git command's `-z` output, entry by entry as git writes it: no buffer to outgrow. Fails as `git`
 * does, with git's error lines for `gitSaid`, and when `each` throws.
 */
function gitEntries(cwd: string, args: string[], each: (entry: Buffer) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tooLong = cwdTooLong(cwd)
    if (tooLong) return reject(tooLong)
    const child = spawn('git', args, {
      cwd: startDir(cwd),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...insideWorktree(cwd),
    })
    // Bytes, as git wrote them: a name need not be UTF-8.
    let rest: Buffer = Buffer.alloc(0)
    let stderr = ''
    let thrown: { err: unknown } | null = null
    const take = (entries: Buffer[]) => {
      try {
        for (const entry of entries) if (entry.length) each(entry)
      } catch (err) {
        thrown = { err }
        child.kill()
      }
    }
    child.stdout.on('data', (chunk: Buffer) => {
      if (thrown) return
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk
      const entries: Buffer[] = []
      let start = 0
      for (let end = data.indexOf(0); end >= 0; end = data.indexOf(0, start)) {
        entries.push(data.subarray(start, end))
        start = end + 1
      }
      rest = data.subarray(start)
      take(entries)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => (stderr += chunk))
    child.once('error', reject)
    child.once('close', (code) => {
      if (!thrown && code === 0) take([rest])
      if (thrown) return reject(thrown.err)
      if (code !== 0)
        return reject(Object.assign(new Error(`git ${args[0]} exited with ${code}`), { stderr }))
      resolve()
    })
  })
}

/** git's own last word on why a command failed: its error lines, else the message. */
export function gitSaid(err: unknown): string {
  const e = err as { killed?: boolean; stderr?: string; message?: string }
  if (e.killed) return 'git gave up waiting'
  const lines = (e.stderr || e.message || String(err))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Command failed:'))
  const errors = lines.filter((l) => /^(fatal|error):/.test(l))
  return (errors.length ? errors : lines).join(' ') || 'git failed'
}

export interface CommitLines {
  sha: string
  added: number
  removed: number
}

/**
 * The commits reachable from `tip` that none of `before` reaches, merge commits left out, each with
 * the lines it adds and removes against its parent, in one git process. The lines are its `--numstat`
 * summed, which is what `git diff --shortstat` says (a binary file adds none) without its wording,
 * which git translates. The revisions go through stdin, so any number of `before` fits; one this
 * checkout lacks is skipped.
 */
export async function commitsBrought(
  repoPath: string,
  tip: string,
  before: string[],
): Promise<CommitLines[]> {
  const cwd = assertCwdFits(repoPath)
  const out = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      'git',
      [
        'log',
        '--no-merges',
        '--no-show-signature',
        '--format=%x1e%H',
        '--numstat',
        '--ignore-missing',
        '--stdin',
      ],
      { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    )
    child.stdin?.end([tip, ...before.map((sha) => `^${sha}`)].join('\n') + '\n')
  })
  return out
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [sha = '', ...files] = chunk.split('\n')
      const lines = { sha: sha.trim(), added: 0, removed: 0 }
      for (const file of files) {
        // `<added>\t<removed>\t<path>`; a binary file is `-\t-`: no lines.
        const [added = '', removed = ''] = file.split('\t')
        lines.added += Number(added) || 0
        lines.removed += Number(removed) || 0
      }
      return lines
    })
}

// --- writes: the human's Cleanup actions, nothing else ---

/**
 * Removes a worktree and its folder: git refuses one with changed or untracked files (ignored ones,
 * such as node_modules, go with it), a locked one and the main checkout; one whose folder is gone
 * already is dropped from git's list. `withChanges` takes the changed files too (`--force`, once: a
 * locked one is refused all the same), for the human who was shown them. On Windows git deletes through
 * a directory junction in it, as through a folder: the caller removes its links first, each the link
 * alone (`worktreeLinks.ts`).
 */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  opts: { withChanges?: boolean } = {},
): Promise<void> {
  await git(repoPath, ['worktree', 'remove', ...(opts.withChanges ? ['--force'] : []), '--', worktreePath])
}

/**
 * Deletes the local branch, only while it is still at `sha`: one that moved since is left alone. By
 * its full refname, so no branch name is ever read as an option. `--no-deref`: a branch that is a
 * symbolic ref to another goes alone, never the branch it points at.
 */
export async function deleteLocalBranch(repoPath: string, branch: string, sha: string): Promise<void> {
  await git(repoPath, ['update-ref', '--no-deref', '-d', '--end-of-options', `refs/heads/${branch}`, sha])
}

/**
 * The branch origin holds `branch` as a symbolic ref to, by its short name (`main` for an alias of
 * it), as origin holds it now; null when it holds it as a branch of its own, or not at all. Deleting
 * such a ref on origin deletes the branch it points at, so the caller refuses it. Never prompts for
 * credentials, gives up after `timeoutMs`.
 */
export async function originSymref(
  repoPath: string,
  branch: string,
  timeoutMs: number,
): Promise<string | null> {
  const ref = `refs/heads/${branch}`
  const { stdout } = await run('git', ['ls-remote', '--symref', 'origin', ref], {
    cwd: repoPath,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  })
  // `ref: <target>` and then the ref's own line, tab-separated, where origin holds it as a symbolic ref.
  for (const line of stdout.split('\n')) {
    const m = /^ref: (\S+)\t(\S+)\r?$/.exec(line)
    if (m && m[2] === ref) return m[1]!.replace(/^refs\/heads\//, '')
  }
  return null
}

/**
 * Origin's default branch as origin says it now, not as the checkout last heard (`originHead`); null
 * when its HEAD names no branch. Throws when origin cannot be asked.
 */
export async function originDefault(repoPath: string, timeoutMs: number): Promise<string | null> {
  const { stdout } = await run('git', ['ls-remote', '--symref', 'origin', 'HEAD'], {
    cwd: repoPath,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  })
  return /^ref: refs\/heads\/(\S+)\tHEAD\r?$/m.exec(stdout)?.[1] ?? null
}

/** An open PR a branch is the head or the base of. */
export interface BranchPr {
  number: number
  url: string
}

/**
 * The open PRs on GitHub from `branch` (`head`) and into it (`base`), as they are now. A fork's PR from a
 * branch of the same name is not one from this branch: `owner` is whose repository origin is (null when
 * its address does not say, and then a PR from any fork is left out). Throws when GitHub cannot be asked.
 */
export async function openPrsOn(
  repoPath: string,
  branch: string,
  opts: { repo: string | null; owner: string | null },
): Promise<{ head: BranchPr[]; base: BranchPr[] }> {
  type Row = BranchPr &
    Pick<GhPr, 'headRefName' | 'baseRefName' | 'headRepositoryOwner' | 'isCrossRepository'>
  const list = (side: '--head' | '--base') =>
    gh<Row[]>(repoPath, [
      'pr',
      'list',
      ...(opts.repo ? ['--repo', opts.repo] : []),
      '--state',
      'open',
      `${side}=${branch}`,
      '--limit',
      String(OPEN_LIMIT),
      '--json',
      'number,url,headRefName,baseRefName,headRepositoryOwner,isCrossRepository',
    ])
  const [head, base] = await Promise.all([list('--head'), list('--base')])
  const ours = (pr: Row) =>
    opts.owner
      ? pr.headRepositoryOwner?.login.toLowerCase() === opts.owner.toLowerCase()
      : !pr.isCrossRepository
  const plain = ({ number, url }: Row) => ({ number, url })
  return {
    head: head.filter((pr) => pr.headRefName === branch && ours(pr)).map(plain),
    base: base.filter((pr) => pr.baseRefName === branch).map(plain),
  }
}

/**
 * Whether GitHub protects the branch from being deleted, by its own rules; false when it does not say (a
 * token that may not read it, a repository without the feature): GitHub refuses the push all the same.
 */
export async function protectedOnGithub(repoPath: string, repo: string, branch: string): Promise<boolean> {
  return gh<boolean>(repoPath, [
    'api',
    `repos/${repo}/branches/${encodeURIComponent(branch)}`,
    '--jq',
    '.protected',
  ]).then(
    (answer) => answer === true,
    () => false,
  )
}

/** Closes a PR without merging it; its branch stays (`gh pr reopen` brings it back while it does). */
export async function closePr(repoPath: string, number: number, repo: string | null): Promise<void> {
  await run('gh', ['pr', 'close', String(number), ...(repo ? ['--repo', repo] : [])], {
    cwd: repoPath,
    windowsHide: true,
    timeout: 60_000,
  })
}

/**
 * Deletes the branch on origin, only while origin still has it at `sha` (`--force-with-lease`): one
 * someone pushed to since is left alone. A symbolic ref on origin is not deleted here: the caller
 * refuses it first (`originSymref`). Never prompts for credentials, gives up after `timeoutMs`.
 * The checkout's copy (`origin/<branch>`) goes with it.
 */
export async function deleteOriginBranch(
  repoPath: string,
  branch: string,
  sha: string,
  timeoutMs: number,
): Promise<void> {
  const ref = `refs/heads/${branch}`
  await run(
    'git',
    ['push', '--porcelain', `--force-with-lease=${ref}:${sha}`, 'origin', '--end-of-options', `:${ref}`],
    {
      cwd: repoPath,
      windowsHide: true,
      timeout: timeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    },
  ).catch((err: { stdout?: string; stderr?: string }) => {
    // --porcelain says why on stdout; a lease that no longer holds reads "stale info".
    if (err.stdout?.includes('(stale info)'))
      throw new Error(`origin's ${branch} is no longer at ${sha.slice(0, 7)}`)
    // Refused over there: its own words, not git's "failed to push some refs".
    const rejected = /\[remote rejected\] \((.+)\)/.exec(err.stdout ?? '')?.[1]
    if (rejected) {
      const said = (err.stderr ?? '')
        .split('\n')
        .flatMap((l) => /^remote:\s*(\S.*?)\s*$/.exec(l)?.[1] ?? [])
        .slice(0, 2)
      throw new Error([...said, rejected].join(': '))
    }
    throw err
  })
}

/** How many commits `a` has that `b` lacks, and the other way round. */
export async function aheadBehind(repoPath: string, a: string, b: string): Promise<[number, number]> {
  const out = await git(repoPath, ['rev-list', '--left-right', '--count', `${a}...${b}`])
  const [ahead = 0, behind = 0] = out.split(/\s+/).map(Number)
  return [ahead, behind]
}

/** How many commits reachable from `ref` are on no branch of origin. */
export async function notOnOrigin(repoPath: string, ref: string): Promise<number> {
  return Number(await git(repoPath, ['rev-list', '--count', ref, '--not', '--remotes=origin']))
}

/**
 * Whether commit `sha` was merged into `base`: it is in the base's history but not on its
 * first-parent line. A branch cut from the base and never committed to sits on that line: it is in
 * the base without having been merged into it.
 */
export async function mergedInto(repoPath: string, sha: string, base: string): Promise<boolean> {
  const inBase = await git(repoPath, ['merge-base', '--is-ancestor', sha, base]).then(
    () => true,
    () => false,
  )
  if (!inBase) return false
  // The base's first parents down to the first commit `sha` holds: its first parent is `sha` itself
  // when `sha` is on that line.
  const walk = await git(repoPath, ['rev-list', '--first-parent', '--parents', base, '--not', sha])
  if (!walk) return false
  const [, firstParent] = walk.split('\n').at(-1)!.split(' ')
  return firstParent !== sha
}

/**
 * The commits reachable from `tips` (without those `not` reaches), from one read of git, and a count over
 * them: how many are reachable from `from`, less the ones `without` reaches. A repo never pushed can have
 * its whole history here, walked for each tip: commits as numbers keep each step cheap, and a long walk
 * gives the event loop its turns. Throws when git cannot read one of them.
 */
async function historyOf(repoPath: string, tips: string[], not: string[]) {
  const out = await git(
    repoPath,
    ['rev-list', '--parents', '--stdin', ...(not.length ? ['--not', ...not] : [])],
    {
      input: tips.join('\n') + '\n',
      maxBuffer: MANY_BUFFER,
    },
  )
  const pause = slices()
  const ids = new Map<string, number>()
  const idOf = (sha: string) => {
    let id = ids.get(sha)
    if (id === undefined) ids.set(sha, (id = ids.size))
    return id
  }
  const parents: number[][] = []
  for (let at = 0, n = 1; at < out.length; n++) {
    const end = out.indexOf('\n', at)
    const [sha, ...from] = out.slice(at, end < 0 ? undefined : end).split(' ')
    parents[idOf(sha!)] = from.map(idOf)
    at = end < 0 ? out.length : end + 1
    if (n % 1000 === 0) await pause()
  }
  // Which walk last came by each commit. One without parents listed is not in this history.
  const walked = new Int32Array(ids.size)
  let walk = 0
  let steps = 0
  /** Marks what `sha` reaches, up to what the walk before it marked when `past` says so; how many it marked. */
  const reach = async (sha: string, past = false) => {
    const before = walk++
    const id = ids.get(sha)
    const next = id === undefined ? [] : [id]
    let count = 0
    while (next.length) {
      const commit = next.pop()!
      if (!parents[commit] || walked[commit] === walk || (past && walked[commit] === before)) continue
      walked[commit] = walk
      count++
      for (const parent of parents[commit]) next.push(parent)
      if (++steps % 10_000 === 0) await pause()
    }
    return count
  }
  return async (from: string, without?: string) => {
    if (without === undefined) return reach(from)
    await reach(without)
    return reach(from, true)
  }
}

/** `notOnOrigin` for many commits from one read of git: how many commits reachable from each are on no branch of origin. */
export async function notOnOriginOf(repoPath: string, shas: string[]): Promise<Map<string, number>> {
  const count = await historyOf(repoPath, shas, ['--remotes=origin'])
  const counts = new Map<string, number>()
  for (const sha of shas) counts.set(sha, await count(sha))
  return counts
}

/** The most commits named in one argument list: Windows takes some 32,000 characters of them. */
const MANY_ARGS = 600

/**
 * `aheadBehind` for many pairs of commits, by `a...b`, from one read of git (and one for the history they
 * all share, which is left out of it) however many there are.
 */
export async function aheadBehindOf(
  repoPath: string,
  pairs: [string, string][],
): Promise<Map<string, [number, number]>> {
  const tips = [...new Set(pairs.flat())]
  const shared =
    tips.length <= MANY_ARGS ? await git(repoPath, ['merge-base', '--octopus', ...tips]).catch(() => '') : ''
  const count = await historyOf(repoPath, tips, shared ? [shared] : [])
  const counts = new Map<string, [number, number]>()
  for (const [a, b] of pairs) counts.set(`${a}...${b}`, [await count(a, b), await count(b, a)])
  return counts
}

/** `mergedInto` for many commits against one base commit, from two reads of git however many there are. */
export async function mergedIntoOf(
  repoPath: string,
  shas: string[],
  base: string,
): Promise<Map<string, boolean>> {
  const outside = await git(repoPath, ['rev-list', '--stdin', '--not', base], {
    input: shas.join('\n') + '\n',
    maxBuffer: MANY_BUFFER,
  })
  const notInBase = new Set(outside.split('\n'))
  const inBase = shas.filter((sha) => !notInBase.has(sha))
  const line = inBase.length
    ? await git(repoPath, ['rev-list', '--first-parent', base], { maxBuffer: MANY_BUFFER })
    : ''
  const onLine = new Set(line.split('\n'))
  return new Map(shas.map((sha) => [sha, !notInBase.has(sha) && !onLine.has(sha)]))
}

/**
 * Whether merging commit `head` into commit `base` conflicts, as `merge-tree` works it out without a
 * checkout: true or false, or null when git cannot tell (a commit missing here, as a fork's head is,
 * or no common history). Like `branchReach`, it writes no ref and touches no worktree.
 */
export async function mergeConflicts(repoPath: string, base: string, head: string): Promise<boolean | null> {
  try {
    await git(repoPath, ['merge-tree', '--write-tree', base, head])
    return false
  } catch (err) {
    // A conflicted merge exits 1 and still prints the tree it wrote first; anything else is git failing.
    const e = err as { code?: unknown; stdout?: string }
    return e.code === 1 && /^[0-9a-f]{40,64}$/.test(e.stdout?.split('\n')[0] ?? '') ? true : null
  }
}

/** When the branch's last commit was made (committer date): the local branch, else origin's. */
export async function lastCommitAt(repoPath: string, branch: string): Promise<string | null> {
  if (!branch) return null
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const at = await git(repoPath, ['log', '-1', '--no-show-signature', '--format=%cI', ref, '--']).catch(
      () => '',
    )
    if (at) return new Date(at).toISOString()
  }
  return null
}

/**
 * A committer line whose date reads the same in git's ISO form and here: more than a day past 1970 (git gives
 * no date for a local time before it), a year of four digits, a real time zone.
 */
const PLAIN_COMMITTER = /^committer .*> ([1-9]\d{5,10}) [+-][01]\d[0-5]\d$/m

/** The commits a shallow checkout's history was cut at: they name parents it does not have, and git reads them as having none. */
async function shallowCommits(repoPath: string): Promise<Set<string>> {
  const file = await git(repoPath, ['rev-parse', '--git-path', 'shallow']).catch(() => '')
  if (!file) return new Set()
  const text = await fs.promises.readFile(path.resolve(repoPath, file), 'utf8').catch(() => '')
  return new Set(text.split('\n').filter(Boolean))
}

/**
 * `lastCommitAt` for many branches from one read of git. What that read does not answer plainly (git
 * failing on a damaged object, a parent that is missing, an odd date) `lastCommitAt` is asked for the
 * branch alone, so the answers are always its own. A branch with no date is left out.
 */
export async function lastCommitDates(repoPath: string, branches: string[]): Promise<Map<string, string>> {
  // One name per line of git's input: a name holding a line break is no branch, and would shift every answer after it.
  const names = [...new Set(branches)].filter((b) => b && !/[\n\0]/.test(b))
  const dates = new Map<string, string>()
  if (!names.length) return dates
  const refs = names.flatMap((b) => [`refs/heads/${b}`, `refs/remotes/origin/${b}`])
  // The parents too: `git log` reads them before it answers.
  const asked = refs.flatMap((ref) => [`${ref}^{commit}`, `${ref}^1`, `${ref}^2`])
  // One character per byte: git gives each commit's size in bytes.
  const out = await git(repoPath, ['cat-file', '--batch'], {
    input: asked.join('\n') + '\n',
    encoding: 'latin1',
    maxBuffer: MANY_BUFFER,
    // A folder that is gone, or no repo, answers nothing for any branch: asking for each alone would not either.
  }).catch(() =>
    git(repoPath, ['rev-parse', '--git-dir']).then(
      () => null,
      () => '',
    ),
  )
  let at = 0
  /** The headers of the next commit asked for, null where git has none: `<sha> commit <size>` and the commit, or a line saying it is missing. */
  const next = () => {
    const end = out!.indexOf('\n', at)
    const head = out!.slice(at, end < 0 ? undefined : end)
    const [, sha, size] = /^([0-9a-f]+) commit (\d+)$/.exec(head) ?? []
    at += head.length + 1
    if (sha === undefined) return null
    const commit = out!.slice(at, at + Number(size))
    at += Number(size) + 1
    return { sha, text: commit.split('\n\n', 1)[0]! }
  }
  const alone: string[] = []
  let cut: Set<string> | null = null
  for (const name of names) {
    // The local copy's, else origin's.
    const copies =
      out === null ? [] : Array.from({ length: 2 }, () => ({ tip: next(), parents: [next(), next()] }))
    const copy = copies.find((c) => c.tip !== null)
    const seconds = copy && PLAIN_COMMITTER.exec(copy.tip!.text)?.[1]
    const whole = copy?.tip!.text.match(/^parent /gm)?.length ?? 0
    const found = copy?.parents.filter((p) => p !== null).length
    if (seconds && (found === whole || (cut ??= await shallowCommits(repoPath)).has(copy.tip!.sha)))
      dates.set(name, new Date(Number(seconds) * 1000).toISOString())
    else if (copy || out === null) alone.push(name)
  }
  await Promise.all(
    alone.map(async (name) => {
      const date = await lastCommitAt(repoPath, name).catch(() => null)
      if (date) dates.set(name, date)
    }),
  )
  return dates
}

/**
 * How far a branch's work got into a base, best first:
 * - `merged`: every commit is in the base as is;
 * - `rebased`: the commits differ but each one's patch is in the base (rebased, cherry-picked);
 * - `edited`: some patches differ, yet merging the branch would change nothing (squashed, reworded,
 *   edited on the way in);
 * - `unique`: the branch still holds work the base does not have.
 */
export type ReachState = 'merged' | 'rebased' | 'edited' | 'unique'

export interface Reach {
  state: ReachState
  /** The base ref the verdict is against: the first that holds the work, else the nearest. */
  into: string
  /**
   * The branch's commits whose patch is not in `into` (only for `edited` and `unique`); when all are, the
   * merge commits whose own change is not (`unlandedMerges`).
   */
  unique: { sha: string; subject: string }[]
}

const REACH_ORDER: ReachState[] = ['merged', 'rebased', 'edited', 'unique']

/**
 * Checks `ref` against each of `bases` (refs or shas, nearest first) and keeps the best verdict. `merge-tree`
 * writes no ref and touches no checkout: it only leaves loose objects that `git gc` reaps.
 */
export async function branchReach(repoPath: string, ref: string, bases: string[]): Promise<Reach | null> {
  let best: Reach | null = null
  for (const base of bases) {
    const reach = await reachInto(repoPath, ref, base).catch(() => null)
    if (!reach) continue
    if (!best || REACH_ORDER.indexOf(reach.state) < REACH_ORDER.indexOf(best.state)) best = reach
    if (best.state === 'merged') break
  }
  return best
}

async function reachInto(repoPath: string, ref: string, base: string): Promise<Reach> {
  const ancestor = await git(repoPath, ['merge-base', '--is-ancestor', ref, base]).then(
    () => true,
    () => false,
  )
  if (ancestor) return { state: 'merged', into: base, unique: [] }
  const cherry = await git(repoPath, ['cherry', '-v', base, ref])
  const unique = (cherry ? cherry.split('\n') : [])
    .filter((l) => l.startsWith('+ '))
    .map((l) => {
      const [sha, ...subject] = l.slice(2).split(' ')
      return { sha: sha!, subject: subject.join(' ') }
    })
  if (!unique.length) return { state: 'rebased', into: base, unique }
  return { state: (await addsNothing(repoPath, base, ref)) ? 'edited' : 'unique', into: base, unique }
}

/**
 * Whether merging `ref` into `base` would change nothing: the merge's tree is the base's own. Written
 * by `merge-tree`, which touches no ref and no checkout.
 */
export async function addsNothing(repoPath: string, base: string, ref: string): Promise<boolean> {
  // A conflicting merge exits non-zero: that branch surely still has something of its own.
  const [merged, baseTree] = await Promise.all([
    git(repoPath, ['merge-tree', '--write-tree', base, ref]).catch(() => ''),
    git(repoPath, ['rev-parse', `${base}^{tree}`]),
  ])
  return merged.split('\n')[0] === baseTree
}

/**
 * The merge commits `ref` has whose own change `base` lacks, which `git cherry` never lists (a merge commit
 * has no patch). A merge's own change is what its tree holds beyond the merge git makes of its two parents:
 * a merge that took the base in cleanly has none. One with a change of its own must add nothing to `base`,
 * as `addsNothing` says. None for a branch with no merge of its own, however the base has edited since.
 */
export async function unlandedMerges(repoPath: string, base: string, ref: string): Promise<Reach['unique']> {
  const merges = await git(repoPath, ['rev-list', '--merges', ref, '--not', base])
  const unique: Reach['unique'] = []
  for (const merge of merges.split('\n').filter(Boolean)) {
    const [, ...parents] = (await git(repoPath, ['rev-list', '--parents', '-n', '1', merge])).split(' ')
    const tree = await git(repoPath, ['rev-parse', `${merge}^{tree}`])
    const auto =
      parents.length === 2
        ? await git(repoPath, ['merge-tree', '--write-tree', parents[0]!, parents[1]!]).catch(() => '')
        : ''
    if (auto.split('\n')[0] === tree || (await addsNothing(repoPath, base, merge))) continue
    unique.push({ sha: merge, subject: (await commitSummary(repoPath, merge)).subject })
  }
  return unique
}

/**
 * Whether `ref` holds work of `other` that none of `bases` has: a commit of `other`'s own (not in a
 * base, nor in one of `others`, the other branches, those of them `other` itself is built on) that is
 * in `ref`, or a copy of one (the same change under another sha: a cherry-pick, or a rebase of `other`'s
 * commits). A branch built on `ref` does not count, and without a base nothing can be told. Each is a
 * commit's full sha, so the answer is about those commits whatever the branches did since.
 */
export async function holdsWorkOf(
  repoPath: string,
  ref: string,
  other: string,
  bases: string[],
  others: string[],
) {
  if (!bases.length) return false
  if (await isAncestor(repoPath, ref, other)) return false
  // What `other` stands on is not its own work: the shared commits may be a third branch's. rev-list
  // prints each of `others` that is not in `other`; one in a base is left out too, which changes
  // nothing: what a base holds is not counted anyway.
  const tips = [...new Set(others)]
  const over = tips.length ? await git(repoPath, ['rev-list', ...tips, '--not', other, ...bases]) : ''
  const notBelow = new Set(over ? over.split('\n') : [])
  const stands = tips.filter((x) => !notBelow.has(x))
  const below = [...bases, ...stands]
  // A copy: of the commits only one of the two has (outside the bases and what `other` stands on), a
  // pair with the same change on both sides is marked `=`.
  const marks = await git(repoPath, [
    'rev-list',
    '--no-merges',
    '--cherry-mark',
    `${ref}...${other}`,
    '--not',
    ...below,
  ])
  // An empty commit (a "trigger the checks" one) has the empty change, which any two share: it is no copy.
  for (const line of marks.split('\n'))
    if (
      line.startsWith('=') &&
      (await git(repoPath, ['diff-tree', '--root', '-r', '--no-commit-id', line.slice(1)]))
    )
      return true
  // Quick way out: nothing the two share lies outside the bases.
  const shared = await git(repoPath, ['merge-base', '--all', ref, other]).catch(() => '')
  let outside = false
  for (const sha of shared ? shared.split('\n') : []) {
    const landed = await Promise.all(bases.map((b) => isAncestor(repoPath, sha, b)))
    if (!landed.some(Boolean)) outside = true
  }
  if (!outside) return false
  const own = ['rev-list', '--count', other, ...below.map((b) => `^${b}`)]
  const mine = Number(await git(repoPath, own))
  return mine > 0 && Number(await git(repoPath, [...own, `^${ref}`])) < mine
}

/**
 * Whether `tip` has commits of its own: not in a branch below it, nor in `bases`. A commit is not its
 * own when a branch other than `own` (the full names of its own refs, such as `refs/heads/x` and
 * `refs/remotes/origin/x`) holds it and is itself in `tip`'s history: base history, what the branch is
 * built on and a shared integration branch all are. Local branches and every remote's. `bases` (shas)
 * are where the work is headed: what they already hold has landed, even where its branch was kept.
 */
export async function hasOwnCommits(
  repoPath: string,
  tip: string,
  own: string[],
  bases: string[],
): Promise<boolean> {
  const out = await git(repoPath, [
    'for-each-ref',
    `--merged=${tip}`,
    '--format=%(refname) %(objectname)',
    'refs/heads',
    'refs/remotes',
  ])
  const below = new Set<string>(bases)
  for (const line of out ? out.split('\n') : []) {
    const [name, sha] = line.split(' ')
    if (!own.includes(name!)) below.add(sha!)
  }
  return Number(await git(repoPath, ['rev-list', '--count', tip, '--not', ...below])) > 0
}

/**
 * Whether the branch at `ref` holds the work of the branch at `other` for certain: `other`'s tip is a
 * strict ancestor of `ref`'s (equal tips could be either one's), and `other` has commits of its own
 * (`hasOwnCommits`). The topology then says who owns them. Two branches that only share a commit below
 * both tips, or a copy of the commits with other shas (rebased), are not certain. Both are full shas, `bases` those of the
 * bases of the branch at `ref`. Without bases nothing can be told, as in `holdsWorkOf`: `other` may be
 * the base itself, whose whole history would count as its own commits.
 */
export async function holdsOwnWork(
  repoPath: string,
  ref: string,
  other: string,
  otherOwn: string[],
  bases: string[],
): Promise<boolean> {
  if (!bases.length || ref === other || !(await isAncestor(repoPath, other, ref))) return false
  return hasOwnCommits(repoPath, other, otherOwn, bases)
}

/** The branches (full ref names, as `for-each-ref` gives them) whose tip is in the history of `sha`. */
export async function refsMergedInto(repoPath: string, sha: string): Promise<Set<string>> {
  const out = await git(repoPath, [
    'for-each-ref',
    `--merged=${sha}`,
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
  ])
  return new Set(out ? out.split('\n') : [])
}
