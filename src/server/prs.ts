import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm'

import { db, schema } from '#/db'
import type { PrCheck } from '#/lib/constants'
import { isClosed } from '#/lib/stages'
import { logActivity } from './activity'
import {
  currentGithubLogin,
  githubRepoNow,
  listMyPrs,
  mergeConflicts,
  originUrl,
  prMerged,
  prStateOf,
  repoNameWithOwner,
  type GhCheck,
  type GhPr,
  type MyGhPr,
} from './git'
import { reconcileProject } from './autoPhases'
import { limit } from './bounded'
import { toolProblem } from './hostTools'
import { HttpError, notFound } from './http'
import { forgetPreview, hasPreviews, stopPreviewsFor } from './managedPreview'
import { moduleOn } from './modules'
import { getProject } from './projects'
import { fetchStatus } from './push'
import {
  featureTicketsOf,
  hasOwnTicket,
  movePrTicket,
  openPrTickets,
  prTicketOf,
  reopenPrTicket,
  repoRowsOf,
  type PrTicketStatus,
} from './prTickets'
import { getRepo, githubNameOf, listRepos, ticketRepo } from './repos'
import { isSameCommit, roundsOf } from './reviews'
import { byProject, type Combined, forEachProject, idsIn, type Picked, stillThere } from './scope'
import { deleteThreadsOf } from './threadRemoval'
import { ticketRepoList, ticketRepoRows } from './ticketRepos'
import { prTicketFilesOf, removeFilesOf } from './unattached'
import { kindOf, listStages, stagesOfProjects } from './stages'
import { noteBoardEvent } from './workTimeline'
import { escapeMarkdown } from '#/lib/markdownPlain'

export type PrStatus = 'pending' | 'reviewed' | 'on_hold' | 'done'
export type ReviewStage = schema.Pr['reviewStage']

/** A merged PR is done, held or not; otherwise a hold wins over where its reviews stand. */
export function prStatus(pr: Pick<schema.Pr, 'mergedAt' | 'hold' | 'reviewStage'>): PrStatus {
  if (pr.mergedAt) return 'done'
  if (pr.hold) return 'on_hold'
  return pr.reviewStage
}

export type PrWaitingOn = schema.Pr['waitingOn']

/**
 * Which side of the queue a PR is on, by its author on GitHub: one I opened (agents' PRs too, since
 * they push with my account) waits on others' reviews; anyone else's waits on mine.
 */
export function prWaitingOn(pr: Pick<GhPr, 'author'>, me: string | null): PrWaitingOn {
  return pr.author.login === me ? 'others' : 'me'
}

type GhReview = GhPr['reviews'][number]

const VERDICTS = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'])

/**
 * Each reviewer's standing verdict: their latest approval, request for changes or comment, except
 * that a comment after an approval (a reply in a thread) leaves the approval standing. Unsent and
 * dismissed reviews do not count.
 */
export function standingVerdicts(reviews: GhReview[]): Map<string, GhReview> {
  const verdicts = new Map<string, GhReview>()
  const sent = reviews
    .filter((r) => VERDICTS.has(r.state))
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
  for (const r of sent) {
    if (r.state === 'COMMENTED' && verdicts.get(r.author.login)?.state === 'APPROVED') continue
    verdicts.set(r.author.login, r)
  }
  return verdicts
}

type StageInputs = Pick<GhPr, 'author' | 'reviews' | 'reviewRequests' | 'headRefOid' | 'reviewDecision'>

/**
 * Comments or requested changes that still stand: not addressed since, by a push past the commit
 * they were left on or by asking that reviewer for a review again. A review GitHub gives without its
 * commit is addressed by the second alone.
 */
function unaddressed(pr: StageInputs, v: GhReview) {
  if (v.state === 'APPROVED') return false
  const pushedSince = !!v.commit?.oid && v.commit.oid !== pr.headRefOid
  return !pushedSince && !pr.reviewRequests.some((r) => r.login === v.author.login)
}

/**
 * Where an open PR's reviews stand. Someone else's PR, by my reviews alone: approved by me is
 * reviewed, my comments not yet addressed put it on hold, anything else is pending. One of mine, by
 * everyone else's: comments not yet addressed put it on hold; GitHub's approval, or every reviewer
 * approving with no review still asked for, is reviewed; anything else is pending.
 */
export function reviewStage(pr: StageInputs, me: string | null): ReviewStage {
  const verdicts = standingVerdicts(pr.reviews)
  if (prWaitingOn(pr, me) === 'me') {
    const mine = me === null ? undefined : verdicts.get(me)
    if (!mine) return 'pending'
    if (mine.state === 'APPROVED') return 'reviewed'
    return unaddressed(pr, mine) ? 'on_hold' : 'pending'
  }
  const others = [...verdicts.values()].filter((v) => v.author.login !== pr.author.login)
  if (others.some((v) => unaddressed(pr, v))) return 'on_hold'
  if (pr.reviewDecision === 'APPROVED') return 'reviewed'
  const approved = others.length > 0 && others.every((v) => v.state === 'APPROVED')
  return approved && !pr.reviewRequests.length ? 'reviewed' : 'pending'
}

/** Whether GitHub would merge it now; `checking` while GitHub is still working it out after a push. */
export type MergeState = 'clean' | 'conflicts' | 'behind' | 'blocked' | 'checking'

export function mergeState(pr: Pick<schema.Pr, 'mergeable' | 'mergeStateStatus'>): MergeState {
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return 'conflicts'
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeStateStatus === 'UNKNOWN') return 'checking'
  if (pr.mergeStateStatus === 'BEHIND') return 'behind'
  // Branch protection: a required review or check is missing.
  if (pr.mergeStateStatus === 'BLOCKED') return 'blocked'
  return 'clean'
}

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

function checkState(c: GhCheck): PrCheck['state'] {
  const s = c.__typename === 'CheckRun' ? (c.status === 'COMPLETED' ? c.conclusion : c.status) : c.state
  if (s === 'SUCCESS') return 'pass'
  if (s === 'SKIPPED' || s === 'NEUTRAL') return 'skipped'
  return FAILED.has(s) ? 'fail' : 'pending'
}

/** The head commit's checks, one per name: a re-run lists a check again, and its latest start wins. */
export function prChecks(rollup: GhCheck[] | null): PrCheck[] {
  const latest = new Map<string, GhCheck>()
  for (const c of rollup ?? []) {
    const key = c.__typename === 'CheckRun' ? `run:${c.workflowName ?? ''}/${c.name}` : `status:${c.context}`
    const before = latest.get(key)
    if (!before || (c.startedAt ?? '') >= (before.startedAt ?? '')) latest.set(key, c)
  }
  return [...latest.values()].map((c) =>
    c.__typename === 'CheckRun'
      ? { name: c.name, state: checkState(c), url: c.detailsUrl || null }
      : { name: c.context, state: checkState(c), url: c.targetUrl || null },
  )
}

/** CI at a glance: any failed check fails it, then any still running keeps it pending. */
export type CiState = 'passing' | 'failing' | 'pending' | 'none'

export function ciState(checks: PrCheck[]): CiState {
  if (checks.some((c) => c.state === 'fail')) return 'failing'
  if (checks.some((c) => c.state === 'pending')) return 'pending'
  return checks.some((c) => c.state === 'pass') ? 'passing' : 'none'
}

const LOCAL_GREEN = /^\s*CI run locally:\s*green\b/i
const HEX = /\b[0-9a-f]{7,40}\b/gi

/**
 * The PR's head as a "CI run locally: green" comment names it, or null: a comment whose first line
 * says so and that names a 7 to 40 character prefix of `headSha` (any author: agents comment with the
 * human's account). A comment without a SHA, or naming another commit, does not count: CI ran on what
 * it names, and a push past it needs a new run. While GitHub's own checks do not run, this is how a PR
 * shows green.
 */
export function localGreenSha(comments: Pick<GhPr['comments'][number], 'body'>[], headSha: string) {
  const head = headSha.toLowerCase()
  const named = comments.some(
    (c) =>
      LOCAL_GREEN.test(c.body.split('\n', 1)[0]!) &&
      [...c.body.matchAll(HEX)].some((m) => head.startsWith(m[0].toLowerCase())),
  )
  return named && head ? headSha : null
}

