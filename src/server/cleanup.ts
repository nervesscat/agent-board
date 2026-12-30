import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { and, eq, inArray, isNotNull } from 'drizzle-orm'

import { db, schema } from '#/db'
import en from '#/i18n/locales/en.json'
import { type Why, why } from '#/lib/cleanupCards'
import { isClosed } from '#/lib/stages'
import { limit } from './bounded'
import { type AuthMode, authMode } from './config'
import {
  addsNothing,
  aheadBehind,
  type BranchInfo,
  type BranchPr,
  branchReach,
  commitSummary,
  gitSaid,
  isAncestor,
  listRefs,
  listWorktrees,
  NO_BRANCH,
  originHead,
  originUrl,
  refsContaining,
  uncommittedIn,
  type Uncommitted,
  unlandedMerges,
  type Reach,
  type Refs,
  type Worktree,
} from './git'
import type { DeleteResult } from './cleanupActions'
import { stopsOf } from './cleanupStops'
import { toolProblem } from './hostTools'
import { stoppableLinkPort } from './linkPreview'
import { activePreviews, type ManagedPreview } from './managedPreview'
import { getProject } from './projects'
import { readRefs, readWorktrees } from './push'
import { listRepos } from './repos'
import { type CombinedHead, forEachProject, type Picked } from './scope'
import { type TicketRepoEntry, ticketRepoLists, ticketRepoRows } from './ticketRepos'
import { kindOf, listStages } from './stages'
import { unattachedUploads, type UnattachedUploads } from './unattached'

/**
 * What is left behind by finished work: branches, worktrees and registered workspaces of tickets in
 * a done or cancelled stage or archived, whether each branch's work reached where it was meant to
 * land, and what may be deleted (`cleanupActions.ts` does, after checking it all again).
 *
 * Two rules, kept apart. By the ticket's stage (`stays`, `unmerged`, `entries`): the human's, from the
 * Cleanup page (`cleanupCards.ts`), where a closed ticket's work goes whether it was merged or not, with a
 * warning where something may be lost. By where the work got (`can`, `protected`): an agent's
 * (`cleanup_delete`), for local branches that landed and nothing else.
 */

/** A reason in English, for what the server answers and logs; the page says it in its language. */
export const whySaid = (w: Why): string =>
  en.cleanup.why[w.key].replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(w.with?.[name] ?? ''))

type Chainable = Pick<schema.Ticket, 'id' | 'parentId' | 'repoId' | 'baseBranch'>
type RepoRow = schema.Repo

/** A checkout's branches and worktrees, as one listing. */
export interface RepoGit {
  refs: Refs
  worktrees: Worktree[]
  /** Why git could not list the checkout: the empty listings then say nothing about it. */
  error: string | null
}

/**
 * One `for-each-ref` and one `worktree list` per repo, however many tickets ask. `recent` takes them
 * from the listings every read shares for a few seconds (`readRefs`), instead of listing afresh.
 */
export function gitCache(opts: { recent?: boolean } = {}) {
  const cache = new Map<string, Promise<RepoGit>>()
  return (repoPath: string) => {
    if (!cache.has(repoPath)) cache.set(repoPath, listing(repoPath, opts.recent ?? false))
    return cache.get(repoPath)!
  }
}

export type GitCache = ReturnType<typeof gitCache>

async function listing(repoPath: string, recent: boolean): Promise<RepoGit> {
  const none = { refs: { local: new Map(), remote: new Map(), symrefs: new Map() }, worktrees: [] }
  if (!fs.existsSync(repoPath)) return { ...none, error: `${repoPath} does not exist` }
  // The shared listings keep no error: a failure there reads as null.
  const or = <T>(p: Promise<T | null>) => p.then((v) => v ?? Promise.reject(new Error('git failed')))
  const [refs, worktrees] = await Promise.allSettled([
    recent ? or(readRefs(repoPath)) : listRefs(repoPath),
    recent ? or(readWorktrees(repoPath)) : listWorktrees(repoPath),
  ])
  if (refs.status === 'fulfilled' && worktrees.status === 'fulfilled')
    return { refs: refs.value, worktrees: worktrees.value, error: null }
  const failed = [refs, worktrees].find((r) => r.status === 'rejected') as PromiseRejectedResult
  // git missing says so and how to fix it, not the spawn's ENOENT.
  const missing = toolProblem('git', failed.reason)
  return { ...none, error: missing ?? `git cannot read ${repoPath}: ${gitSaid(failed.reason)}` }
}

/**
 * Where a ticket's work should end up, nearest first: its base (for a lane, the parent's branch),
 * then the base of each ticket above it in the same repo, then the repo's base branch. A lane is done
 * with once it reached its parent's branch; the parent once it reached dev.
 */
export function baseChain(ticket: Chainable, byId: Map<number, Chainable>, repo: RepoRow | null): string[] {
  const repoOf = (t: Chainable) => t.repoId ?? repo?.id ?? null
  const chain = [ticket.baseBranch]
  for (let p = ticket.parentId ? byId.get(ticket.parentId) : undefined; p; ) {
    if (repoOf(p) === repoOf(ticket)) chain.push(p.baseBranch)
    p = p.parentId ? byId.get(p.parentId) : undefined
  }
  if (repo) chain.push(repo.baseBranch)
  return [...new Set(chain.filter(Boolean))]
}

/**
 * How a local branch is named among refs: by its name, but by its full refname when the name starts
 * with `origin/` or `refs/`, so a local branch called `origin/main` is never taken for origin's main,
 * nor one called `refs/heads/foo` for `foo`. `refSha` undoes exactly this.
 */
const wrapped = (branch: string) => branch.startsWith('origin/') || branch.startsWith('refs/')
export const localRef = (branch: string) => (wrapped(branch) ? `refs/heads/${branch}` : branch)

/** The refs a base name stands for: the local branch, then origin's copy; either may be ahead. */
export function baseRefs(chain: string[], refs: Refs): string[] {
  return chain.flatMap((b) => [
    ...(refs.local.has(b) ? [localRef(b)] : []),
    ...(refs.remote.has(b) ? [`origin/${b}`] : []),
  ])
}

/** The ref a branch is read from: the local branch, else origin's. */
export const branchRef = (branch: string, refs: Refs) =>
  refs.local.has(branch) ? localRef(branch) : refs.remote.has(branch) ? `origin/${branch}` : null

/**
 * The commit a ref from `branchRef` or `baseRefs` points at: `origin/<name>` is origin's branch only,
 * anything else a local branch, named as `localRef` names it.
 */
export const refSha = (ref: string, refs: Refs) => {
  if (ref.startsWith('origin/')) return refs.remote.get(ref.slice(7))
  const name = ref.slice(11)
  return refs.local.get(ref.startsWith('refs/heads/') && wrapped(name) ? name : ref)
}

/**
 * Answers already worked out, by the commits they were worked out for: a verdict on the same commits
 * never changes, so the board's polling asks git again only once a branch or a base moves. Bounded:
 * the oldest answers go first. It holds every branch of a report over all the projects: with less, each such
 * report would push out what the next one needs.
 */
const REACH_MEMO_MAX = 20_000
const reachMemo = new Map<string, Promise<Reach | null>>()

export function memo<T>(cache: Map<string, Promise<T>>, max: number, key: string, work: () => Promise<T>) {
  const hit = cache.get(key)
  if (hit) return hit
  const p = work()
  cache.set(key, p)
  // A failure (a ref gone mid-read) is not remembered.
  p.catch(() => cache.delete(key))
  while (cache.size > max) cache.delete(cache.keys().next().value!)
  return p
}

export async function reachOf(repoPath: string, branch: string, chain: string[], refs: Refs) {
  const ref = branch ? branchRef(branch, refs) : null
  if (!ref) return null
  // A branch is not its own destination (a workspace on the ticket's own branch).
  const bases = baseRefs(chain, refs).filter((b) => b !== ref && b !== branch)
  return workReachAt(repoPath, refSha(ref, refs)!, bases, refs)
}

/** How far commit `sha` (one copy of a branch) got into `bases`, refs as `baseRefs` names them. */
export function reachAt(repoPath: string, sha: string, bases: string[], refs: Refs) {
  const shas = bases.map((b) => refSha(b, refs)!)
  const key = [repoPath, sha, ...bases.map((b, i) => `${b}@${shas[i]}`)]
  // Worked out on the listed commits, not on the names: git reads a name as it is now, and the answer
  // would be kept for commits it is not about.
  return memo(reachMemo, REACH_MEMO_MAX, key.join('\0'), async () => {
    const reach = await branchReach(repoPath, sha, shas)
    // Bases at the same commit answer alike and the first of them is kept: so is its name.
    return reach && { ...reach, into: bases[shas.indexOf(reach.into)]! }
  })
}

const mergesMemo = new Map<string, Promise<Reach['unique']>>()

