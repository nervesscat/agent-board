import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { isClosed } from '#/lib/stages'
import {
  aheadBehind,
  aheadBehindOf,
  fetchOrigin,
  listRefs,
  listWorktrees,
  mergedInto,
  mergedIntoOf,
  notOnOrigin,
  notOnOriginOf,
  type Refs,
  type Worktree,
} from './git'
import { reconcileProject } from './autoPhases'
import { limit } from './bounded'
import { getProject } from './projects'
import { recheckMovedPrs } from './prs'
import { noteOriginRefs } from './pushedToday'
import { listRepos } from './repos'
import { type CombinedHead, forEachProject, type Picked } from './scope'
import { kindOf, listStages } from './stages'

/**
 * Whether a branch is on origin, read from the checkout's copy of origin's branches. That copy is only
 * as fresh as its last fetch, so each repo is fetched in the background at most every few minutes
 * (never while a request waits on it), and on demand. The board pushes nothing but the origin
 * deletions the human confirms on the Cleanup page (`cleanupActions.ts`).
 *
 * - `pushed`: origin has the branch and every commit of it (origin may be ahead: `behind`);
 * - `ahead`: the local branch has `ahead` commits origin's lacks;
 * - `local-only`: origin has no such branch; `ahead` commits of it are on no origin branch at all;
 * - `merged`: origin has no such branch (GitHub deletes it once its PR is merged) and it was merged
 *   into origin's copy of its base, `into`;
 * - `remote-only`: only origin has it (no local branch, e.g. after cleanup);
 * - `none`: no branch given, or it exists nowhere.
 */
export type PushState = 'pushed' | 'ahead' | 'local-only' | 'merged' | 'remote-only' | 'none'

export interface Push {
  state: PushState
  ahead: number
  behind: number
  /** The base it was merged into: only on `merged`. */
  into?: string
  /** When origin's branches were last fetched into the checkout; null when that is not known. */
  checkedAt: string | null
  /** Set when git could not tell (the refs could not be listed, or a count failed): `none` is no answer. */
  unknown?: true
}

export const NO_PUSH: Push = { state: 'none', ahead: 0, behind: 0, checkedAt: null }
/** What git could not answer: reads show it as no branch, the automatic phases leave it be. */
const UNKNOWN_PUSH: Push = { ...NO_PUSH, unknown: true }

/** At most one background fetch per repo this often. */
export const FETCH_EVERY = 5 * 60_000
const FETCH_TIMEOUT = 60_000
/** The refs and worktrees are read again at most this often (a fetch reads them afresh). */
const REFS_TTL = 3_000

/**
 * A listing of the checkout, shared by every read within `REFS_TTL` of when it started. Null when git
 * could not list it: that is not kept, the next read asks git again.
 */
function windowed<T>(list: () => Promise<T>) {
  let kept: { at: number; value: Promise<T | null> } | null = null
  return {
    read(): Promise<T | null> {
      if (kept && Date.now() - kept.at <= REFS_TTL) return kept.value
      const entry = {
        at: Date.now(),
        value: list().catch(() => {
          if (kept === entry) kept = null
          return null
        }),
      }
      kept = entry
      return entry.value
    },
    drop() {
      kept = null
    },
  }
}

interface RepoState {
  /** When the board last started a fetch, whatever came of it. */
  triedAt: number
  /** When a fetch by the board last succeeded. */
  fetchedAt: number | null
  fetching: Promise<void> | null
  error: string | null
  refs: ReturnType<typeof windowed<Refs>>
  worktrees: ReturnType<typeof windowed<Worktree[]>>
}

/** Told of every fresh listing of a checkout's branches, so what depends on them can follow them. */
type RefsListener = (repoPath: string, refs: Refs) => void
const refsListeners: RefsListener[] = []

/** Registers `fn` to be called after each fresh listing of a repo's refs (never for one kept from before). */
export function onRefsListed(fn: RefsListener) {
  refsListeners.push(fn)
}

const repos = new Map<string, RepoState>()
/** Ahead/behind per pair of shas (and commits on no origin branch per sha): they never change. */
const counts = new Map<string, Promise<[number, number]>>()
/** Whether a sha was merged into a base's sha: never changes either. */
const merges = new Map<string, Promise<boolean>>()