/** CI green on the PR's head: its checks pass, or a "CI run locally: green" comment names the head. */
export const ciGreen = (pr: Pick<schema.Pr, 'checks' | 'headSha' | 'localCiSha'>) =>
  ciState(pr.checks) === 'passing' || (pr.localCiSha !== null && pr.localCiSha === pr.headSha)

/** Where a PR's merge state came from, so a reader can tell how much to trust it. */
export interface MergeCheck {
  /**
   * `local`: merged here, the PR's head into origin's base as the board last saw it, in the repo's
   * checkout (no GitHub call); `github`: GitHub's word as of the last refresh.
   */
  source: 'local' | 'github'
  /** `local`: when origin was last fetched into the checkout; `github`: the refresh that brought it. */
  at: string | null
  /** The base branch, on origin. */
  base: string
  /** The board saw origin's base move after GitHub gave its word: `checking` until asked again. */
  outdated: boolean
}

export interface Merge {
  merge: MergeState
  mergeCheck: MergeCheck
}

type MergeRow = Pick<
  schema.Pr,
  'repoId' | 'open' | 'baseRef' | 'headSha' | 'mergeable' | 'mergeStateStatus' | 'fetchedAt'
>

/** Origin's branch as the board last saw it: its sha, and when the board first saw it there. */
const originRef = (repoId: number | null, ref: string) =>
  repoId === null
    ? undefined
    : db
        .select()
        .from(schema.originRefs)
        .where(and(eq(schema.originRefs.repoId, repoId), eq(schema.originRefs.ref, ref)))
        .get()

/**
 * Whether the board saw origin's branch move after `since`. Only a recorded move counts: a first look
 * at a repo (a new one, or one pointed at another checkout) notes where the branch is without it
 * having moved.
 */
const movedSince = (repoId: number, ref: string, since: string) =>
  !!db
    .select({ id: schema.originRefMoves.id })
    .from(schema.originRefMoves)
    .where(
      and(
        eq(schema.originRefMoves.repoId, repoId),
        eq(schema.originRefMoves.ref, ref),
        gt(schema.originRefMoves.seenAt, since),
      ),
    )
    .get()

/**
 * GitHub's word on an open PR, unless the board saw origin's base move after it was given: that word
 * is about an older base, so the PR is `checking` until a refresh brings a new one.
 */
function githubMerge(pr: MergeRow): Merge {
  const outdated = pr.open && pr.repoId !== null && movedSince(pr.repoId, pr.baseRef, pr.fetchedAt)
  return {
    merge: outdated ? 'checking' : mergeState(pr),
    mergeCheck: { source: 'github', at: pr.fetchedAt, base: pr.baseRef, outdated },
  }
}

/**
 * Local merges per checkout, base sha and head sha: shas never change, so neither does a verdict. One
 * git could not give (a commit missing here) is tried again once origin was fetched again.
 */
const localChecks = new Map<
  string,
  { fetchedAt: string | null; known: boolean; conflicts: Promise<boolean | null> }
>()

function localConflicts(repoPath: string, base: string, head: string, fetchedAt: string | null) {
  const key = `${repoPath}\n${base}\n${head}`
  const kept = localChecks.get(key)
  if (kept && (kept.known || kept.fetchedAt === fetchedAt)) return kept.conflicts
  // Keep the memo from growing without end, as push's are.
  if (localChecks.size > 5000) localChecks.clear()
  const entry = {
    fetchedAt,
    known: false,
    conflicts: mergeConflicts(repoPath, base, head).then((c) => {
      entry.known = c !== null
      return c
    }),
  }
  localChecks.set(key, entry)
  return entry.conflicts
}

/**
 * The merge state the queue and a ticket show of a PR. An open one is first merged here, its head into
 * origin's base as the board last saw it, in the repo's checkout (no GitHub call), so a base that moved
 * on origin since GitHub was asked shows at the next fetch:
 * - conflicts here are conflicts, whatever GitHub said;
 * - a clean merge here is clean, unless GitHub, asked since the board last saw the base move, says it
 *   conflicts, is behind or is blocked (branch protection is GitHub's call);
 * - without a verdict here (a fork's head is not in the checkout, git failed), GitHub's word, as
 *   `githubMerge` reads it.
 */
async function prMerge(pr: MergeRow, repo: schema.Repo | undefined): Promise<Merge> {
  const base = pr.open && repo ? originRef(repo.id, pr.baseRef) : undefined
  const github = githubMerge(pr)
  if (!repo || !base) return github
  const { checkedAt } = fetchStatus(repo.repoPath)
  const conflicts = await localConflicts(repo.repoPath, base.sha, pr.headSha, checkedAt)
  if (conflicts === null) return github
  const local: MergeCheck = {
    source: 'local',
    at: checkedAt ?? base.seenAt,
    base: pr.baseRef,
    outdated: false,
  }
  if (conflicts) return { merge: 'conflicts', mergeCheck: local }
  const said = mergeState(pr)
  if (!github.mergeCheck.outdated && (said === 'conflicts' || said === 'behind' || said === 'blocked'))
    return github
  return { merge: 'clean', mergeCheck: local }
}

/** What the queue and a ticket's PR show of a stored PR's state on GitHub, with its merge state. */
const prState = (pr: schema.Pr, merge: Merge) => ({
  waitingOn: pr.waitingOn,
  isDraft: pr.isDraft,
  reviewDecision: pr.reviewDecision,
  ...merge,
  ci: ciState(pr.checks),
  checks: pr.checks,
})

const REFRESH_MS = 5 * 60_000
const lastRefresh = new Map<number, number>()
/** Per project: why its last refresh failed outright (every repo failed), until a later one succeeds. */
const refreshFailures = new Map<number, { message: string; at: string }>()

/**
 * The projects whose last PR refresh failed, with why: what the alerts say of GitHub access. A project
 * that is gone no longer has a refresh to succeed, so its entry is dropped here.
 */
export function prRefreshFailures() {
  for (const projectId of refreshFailures.keys())
    try {
      getProject(projectId)
    } catch {
      refreshFailures.delete(projectId)
    }
  // A project hiding the PR queue does not raise the board-wide GitHub alert for its own failed refresh.
  return [...refreshFailures].flatMap(([projectId, f]) => {
    try {
      if (!moduleOn(projectId, 'nav.prs')) return []
    } catch {
      return []
    }
    return [{ projectId, message: f.message, at: f.at }]
  })
}
/** Per project: why its last refresh failed, whatever failed in it, until a later one succeeds. */
const refreshErrors = new Map<number, string>()
/** The repos whose PRs a refresh read from GitHub since the board started. */
const refreshedRepos = new Set<number>()
/** Per project: the last refresh queued, which never rejects, so the next one can wait on it. */
const refreshing = new Map<number, Promise<void>>()
/** Per project: the refresh waiting behind the running one, not started yet, which later requests join. */
const queued = new Map<number, Promise<void>>()

/** Whether the PR queue shows for the project; a project that is gone reads as off (a timer after its delete). */
const prQueueOn = (projectId: number): boolean => {
  try {
    return moduleOn(projectId, 'nav.prs')
  } catch {
    return false
  }
}

/**
 * Refreshes the project's queue once its previous refresh has finished, whether that succeeded or threw. Two
 * refreshes of one project never overlap, so one's reads and writes are all done before the next one starts:
 * the tickets it moves follow its own reads, and an older read cannot be written after a newer one. At most
 * one refresh waits behind the running one: a request made while one waits joins it, as it reads after them.
 * A background refresh (the default) runs nothing while the project hides the PR queue; only an explicit
 * page action (`explicit: true`: the queue opened by its link) goes ahead.
 */