/**
 * `reachAt` for whoever goes by its state alone: a copy whose patches are in a base, but not a change
 * made in one of its merge commits, reads `unique` with those merges, unless a further base holds it all.
 * Null when git cannot tell. (Cleanup asks more of a `rebased` copy, and says it in its reason: `contentIn`.)
 */
export async function workReachAt(
  repoPath: string,
  sha: string,
  bases: string[],
  refs: Refs,
): Promise<Reach | null> {
  const reach = await reachAt(repoPath, sha, bases, refs)
  if (reach?.state !== 'rebased') return reach
  const baseSha = refSha(reach.into, refs)!
  const unique = await memo(mergesMemo, REACH_MEMO_MAX, [repoPath, baseSha, sha].join('\0'), () =>
    unlandedMerges(repoPath, baseSha, sha),
  ).catch(() => null)
  if (!unique?.length) return unique && reach
  const rest = bases.filter((b) => b !== reach.into)
  const further = rest.length ? await workReachAt(repoPath, sha, rest, refs) : null
  return further && further.state !== 'unique' ? further : { state: 'unique', into: reach.into, unique }
}

/**
 * Whether merging a commit into a base would change nothing, by both commits: what a `rebased` verdict
 * needs before its branch may go. `git cherry` matches patches only, and passes a merge commit's own
 * change (a merge commit has no patch) or one that differs in whitespace alone.
 */
const contentMemo = new Map<string, Promise<boolean>>()

/** `addsNothing` for commit `sha` and a base ref as `baseRefs` names it; false when git cannot tell. */
function contentIn(repoPath: string, sha: string, base: string, refs: Refs): Promise<boolean> {
  const baseSha = refSha(base, refs)
  if (!baseSha) return Promise.resolve(false)
  return memo(contentMemo, REACH_MEMO_MAX, [repoPath, baseSha, sha].join('\0'), () =>
    addsNothing(repoPath, baseSha, sha),
  ).catch(() => false)
}

/** A commit's subject and date, and how far apart two commits are: by their shas, so never stale. */
const INFO_MEMO_MAX = 2000
const commitMemo = new Map<string, Promise<{ subject: string; authoredAt: string }>>()
const distanceMemo = new Map<string, Promise<[number, number]>>()

/**
 * A branch's last commit and how far it is ahead of and behind `base`, from the ref listing: a branch
 * and base that did not move cost no git at all. The local branch is read first, else origin's.
 */
export async function infoOf(
  repoPath: string,
  branch: string,
  base: string,
  refs: Refs,
): Promise<BranchInfo> {
  const ref = branch ? branchRef(branch, refs) : null
  if (!ref) return NO_BRANCH
  const sha = refSha(ref, refs)!
  // A base that is no branch here nor `origin/<name>` (a tag, a sha) is left to git to read.
  const baseSha = base ? refSha(base, refs) : undefined
  const [commit, counts] = await Promise.all([
    // git failing to read it (the checkout gone since it was listed) reads as no branch, as before.
    memo(commitMemo, INFO_MEMO_MAX, `${repoPath}\0${sha}`, () => commitSummary(repoPath, sha)).catch(
      () => null,
    ),
    (baseSha
      ? memo(distanceMemo, INFO_MEMO_MAX, `${repoPath}\0${baseSha}...${sha}`, () =>
          aheadBehind(repoPath, baseSha, sha),
        )
      : aheadBehind(repoPath, base, sha)
    ).catch(() => null),
  ])
  if (!commit) return NO_BRANCH
  const [behind = null, ahead = null] = counts ?? []
  return { exists: true, sha, ...commit, ahead, behind }
}

/** Which branches hold a commit, by the commit and the sha of every branch: asked again once one moves. */
const CONTAINS_MEMO_MAX = 500
const containsMemo = new Map<string, Promise<Set<string>>>()

/** A fingerprint of every branch and its commit, local and origin's. */
export const refsKey = (refs: Refs) => {
  const hash = crypto.createHash('sha1')
  for (const [name, sha] of refs.local) hash.update(`refs/heads/${name} ${sha}\n`)
  for (const [name, sha] of refs.remote) hash.update(`refs/remotes/origin/${name} ${sha}\n`)
  return hash.digest('hex')
}

/** A ticket's branch that a detached worktree is checked out at a commit of. */
interface Claim {
  ticketId: number
  branch: string
}

/**
 * The tickets a worktree checked out detached at `head` (a review of a commit) works for: those with a
 * branch at that commit, else those whose branch holds it; never one whose bases hold it too (a commit
 * the bases have, such as dev's tip, is no ticket's own work, even where a branch merged as is still
 * points at it). Empty when git cannot tell, so the worktree stays untracked.
 */
async function detachedClaims(
  repoPath: string,
  head: string,
  refs: Refs,
  tickets: { id: number; names: string[]; chain: string[] }[],
): Promise<Claim[]> {
  const claims = (t: (typeof tickets)[number], holds: (name: string) => boolean) =>
    t.names.filter(holds).map((branch) => ({ ticketId: t.id, branch }))
  // Only tickets with a branch here are asked about, and only then is git asked.
  const present = tickets.filter((t) => t.names.some((n) => refs.local.has(n) || refs.remote.has(n)))
  if (!present.length) return []
  const key = [repoPath, head, refsKey(refs)].join('\0')
  const holding = await memo(containsMemo, CONTAINS_MEMO_MAX, key, () =>
    refsContaining(repoPath, head),
  ).catch(() => null)
  if (!holding) return []
  // The ticket's own branches are not its bases (a workspace on the ticket's own branch).
  const own = present.filter(
    (t) =>
      !baseRefs(
        t.chain.filter((b) => !t.names.includes(b)),
        refs,
      ).some((b) => holding.has(b)),
  )
  const tips = own.flatMap((t) => claims(t, (n) => refs.local.get(n) === head || refs.remote.get(n) === head))
  if (tips.length) return tips
  return own.flatMap((t) => claims(t, (n) => holding.has(localRef(n)) || holding.has(`origin/${n}`)))
}

/**
 * A folder's path as a key: slashes either way and a trailing one aside, and the case only where the
 * file system ignores it (Windows).
 */
export function pathKey(p: string, platform: NodeJS.Platform = process.platform) {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? s.toLowerCase() : s
}

/** Whether two paths name the same folder (`pathKey`). */
export const samePath = (a: string, b: string, platform: NodeJS.Platform = process.platform) =>
  pathKey(a, platform) === pathKey(b, platform)

/**
 * A folder's key by where it really is: `pathKey` of its real path, every link or junction on the way
 * resolved. A repository moved with a link left at its old path has git list a worktree made before
 * the move by that old path, while a workspace or a preview names it by the new one. A folder that is
 * not there (removed, or never made) goes by its nearest parent that is, the rest as written. Slashes
 * go either way, as for `pathKey`.
 */
export function folderKey(p: string): string {
  const abs = path.resolve(p.replace(/\\/g, '/'))
  let rest = ''
  for (let dir = abs; ; ) {
    try {
      return pathKey(path.join(fs.realpathSync.native(dir), rest))
    } catch {
      // Not there: its parent is asked.
    }
    const up = path.dirname(dir)
    if (up === dir) return pathKey(abs)
    rest = path.join(path.basename(dir), rest)
    dir = up
  }
}

/** Whether two paths are the same folder, wherever links lead (`folderKey`). */
export const sameFolder = (a: string, b: string) => folderKey(a) === folderKey(b)

/** `folderKey`, each path resolved once: for a read that compares many paths many times. */
function folderKeys() {
  const keys = new Map<string, string>()
  return (p: string) => {
    let key = keys.get(p)
    if (key === undefined) keys.set(p, (key = folderKey(p)))
    return key
  }
}

/**
 * A word for a command the human pastes into a shell: as it is when it is plain, else in single quotes
 * (a branch name may hold `;`, `$` or a backtick).
 */