function repoState(repoPath: string): RepoState {
  let s = repos.get(repoPath)
  if (!s)
    repos.set(
      repoPath,
      (s = {
        triedAt: 0,
        fetchedAt: null,
        fetching: null,
        error: null,
        // Each fresh listing also records how origin's branches moved since the last (pushed today), and
        // has the PRs on a branch that moved asked about again (their merge state may have changed); a
        // failure there is logged and never costs the push states. Whether the board's fetch had
        // succeeded before the listing began says whether a listing without origin's branches is
        // origin's (noteOriginRefs).
        refs: windowed(() => {
          const fetched = repos.get(repoPath)?.fetchedAt != null
          return listRefs(repoPath).then((refs) => {
            try {
              recheckMovedPrs(noteOriginRefs(repoPath, refs, new Date(), { fetched }))
            } catch (err) {
              console.error(`recording origin's branches of ${repoPath} failed:`, err)
            }
            for (const fn of refsListeners) {
              try {
                fn(repoPath, refs)
              } catch (err) {
                console.error(`following the branches of ${repoPath} failed:`, err)
              }
            }
            return refs
          })
        }),
        worktrees: windowed(() => listWorktrees(repoPath)),
      }),
    )
  return s
}

/** origin's URL in this checkout, read a minute at a time: a fetch writes the URL it read from, not the remote's name. */
const originUrls = new Map<string, { url: string | null; at: number }>()
function originUrlOf(repoPath: string): string | null {
  const hit = originUrls.get(repoPath)
  if (hit && Date.now() - hit.at < 60_000) return hit.url
  let url: string | null = null
  try {
    url =
      execFileSync('git', ['-C', repoPath, 'remote', 'get-url', 'origin'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
  } catch {
    url = null
  }
  originUrls.set(repoPath, { url, at: Date.now() })
  return url
}

/**
 * The last fetch of origin (a `git fetch` or `git pull` of it by hand too), from FETCH_HEAD in the checkout.
 * A fetch of another remote writes the same file, so only one that read origin's URL counts. A failed
 * fetch leaves it empty, so an empty one says nothing.
 */
function fetchHeadTime(repoPath: string): number | null {
  try {
    const file = path.join(repoPath, '.git', 'FETCH_HEAD')
    const st = fs.statSync(file)
    if (!st.size) return null
    // git writes the URL without a user or password, a trailing slash or `.git`: `of /x/origin` for
    // `/x/origin.git`, `of host:path` for `git@host:path`, `of ssh://host/path` for `ssh://git@host/path`.
    const url = originUrlOf(repoPath)
    if (!url) return null
    const origin = url
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, '$1')
      .replace(/^[^/:@]+@(?=[^/:]+:)/, '')
      .replace(/\/+$/, '')
      .replace(/\/?\.git$/, '')
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    return lines.some((l) => l.endsWith(` of ${origin}`)) ? st.mtimeMs : null
  } catch {
    return null
  }
}

function lastFetch(repoPath: string): number | null {
  const ours = repoState(repoPath).fetchedAt
  const any = fetchHeadTime(repoPath)
  return ours === null ? any : any === null ? ours : Math.max(ours, any)
}

/** Fetches at once, however many checkouts are due: a read of every project asks for all of them together. */
const fetches = limit(4)

/**
 * Fetches origin into the checkout unless it was fetched less than `FETCH_EVERY` ago (`force` skips
 * that check). A fetch already running is joined instead of started again. Returns null when it
 * skipped; the promise settles once a fetch that succeeded has been listed, and never rejects (a
 * failure is kept as the repo's `error`).
 */
export function fetchRepo(repoPath: string, opts: { force?: boolean } = {}): Promise<void> | null {
  const s = repoState(repoPath)
  if (s.fetching) return s.fetching
  const last = Math.max(s.triedAt, lastFetch(repoPath) ?? 0)
  if (!opts.force && Date.now() - last < FETCH_EVERY) return null
  s.triedAt = Date.now()
  s.fetching = fetches(() => fetchOrigin(repoPath, FETCH_TIMEOUT))
    .then(
      () => {
        s.fetchedAt = Date.now()
        s.error = null
        return true
      },
      (err: unknown) => {
        s.error = fetchError(err)
        return false
      },
    )
    .then(async (fetched) => {
      s.refs.drop()
      s.worktrees.drop()
      // A fetch that succeeded is itself a look at origin: the checkout is listed at once, so a push
      // made right after it is a move from what the fetch found (an empty origin's first push too),
      // not the baseline of whichever read lists next. That listing is not kept: one made before a
      // change in the checkout (a push from it) would hide it from a read that waited for the fetch.
      if (!fetched) return
      await s.refs.read()
      s.refs.drop()
    })
    .finally(() => {
      s.fetching = null
    })
  return s.fetching
}

/** git's own last word on why a fetch failed (the first line is the command), or the timeout. */
function fetchError(err: unknown): string {
  const e = err as { killed?: boolean; stderr?: string; message?: string }
  if (e.killed) return `git fetch gave up after ${FETCH_TIMEOUT / 1000} s`
  const said = (e.stderr || e.message || String(err)).trim().split('\n').filter(Boolean)
  return said.at(-1) ?? 'git fetch failed'
}

/** Whether origin was fetched into the checkout lately, and how the board's last try went. */
export function fetchStatus(repoPath: string) {
  const s = repoState(repoPath)
  const last = lastFetch(repoPath)
  return {
    checkedAt: last === null ? null : new Date(last).toISOString(),
    fetching: s.fetching !== null,
    error: s.error,
  }
}

/** The checkout's branches and origin's, read again at most every few seconds and after a fetch. */
export const readRefs = (repoPath: string) => repoState(repoPath).refs.read()

/** The checkout's worktrees, kept as long as its refs are. */
export const readWorktrees = (repoPath: string) => repoState(repoPath).worktrees.read()

/** The board changed the checkout itself (a Cleanup action): the next read lists it afresh. */
export function dropListings(repoPath: string) {
  const s = repoState(repoPath)
  s.refs.drop()
  s.worktrees.drop()
}

function memo<T>(cache: Map<string, Promise<T>>, key: string, work: () => Promise<T>) {
  if (!cache.has(key)) {
    // Shas are forever, but branches move: keep the memo from growing without end. The one longest not asked
    // for goes, not all of them: a count for many branches that is still being read would be forgotten, and
    // asked for one by one.
    if (cache.size > 5000) cache.delete(cache.keys().next().value!)
    cache.set(
      key,
      work().catch((err: unknown) => {
        cache.delete(key)
        throw err
      }),
    )
  }
  const kept = cache.get(key)!
  // Asked for again, it goes last: a branch every poll still asks for is not the next to go.
  cache.delete(key)
  cache.set(key, kept)
  return kept
}

/**
 * The push state of each branch in one checkout: one `for-each-ref` for all of them (cached a few
 * seconds), then one count for all the branches whose local and origin shas differ (`countDiffering`) and
 * one for all those origin lacks (`countLocalOnly`), each kept for the shas it was made for.
 * `bases` gives a branch's base (its ticket's): a branch gone from origin that was merged into
 * origin's copy of it is `merged`. Starts a background fetch when origin's copy is stale; never waits
 * for it.
 */
export async function pushStates(
  repoPath: string,
  branches: string[],
  bases: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, Push>> {
  const names = [...new Set(branches)]
  const states = await readPushes(
    repoPath,
    names.map((branch) => ({ branch, base: bases.get(branch) })),
  )
  return new Map(names.map((branch, i) => [branch, states[i]!]))
}

/**
 * The push state of each ticket's branch as its own base reads it, by ticket. A branch can serve tickets on
 * other bases (a lane on its ticket's branch), and merged is judged against each one's; git is still asked
 * once for all of them, however many bases there are.
 */
export async function ticketPushes(
  repoPath: string,
  tickets: Pick<schema.Ticket, 'id' | 'branch' | 'baseBranch'>[],
): Promise<Map<number, Push>> {
  const states = await readPushes(
    repoPath,
    tickets.map((t) => ({ branch: t.branch, base: t.baseBranch })),
  )
  return new Map(tickets.map((t, i) => [t.id, states[i]!]))
}

/** A branch, and the base merged is judged against. */
type OnBase = { branch: string; base: string | undefined }

/** The state of each of `asked`, in its order. */
async function readPushes(repoPath: string, asked: OnBase[]): Promise<Push[]> {
  fetchRepo(repoPath)
  const refs = await readRefs(repoPath)
  const { checkedAt } = fetchStatus(repoPath)
  if (refs)
    countDiffering(
      repoPath,
      asked.map((a) => a.branch),
      refs,
    )
  const unknown = refs ? await countLocalOnly(repoPath, asked, refs) : null
  return Promise.all(
    asked.map(async ({ branch, base }) =>
      !branch ? NO_PUSH : refs ? pushOf(repoPath, branch, base, refs, checkedAt, unknown!) : UNKNOWN_PUSH,
    ),
  )
}

/**
 * Starts the count `pushOf` asks of each branch origin has at another commit, for all of them together
 * where it is not kept yet. Kept while it is read, as in `countLocalOnly`; when git fails it, each pair is
 * asked for alone.
 */
function countDiffering(repoPath: string, branches: string[], refs: Refs) {
  const pairs = new Map<string, [string, string]>()
  for (const branch of branches) {
    const local = refs.local.get(branch)
    const remote = refs.remote.get(branch)
    const key = `${local}...${remote}`
    if (local && remote && local !== remote && !counts.has(key)) pairs.set(key, [local, remote])
  }
  if (pairs.size < 2) return
  const reading = aheadBehindOf(repoPath, [...pairs.values()]).catch(() => null)
  for (const [key, [local, remote]] of pairs)
    memo(counts, key, async () => (await reading)?.get(key) ?? aheadBehind(repoPath, local, remote)).catch(
      // Told by `pushOf`, which reads it.
      () => {},
    )
}

/**
 * What `pushOf` asks of each branch origin lacks, worked out for all of them together where it is not
 * kept yet: one read of git for their commits on no origin branch, two per base for the merged ones,
 * instead of up to three per branch (again for each of them whenever the base moves). A read is kept while it
 * runs, so a call that comes meanwhile waits for it instead of reading again; when git fails it, each branch
 * is asked for alone. Answers the commits git could not count either way, so nobody asks for them again.
 */
async function countLocalOnly(repoPath: string, asked: OnBase[], refs: Refs): Promise<Set<string>> {
  const localOnly = asked.filter((a) => refs.local.has(a.branch) && !refs.remote.has(a.branch))
  const shaOf = (branch: string) => refs.local.get(branch)!
  const shas = [...new Set(localOnly.map((a) => shaOf(a.branch)))]
  const uncounted = shas.filter((sha) => !counts.has(sha))
  if (uncounted.length > 1) {
    const reading = notOnOriginOf(repoPath, uncounted).catch(() => null)
    for (const sha of uncounted)
      memo(counts, sha, async () => {
        const all = await reading
        // git could not read one of them: each is asked for alone, and only the bad ones fail.
        return [all?.get(sha) ?? (await notOnOrigin(repoPath, sha)), 0]
      }).catch(() => {})
  }
  const unknown = new Set<string>()
  await Promise.all(shas.map((sha) => counts.get(sha)?.catch(() => unknown.add(sha))))
  const byBase = new Map<string, Set<string>>()
  for (const { branch, base } of localOnly) {
    const onBase = base && base !== branch ? refs.remote.get(base) : undefined
    if (!onBase || merges.has(`${shaOf(branch)}>${onBase}`)) continue
    const counted = await counts.get(shaOf(branch))?.catch(() => null)
    if (counted?.[0] === 0) byBase.set(onBase, (byBase.get(onBase) ?? new Set()).add(shaOf(branch)))
  }
  for (const [onBase, shas] of byBase) {
    if (shas.size < 2) continue
    const all = mergedIntoOf(repoPath, [...shas], onBase).catch(() => new Map<string, boolean>())
    for (const sha of shas)
      memo(
        merges,
        `${sha}>${onBase}`,
        async () => (await all).get(sha) ?? (await mergedInto(repoPath, sha, onBase)),
      ).catch(() => {})
  }
  return unknown
}

async function pushOf(
  repoPath: string,
  branch: string,
  base: string | undefined,
  refs: Refs,
  checkedAt: string | null,
  unknown: ReadonlySet<string>,
): Promise<Push> {
  const local = refs.local.get(branch)
  const remote = refs.remote.get(branch)
  const at = { checkedAt }
  try {
    if (local && remote) {
      if (local === remote) return { state: 'pushed', ahead: 0, behind: 0, ...at }
      const [ahead, behind] = await memo(counts, `${local}...${remote}`, () =>
        aheadBehind(repoPath, local, remote),
      )
      return { state: ahead ? 'ahead' : 'pushed', ahead, behind, ...at }
    }
    if (local) {
      if (unknown.has(local)) return { ...UNKNOWN_PUSH, ...at }
      const [ahead] = await memo(counts, local, async () => [await notOnOrigin(repoPath, local), 0])
      // Every commit is on origin somewhere: perhaps in its base, its PR merged and the branch deleted.
      const onBase = base && base !== branch ? refs.remote.get(base) : undefined
      if (!ahead && onBase) {
        const merged = await memo(merges, `${local}>${onBase}`, () =>
          mergedInto(repoPath, local, `refs/remotes/origin/${base}`),
        )
        if (merged) return { state: 'merged', ahead: 0, behind: 0, into: base, ...at }
      }
      return { state: 'local-only', ahead, behind: 0, ...at }
    }
  } catch {
    return { ...UNKNOWN_PUSH, ...at }
  }
  if (remote) return { state: 'remote-only', ahead: 0, behind: 0, ...at }
  return { ...NO_PUSH, ...at }
}

/**
 * Not pushed: the human should hear about these (a merged branch is not one of them, and a local branch with no
 * commit that no origin branch has, a fresh one, has nothing to lose).
 */
export const unpushed = (p: Pick<Push, 'state' | 'ahead'>) =>
  (p.state === 'ahead' || p.state === 'local-only') && p.ahead > 0

export interface ProjectPush {
  /** Each repo of the project: when origin was last fetched into it, and the board's last try. */
  repos: {
    id: number
    projectId: number
    name: string
    checkedAt: string | null
    fetching: boolean
    error: string | null
  }[]
  /** Every ticket and lane with a branch that is still in work (not done, cancelled or archived). */
  tickets: { id: number; projectId: number; repoId: number | null; branch: string; push: Push }[]
}

/**
 * The push state of every branch the project's tickets in work hold: one batch of git per repo, so a
 * board can colour all its cards with one request.
 */
export async function projectPush(projectId: number): Promise<ProjectPush> {
  getProject(projectId)
  const stages = listStages(projectId)
  const list = listRepos(projectId)
  const byId = new Map(list.map((r) => [r.id, r]))
  const tickets = db
    .select()
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, projectId))
    .all()
    .filter((t) => t.branch && !t.archivedAt && !isClosed(kindOf(stages, t.status)))
    .map((t) => ({ t, repo: (t.repoId ? byId.get(t.repoId) : list[0]) ?? null }))
  const states = new Map(
    await Promise.all(
      list.map(async (r) => {
        const mine = tickets.filter(({ repo }) => repo?.id === r.id).map(({ t }) => t)
        return [r.id, await ticketPushes(r.repoPath, mine)] as const
      }),
    ),
  )
  const rows = tickets.map(({ t, repo }) => ({
    id: t.id,
    projectId,
    repoId: repo?.id ?? null,
    branch: t.branch,
    push: (repo && states.get(repo.id)?.get(t.id)) ?? NO_PUSH,
  }))
  // The board's poll of its cards: the automatic phases of these tickets follow what it just read.
  await reconcileProject(projectId, {
    only: rows.map((r) => r.id),
    pushes: new Map(rows.filter((r) => r.repoId !== null).map((r) => [r.id, r.push])),
  }).catch((err: unknown) =>
    console.error(`ticking the automatic phases of project ${projectId} failed:`, err),
  )
  return {
    repos: list.map((r) => ({ id: r.id, projectId, name: r.name, ...fetchStatus(r.repoPath) })),
    tickets: rows,
  }
}

/** Reads of several projects' branches: this many projects at once. */
const pushReads = limit(4)

/** `projectPush` over several projects: one that cannot be read is named, and the others' cards are coloured. */
export async function combinedPush({ projects, leftOut }: Picked): Promise<ProjectPush & CombinedHead> {
  const { done, errors } = await forEachProject(projects, pushReads, (p) => projectPush(p.id))
  return {
    repos: done.flatMap((d) => d.value.repos),
    tickets: done.flatMap((d) => d.value.tickets),
    projects,
    leftOut,
    errors,
  }
}

/** Fetches every repo of the project now (waiting for it), then answers as `projectPush`. */
export async function refreshProjectPush(projectId: number): Promise<ProjectPush> {
  getProject(projectId)
  await Promise.all(listRepos(projectId).map((r) => fetchRepo(r.repoPath, { force: true })))
  return projectPush(projectId)
}