export function refreshPrs(projectId: number, opts: { explicit?: boolean } = {}): Promise<void> {
  if (!opts.explicit && !prQueueOn(projectId)) return Promise.resolve()
  const waiting = queued.get(projectId)
  if (waiting) return waiting
  const run = (refreshing.get(projectId) ?? Promise.resolve()).then(() => {
    queued.delete(projectId)
    return runRefresh(projectId, opts.explicit === true)
  })
  queued.set(projectId, run)
  const settled = run.catch((err: unknown) => {
    const told = err instanceof HttpError || refreshFailures.has(projectId)
    refreshErrors.set(
      projectId,
      told && err instanceof Error ? err.message : 'internal error, see the server log',
    )
  })
  refreshing.set(projectId, settled)
  return run
}

/**
 * A repo with no GitHub name stored is asked for it again: a repo added while gh was signed out, or out of reach, has
 * none stored, and a repo with no GitHub remote is simply still without one. Stored when GitHub answers now. Undefined
 * when the repo was removed while it was asked.
 */
async function withGithubRepo(repo: schema.Repo): Promise<schema.Repo | undefined> {
  if (repo.githubRepo) return repo
  const githubRepo = await githubNameOf(repo.repoPath)
  if (!githubRepo) return repo
  return db.update(schema.repos).set({ githubRepo }).where(eq(schema.repos.id, repo.id)).returning().get()
}

/**
 * Every repo of the project, refreshed side by side; the queue is their union. A repo gh cannot see
 * (no GitHub remote) is skipped, and one failing repo does not hide the others' PRs. When every repo
 * fails because gh is missing or signed out, the error says that and the fix, not what the spawn said.
 * Then the PRs' own tickets follow, for every project, one without a GitHub repo included.
 */
async function runRefresh(projectId: number, explicit: boolean) {
  getProject(projectId)
  // The project's own refresh: nothing is asked of GitHub while it hides the PR queue.
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return
  const repos = (await Promise.all(listRepos(projectId).map(withGithubRepo))).filter(
    (r): r is schema.Repo => !!r?.githubRepo,
  )
  // Every repo's GitHub read finishes before any row is written, so a layout save hiding the page while
  // they are in flight drops the whole answer: no PR row writes, no ticket moves, no alerts.
  const fetched = await Promise.allSettled(repos.map((r) => fetchRepoPrs(r)))
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return
  const results = await Promise.allSettled(
    fetched.map((r) =>
      r.status === 'fulfilled' ? applyRepoPrs(r.value, explicit) : Promise.reject(r.reason),
    ),
  )
  const failed = results.flatMap((r, i) =>
    r.status === 'rejected' ? [{ repo: repos[i]!, err: r.reason }] : [],
  )
  for (const f of failed) console.error(`PR refresh failed for ${f.repo.name}:`, f.err)
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') refreshedRepos.add(repos[i]!.id)
  })
  if (repos.length && failed.length === repos.length) {
    const gh = toolProblem('gh', failed[0]!.err)
    const err = gh ? new HttpError(502, gh) : failed[0]!.err
    refreshFailures.set(projectId, {
      message: err instanceof Error ? err.message : String(err),
      at: new Date().toISOString(),
    })
    throw err
  }
  // Hidden while the rows were stored: the tickets their PRs belong to are not moved, and automatic
  // phases are not reconciled for a hidden page.
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return
  await syncPrTickets(
    projectId,
    results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    explicit,
  )
  // Hidden while the tickets' moves were read from GitHub: no ticket move, follow-up or phase tick.
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return
  lastRefresh.set(projectId, Date.now())
  refreshFailures.delete(projectId)
  refreshErrors.delete(projectId)
  followUnknowns(projectId)
  // A PR opened, merged or closed, CI turning green or red: the tickets' automatic phases follow.
  await reconcileProject(projectId).catch((err: unknown) =>
    console.error(`ticking the automatic phases of project ${projectId} failed:`, err),
  )
}

/**
 * Whether the board knows the PRs of a repo: a refresh read them from GitHub since the board started,
 * or the queue has rows of it from before. A repo the refresh skips (no GitHub remote) or whose own
 * read failed is not known for its project's other repos going through. Until then a PR not found is
 * not a PR missing.
 */
export const prsKnown = (repoId: number) =>
  refreshedRepos.has(repoId) ||
  !!db.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, repoId)).get()

/** The queue's rows of a repo's PRs, last updated first: what `autoPrRow` picks from. */
export const autoPrRows = (repoId: number, only?: SQL) =>
  db
    .select()
    .from(schema.prs)
    .where(and(eq(schema.prs.repoId, repoId), only))
    .orderBy(desc(schema.prs.updatedAt), desc(schema.prs.id))
    .all()

/** Merged, as the searches found it or as GitHub said when it left them. */
export const prWasMerged = (pr: Pick<schema.Pr, 'mergedAt' | 'leftAs'>) =>
  pr.mergedAt !== null || pr.leftAs === 'MERGED'

/**
 * The queue's row of the PR a ticket was opened as, for its automatic phases: the one it names with
 * `prNumber`, else on its branch, in the ticket's repo, the newest open one, else the newest that left
 * the queue after the ticket was made, merged first. Unlike `prForTicket`, a merged PR found by the
 * branch still counts, but not one from before the ticket: a branch name used again is new work. Null
 * when there is none (a `prNumber` the queue never saw included); a PR closed without merging comes
 * back as it is when named by `prNumber`, and by the branch only while GitHub has not said it closed.
 * `known` are the repo's rows (`autoPrRows`) when they were read already, for many tickets at once.
 */
export function autoPrRow(
  ticket: Pick<schema.Ticket, 'prNumber' | 'branch' | 'createdAt'>,
  repoId: number,
  known?: schema.Pr[],
) {
  const { prNumber, branch } = ticket
  if (prNumber) {
    const rows =
      known?.filter((r) => r.number === prNumber) ?? autoPrRows(repoId, eq(schema.prs.number, prNumber))
    return rows.reduce<schema.Pr | null>((first, r) => (first && first.id < r.id ? first : r), null)
  }
  if (!branch) return null
  const rows =
    known?.filter((r) => r.headRef === branch) ?? autoPrRows(repoId, eq(schema.prs.headRef, branch))
  const open = rows.find((r) => r.open)
  if (open) return open
  const made = Date.parse(ticket.createdAt)
  const since = rows.filter((r) => Date.parse(r.mergedAt ?? r.closedAt ?? r.updatedAt) >= made)
  return (
    since.find((r) => prWasMerged(r)) ??
    // Left the searches with no answer from GitHub yet: maybe merged, so not "no PR".
    since.find((r) => r.leftAs === null) ??
    null
  )
}

/** A PR's row as it is stored at this moment (the one given when it is gone). */
const storedRow = (pr: schema.Pr) => db.select().from(schema.prs).where(eq(schema.prs.id, pr.id)).get() ?? pr

/** A PR row a refresh changed: as it was stored, and as it is now. */
interface RowChange {
  repo: schema.Repo
  before: schema.Pr
  after: schema.Pr
}

/** Where a PR stands for its own ticket: its status in the queue, merged, or left the open queue. */
type QueueState = PrTicketStatus | 'left'
const queueState = (pr: Pick<schema.Pr, 'open' | 'mergedAt' | 'hold' | 'reviewStage'>): QueueState =>
  pr.mergedAt ? 'done' : pr.open ? prStatus(pr) : 'left'

/**
 * The PR tickets after a refresh. Each open PR that neither a feature ticket nor a ticket of its own covers gets
 * one, in its status's stage. A PR whose status changed moves its ticket to the stage the new status has. A PR
 * that left the open queue is asked of GitHub, when it has a ticket of its own: closed without merging is
 * cancelled and merged is done, while a PR that only left the searches keeps its stage.
 */