export const shellArg = (word: string) =>
  /^[\w./@+:-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`

/**
 * How a command that restores something in `repo` starts: `git` in the ticket's first repo, where it is
 * run; in another of its repos with that checkout's path, so it never lands in the first.
 */
export const gitCommand = (
  repo: { id: number; path: string } | null,
  first: { id: number; path: string } | null,
) =>
  !repo || (repo.id === first?.id && samePath(repo.path, first.path))
    ? 'git'
    : `git -C ${shellArg(repo.path)}`

/** Whether it may go by where its work got (an agent's rule); `reason` says why not. */
export interface Verdict {
  ok: boolean
  reason: string | null
}

/**
 * A server an agent started itself and linked on a workspace (`set_preview`), on this machine: the
 * Previews page's Stop can stop it when it runs from the workspace's worktree (`linkPreview.ts`).
 */
export interface LinkedPreview {
  workspaceId: number
  ticketId: number
  url: string
  port: number
}

/**
 * The servers linked on workspaces registered at a worktree, of any ticket on the board, by the
 * worktree: what its removal stops, each one only when the Previews page's rule tells it runs from
 * there. A link that rule refuses before it looks at any process is left out (`stoppableLinkPort`): off
 * this machine, on the board's own port, on a port a preview the board runs holds (one from this
 * worktree is listed and stopped as that preview), or at a folder the board may not act on for the
 * workspace's ticket (one not next to its repo's main checkout, or not a worktree of that repo). The
 * removal stops a preview the board runs from the worktree first, so a workspace's link is judged as
 * once its own such preview stopped: an agent's own server it links is listed, its preview's url not.
 */
export function linkedPreviews(): (worktreePath: string) => LinkedPreview[] {
  const links = db.select().from(schema.workspaces).where(isNotNull(schema.workspaces.previewUrl)).all()
  const previews = activePreviews()
  const key = folderKeys()
  return (worktreePath) => {
    const here = key(worktreePath)
    return links.flatMap((w) => {
      if (!w.path || key(w.path) !== here) return []
      const ownStopped = previews.some((p) => p.workspaceId === w.id && key(p.path) === here)
      const port = stoppableLinkPort(w, { ownStopped })
      return port ? [{ workspaceId: w.id, ticketId: w.ticketId, url: w.previewUrl!, port }] : []
    })
  }
}

export interface LeftoverWorktree {
  path: string
  /** The repo's own checkout, not a worktree: never removed. */
  main: boolean
  /** The branch it has checked out; null when it is detached at `head`. */
  branch: string | null
  head: string | null
  /** Previews the board builds or runs from it: removing it stops them first. */
  previews: ManagedPreview[]
  /** Servers agents linked on workspaces registered at it: removing it stops each that runs from it. */
  linkedPreviews: LinkedPreview[]
  /** Why it may not be removed with its branch; null when it may. */
  protected: string | null
  /** Why it stays although its ticket is closed; null when it goes with the ticket. */
  stays: Why | null
  /** Its folder is gone already: only git's record of it is left. */
  gone: boolean
  /** What was never committed in it: removing it loses that for good. Null when nothing, or not read. */
  changes: Uncommitted | null
}

export interface LeftoverBranch {
  name: string
  /** The repo it is a branch of: a ticket may span several, each with a branch of its own (often one name). */
  repo: { id: number; name: string; path: string } | null
  /** Sha of the local branch; null when it is gone locally. */
  local: string | null
  /** Sha of origin's branch as of the last fetch; null when origin has none. */
  remote: string | null
  /** Worktrees with this branch checked out, or checked out detached at one of its commits. */
  worktrees: LeftoverWorktree[]
  /** How far its work got: the local branch's, else origin's when only origin has it. */
  reach: Reach | null
  /**
   * How far origin's copy got into origin's copies of the bases, judged by its own commits; null when
   * origin has none.
   */
  remoteReach: Reach | null
  /** A merged PR whose head is origin's very commit: that copy landed through it, whatever its reach. */
  mergedPr: { number: number; url: string } | null
  /**
   * Whether all its work is in a base, by the copy `reach` is of: false for a `unique` branch, and for a
   * `rebased` one whose content is not in the base though its patches are.
   */
  landed: boolean
  /** Recreates the branch here after it was deleted. */
  restore: string | null
  /** Puts origin's copy back after it was deleted there. */
  restoreRemote: string | null
  /** Why it may never be deleted, here or on origin; null when it is not protected. */
  protected: string | null
  /**
   * What the Cleanup page may do with it: delete the local branch, delete origin's, or remove its
   * worktrees and then the local branch.
   */
  can: { local: Verdict; remote: Verdict; worktrees: Verdict }
  /** Why it stays although its ticket is closed, here and on origin; null when it goes with the ticket. */
  stays: Why | null
  /** Why origin's copy alone stays; null when it goes with the branch. */
  remoteStays: Why | null
  /** Work of it that no merge took: how many commits, null when git cannot tell. Null when it all landed, or was not looked at. */
  unmerged: { commits: number | null } | null
  /**
   * In another clone of the repo on this machine, where a workspace of the ticket has its worktree
   * (`repo.path` is that clone): the human's alone, from the Cleanup page.
   */
  elsewhere: boolean
  /** Also of another closed ticket that was not cancelled: its unmerged work is then not given up. */
  alsoDone: boolean
  /** Open PRs from it, as last read from GitHub: deleting its copy there closes them. */
  openPrs: BranchPr[]
}

export interface LeftoverTicket {
  id: number
  projectId: number
  title: string
  status: string
  parentId: number | null
  /** Its first repo, the primary; each branch names its own. */
  repo: { id: number; name: string; path: string } | null
  /** In a cancelled stage: what was never merged was given up on purpose. */
  cancelled: boolean
  /** Its workspaces at no worktree listed under its branches: `stays` null when the folder is gone and only the board's entry is left. */
  entries: { id: number; name: string; path: string; stays: Why | null }[]
  /** Where the work should have landed in its first repo, nearest first. */
  chain: string[]
  workspaces: schema.Workspace[]
  /** Previews the board still builds or runs from its workspaces. */
  previews: ManagedPreview[]
  branches: LeftoverBranch[]
  /**
   * True when every branch's work landed (merged, rebased or edited in), here and on origin, in each of
   * its repos, and none of it is protected or in use elsewhere. False when any is unique, unknown or kept.
   */
  safe: boolean
}

export interface CleanupReport {
  tickets: LeftoverTicket[]
  /**
   * Worktrees no ticket or workspace accounts for (by branch, registered path, or the ticket's branch
   * commit a detached one is at): register them or remove them.
   */
  untracked: { projectId: number; repo: string; path: string; branch: string | null; head: string | null }[]
  /** The project's repos, each with why git could not read it (its leftovers are then unknown). */
  repos: {
    id: number
    projectId: number
    name: string
    path: string
    error: string | null
    /** Whether origin is GitHub: the page then says GitHub, and its open PRs count. */
    github: boolean
  }[]
  /** Why this board deletes nothing; null when it may. */
  deleteOff: string | null
  /** The Cleanup page's rows whose delete stopped, with why, until they go (`cleanupStops.ts`). */
  stopped: DeleteResult[]
  counts: {
    tickets: number
    workspaces: number
    previews: number
    worktrees: number
    branches: number
    remote: number
  }
  /**
   * Uploads nothing on the whole board points at (not just this project's); null where the report leaves
   * them out: finding them reads every text the board keeps, which a quick count or a delete's check does not need.
   */
  uploads: UnattachedUploads | null
}

/**
 * Why a board deletes nothing: a preview runs on a copy of the live data, whose repos are the real
 * ones, so a delete there would land on them all the same.
 */
export function deleteOff(auth: AuthMode = authMode()): string | null {
  return auth.boardEnv === 'development'
    ? 'this board is a preview on a copy of the live data: delete from the live board'
    : null
}

/**
 * What may never be deleted in one repository, whichever project points at it and through whichever
 * of its worktrees: the repo's base branch, the main checkout's branch, origin's default branch, the
 * branches, workspace branches and bases of every ticket still in work, and the head and base of
 * every open PR. Also the worktree paths registered on tickets in work, the branches those tickets
 * use (for a worktree at their tip), and the detached worktrees they claim. Another clone of the same origin has branches of its
 * own, but shares origin's: what its work uses is kept on origin (`origin`).
 */
interface Guard {
  branches: Map<string, string>
  /**
   * What stays whatever the stage of the ticket it is left from: `branches`, but for the head of an open
   * PR, which is closed with its branch.
   */
  stays: Map<string, Why>
  originStays: Map<string, Why>
  /** Kept on origin only: what the work of another clone of the same origin uses. */
  origin: Map<string, string>
  inUse: Map<string, number>
  /** The closed tickets a branch is of that were not cancelled: what they never merged may be forgotten. */
  finished: Map<string, number[]>
  /** The same in another clone of the origin: of its copy there. */
  finishedOnOrigin: Map<string, number[]>
  paths: { path: string; ticketId: number }[]
  /** A detached worktree (by `pathKey`) a ticket in work claims, and which. */
  claims: Map<string, number>
  /** Every checkout a repo of the board points at: a worktree may be one. */
  checkouts: string[]
}

/** Origin's URL per checkout, read again after a minute; a checkout without one has none. */
const ORIGIN_TTL = 60_000
const origins = new Map<string, { at: number; url: Promise<string | null> }>()

function originOf(repoPath: string): Promise<string | null> {
  const key = pathKey(repoPath)
  const hit = origins.get(key)
  if (hit && Date.now() - hit.at < ORIGIN_TTL) return hit.url
  const url = fs.existsSync(repoPath)
    ? originUrl(repoPath).then((u) => u && remoteKey(u))
    : Promise.resolve(null)
  origins.set(key, { at: Date.now(), url })
  return url
}

/**
 * A remote URL as a key: the same repository however it is written (https or ssh, a user, a trailing
 * `.git` or slash aside).
 */
export function remoteKey(url: string) {
  let u = url.trim().replace(/\\/g, '/')
  u = u.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]+@/, '')
  // `host:owner/repo`, the scp-like form; a drive letter is one character.
  if (/^[^/:]{2,}:/.test(u)) u = u.replace(':', '/')
  return u
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/**
 * The board's repo rows that share a checkout's branches (its own path and each worktree git lists), and
 * those that are another clone of the same origin.
 */
export async function sharersOf(repoPath: string, git: RepoGit, key: (p: string) => string = folderKey) {
  const everyRepo = listRepos()
  const trees = [repoPath, ...git.worktrees.map((w) => w.path)]
  const rows = everyRepo.filter((r) => trees.some((p) => key(p) === key(r.repoPath)))
  const url = await originOf(repoPath)
  const clones = url
    ? (
        await Promise.all(
          everyRepo
            .filter((r) => !rows.includes(r))
            .map(async (r) => ((await originOf(r.repoPath)) === url ? r : null)),
        )
      ).filter((r) => r !== null)
    : []
  return { rows, clones, everyRepo }
}

/** Whether a repo's origin is on GitHub, by its name there or its address. */
export async function onGithub(repo: Pick<RepoRow, 'repoPath' | 'githubRepo'>) {
  return !!repo.githubRepo || !!(await originOf(repo.repoPath))?.startsWith('github.com/')
}

/** Whose repository origin is on GitHub, by its address; null when that does not say. */
export async function githubOwner(repoPath: string) {
  return /^github\.com\/([^/]+)\//.exec((await originOf(repoPath)) ?? '')?.[1] ?? null
}

/**
 * What of a closed ticket's work may not go any more, read from the board at once with no wait in between:
 * the ticket reopened, or a branch or folder of it that other work took up. Null when it all may. A
 * delete asks before each step, since git and GitHub take their time.
 */
export function takenUp(
  ticketId: number,
  /** By repository: the branches that go there, and those whose copy on origin goes. */
  at: { rows: RepoRow[]; clones: RepoRow[]; names: string[]; onOrigin: string[] }[],
  paths: string[],
): Why | null {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t || !(t.archivedAt || isClosed(kindOf(listStages(t.projectId), t.status)))) return why('reopened')
  const keys = new Set(paths.map(folderKey))
  let taken: Why | null = null
  const among = (names: string[]) => (name: string, _said: string, as: Why | null) => {
    if (as && names.includes(name)) taken ??= as
  }
  for (const { rows, clones, names, onOrigin } of at) {
    workOf(rows, among(names))
    // Another clone has branches of its own: only origin's copy is shared with it.
    workOf(clones, among(onOrigin))
  }
  if (keys.size)
    for (const w of openWorkspaces())
      if (keys.has(folderKey(w.path))) taken ??= why('inUse', { id: w.ticketId })
  return taken
}

/**
 * The folders registered on every ticket in work on the board, whichever project or repo the workspace is
 * filed under: that is what an agent said, not where the folder is.
 */
function openWorkspaces(): { path: string; ticketId: number }[] {
  const stages = new Map<number, ReturnType<typeof listStages>>()
  return db
    .select({
      path: schema.workspaces.path,
      ticketId: schema.tickets.id,
      projectId: schema.tickets.projectId,
      status: schema.tickets.status,
      archivedAt: schema.tickets.archivedAt,
    })
    .from(schema.workspaces)
    .innerJoin(schema.tickets, eq(schema.workspaces.ticketId, schema.tickets.id))
    .all()
    .filter((w) => {
      if (!w.path || w.archivedAt) return false
      if (!stages.has(w.projectId)) stages.set(w.projectId, listStages(w.projectId))
      return !isClosed(kindOf(stages.get(w.projectId)!, w.status))
    })
    .map(({ path, ticketId }) => ({ path, ticketId }))
}

/**
 * The clone a folder is a worktree of, when that is another clone of one of these repos (the same origin):
 * its main checkout, the repo, and the worktree. Null for a folder of any other kind: a clone by itself, a
 * folder inside a checkout, or no git at all. `untrusted` is a clone git does not read for the board, since
 * another user owns it.
 */
export async function cloneOf(
  folder: string,
  repos: RepoRow[],
): Promise<{ main: string; repo: RepoRow; tree: Worktree } | { untrusted: string } | null> {
  const link = linkedTo(folder)
  if (!link) return null
  let trees: Worktree[]
  try {
    trees = await listWorktrees(link)
  } catch (err) {
    // Git's own check, and the human's to answer: that clone's config would run as the board's user.
    return /dubious ownership/.test(gitSaid(err)) ? { untrusted: link } : null
  }
  const tree = trees.slice(1).find((w) => sameFolder(w.path, folder))
  if (!tree) return null
  const main = trees[0]!.path
  const origin = await originOf(main)
  if (!origin) return null
  for (const repo of repos) if ((await originOf(repo.repoPath)) === origin) return { main, repo, tree }
  return null
}

/** The main checkout a linked worktree is of, by its `.git` file; null for any other folder. */
function linkedTo(folder: string): string | null {
  let said: string
  try {
    said = fs.readFileSync(path.join(folder, '.git'), 'utf8')
  } catch {
    // No `.git`, or a folder: a main checkout.
    return null
  }
  const to = /^gitdir: (.+?)\s*$/m.exec(said)?.[1]
  if (!to) return null
  return /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(folder, to))?.[1] || null
}

/** The other clones a ticket's workspaces have worktrees of, by their main checkouts. */
export async function clonesOfTicket(projectId: number, ticketId: number): Promise<string[]> {
  const repos = listRepos(projectId)
  const own = db.select().from(schema.workspaces).where(eq(schema.workspaces.ticketId, ticketId)).all()
  const found = await Promise.all(
    own.filter((w) => w.path && fs.existsSync(w.path)).map((w) => cloneOf(w.path, repos)),
  )
  const mains = found.flatMap((c) =>
    c && 'main' in c && !repos.some((r) => sameFolder(r.repoPath, c.main)) ? [c.main] : [],
  )
  return [...new Set(mains)]
}

async function guardOf(repoPath: string, git: RepoGit, key: (p: string) => string): Promise<Guard> {
  const branches = new Map<string, string>()
  const stays = new Map<string, Why>()
  const originStays = new Map<string, Why>()
  const origin = new Map<string, string>()
  const inUse = new Map<string, number>()
  const paths: Guard['paths'] = openWorkspaces()
  const finished: Guard['finished'] = new Map()
  const finishedOnOrigin: Guard['finished'] = new Map()
  const add = (to: Guard['finished']) => (name: string, id: number) =>
    to.set(name, [...(to.get(name) ?? []), id])
  const working: { id: number; names: string[]; chain: string[] }[] = []
  const { rows, clones, everyRepo } = await sharersOf(repoPath, git, key)

  const keep = (name: string, said: string, as: Why | null) => {
    if (name && !branches.has(name)) branches.set(name, said)
    if (name && as && !stays.has(name)) stays.set(name, as)
  }
  const keepOnOrigin = (name: string, said: string, as: Why | null) => {
    if (name && !origin.has(name)) origin.set(name, `${said} (another clone of origin)`)
    if (name && as && !originStays.has(name)) originStays.set(name, why('clone'))
  }
  for (const r of rows) keep(r.baseBranch, "the repo's base branch", why('base'))
  for (const r of clones) {
    keepOnOrigin(r.baseBranch, "the repo's base branch", why('base'))
    // A base there is a base here: the clones are of one repository.
    if (r.baseBranch && !stays.has(r.baseBranch)) stays.set(r.baseBranch, why('base'))
  }
  // The main checkout's branch, with the operation it is in the middle of there (a rebase, a bisect).
  const main = git.worktrees[0]
  if (main?.branch)
    keep(
      main.branch,
      `checked out in the main checkout${main.busy ? ` (${main.busy})` : ''}`,
      why('mainBranch'),
    )
  const head = await originHead(repoPath)
  if (head) keep(head, "origin's default branch", why('default'))
  workOf(
    rows,
    keep,
    (name, id) => {
      if (!inUse.has(name)) inUse.set(name, id)
    },
    () => {},
    (t) => working.push(t),
    add(finished),
  )
  const none = () => {}
  workOf(clones, keepOnOrigin, none, none, none, add(finishedOnOrigin))
  // A detached worktree at a commit of their work belongs to them, whichever project they are in.
  const claims = new Map<string, number>()
  const detached = git.worktrees.slice(1).filter((tree) => !tree.branch && tree.head)
  if (working.length)
    for (const tree of detached) {
      const [claim] = await detachedClaims(repoPath, tree.head!, git.refs, working)
      if (claim) claims.set(pathKey(tree.path), claim.ticketId)
    }
  const checkouts = everyRepo.map((r) => r.repoPath)
  return { branches, stays, origin, originStays, inUse, finished, finishedOnOrigin, paths, claims, checkouts }
}

/** Rows by the ticket they are of, each ticket's in the order they came. */
function byTicket<T extends { ticketId: number }>(rows: T[]): Map<number, T[]> {
  const lists = new Map<number, T[]>()
  for (const row of rows) {
    const own = lists.get(row.ticketId)
    if (own) own.push(row)
    else lists.set(row.ticketId, [row])
  }
  return lists
}

/** A ticket's work in one repo: its branch and base there, and the branch names with its workspaces'. */
interface RepoWork<R extends number | null = number> {
  repoId: R
  branch: string
  baseBranch: string
  primary: boolean
  names: string[]
  workspaces: schema.Workspace[]
}

/**
 * A ticket's work by repo: `entries`, the repos it spans with the primary first, each with its
 * workspaces there (one that names no repo of the project is the primary's), then any other repo a
 * workspace of it is still in, since dropped from the ticket: no branch of its own there, and the repo's
 * base.
 */
function workByRepo<R extends number | null>(
  entries: { repoId: R; branch: string; baseBranch: string; primary: boolean }[],
  own: schema.Workspace[],
  repos: Map<number, RepoRow>,
): RepoWork<R | number>[] {
  const primary = entries.find((e) => e.primary)?.repoId
  const repoOf = (w: schema.Workspace) => (w.repoId && repos.has(w.repoId) ? w.repoId : primary)
  const dropped = [...new Set(own.map(repoOf))].filter(
    (id): id is number => !!id && !entries.some((e) => e.repoId === id),
  )
  return [
    ...entries,
    ...dropped.map((repoId) => ({
      repoId,
      branch: '',
      baseBranch: repos.get(repoId)!.baseBranch,
      primary: false,
    })),
  ].map(({ repoId, branch, baseBranch, primary }) => {
    const workspaces = own.filter((w) => repoOf(w) === repoId)
    const names = [...new Set([branch, ...workspaces.map((w) => w.branch)].filter(Boolean))]
    return { repoId, branch, baseBranch, primary, names, workspaces }
  })
}

/**
 * Where a ticket's work in one of its repos should end up, as `baseChain` gives it for the primary: that
 * repo's base for the ticket, then the base there of each ticket above it that works in the repo, then
 * the repo's base branch.
 */
function entryChain(
  t: schema.Ticket,
  e: { repoId: number; baseBranch: string },
  byId: Map<number, schema.Ticket>,
  repo: RepoRow | null,
  reposOf: (ticketId: number) => TicketRepoEntry[],
): string[] {
  const chain = [e.baseBranch]
  for (let p = t.parentId ? byId.get(t.parentId) : undefined; p; ) {
    const above = reposOf(p.id).find((x) => x.repoId === e.repoId)
    if (above) chain.push(above.baseBranch)
    p = p.parentId ? byId.get(p.parentId) : undefined
  }
  if (repo) chain.push(repo.baseBranch)
  return [...new Set(chain.filter(Boolean))]
}

/**
 * What the tickets in work and the open PRs of these repo rows use: each branch name to `keep` with
 * why, and to `using` with the ticket; each workspace path registered on one to `registered`; each
 * ticket, with its branch names and base chain, to `ticket`; each branch of a closed ticket that was not
 * cancelled to `finished`.
 *
 * `keep` also hears, as a closed ticket's own work sees it (`as`), why the branch stays: null for the
 * head of an open PR, which goes with its branch. And it hears the base of every closed ticket: a branch
 * others were based on is a base whatever its name, once no ticket is in work on it too. Not a lane's when
 * that is a branch of a ticket above it, which is that ticket's own work.
 */
export function workOf(
  rows: RepoRow[],
  keep: (name: string, said: string, as: Why | null) => void,
  using: (name: string, ticketId: number) => void = () => {},
  registered: (path: string, ticketId: number) => void = () => {},
  ticket: (t: { id: number; names: string[]; chain: string[] }) => void = () => {},
  finished: (name: string, ticketId: number) => void = () => {},
) {
  const rowIds = new Set(rows.map((r) => r.id))
  for (const projectId of new Set(rows.map((r) => r.projectId))) {
    // `rows` were read before the report waited on git: a project deleted since has nothing left to keep,
    // and reading its stages would seed them for a project that is gone (a foreign key error, a 500).
    if (
      !db
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(eq(schema.projects.id, projectId))
        .get()
    )
      continue
    const stages = listStages(projectId)
    const projectRepos = new Map(listRepos(projectId).map((r) => [r.id, r]))
    const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, projectId)).all()
    const byId = new Map(all.map((t) => [t.id, t]))
    // A ticket in work counts for each of its repos in this checkout: its branch, base and worktrees there.
    const working = all.filter((t) => !t.archivedAt && !isClosed(kindOf(stages, t.status)))
    const spaces = byTicket(
      db
        .select()
        .from(schema.workspaces)
        .where(
          inArray(
            schema.workspaces.ticketId,
            all.map((t) => t.id),
          ),
        )
        .all(),
    )
    // Every ticket's, not only those in work: a lane's chain goes through the tickets above it.
    const lists = ticketRepoLists(projectId, all)
    const reposOf = (id: number) => lists.get(id) ?? []
    for (const t of working) {
      for (const e of workByRepo(reposOf(t.id), spaces.get(t.id) ?? [], projectRepos)) {
        if (!rowIds.has(e.repoId)) continue
        for (const name of e.names) {
          keep(name, `in use by #${t.id}`, why('inUse', { id: t.id }))
          using(name, t.id)
        }
        const chain = entryChain(t, e, byId, projectRepos.get(e.repoId) ?? null, reposOf)
        for (const name of chain) keep(name, `the base of #${t.id}`, why('baseOf', { id: t.id }))
        for (const w of e.workspaces) if (w.path) registered(w.path, t.id)
        ticket({ id: t.id, names: e.names, chain })
      }
    }
    for (const t of all) {
      if (working.includes(t)) continue
      const cancelled = kindOf(stages, t.status) === 'cancelled'
      for (const e of workByRepo(reposOf(t.id), spaces.get(t.id) ?? [], projectRepos)) {
        if (!rowIds.has(e.repoId)) continue
        if (!cancelled) for (const name of e.names) finished(name, t.id)
        // A repo it only has a workspace in has the repo's own base here, kept already.
        if (!e.baseBranch) continue
        let above = t.parentId ? byId.get(t.parentId) : undefined
        while (above && reposOf(above.id).find((x) => x.repoId === e.repoId)?.branch !== e.baseBranch)
          above = above.parentId ? byId.get(above.parentId) : undefined
        if (!above) keep(e.baseBranch, `the base of #${t.id}`, why('baseOf', { id: t.id }))
      }
    }
    const open = db
      .select()
      .from(schema.prs)
      .where(
        and(eq(schema.prs.projectId, projectId), eq(schema.prs.open, true), eq(schema.prs.involvesMe, true)),
      )
      .all()
      .filter((pr) => (pr.repoId ? rowIds.has(pr.repoId) : true))
    for (const pr of open) {
      keep(pr.headRef, `the head of open PR #${pr.number}`, null)
      keep(pr.baseRef, `the base of open PR #${pr.number}`, why('prBase', { number: pr.number }))
    }
  }
}