async function syncPrTickets(projectId: number, changes: RowChange[], explicit: boolean) {
  openPrTickets(projectId, prStatus)
  // The tickets of open PRs that a feature ticket took over, and that no feature ticket names any more, are live again.
  const stages = listStages(projectId)
  for (const t of db
    .select()
    .from(schema.tickets)
    .where(and(eq(schema.tickets.projectId, projectId), isNotNull(schema.tickets.prId)))
    .all()) {
    const pr =
      kindOf(stages, t.status) === 'cancelled'
        ? db.select().from(schema.prs).where(eq(schema.prs.id, t.prId!)).get()
        : undefined
    if (pr?.open) reopenPrTicket(pr, prStatus(pr))
  }
  const left: RowChange[] = []
  for (const c of changes) {
    const from = queueState(c.before)
    const to = queueState(c.after)
    if (from === to) {
      // A row that left earlier and GitHub only now says closed or merged still moves its ticket.
      if (to === 'left' && c.after.leftAs !== null && c.before.leftAs !== c.after.leftAs) left.push(c)
      continue
    }
    if (to === 'left') left.push(c)
    else {
      // The row as it is stored now: a hold set while this refresh was reading GitHub is what stands.
      const now = storedRow(c.after)
      const state = queueState(now)
      if (state === 'left') left.push(c)
      else movePrTicket(now, state)
    }
  }
  const asked = left.filter((c) => hasOwnTicket(c.after))
  // A row whose leftAs is already CLOSED or MERGED needs no GitHub read: move its ticket now, before a hide
  // during another row's GitHub answer can drop the rest of this pass.
  const known = asked.filter((c) => c.after.leftAs !== null)
  for (const c of known) {
    if (c.after.leftAs === 'CLOSED') movePrTicket(c.after, 'cancelled')
    else if (c.after.leftAs === 'MERGED') movePrTicket(c.after, 'done')
  }
  const waiting = asked.filter((c) => c.after.leftAs === null)
  const states = await Promise.all(
    waiting.map(async (c) => (await prStateOf(c.repo.repoPath, c.after.number))?.state ?? null),
  )
  // Hidden while GitHub answered about the PRs that left: the tickets stay as they are.
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return
  waiting.forEach((c, i) => {
    if (states[i] === 'CLOSED') movePrTicket(c.after, 'cancelled')
    else if (states[i] === 'MERGED') movePrTicket(c.after, 'done')
  })
}

/** Refreshes no request of one project waits on, or that several projects ask for together: this many at once. */
const github = limit(3)
/** Per project: how many of those refreshes are running or waiting for their turn. */
const inTurn = new Map<number, number>()

/** `refreshPrs` in its turn among the other projects'. A failure is logged and kept (`refreshErrors`), never thrown. */
async function refreshInTurn(projectId: number, opts: { explicit?: boolean } = {}) {
  inTurn.set(projectId, (inTurn.get(projectId) ?? 0) + 1)
  try {
    await github(() => refreshPrs(projectId, opts))
  } catch (err) {
    console.error(`PR refresh failed for project ${projectId}:`, err)
  } finally {
    const left = (inTurn.get(projectId) ?? 1) - 1
    if (left > 0) inTurn.set(projectId, left)
    else inTurn.delete(projectId)
  }
}

const backgroundRefresh = (projectId: number) => refreshInTurn(projectId)

/** A move of origin's branches has a project's PRs refreshed at most this often. */
const MOVE_EVERY = 60_000
/** While GitHub has not worked out whether an open PR merges, it is asked again after each of these. */
const UNKNOWN_FOLLOW_UPS = [30_000, 60_000, 120_000, 240_000]

/** Per project: when a move last had its PRs refreshed, and the refresh due when that window ends. */
const moveRefresh = new Map<number, { at: number; due: NodeJS.Timeout | null }>()
/** Per project: how many follow-ups GitHub's unknowns had since the last move, and the one due. */
const followUps = new Map<number, { step: number; due: NodeJS.Timeout | null }>()

/**
 * Called with the moves of origin's branches the board just recorded: a project with an open PR on a
 * branch that moved (its base or its head) has its PRs refreshed in the background, however recent its
 * last refresh, since GitHub's merge state of them may have changed. At most one such refresh per
 * project every `MOVE_EVERY`: a move within it gets one when it ends. A failure is logged, never thrown
 * at the read that saw the move.
 */
export function recheckMovedPrs(moves: { repoId: number; ref: string }[]) {
  if (!moves.length) return
  try {
    const open = db
      .select()
      .from(schema.prs)
      .where(
        and(inArray(schema.prs.repoId, [...new Set(moves.map((m) => m.repoId))]), eq(schema.prs.open, true)),
      )
      .all()
    const projects = new Set(
      open
        .filter((pr) =>
          moves.some((m) => m.repoId === pr.repoId && (m.ref === pr.baseRef || m.ref === pr.headRef)),
        )
        .map((pr) => pr.projectId),
    )
    for (const projectId of projects) refreshOnMove(projectId)
  } catch (err) {
    console.error('refreshing the PRs of branches that moved on origin failed:', err)
  }
}

function refreshOnMove(projectId: number) {
  const s = moveRefresh.get(projectId) ?? { at: 0, due: null }
  moveRefresh.set(projectId, s)
  if (s.due) return
  const run = () => {
    s.due = null
    s.at = Date.now()
    // A move starts the follow-ups on GitHub's unknowns over.
    stopFollowUps(projectId)
    if (!prQueueOn(projectId)) return
    void backgroundRefresh(projectId)
  }
  const wait = s.at + MOVE_EVERY - Date.now()
  if (wait <= 0) return run()
  s.due = setTimeout(run, wait)
  s.due.unref()
}

/**
 * After a refresh: while an open PR's mergeability is still unknown to GitHub (it works it out after a
 * push or a move of the base), GitHub is asked again a little later, each time later still, at most
 * `UNKNOWN_FOLLOW_UPS.length` times until the next move. Stops once no open PR is unknown.
 */
function followUnknowns(projectId: number) {
  const unknown = db
    .select({ id: schema.prs.id })
    .from(schema.prs)
    .where(
      and(
        eq(schema.prs.projectId, projectId),
        eq(schema.prs.open, true),
        eq(schema.prs.mergeable, 'UNKNOWN'),
      ),
    )
    .get()
  if (!unknown) return stopFollowUps(projectId)
  const f = followUps.get(projectId) ?? { step: 0, due: null }
  followUps.set(projectId, f)
  if (f.due || f.step >= UNKNOWN_FOLLOW_UPS.length) return
  f.due = setTimeout(() => {
    f.due = null
    // Hidden while a follow-up was due: it stops, and the next refresh after the page is shown starts
    // the follow-ups over, so nothing is asked of GitHub for a hidden page.
    if (!prQueueOn(projectId)) return stopFollowUps(projectId)
    void backgroundRefresh(projectId)
  }, UNKNOWN_FOLLOW_UPS[f.step++])
  f.due.unref()
}

function stopFollowUps(projectId: number) {
  const f = followUps.get(projectId)
  if (f?.due) clearTimeout(f.due)
  followUps.delete(projectId)
}

/** Drops every refresh due and what each throttle remembers, as a board that just started has none. */
export function resetPrRefreshes() {
  for (const s of moveRefresh.values()) if (s.due) clearTimeout(s.due)
  for (const f of followUps.values()) if (f.due) clearTimeout(f.due)
  moveRefresh.clear()
  followUps.clear()
  lastRefresh.clear()
  refreshErrors.clear()
  refreshedRepos.clear()
  refreshing.clear()
  queued.clear()
  lastTry.clear()
}

const lastTry = new Map<number, number>()

/**
 * Refresh the project's queue in the background when it is as stale as `listPrs` would refresh it,
 * for readers that answer from the stored rows at once (the summary). At most one attempt per
 * project every refresh interval, so a GitHub that keeps failing is not asked on every read.
 */
export function refreshPrsInBackground(projectId: number) {
  // Nothing is scheduled or asked of GitHub while the PR queue is hidden; showing it runs the next pass.
  if (!prQueueOn(projectId)) {
    stopFollowUps(projectId)
    return
  }
  if (dueForTry(projectId)) void backgroundRefresh(projectId)
}

/** Whether the project's queue is stale with no attempt within the interval; a yes counts as the attempt. */
function dueForTry(projectId: number): boolean {
  const now = Date.now()
  const since = Math.max(lastRefresh.get(projectId) ?? 0, lastTry.get(projectId) ?? 0)
  if (now - since <= REFRESH_MS) return false
  lastTry.set(projectId, now)
  return true
}

/** How long a merged PR stays in the queue, under Done. */
const MERGED_DAYS = 14
const mergedSince = () => new Date(Date.now() - MERGED_DAYS * 86_400_000).toISOString()

/** The repo's GitHub answer for one refresh, before any row is stored. */
interface FetchedRepoPrs {
  repo: schema.Repo
  ghPrs: MyGhPr[]
  me: string | null
  fetchedAt: string
  /** The rows stored for the repo are another GitHub repo's (`storedPrsAreAnothers`). */
  others: boolean
}

/** The host and `owner/name` of the GitHub repo a PR's URL is in; null when it is no PR's URL. */
function repoOfPrUrl(url: string) {
  const m = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)
  return m ? { host: m[1]!, slug: m[2]! } : null
}

/**
 * Whether the PRs stored for a repo are another GitHub repo's than its checkout's, so that a number names two PRs:
 * the repo was pointed elsewhere. `listed` is the repo of the PRs GitHub just listed for the checkout, when it
 * listed any. The stored PRs' own URLs say whose they are. Another name alone does not make another repo, as one
 * renamed or transferred on GitHub is the same: GitHub is asked what it calls the stored one now. Throws when that
 * cannot be known (gh signed out, or out of reach).
 */
export async function storedPrsAreAnothers(
  repo: Pick<schema.Repo, 'id' | 'repoPath' | 'githubRepo'>,
  listed?: string,
): Promise<boolean> {
  const stored = new Map<string, { host: string; slug: string }>()
  for (const { url } of db
    .select({ url: schema.prs.url })
    .from(schema.prs)
    .where(eq(schema.prs.repoId, repo.id))
    .all()) {
    const of = repoOfPrUrl(url)
    if (of) stored.set(of.slug.toLowerCase(), of)
  }
  const isStored = (slug: string | null | undefined) => !!slug && stored.has(slug.toLowerCase())
  if (!stored.size || isStored(listed ?? repo.githubRepo)) return false
  // The checkout's origin may still have the name from before a rename. Any host: an SSH alias, or GitHub Enterprise.
  const origin = (await originUrl(repo.repoPath)) ?? ''
  if (isStored(/[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin)?.[1])) return false
  const name = listed ?? (await repoNameWithOwner(repo.repoPath))
  if (!name) throw new Error(`gh does not say which GitHub repo ${repo.repoPath} is of`)
  if (isStored(name)) return false
  for (const { host, slug } of stored.values()) {
    const now = await githubRepoNow(repo.repoPath, host, slug)
    if (now?.toLowerCase() === name.toLowerCase()) return false
  }
  return true
}

/**
 * Drops the PR rows of a repo (holds, notes, merge states) and their own tickets: a PR's own ticket is for its PR,
 * and would read as a feature ticket naming the PR that has its number now. Their previews stop, as deleting a
 * repo stops them. The replies under their posts go too; the caller removes the files first (`prTicketFilesOf`).
 * A ticket that named one of the PRs keeps its own fields.
 */
export function dropRepoPrs(tx: Pick<typeof db, 'select' | 'delete'>, repoId: number, actor: string) {
  const repoPrIds = tx.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, repoId))
  for (const w of tx
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .innerJoin(schema.tickets, eq(schema.workspaces.ticketId, schema.tickets.id))
    .where(inArray(schema.tickets.prId, repoPrIds))
    .all()) {
    forgetPreview(w.id, actor)
  }
  deleteThreadsOf(tx, inArray(schema.tickets.prId, repoPrIds))
  tx.delete(schema.tickets).where(inArray(schema.tickets.prId, repoPrIds)).run()
  tx.delete(schema.prs).where(eq(schema.prs.repoId, repoId)).run()
}

/**
 * The head a PR is stored with. A PR from a fork that someone else opened is stored as `owner:branch` (its author
 * when GitHub names no owner, as for a deleted fork): its branch is in that fork, so a branch of this repo with the
 * same name is not its, and git cannot name a branch with a colon. A PR I opened keeps the plain name whichever fork
 * it comes from, as my work on a branch is mine to link.
 */
export function storedHeadRef(
  pr: Pick<GhPr, 'author' | 'headRefName' | 'isCrossRepository' | 'headRepositoryOwner'>,
  me: string | null,
) {
  if (!pr.isCrossRepository || pr.author.login === me) return pr.headRefName
  return `${pr.headRepositoryOwner?.login ?? pr.author.login}:${pr.headRefName}`
}

/** Ask GitHub for the repo's PRs and who I am. Reads only: nothing is stored here. */
async function fetchRepoPrs(repo: schema.Repo): Promise<FetchedRepoPrs> {
  const [ghPrs, me] = await Promise.all([
    listMyPrs(repo.repoPath, { mergedSince: mergedSince().slice(0, 10) }),
    currentGithubLogin(repo.repoPath),
  ])
  // Without my login the waiting side, the stage and my review cannot be told: this repo's refresh fails and
  // keeps its rows and tickets, rather than storing a null login as "nobody's".
  if (me === null) throw new Error(`could not read the GitHub login for ${repo.name}`)
  const fetchedAt = new Date().toISOString()
  const listed = ghPrs[0] && repoOfPrUrl(ghPrs[0].url)?.slug
  return { repo, ghPrs, me, fetchedAt, others: await storedPrsAreAnothers(repo, listed) }
}

/**
 * Store one repo's GitHub answer: upsert the PRs (flagged `involvesMe` when one of my searches found
 * them), mark the ones that left the queue, stamp merges and stop the previews of merged ones. Returns
 * the rows that were stored before and changed.
 */