/**
 * Why a copy whose work did not land may not go: its own commits, its content when only its patches
 * are in the base (`held`: whether merging it would change nothing), or nothing to tell by.
 */
function unlanded(reach: Reach | null, chain: string[], held: boolean): string | null {
  if (!reach) return `nothing to compare it against (${chain.join(', ') || 'no base'})`
  if (reach.state === 'rebased' && !held)
    return `its patches match ${reach.into} but its content does not: merging it would change ${reach.into}`
  if (reach.state !== 'unique') return null
  const n = reach.unique.length
  return `${n} commit${n === 1 ? '' : 's'} of its own not in ${reach.into}`
}

const verdict = (reason: string | null): Verdict => ({ ok: !reason, reason })

/**
 * The project's closed tickets that still have a registered workspace, a local or origin branch, or a
 * worktree, each branch checked against the ticket's base chain (skip that with `reach: false` for a
 * quick count, which leaves the uploads out too). `only` looks at those tickets alone, every branch of
 * theirs kept, even one gone everywhere: what a delete checks again before it acts.
 */
export async function cleanupReport(
  projectId: number,
  opts: { reach?: boolean; only?: number[] } = {},
): Promise<CleanupReport> {
  const report = await leftoversOf(projectId, opts, lookout())
  return { ...report, uploads: (opts.reach ?? true) && !opts.only ? await unattachedUploads() : null }
}