async function applyRepoPrs(
  { repo, ghPrs, me, fetchedAt, others }: FetchedRepoPrs,
  explicit: boolean,
): Promise<RowChange[]> {
  const { projectId } = repo
  const seen = new Set(ghPrs.map((pr) => pr.number))
  // A PR that left every list was closed, merged, or beyond the open list's 100 most recent (and no
  // longer one of mine): keep the row, mark it closed, and keep what GitHub says it became (null when it cannot say).
  // A row that left while GitHub reported it open, or could not say, holds its branch (openOnBranch): it is asked
  // again on each refresh, so a later CLOSED or MERGED answer releases the branch. One gh call per held row.
  // Asked before anything is stored, so a layout save hiding the page while these reads are in flight
  // drops the whole answer and the next shown refresh redoes it, writes, merge stamps and preview stops included.
  const goneOpen = db
    .select()
    .from(schema.prs)
    .where(
      and(
        eq(schema.prs.repoId, repo.id),
        or(eq(schema.prs.open, true), and(isNull(schema.prs.mergedAt), isNull(schema.prs.leftAs))),
      ),
    )
    .all()
    // Another repo's rows are dropped below: this checkout knows nothing of them.
    .filter((row) => !others && !seen.has(row.number))
  const statuses = await Promise.all(goneOpen.map((row) => prStateOf(repo.repoPath, row.number)))
  // Hidden while GitHub answered about the rows that left: nothing is stored and nothing triggers.
  if (!explicit && !moduleOn(projectId, 'nav.prs')) return []
  // The repo moved to another project (or went) while GitHub answered: its PRs are not this project's to store.
  const now = db
    .select({ projectId: schema.repos.projectId })
    .from(schema.repos)
    .where(eq(schema.repos.id, repo.id))
    .get()
  if (now?.projectId !== projectId) return []
  if (others) {
    await removeFilesOf(prTicketFilesOf(repo.id))
    db.transaction((tx) => dropRepoPrs(tx, repo.id, 'board'))
  }
  // The rows that leave the open queue now.
  const left: schema.Pr[] = []
  const changes: RowChange[] = []
  // The merged rows whose merge time is stamped once every row of this refresh is stored: the open-PR hold
  // (openOnBranch) must see the refresh's own open PRs, listed before or after the merged one.
  const merged: schema.Pr[] = []
  for (const pr of ghPrs) {
    const existing = db
      .select()
      .from(schema.prs)
      .where(and(eq(schema.prs.repoId, repo.id), eq(schema.prs.number, pr.number)))
      .get()
    const open = !pr.mergedAt
    const mine = me === null ? undefined : standingVerdicts(pr.reviews).get(me)
    const values = {
      title: pr.title,
      url: pr.url,
      author: pr.author.login,
      headRef: storedHeadRef(pr, me),
      baseRef: pr.baseRefName,
      headSha: pr.headRefOid,
      isDraft: pr.isDraft,
      reviewDecision: pr.reviewDecision || null,
      myReview: mine ? mine.state.toLowerCase() : 'none',
      requested: pr.requested,
      involvesMe: pr.involvesMe,
      waitingOn: prWaitingOn(pr, me),
      reviewStage: reviewStage(pr, me),
      mergeable: pr.mergeable,
      mergeStateStatus: pr.mergeStateStatus,
      checks: prChecks(pr.statusCheckRollup),
      localCiSha: localGreenSha(pr.comments, pr.headRefOid),
      leftAs: null,
      updatedAt: pr.updatedAt,
      fetchedAt,
      open,
      mergedAt: pr.mergedAt || null,
      // When it left the open queue, once: now if the queue had it open, else when it was merged. A
      // later refresh that finds it merged again keeps it.
      closedAt: open ? null : (existing?.closedAt ?? (existing?.open ? fetchedAt : pr.mergedAt)),
    }
    if (existing) {
      const row = db
        .update(schema.prs)
        .set({ ...values, projectId })
        .where(eq(schema.prs.id, existing.id))
        .returning()
        .get()!
      changes.push({ repo, before: existing, after: row })
      if (existing.open && !open) left.push(row)
      if (!existing.mergedAt && row.mergedAt) {
        noteMergeEvent(repo, row)
        merged.push(row)
      }
    } else {
      const row = db
        .insert(schema.prs)
        .values({ ...values, projectId, repoId: repo.id, number: pr.number })
        .returning()
        .get()!
      if (row.mergedAt) merged.push(row)
    }
  }
  const goneNow = goneOpen.map((row, i) => {
    const status = statuses[i]
    const state = status?.state
    const wasOpen = row.open
    const set = {
      open: false,
      closedAt: wasOpen ? fetchedAt : row.closedAt,
      fetchedAt,
      leftAs: state === 'MERGED' || state === 'CLOSED' ? state : null,
      ...(state === 'MERGED' && status?.mergedAt ? { mergedAt: status.mergedAt } : {}),
    }
    const after = { ...row, ...set }
    // A held row still reported open (or unreadable) is unchanged: only what GitHub newly says counts.
    const changed = wasOpen || after.leftAs !== row.leftAs || after.mergedAt !== row.mergedAt
    if (changed) {
      db.update(schema.prs).set(set).where(eq(schema.prs.id, row.id)).run()
      changes.push({ repo, before: row, after })
    } else db.update(schema.prs).set({ fetchedAt }).where(eq(schema.prs.id, row.id)).run()
    return { after, changed, wasMerged: !!row.mergedAt }
  })
  const gone = goneNow.filter((g) => g.changed).map((g) => g.after)
  left.push(...gone)
  // A PR that left the lists merged, and no search listed it: its merge is on its tickets' timelines, as the
  // merges the searches see are (noteMergeEvent). Only the first time the board sees it merged.
  for (const g of goneNow) if (g.changed && !g.wasMerged && g.after.mergedAt) noteMergeEvent(repo, g.after)
  for (const row of [...merged, ...gone.filter((row) => row.mergedAt)]) stampMergeTime(repo, row)
  // A branch whose open PR ended (merged, or closed without a merge) no longer holds its tickets: the merged
  // PRs on it stamp them now, since no refresh would stamp a merged PR the board stored before. A PR GitHub
  // still reports open, though it left the lists, holds its branch.
  const ended = left.filter((row) => row.mergedAt || row.leftAs === 'CLOSED')
  for (const branch of new Set(ended.map((row) => row.headRef)))
    for (const row of db
      .select()
      .from(schema.prs)
      .where(
        and(eq(schema.prs.repoId, repo.id), eq(schema.prs.headRef, branch), isNotNull(schema.prs.mergedAt)),
      )
      .all())
      stampMergeTime(repo, row)
  if (left.length) await stopMergedPreviews(repo, left, explicit)
  return changes
}

/** A merge the board saw first now, on the work timeline of the PR's tickets and of its own ticket. */
function noteMergeEvent(repo: schema.Repo, pr: schema.Pr) {
  const tickets = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, repo.projectId)).all()
  const named = featureTicketsOf(tickets, listRepos(repo.projectId), pr, repoRowsOf(tickets))
  const own = prTicketOf(tickets, pr.id)
  for (const t of own ? [...named, own] : named)
    noteBoardEvent(t.id, 'merge', { note: `PR #${pr.number} merged` })
}

/**
 * GitHub's merge time on the tickets that name the PR: its feature tickets, its own ticket, and the
 * tickets that name it in one of their other repos. Kept: the latest of the stored and the new time.
 */
function stampMergeTime(repo: schema.Repo, pr: schema.Pr) {
  if (!pr.mergedAt) return
  const tickets = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, repo.projectId)).all()
  const rows = ticketRepoRows(tickets.map((t) => t.id)).filter((r) => r.repoId === repo.id && r.position > 0)
  // A branch with an open PR belongs to that PR: this merge does not stamp the tickets that name it by branch.
  const branchOpen = openOnBranch(repo.id, pr.headRef)
  const repos = listRepos(repo.projectId)
  const named = new Set(
    featureTicketsOf(tickets, repos, pr, rows)
      // Named by branch while the branch's PR is open: not this merge's. Named by number here or in another repo: it is.
      .filter((t) => !branchOpen || (t.prNumber === pr.number && (t.repoId ?? repos[0]?.id) === pr.repoId))
      .map((t) => t.id),
  )
  for (const r of rows)
    if (
      r.prNumber === pr.number ||
      (r.prNumber === null && !!r.branch && r.branch === pr.headRef && !branchOpen)
    )
      named.add(r.ticketId)
  const own = prTicketOf(tickets, pr.id)
  for (const t of tickets)
    if (
      (named.has(t.id) || t.id === own?.id) &&
      (!t.mergedAt || Date.parse(pr.mergedAt) > Date.parse(t.mergedAt))
    )
      db.update(schema.tickets).set({ mergedAt: pr.mergedAt }).where(eq(schema.tickets.id, t.id)).run()
}

/**
 * Whether a PR on the branch is still open. A row the queue no longer lists is closed here, but it is still
 * open on GitHub unless GitHub said it merged or closed (`leftAs`, or a stored merge time): it keeps the branch.
 */
function openOnBranch(repoId: number, branch: string) {
  return !!db
    .select({ id: schema.prs.id })
    .from(schema.prs)
    .where(
      and(
        eq(schema.prs.repoId, repoId),
        eq(schema.prs.headRef, branch),
        or(eq(schema.prs.open, true), and(isNull(schema.prs.mergedAt), isNull(schema.prs.leftAs))),
      ),
    )
    .get()
}

/**
 * A ticket that gains a PR link (its own prNumber, or one of its repos', or the branch it names when it
 * names no PR) takes that PR's merge time when the board has already seen the PR merged: the merge came
 * before the link, so no refresh stamps it. A branch with an open PR is the ticket's current PR, whose merge
 * time comes when it merges: an older merged PR on the same branch does not stand in for it.
 */
export function stampLinkedMerges(ticket: schema.Ticket) {
  for (const entry of ticketRepoList(ticket)) {
    const link = entry.prNumber
      ? eq(schema.prs.number, entry.prNumber)
      : entry.branch
        ? eq(schema.prs.headRef, entry.branch)
        : null
    if (!link) continue
    if (!entry.prNumber && entry.branch && openOnBranch(entry.repoId, entry.branch)) continue
    const prs = db
      .select()
      .from(schema.prs)
      .where(and(eq(schema.prs.repoId, entry.repoId), link))
      .all()
    for (const pr of prs) if (pr.mergedAt) stampMergeTime(getRepo(entry.repoId), pr)
  }
}

/**
 * A ticket whose PR or branch link moved takes the merge time of its current links only: the latest merged PR
 * among them, else none. The stored time is cleared first, so a relink away from a merged PR does not keep it.
 */