/** Projects whose leftovers are looked for at once. */
const cleanupReads = limit(3)

/**
 * The leftovers of several projects in one report, by ticket. What they share (a checkout's branches and what
 * may not be deleted there, the board's previews, the uploads nothing points at) is looked at once. A project
 * that cannot be read is named, and the others' leftovers are there.
 */
export async function combinedCleanup(
  { projects, leftOut }: Picked,
  opts: { reach?: boolean } = {},
): Promise<CleanupReport & CombinedHead> {
  const shared = lookout()
  const [{ done, errors }, uploads] = await Promise.all([
    forEachProject(projects, cleanupReads, (p) => leftoversOf(p.id, opts, shared)),
    (opts.reach ?? true) ? unattachedUploads() : null,
  ])
  const reports = done.map((d) => d.value)
  const sum = (key: keyof CleanupReport['counts']) => reports.reduce((n, r) => n + r.counts[key], 0)
  return {
    tickets: reports.flatMap((r) => r.tickets).sort((a, b) => a.id - b.id),
    untracked: reports.flatMap((r) => r.untracked),
    repos: reports.flatMap((r) => r.repos),
    deleteOff: deleteOff(),
    stopped: reports.flatMap((r) => r.stopped),
    counts: {
      tickets: sum('tickets'),
      workspaces: sum('workspaces'),
      previews: sum('previews'),
      worktrees: sum('worktrees'),
      branches: sum('branches'),
      remote: sum('remote'),
    },
    uploads,
    projects,
    leftOut,
    errors,
  }
}