export function relinkMergeTime(ticket: schema.Ticket) {
  db.update(schema.tickets).set({ mergedAt: null }).where(eq(schema.tickets.id, ticket.id)).run()
  stampLinkedMerges(ticket)
  // A PR's own ticket takes its PR's time, whatever its links say.
  const own = ticket.prId
    ? db.select().from(schema.prs).where(eq(schema.prs.id, ticket.prId)).get()
    : undefined
  if (own?.mergedAt && own.repoId) stampMergeTime(getRepo(own.repoId), own)
}

/**
 * The runs of a merged PR's tickets (and their lanes) have nothing left to show: stop them, in the
 * PR's repo only for a ticket that spans several. A ticket names the PR in its primary repo (its own
 * prNumber or branch) or in another of its repos. A PR that left the queue without the searches
 * finding it merged may also have been closed: GitHub is asked about it, only when it has a run going.
 */
async function stopMergedPreviews(repo: schema.Repo, left: schema.Pr[], explicit: boolean) {
  const repos = listRepos(repo.projectId)
  const tickets = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, repo.projectId)).all()
  const rows = ticketRepoRows(tickets.map((t) => t.id)).filter((r) => r.repoId === repo.id && r.position > 0)
  for (const pr of left) {
    const named = new Set(featureTicketsOf(tickets, repos, pr, rows).map((t) => t.id))
    for (const r of rows)
      if (r.prNumber === pr.number || (r.prNumber === null && !!r.branch && r.branch === pr.headRef))
        named.add(r.ticketId)
    // A ticket that spans several repos stops only the runs of this one; any other, all of them.
    const stops = tickets
      .filter((t) => named.has(t.id) && !t.prId)
      .map((t) => ({ id: t.id, only: ticketRepoList(t).length > 1 ? { repoId: repo.id } : {} }))
    if (!stops.some((s) => hasPreviews([s.id], s.only))) continue
    const merged = prWasMerged(pr) || (pr.leftAs === null && (await prMerged(repo.repoPath, pr.number)))
    // Hidden while GitHub answered: the previews stop on the next explicit visit, not for a hidden page.
    if (!merged || (!explicit && !moduleOn(repo.projectId, 'nav.prs'))) continue
    for (const s of stops) stopPreviewsFor([s.id], `PR #${pr.number} was merged`, 'board', s.only)
  }
}

/**
 * The queue's rows. `involvingMe` leaves out the open PRs only the repos' plain open list found (what
 * All PRs adds to the rest): a reader that acts on the queue, such as an agent picking PRs to review,
 * asks for it; the page gets every row and narrows by choice.
 */
export async function listPrs(projectId: number, opts: { refresh?: boolean; involvingMe?: boolean } = {}) {
  getProject(projectId)
  const stale = Date.now() - (lastRefresh.get(projectId) ?? 0) > REFRESH_MS
  // Opening the queue (by its URL too, when the page is hidden) may refresh it: a person's explicit action.
  if (opts.refresh || stale) await refreshPrs(projectId, { explicit: true })
  const [queue] = queuesOf([projectId], opts.involvingMe)
  return queueRows(queue!)
}

/** Local merges of the queues of several projects: this many projects' at once. */
const mergeChecks = limit(4)

/** The PR queues of several projects as one. */
export interface CombinedPrs extends Combined<PrRow> {
  /** The projects being read from GitHub now: a later read has what it brings. */
  refreshing: number[]
}

/**
 * The queues of several projects as one, last updated first. A read answers from the stored rows at once and
 * has the stale queues refreshed behind it, a few projects at a time, each at most once per interval;
 * `refresh` waits for all of them. A project whose last refresh failed keeps its stored rows, and is named
 * with why.
 */
export async function combinedPrs(
  { projects: picked, leftOut }: Picked,
  opts: { refresh?: boolean } = {},
): Promise<CombinedPrs> {
  const asked = picked.map((p) => p.id)
  // Opening the page is a person's explicit action, as for one project (`listPrs`).
  if (opts.refresh) {
    for (const id of asked) lastTry.set(id, Date.now())
    await Promise.all(asked.map((id) => refreshInTurn(id, { explicit: true })))
  } else for (const id of asked) if (dueForTry(id)) void refreshInTurn(id, { explicit: true })
  const projects = opts.refresh ? stillThere(picked) : picked
  const ids = projects.map((p) => p.id)
  const queues = new Map(queuesOf(ids).map((q) => [q.projectId, q]))
  const { done, errors } = await forEachProject(projects, mergeChecks, (p) => queueRows(queues.get(p.id)!))
  const unread = new Set(errors.map((e) => e.projectId))
  return {
    items: done.flatMap((d) => d.value).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    projects,
    leftOut,
    errors: [
      ...errors,
      ...projects.flatMap((p) => {
        const error = unread.has(p.id) ? undefined : refreshErrors.get(p.id)
        return error === undefined ? [] : [{ projectId: p.id, project: p.name, error }]
      }),
    ],
    refreshing: ids.filter((id) => inTurn.has(id)),
  }
}

/** What the queue's rows of a project are made from. */
interface Queue {
  projectId: number
  rows: schema.Pr[]
  results: schema.ReviewResult[]
  repos: schema.Repo[]
  tickets: schema.Ticket[]
  repoRows: ReturnType<typeof repoRowsOf>
  mergeAfter: ReturnType<typeof mergeOrder>
}

/** The queues of these projects as stored, each table read once for all of them. */
function queuesOf(projectIds: number[], involvingMe = false): Queue[] {
  // Open PRs, and the ones merged within the window; a PR closed without merging is in no stage.
  const rows = db
    .select()
    .from(schema.prs)
    .where(
      and(
        idsIn(schema.prs.projectId, projectIds),
        or(eq(schema.prs.open, true), gte(schema.prs.mergedAt, mergedSince())),
        ...(involvingMe ? [eq(schema.prs.involvesMe, true)] : []),
      ),
    )
    .orderBy(desc(schema.prs.updatedAt))
    .all()
  const results = db
    .select()
    .from(schema.reviewResults)
    .where(idsIn(schema.reviewResults.projectId, projectIds))
    .orderBy(desc(schema.reviewResults.createdAt))
    .all()
  const tickets = db.select().from(schema.tickets).where(idsIn(schema.tickets.projectId, projectIds)).all()
  // The projects hold their own lists of these: a PR's number and a ticket's branch mean something in one only.
  const rowsOf = byProject(rows)
  const resultsOf = byProject(results)
  const ticketsOf = byProject(tickets)
  const reposOf = byProject(listRepos())
  const spanned = new Map<number, ReturnType<typeof repoRowsOf>>()
  const projectOf = new Map(tickets.map((t) => [t.id, t.projectId]))
  for (const row of repoRowsOf(tickets)) {
    const id = projectOf.get(row.ticketId)!
    const own = spanned.get(id)
    if (own) own.push(row)
    else spanned.set(id, [row])
  }
  const orders = mergeOrders(projectIds, tickets)
  return projectIds.map((projectId) => ({
    projectId,
    rows: rowsOf(projectId),
    results: resultsOf(projectId),
    repos: reposOf(projectId),
    tickets: ticketsOf(projectId),
    repoRows: spanned.get(projectId) ?? [],
    mergeAfter: orders(projectId, ticketsOf(projectId), reposOf(projectId)),
  }))
}

async function queueRows({ rows, results, repos, tickets, repoRows, mergeAfter }: Queue) {
  const merges = await Promise.all(
    rows.map((pr) =>
      prMerge(
        pr,
        repos.find((x) => x.id === pr.repoId),
      ),
    ),
  )
  return rows.map((pr, i) => {
    const r = latestResult(results, pr.number, pr.repoId)
    const from = featureTicketsOf(tickets, repos, pr, repoRows)
    // The ticket the card opens: the feature ticket that names the PR, else the PR's own ticket.
    const opens = from.find((t) => t.prNumber === pr.number) ?? from[0] ?? prTicketOf(tickets, pr.id)
    return {
      ...pr,
      ...prState(pr, merges[i]!),
      repo: repos.find((x) => x.id === pr.repoId)?.name ?? null,
      status: prStatus(pr),
      latestReview: r
        ? {
            id: r.id,
            verdict: r.verdict,
            sha: r.sha,
            fresh: isSameCommit(r.sha, pr.headSha),
            createdAt: r.createdAt,
          }
        : null,
      // Its results per review round, each with its findings (reviews.ts roundsOf).
      reviewRounds: roundsOf(
        results.filter((x) => x.prNumber === pr.number && (x.repoId ?? pr.repoId) === pr.repoId),
      ),
      ticket: opens ? { id: opens.id, title: opens.title, status: opens.status } : null,
      // The feature tickets that name this PR: by its number, or on its head branch when they name none.
      tickets: from.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        assignee: t.assignee,
        parentId: t.parentId,
      })),
      // Open PRs of the tickets these tickets need: merge those first.
      mergeAfter: [
        ...new Map(
          from
            .flatMap((t) => mergeAfter(t.id))
            .filter((p) => !(p.number === pr.number && p.repoId === pr.repoId))
            .map((p) => [`${p.repoId}:${p.number}`, p]),
        ).values(),
      ],
    }
  })
}

export interface MergeAfter {
  /** The needed ticket. */
  ticketId: number
  title: string
  repoId: number | null
  number: number
  url: string | null
}

/** `mergeOrder` of several projects, what it reads read once for all of them. */
function mergeOrders(projectIds: number[], tickets: schema.Ticket[]) {
  const edges = tickets.length
    ? db
        .select()
        .from(schema.ticketNeeds)
        .where(
          idsIn(
            schema.ticketNeeds.ticketId,
            tickets.map((t) => t.id),
          ),
        )
        .all()
    : []
  const stages = stagesOfProjects(projectIds)
  const prsOf = byProject(
    edges.length ? db.select().from(schema.prs).where(idsIn(schema.prs.projectId, projectIds)).all() : [],
  )
  return (projectId: number, own: schema.Ticket[], repos: schema.Repo[]) =>
    mergeOrder(own, repos, edges, stages.get(projectId)!, prsOf(projectId))
}

/**
 * For each ticket, the open PRs of the tickets it needs merged first. A PR the queue holds counts while
 * it is open there; one outside the queue (named by `prNumber`) while its ticket is not finished.
 */
function mergeOrder(
  tickets: schema.Ticket[],
  repos: schema.Repo[],
  edges: (typeof schema.ticketNeeds.$inferSelect)[],
  stages: schema.Stage[],
  rows: schema.Pr[],
) {
  const byId = new Map(tickets.map((t) => [t.id, t]))
  const openPr = (n: schema.Ticket): MergeAfter | null => {
    const repo = repos.find((r) => r.id === n.repoId) ?? repos[0]
    if (!repo) return null
    const row = n.prNumber
      ? rows.find((p) => p.repoId === repo.id && p.number === n.prNumber)
      : rows.find((p) => p.repoId === repo.id && p.open && !!n.branch && p.headRef === n.branch)
    const number = n.prNumber ?? row?.number
    const finished = Boolean(n.archivedAt) || isClosed(kindOf(stages, n.status))
    if (!number || (row ? !row.open : finished)) return null
    const url = row?.url ?? (repo.githubRepo ? `https://github.com/${repo.githubRepo}/pull/${number}` : null)
    return { ticketId: n.id, title: n.title, repoId: repo.id, number, url }
  }
  return (ticketId: number) =>
    edges
      .filter((e) => e.ticketId === ticketId)
      .flatMap((e) => {
        const n = byId.get(e.needsId)
        const p = n ? openPr(n) : null
        return p ? [p] : []
      })
}

// PR numbers repeat across repos; an agent-posted result without a repo counts for any of them.
const latestResult = (results: schema.ReviewResult[], prNumber: number, repoId: number | null) =>
  results.find((x) => x.prNumber === prNumber && (x.repoId ?? repoId) === repoId)

/**
 * The PR a ticket was opened as: the one it names with `prNumber`, else the open one on its branch,
 * in the ticket's repo. A PR outside the review queue (the human neither opened nor reviews it) still
 * comes back with its number and GitHub link, without the queue's fields.
 */
export function prForTicket(ticket: schema.Ticket) {
  const repo = ticketRepo(ticket)
  if (!repo || (!ticket.prNumber && !ticket.branch)) return null
  const row = ticket.prNumber
    ? db
        .select()
        .from(schema.prs)
        .where(and(eq(schema.prs.repoId, repo.id), eq(schema.prs.number, ticket.prNumber)))
        .get()
    : db
        .select()
        .from(schema.prs)
        .where(
          and(
            eq(schema.prs.repoId, repo.id),
            eq(schema.prs.headRef, ticket.branch),
            eq(schema.prs.open, true),
          ),
        )
        .orderBy(desc(schema.prs.updatedAt))
        .get()
  const number = ticket.prNumber ?? row?.number
  if (!number) return null
  const results = db
    .select()
    .from(schema.reviewResults)
    .where(
      and(eq(schema.reviewResults.projectId, ticket.projectId), eq(schema.reviewResults.prNumber, number)),
    )
    .orderBy(desc(schema.reviewResults.createdAt))
    .all()
  const r = latestResult(results, number, repo.id)
  return {
    number,
    linkedBy: ticket.prNumber ? ('prNumber' as const) : ('branch' as const),
    url: row?.url ?? (repo.githubRepo ? `https://github.com/${repo.githubRepo}/pull/${number}` : null),
    // Set when the PR is in the review queue: its board id (for threads and holds), title, stage, and
    // where it stands on GitHub (which side of the queue, merge state, CI) as of the last refresh. The
    // merge state is GitHub's word here; `withMergeCheck` checks it in the checkout as the queue does.
    queue: row
      ? {
          id: row.id,
          title: row.title,
          open: row.open,
          status: prStatus(row),
          headSha: row.headSha,
          ...prState(row, githubMerge(row)),
          // A "CI run locally: green" comment names the head: green, whatever GitHub's checks say.
          localCi: row.localCiSha !== null && row.localCiSha === row.headSha,
        }
      : null,
    latestReview: r
      ? {
          id: r.id,
          verdict: r.verdict,
          sha: r.sha,
          fresh: row ? isSameCommit(r.sha, row.headSha) : null,
          createdAt: r.createdAt,
        }
      : null,
  }
}

export type TicketPr = ReturnType<typeof prForTicket>

/** A ticket's PR (`prForTicket`) with its merge state checked in the repo's checkout, as the queue's is. */
export async function withMergeCheck(pr: TicketPr): Promise<TicketPr> {
  if (!pr?.queue?.open) return pr
  const row = db.select().from(schema.prs).where(eq(schema.prs.id, pr.queue.id)).get()
  if (!row) return pr
  const repo = row.repoId === null ? undefined : listRepos(row.projectId).find((r) => r.id === row.repoId)
  return { ...pr, queue: { ...pr.queue, ...(await prMerge(row, repo)) } }
}

export type PrRow = Awaited<ReturnType<typeof queueRows>>[number]

export function getPr(id: number) {
  const pr = db.select().from(schema.prs).where(eq(schema.prs.id, id)).get()
  if (!pr) throw notFound('PR')
  return pr
}

export function setPrHold(id: number, hold: boolean, holdNote: string, actor: string) {
  const pr = getPr(id)
  const row = db.update(schema.prs).set({ hold, holdNote }).where(eq(schema.prs.id, id)).returning().get()!
  logActivity({
    projectId: pr.projectId,
    actor,
    kind: 'pr',
    text: hold
      ? `put PR #${pr.number} on hold${holdNote ? `: ${escapeMarkdown(holdNote)}` : ''}`
      : `released PR #${pr.number} from hold`,
    refType: 'pr',
    refId: id,
  })
  // A hold or its release changes the status, and the PR's ticket follows it.
  const to = queueState(row)
  if (to !== 'left' && to !== queueState(pr)) movePrTicket(row, to, actor)
  return { ...row, status: prStatus(row) }
}