/** What a report looks at that is not one project's own, each looked at once however many projects ask. */
function lookout() {
  const git = gitCache()
  // Paths are compared by where they really lead: git may list a worktree by a link's path.
  const key = folderKeys()
  const guards = new Map<string, Promise<Guard>>()
  const guard = (repoPath: string) => {
    if (!guards.has(repoPath))
      guards.set(
        repoPath,
        git(repoPath).then((g) => guardOf(repoPath, g, key)),
      )
    return guards.get(repoPath)!
  }
  return { git, key, guard, previews: activePreviews(), linkedAt: linkedPreviews() }
}

/** The project's part of a cleanup report: all of it but the uploads, which are the whole board's. */
async function leftoversOf(
  projectId: number,
  opts: { reach?: boolean; only?: number[] },
  { git, key, guard, previews, linkedAt }: ReturnType<typeof lookout>,
): Promise<Omit<CleanupReport, 'uploads'>> {
  getProject(projectId)
  const reach = opts.reach ?? true
  const off = deleteOff()
  const stages = listStages(projectId)
  const repos = listRepos(projectId)
  const repoById = new Map(repos.map((r) => [r.id, r]))
  const repoOf = (t: Pick<schema.Ticket, 'repoId'>) => (t.repoId ? repoById.get(t.repoId) : repos[0]) ?? null
  const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, projectId)).all()
  const byId = new Map(all.map((t) => [t.id, t]))
  const workspaces = all.length
    ? db
        .select()
        .from(schema.workspaces)
        .where(
          inArray(
            schema.workspaces.ticketId,
            all.map((t) => t.id),
          ),
        )
        .all()
    : []
  const same = (a: string, b: string) => key(a) === key(b)
  // Whether `p` lies in folder `dir`, below it.
  const under = (p: string, dir: string) => key(p).startsWith(`${key(dir)}/`)
  const isOpen = (t: schema.Ticket) => !t.archivedAt && !isClosed(kindOf(stages, t.status))
  const spaces = byTicket(workspaces)
  const spacesOf = (t: schema.Ticket) => spaces.get(t.id) ?? []
  const spanned = byTicket(ticketRepoRows(all.map((t) => t.id)).sort((a, b) => a.position - b.position))
  // Read once for every branch below, by the branch they were merged from.
  const mergedPrs = new Map<string, schema.Pr[]>()
  for (const pr of db
    .select()
    .from(schema.prs)
    .where(and(eq(schema.prs.projectId, projectId), isNotNull(schema.prs.mergedAt)))
    .all())
    mergedPrs.set(pr.headRef, [...(mergedPrs.get(pr.headRef) ?? []), pr])
  const openPrs = new Map<string, schema.Pr[]>()
  for (const pr of db
    .select()
    .from(schema.prs)
    .where(and(eq(schema.prs.projectId, projectId), eq(schema.prs.open, true)))
    .all())
    openPrs.set(pr.headRef, [...(openPrs.get(pr.headRef) ?? []), pr])
  // Only a ticket of several repos asks what those above it work in.
  let everyList: Map<number, TicketRepoEntry[]> | null = null
  const lists = () => (everyList ??= ticketRepoLists(projectId, all))
  // Each ticket's work in each of its repos, the primary first, with where it should land there.
  const works = new Map(
    all.map((t) => {
      const primary = repoOf(t)
      const others = (spanned.get(t.id) ?? []).filter(
        (e) => e.repoId !== primary?.id && repoById.has(e.repoId),
      )
      const entries = [
        { repoId: primary?.id ?? null, branch: t.branch, baseBranch: t.baseBranch, primary: true },
        ...others.map((e) => ({ ...e, primary: false })),
      ]
      const own = spacesOf(t)
      const byRepo = workByRepo<number | null>(entries, own, repoById).map((work) => {
        const repo = work.repoId ? repoById.get(work.repoId)! : null
        const chain =
          work.primary || !work.repoId
            ? baseChain(t, byId, repo)
            : entryChain(t, { ...work, repoId: work.repoId }, byId, repo, (id) => lists().get(id) ?? [])
        return { ...work, repo, chain }
      })
      return [t.id, byRepo] as const
    }),
  )
  // A ticket that names no repo goes by the project's first: with several, that is a guess.
  const guessed = (t: schema.Ticket) => !t.repoId && repos.length > 1
  const registered = (tree: Worktree) => workspaces.some((w) => w.path && same(w.path, tree.path))

  // A detached worktree has no branch to go by: it belongs to the tickets of its repo whose branch
  // commit it is checked out at. Repo rows sharing a path share its worktrees, so their claims add up.
  const claimed = new Map<Worktree, Claim[]>()
  await Promise.all(
    repos.map(async (r) => {
      const { refs, worktrees } = await git(r.repoPath)
      const detached = worktrees.slice(1).filter((tree) => !tree.branch && tree.head && !registered(tree))
      if (!detached.length) return
      const mine = all.flatMap((t) =>
        works
          .get(t.id)!
          .filter((work) => work.repo?.id === r.id)
          .map(({ names, chain }) => ({ id: t.id, names, chain })),
      )
      await Promise.all(
        detached.map(async (tree) => {
          const found = await detachedClaims(r.repoPath, tree.head!, refs, mine)
          claimed.set(tree, [...(claimed.get(tree) ?? []), ...found])
        }),
      )
    }),
  )

  // An archived ticket is finished work too, whatever stage it was left in.
  const closed = all.filter(
    (t) => (!opts.only || opts.only.includes(t.id)) && (t.archivedAt || isClosed(kindOf(stages, t.status))),
  )
  const tickets = await Promise.all(
    closed.map(async (t): Promise<LeftoverTicket> => {
      const primary = repoOf(t)
      const own = spacesOf(t)
      const unsure = guessed(t) ? 'the ticket names no repo and the project has several' : null
      // Its worktrees of another clone are branches of that clone, judged and guarded there.
      const listed = await Promise.all(repos.map((r) => git(r.repoPath)))
      const known = (p: string) => listed.some((l) => l.worktrees.some((w) => same(w.path, p)))
      const strays = await Promise.all(
        own
          .filter((w) => w.path && !known(w.path) && fs.existsSync(w.path))
          .map(async (w) => ({ w, at: await cloneOf(w.path, repos) })),
      )
      const placed = strays.flatMap(({ w, at }) => (at && 'main' in at ? [{ w, at }] : []))
      const elsewhere = [...new Set(placed.map(({ at }) => at.main))].map((main) => {
        const mine = placed.filter(({ at }) => at.main === main)
        const { repo } = mine[0]!.at
        // A workspace that names no branch is on the one its worktree has.
        const spaces = mine.map(({ w, at }) => ({ ...w, branch: w.branch || at.tree.branch || '' }))
        return {
          repoId: repo.id,
          branch: '',
          baseBranch: repo.baseBranch,
          primary: false,
          names: [...new Set(spaces.map((w) => w.branch).filter(Boolean))],
          workspaces: spaces,
          repo: { ...repo, repoPath: main },
          chain: works.get(t.id)!.find((work) => work.repo?.id === repo.id)?.chain ?? [repo.baseBranch],
          elsewhere: true,
        }
      })
      // Each repo's branches are looked up, judged and guarded in that repo.
      const inRepos = await Promise.all(
        [...works.get(t.id)!.map((work) => ({ ...work, elsewhere: false })), ...elsewhere].map(
          async (work) => {
            const state = work.repo ? await git(work.repo.repoPath) : null
            const kept = work.repo ? await guard(work.repo.repoPath) : null
            // Not `off`: what a preview would delete is still listed there, and the delete itself refuses.
            const whole: Why | null = state?.error
              ? why('unread', { what: work.repo!.name })
              : unsure
                ? why('unsure')
                : null
            const apart = work.elsewhere
              ? 'in another clone: the human deletes it, from the Cleanup page'
              : null
            return { ...work, state, kept, common: off ?? state?.error ?? unsure ?? apart, whole }
          },
        ),
      )
      // A detached worktree several of the ticket's branches hold is one worktree: it goes with the
      // first of them, the ticket's own branch when that is one (claims follow `names`).
      const claimedBy = (tree: Worktree) => claimed.get(tree)?.find((c) => c.ticketId === t.id)?.branch
      // Why each branch's local and origin copies may not go for where their work got; null when they may.
      const unlandedOf = new Map<LeftoverBranch, { local: string | null; remote: string | null }>()
      const named = inRepos.flatMap((work) => work.names.map((name) => ({ ...work, name })))
      const branches = await Promise.all(
        named.map(async (work): Promise<LeftoverBranch> => {
          const { name, repo, chain, state, kept, common, whole } = work
          const local = state?.refs.local.get(name) ?? null
          const remote = state?.refs.remote.get(name) ?? null
          // A workspace on its own sub-branch should land in the ticket's branch in that repo first.
          const into = name === work.branch || !work.branch ? chain : [work.branch, ...chain]
          // A symbolic ref is an alias of another branch: deleting it deletes that branch too, so it is kept.
          const alias = state?.refs.symrefs.get(name)
          const guarded =
            kept?.branches.get(name) ??
            (alias ? `a symbolic ref to ${alias}` : null) ??
            (into.includes(name) ? 'a base of this ticket’s own work' : null)
          // Its own copy on origin is no destination of the branch: each copy is judged on its own.
          const bases = state
            ? baseRefs(into, state.refs).filter((b) => b !== localRef(name) && b !== `origin/${name}`)
            : []
          // A branch that is its own destination has nothing to be judged against.
          const judge = (sha: string | null, against: string[]) =>
            reach && repo && state && sha && !into.includes(name)
              ? reachAt(repo.repoPath, sha, against, state.refs)
              : Promise.resolve(null)
          // Origin's copy landed only once origin's bases have it: a base merged here and not pushed
          // would lose it with the copy.
          const [localReach, originReach] = await Promise.all([
            judge(local, bases),
            remote
              ? judge(
                  remote,
                  bases.filter((b) => b.startsWith('origin/')),
                )
              : null,
          ])
          // A `rebased` copy goes only once merging it would change nothing, as an `edited` one.
          const content = (r: Reach | null, sha: string | null) =>
            r?.state === 'rebased' && repo && state && sha
              ? contentIn(repo.repoPath, sha, r.into, state.refs)
              : Promise.resolve(true)
          const [localHeld, originHeld] = await Promise.all([
            content(localReach, local),
            content(originReach, remote),
          ])
          const pr =
            repo && remote
              ? mergedPrs.get(name)?.find((p) => p.headSha === remote && (!p.repoId || p.repoId === repo.id))
              : undefined
          const paths = work.workspaces.filter((w) => w.branch === name && w.path).map((w) => w.path)
          const tip = local ?? remote
          const at = repo && { id: repo.id, name: repo.name, path: repo.repoPath }
          const gitHere = gitCommand(at, primary && { id: primary.id, path: primary.repoPath })
          const worktrees = await Promise.all(
            (state?.worktrees ?? [])
              .map((tree, i) => ({ tree, main: i === 0 }))
              .filter(
                ({ tree }) =>
                  tree.branch === name ||
                  !!tree.updates?.includes(name) ||
                  paths.some((p) => same(p, tree.path)) ||
                  claimedBy(tree) === name,
              )
              .map(async ({ tree, main }): Promise<LeftoverWorktree & { loose: boolean }> => {
                const guard = await treeGuard(tree, main)
                const gone = !main && !fs.existsSync(tree.path)
                let stays = whole ?? guard?.as ?? null
                let changes: Uncommitted | null = null
                if (reach && !main && !stays && !gone)
                  try {
                    changes = await uncommittedIn(tree.path)
                  } catch {
                    // Not known to be clean: it is not offered as if it were.
                    stays = why('unread', { what: tree.path })
                  }
                return {
                  path: tree.path,
                  main,
                  branch: tree.branch,
                  head: tree.head,
                  previews: previews.filter((p) => same(p.path, tree.path)),
                  linkedPreviews: linkedAt(tree.path),
                  protected: guard?.said ?? null,
                  stays,
                  gone,
                  changes,
                  // Checked out at commits its branch does not hold.
                  loose: !!guard && !guard.as,
                }
              }),
          )
          // The worktree holding the branch: on it, or a rebase in it will move it. Its operation, when it
          // is in one (git lists it detached meanwhile), says why.
          const holder = state?.worktrees.find(
            (tree) => tree.branch === name || !!tree.updates?.includes(name),
          )
          const checkedOut = holder && worktrees.find((w) => w.path === holder.path)
          const busy = holder?.busy
          const removable = worktrees.filter((w) => !w.main)
          const blocked = removable.find((w) => w.protected)
          const reachOfBranch = local ? localReach : originReach
          const shared = common ?? guarded
          const notLanded = {
            local: unlanded(localReach, into, localHeld),
            remote: unlanded(originReach, into, originHeld),
          }
          const alsoOnOrigin = kept?.originStays.get(name) ?? null
          const stays =
            whole ??
            kept?.stays.get(name) ??
            (alias ? why('alias', { branch: alias }) : null) ??
            // A lane's workspace may sit on the branch of the ticket above it: that is that ticket's work.
            (name === work.branch && into.includes(name) ? why('base') : null) ??
            (checkedOut ? (checkedOut.main ? why('mainBranch') : checkedOut.stays) : null)
          // A copy a merged PR took landed with it, however the merge rewrote it.
          const prs = (mergedPrs.get(name) ?? []).filter((p) => !p.repoId || p.repoId === repo?.id)
          const tookLocal = async () => {
            if (!repo || !local) return false
            for (const p of prs)
              if (p.headSha === local || (await isAncestor(repo.repoPath, local, p.headSha))) return true
            return false
          }
          const lost = [
            ...(local && notLanded.local && !(await tookLocal()) ? [localReach] : []),
            ...(remote && !alsoOnOrigin && notLanded.remote && !pr ? [originReach] : []),
          ]
          const loose = worktrees.some((w) => w.loose && !w.stays)
          const unmerged =
            reach && (lost.length || loose)
              ? {
                  commits:
                    loose || lost.some((l) => l?.state !== 'unique')
                      ? null
                      : Math.max(...lost.map((l) => l!.unique.length)),
                }
              : null
          const leftover: LeftoverBranch = {
            name,
            repo: at,
            local,
            remote,
            worktrees: worktrees.map(({ loose: _loose, ...w }) => w),
            stays,
            remoteStays: alsoOnOrigin,
            unmerged,
            elsewhere: work.elsewhere,
            alsoDone: [
              ...(kept?.finished.get(name) ?? []),
              ...(remote ? (kept?.finishedOnOrigin.get(name) ?? []) : []),
            ].some((id) => id !== t.id),
            openPrs: remote
              ? (openPrs.get(name) ?? [])
                  .filter((p) => !p.repoId || p.repoId === repo?.id)
                  .map(({ number, url }) => ({ number, url }))
              : [],
            reach: reachOfBranch,
            remoteReach: originReach,
            landed: !(local ? notLanded.local : notLanded.remote),
            mergedPr: pr ? { number: pr.number, url: pr.url } : null,
            restore: tip ? `${gitHere} branch ${shellArg(name)} ${tip}` : null,
            restoreRemote: remote
              ? `${gitHere} push origin ${shellArg(`${remote}:refs/heads/${name}`)}`
              : null,
            protected: guarded ?? unsure,
            can: {
              local: verdict(
                shared ??
                  (!local
                    ? 'no local branch'
                    : checkedOut
                      ? `checked out in ${checkedOut.main ? 'the main checkout' : checkedOut.path}${busy ? ` (${busy})` : ''}`
                      : notLanded.local),
              ),
              remote: verdict(
                shared ??
                  (!remote ? 'not on origin' : (kept?.origin.get(name) ?? (pr ? null : notLanded.remote))),
              ),
              worktrees: verdict(
                shared ??
                  (!removable.length
                    ? 'no worktree to remove'
                    : blocked
                      ? `${blocked.path}: ${blocked.protected}`
                      : // With no copy of the branch left, each worktree's own commit was checked above.
                        local || remote
                        ? notLanded[local ? 'local' : 'remote']
                        : null),
              ),
            },
          }
          unlandedOf.set(leftover, notLanded)
          return leftover

          /**
           * Why a worktree listed under this branch may not be removed with it; null when it may. `as` is
           * why it stays although the ticket is closed: null when only its commits would be left behind.
           */
          async function treeGuard(
            tree: Worktree,
            main: boolean,
          ): Promise<{ said: string; as: Why | null } | null> {
            if (main) return { said: "the repo's main checkout", as: why('mainCheckout') }
            if (same(tree.path, process.cwd()))
              return { said: 'the board runs from it', as: why('boardHere') }
            if (kept?.checkouts.some((p) => same(p, tree.path)))
              return { said: "a repo's checkout on the board", as: why('checkout') }
            if (tree.locked) return { said: 'locked', as: why('locked') }
            // git deletes the folder with all it holds: what the board keeps in it would go too.
            const inside = keptIn(tree.path)
            if (inside) return { said: inside.said, as: why('holds', { path: inside.path }) }
            if (tree.busy) return { said: tree.busy, as: why('busy', { what: tree.busy }) }
            if (tree.branch && tree.branch !== name)
              return {
                said: `has ${tree.branch} checked out`,
                as: why('otherBranch', { branch: tree.branch }),
              }
            const usedBy = (id: number) => why('inUse', { id })
            const registeredOn = kept?.paths.find((p) => same(p.path, tree.path))
            if (registeredOn)
              return { said: `registered on #${registeredOn.ticketId}`, as: usedBy(registeredOn.ticketId) }
            if (tree.branch) return null
            if (!tree.head) return { said: 'its commit is unknown', as: why('unread', { what: tree.path }) }
            const head = tree.head
            const openClaim = (claimed.get(tree) ?? []).find(
              (c) => c.ticketId !== t.id && isOpen(byId.get(c.ticketId)!),
            )
            const theirs = openClaim?.ticketId ?? kept?.claims.get(pathKey(tree.path))
            if (theirs) return { said: `also at the work of #${theirs}`, as: usedBy(theirs) }
            const at = (n: string) => state?.refs.local.get(n) === head || state?.refs.remote.get(n) === head
            const tipOf = [...(kept?.inUse ?? [])].find(([n]) => at(n))
            if (tipOf)
              return { said: `at the tip of ${tipOf[0]}, in use by #${tipOf[1]}`, as: usedBy(tipOf[1]) }
            // Deleting the branch with it loses nothing only when the branch holds its commit.
            if (claimedBy(tree) === name || head === tip) return null
            // With the branch gone everywhere, the commit may stay only if one of the bases holds it.
            const against = tip ? [tip] : state ? baseRefs(into, state.refs) : []
            for (const ref of against) if (repo && (await isAncestor(repo.repoPath, head, ref))) return null
            return { said: `detached at ${head.slice(0, 7)}, which ${name} does not hold`, as: null }
          }

          /**
           * What lies below `folder` that is never removed: the board's own folder, a repo's checkout,
           * a workspace registered on a ticket in work, or another worktree git lists.
           */
          function keptIn(folder: string): { said: string; path: string } | null {
            const cwd = process.cwd()
            if (under(cwd, folder)) return { said: `the board runs from ${cwd}, in it`, path: cwd }
            const checkout = kept?.checkouts.find((p) => under(p, folder))
            if (checkout)
              return { said: `${checkout}, a repo's checkout on the board, is in it`, path: checkout }
            const registeredIn = kept?.paths.find((p) => under(p.path, folder))
            if (registeredIn)
              return {
                said: `${registeredIn.path}, registered on #${registeredIn.ticketId}, is in it`,
                path: registeredIn.path,
              }
            const other = state?.worktrees.find((w) => under(w.path, folder))
            return other ? { said: `the worktree ${other.path} is in it`, path: other.path } : null
          }
        }),
      )
      // Each workspace at no worktree listed above: the board's entry is all that is left of it once its
      // folder is gone. One git still lists somewhere, or a folder of another kind, is not the ticket's to go.
      const atListed = (w: schema.Workspace) =>
        branches.some((b) => b.worktrees.some((tree) => (!tree.main || b.stays) && same(tree.path, w.path)))
      const everyTree = inRepos.flatMap((work) =>
        (work.state?.worktrees ?? []).map((tree, i) => ({ tree, main: i === 0 })),
      )
      const entries = own
        .filter((w) => !w.path || !atListed(w))
        .map((w) => {
          const at = w.path ? everyTree.find(({ tree }) => same(tree.path, w.path)) : undefined
          let stays: Why | null = null
          if (at)
            stays ??= at.main ? why('mainCheckout') : why('otherBranch', { branch: at.tree.branch ?? '?' })
          else if (w.path && fs.existsSync(w.path)) {
            const stray = strays.find((x) => x.w.id === w.id)?.at
            stays =
              stray && 'untrusted' in stray ? why('owner', { path: stray.untrusted }) : why('plainFolder')
          }
          return { id: w.id, name: w.name, path: w.path, stays }
        })
      // One branch of the origin seen from two clones: its copy there is listed once, with what is here.
      const isHere = (b: LeftoverBranch) => !!b.local || b.worktrees.some((w) => !w.main && !w.stays)
      const twins = branches.filter((b) => b.elsewhere)
      const twinOf = (b: LeftoverBranch, of: LeftoverBranch[]) =>
        of.find((x) => x !== b && x.name === b.name && x.repo?.id === b.repo?.id)
      const plain = branches.filter((b) => !b.elsewhere)
      const seenOnce = [
        ...plain.filter((b) => {
          const twin = twinOf(b, twins)
          return !twin || !isHere(twin) || isHere(b)
        }),
        ...twins.map((b) => {
          const twin = twinOf(b, plain)
          return twin && (isHere(twin) || !isHere(b))
            ? { ...b, remote: null, restoreRemote: null, openPrs: [] }
            : b
        }),
      ]
      const leftHere = opts.only
        ? seenOnce
        : seenOnce.filter((b) => b.local || b.remote || b.worktrees.length)
      return {
        id: t.id,
        projectId,
        title: t.title,
        status: t.status,
        parentId: t.parentId,
        repo: primary && { id: primary.id, name: primary.name, path: primary.repoPath },
        cancelled: kindOf(stages, t.status) === 'cancelled',
        entries,
        chain: inRepos[0]!.chain,
        workspaces: own,
        previews: previews.filter((p) => p.ticketId === t.id),
        branches: leftHere,
        safe:
          inRepos.every((work) => !work.state?.error && (!!work.repo || !work.names.length)) &&
          !unsure &&
          branches.every(
            (b, i) =>
              !b.protected &&
              (!b.local || !unlandedOf.get(b)!.local) &&
              (!b.remote ||
                ((!unlandedOf.get(b)!.remote || !!b.mergedPr) && !named[i]!.kept?.origin.has(b.name))) &&
              b.worktrees.every((w) => w.main || !w.protected),
          ),
      }
    }),
  )
  const leftovers = opts.only
    ? tickets
    : tickets.filter((t) => t.workspaces.length || t.previews.length || t.branches.length)

  // Each repository by its main checkout: rows reading it through different worktrees share its branches.
  const listings = await Promise.all(
    repos.map(async (r) => {
      const listed = await git(r.repoPath)
      return { r, root: key(listed.worktrees[0]?.path ?? r.repoPath), github: await onGithub(r), ...listed }
    }),
  )
  // A ticket accounts for its branches in the repos it works in, or in any while its repo is a guess.
  const known = (root: string, branch: string) =>
    all.some((t) =>
      works
        .get(t.id)!
        .some(
          (work) =>
            work.names.includes(branch) &&
            (guessed(t) || listings.some((l) => l.r.id === work.repo?.id && l.root === root)),
        ),
    )
  const untracked = listings.flatMap(({ r, root, worktrees }) =>
    worktrees
      .slice(1)
      .filter(
        (tree) =>
          !(tree.branch && known(root, tree.branch)) && !registered(tree) && !claimed.get(tree)?.length,
      )
      .map((tree) => ({ projectId, repo: r.name, path: tree.path, branch: tree.branch, head: tree.head })),
  )

  const branches = leftovers.flatMap((t) => t.branches)
  return {
    tickets: leftovers,
    untracked,
    repos: listings.map(({ r, error, github }) => ({
      id: r.id,
      projectId,
      name: r.name,
      path: r.repoPath,
      error,
      github,
    })),
    deleteOff: off,
    stopped: stopsOf(projectId, new Set(leftovers.map((t) => t.id))),
    counts: {
      tickets: leftovers.length,
      workspaces: leftovers.reduce((n, t) => n + t.workspaces.length, 0),
      previews: leftovers.reduce((n, t) => n + t.previews.length, 0),
      worktrees: branches.reduce((n, b) => n + b.worktrees.filter((w) => !w.main).length, 0),
      branches: branches.filter((b) => b.local).length,
      remote: branches.filter((b) => b.remote).length,
    },
  }
}
