import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'

import { db, schema } from '#/db'
import { type AutoPhase, autoPhaseOf } from '#/lib/autoPhases'
import { hasGitSide } from '#/lib/kinds'
import { listActors } from './actors'
import { logActivity } from './activity'
import { summaryStandIn } from './features'
import { lastCommitAt, lastCommitDates } from './git'
import { managedPreview, type ManagedPreview } from './managedPreview'
import { isLocalUrl, previewState } from './preview'
import { getProject } from './projects'
import { autoPrRow, autoPrRows, ciGreen, prsKnown, prWasMerged } from './prs'
import { type Push, pushStates } from './push'
import { listRepos, ticketRepo } from './repos'
import { activeRuns } from './runs'
import { kindOf, listStages } from './stages'
import { nextTurn, slices } from './turns'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * The hand-off phases the board ticks itself (`#/lib/autoPhases`): each follows a fact of git, GitHub,
 * the previews or the ticket's posts, ticked while it holds and unticked once a read shows it stopped holding. The facts are
 * read where the board already looks (a ticket's read, the project's push poll, each PR refresh), and
 * only the phases whose tick differs are written, each logged as the board's.
 */

/** What the rules go by; null (or, for the PR, undefined) where it is not known. */
export interface AutoFacts {
  /** The branch's push state; null without a repo, or when git could not tell. */
  push: Pick<Push, 'state'> | null
  /**
   * The ticket's PR as the queue holds it (open, merged or closed): null when it has none, undefined
   * when the board does not know the repo's PRs yet (no refresh, no rows). A row closed with no merge
   * time that GitHub has not called closed (`leftAs`) is not known either: the capped merged searches
   * may have missed its merge.
   */
  pr: Pick<schema.Pr, 'open' | 'mergedAt' | 'leftAs' | 'checks' | 'headSha' | 'localCiSha'> | null | undefined
  /** Whether a preview of one of the ticket's own workspaces runs, or its link answers. */
  preview: boolean
  /** Whether the summary was written after the last commit (summaryWritten); null when not read. */
  summary: boolean | null
}

/** What the Summary phase goes by, from the ticket, git and its posts. */
export interface SummaryFacts {
  /** When the branch's last commit was made; null without a branch, or when git cannot tell. */
  lastCommitAt: string | null
  /** What the summary must come after when there is no commit to go by: when work last started. */
  since: string
  /** The ticket's own posts (not its lanes'); `summary` marks the versions of its summary. */
  posts: { author: string; progress: boolean; summary: boolean; createdAt: string }[]
  /** The names the human signs in under: what they write does not count. */
  humans: string[]
}

const time = (iso: string) => Date.parse(iso)

/**
 * Whether the ticket's summary is up to date: a version of it written by an agent at or after the
 * branch's last commit (or, with no commit to go by, since work started). A ticket whose summary was
 * never written goes by what stands for one (the post summaryStandIn picks): any progress post by an
 * agent since then. Once a summary exists only the summary counts.
 */
export function summaryWritten(f: SummaryFacts): boolean {
  const after = time(f.lastCommitAt ?? f.since)
  const fresh = (u: SummaryFacts['posts'][number]) =>
    !f.humans.includes(u.author) && time(u.createdAt) >= after
  if (f.posts.some((u) => u.summary)) return f.posts.some((u) => u.summary && fresh(u))
  return Boolean(summaryStandIn(f.posts.filter(fresh), f.humans))
}

/** Each phase's rule: ticked, unticked, or null when its facts are not known (the tick stays). */
export type AutoTicks = Record<AutoPhase, boolean | null>

export function autoPhaseRules(f: AutoFacts): AutoTicks {
  const prMerged = f.pr ? prWasMerged(f.pr) : false
  const pr = f.pr && !f.pr.open && !prMerged && f.pr.leftAs !== 'CLOSED' ? undefined : f.pr
  const live = pr ? pr.open || prMerged : false
  const pushMerged = f.push?.state === 'merged'
  return {
    // Every local commit on origin (origin may be ahead), only origin has it, or it landed and went.
    Pushed: f.push
      ? f.push.state === 'pushed' || f.push.state === 'remote-only' || f.push.state === 'merged'
      : null,
    PR: pr === undefined ? null : live,
    CI: pr === undefined ? null : pr ? live && ciGreen(pr) : false,
    Preview: f.preview,
    Summary: f.summary,
    // Either fact holding is enough; neither holding counts only when both were read.
    Merged: prMerged || pushMerged ? true : pr === undefined || f.push === null ? null : false,
  }
}

const ticked = (done: boolean) =>
  done ? { done, blocked: false, blockedReason: '', blockedAt: null } : { done }

/** Bump a ticket and its parents, as a manual tick does. */
function touch(ticketId: number) {
  const row = db
    .update(schema.tickets)
    .set({ updatedAt: new Date().toISOString() })
    .where(eq(schema.tickets.id, ticketId))
    .returning({ parentId: schema.tickets.parentId })
    .get()
  if (row?.parentId) touch(row.parentId)
}

const topLevelTasks = (ticketId: number) =>
  db
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.ticketId, ticketId), isNull(schema.tasks.parentId)))
    .orderBy(asc(schema.tasks.position), asc(schema.tasks.id))
    .all()

/**
 * Merged joined the built-in phases after tickets were seeded without it: a ticket that has the hand-off
 * phases (at least one automatic phase) and no Merged gets it once, at the end (before a Hand-off post
 * task, if one exists), when its project's list in effect has Merged. Each ticket is looked at once (its
 * `mergedPhaseChecked`), so a Merged removed on purpose stays removed. True when it added one.
 */
function addMissingMerged(t: schema.Ticket): boolean {
  if (t.mergedPhaseChecked || t.archivedAt) return false
  const name = getProject(t.projectId).defaultPhases.find((p) => p.trim().toLowerCase() === 'merged')
  const added = db.transaction(
    () => {
      const now = db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id)).get()
      if (!now || now.mergedPhaseChecked) return false
      db.update(schema.tickets).set({ mergedPhaseChecked: true }).where(eq(schema.tickets.id, t.id)).run()
      // A closed ticket's work is over: an open Merged it may never tick would take it off 100%.
      const kind = kindOf(listStages(t.projectId), now.status)
      if (kind === 'done' || kind === 'cancelled') return false
      const tasks = topLevelTasks(t.id)
      const phases = tasks.map((task) => autoPhaseOf(task))
      if (!name || !phases.some(Boolean) || phases.includes('Merged')) return false
      const post = tasks.find((task) => task.text.trim().toLowerCase() === 'hand-off post')
      let position: number
      if (post) {
        position = post.position
        const later = db
          .select({ id: schema.tasks.id, position: schema.tasks.position })
          .from(schema.tasks)
          .where(eq(schema.tasks.ticketId, t.id))
          .all()
          .filter((task) => task.position >= position)
        for (const task of later)
          db.update(schema.tasks)
            .set({ position: task.position + 1 })
            .where(eq(schema.tasks.id, task.id))
            .run()
      } else {
        const last = db
          .select({ position: schema.tasks.position })
          .from(schema.tasks)
          .where(eq(schema.tasks.ticketId, t.id))
          .all()
        position = Math.max(-1, ...last.map((task) => task.position)) + 1
      }
      db.insert(schema.tasks).values({ ticketId: t.id, text: name.trim(), position }).run()
      return true
    },
    { behavior: 'immediate' },
  )
  if (added)
    logActivity({
      projectId: t.projectId,
      actor: 'board',
      kind: 'task',
      text: `added the phase "${escapeMarkdown(name!.trim())}" to #${t.id} ${escapeMarkdown(t.title)}`,
      refType: 'ticket',
      refId: t.id,
    })
  return added
}

/**
 * The phases among a ticket's top-level tasks whose tick `rules` changes: what is not known (null) changes
 * nothing, and once the work landed a phase is only ticked.
 */
function phasesToChange(tasks: schema.Task[], rules: AutoTicks, inDoneStage: boolean) {
  const phases = tasks.flatMap((task) => {
    const phase = autoPhaseOf(task)
    return phase ? [{ task, phase }] : []
  })
  const landed =
    rules.Merged === true || phases.some((p) => p.phase === 'Merged' && p.task.done) || inDoneStage
  return phases.flatMap(({ task, phase }) => {
    const want = rules[phase]
    return want === null || want === task.done || (!want && landed) ? [] : [{ task, want }]
  })
}

/**
 * Bring a ticket's automatic phases in line with `rules`: only a phase whose tick differs is written
 * (a tick clears its blocked tag), each change logged as the board's, and the ticket touched. Unknown
 * facts (null) change nothing. Once the work landed (Merged holds or is ticked, or the ticket is in a
 * done stage) phases are only ticked, never unticked: its previews stop, and it must not drop from
 * 100%. Never on an archived ticket or a PR's own ticket. True when it changed a task.
 */
export function reconcileAutoPhases(ticketId: number, rules: AutoTicks): boolean {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
  if (!t || t.archivedAt || t.prId) return false
  const added = addMissingMerged(t)
  const due = phasesToChange(topLevelTasks(t.id), rules, kindOf(listStages(t.projectId), t.status) === 'done')
  if (!due.length) return added
  const changed: { text: string; done: boolean }[] = []
  db.transaction(
    () => {
      for (const { task, want } of due) {
        // Written against the tick as read: a write in between wins, the next pass looks again.
        const row = db
          .update(schema.tasks)
          .set(ticked(want))
          .where(and(eq(schema.tasks.id, task.id), eq(schema.tasks.done, !want)))
          .returning()
          .get()
        if (row) changed.push({ text: row.text, done: want })
      }
    },
    { behavior: 'immediate' },
  )
  if (!changed.length) return added
  touch(t.id)
  for (const c of changed)
    logActivity({
      projectId: t.projectId,
      actor: 'board',
      kind: 'task',
      text: `${c.done ? 'completed' : 'reopened'} "${escapeMarkdown(c.text)}" on #${t.id} ${escapeMarkdown(t.title)}`,
      refType: 'ticket',
      refId: t.id,
    })
  return true
}

type Workspace = { previewUrl: string; managedPreview: ManagedPreview | null }

/** Every running preview counts: one the board runs, or a link that answers (one off this machine is taken on trust). */
export async function workspacePreviews(
  workspaces: Workspace[],
): Promise<{ url: string; running: boolean }[]> {
  return Promise.all(
    workspaces
      .filter((w) => w.previewUrl || w.managedPreview?.status === 'running')
      .map(async (w) => {
        const url = w.managedPreview?.url ?? w.previewUrl
        if (w.managedPreview?.status === 'running') return { url, running: true }
        if (!isLocalUrl(w.previewUrl)) return { url, running: true }
        return { url, running: (await previewState(w.previewUrl)).running }
      }),
  )
}

type FactsTicket = Pick<
  schema.Ticket,
  'id' | 'projectId' | 'repoId' | 'prNumber' | 'branch' | 'createdAt' | 'startedAt'
>

/** What the rules read of a ticket, one ticket's own or read once for a whole project. */
interface Reads {
  repo: schema.Repo | null
  /** Whether one of its workspaces' previews runs. */
  preview: boolean
  /** When its branch's last commit was made; null without a branch, or when git cannot tell. */
  lastCommitAt: string | null
  /** The repo's PR rows when they were read already (autoPrRows). */
  prs?: schema.Pr[]
  prsKnown: (repoId: number) => boolean
  /** Its own posts, and the human's names; null on a ticket without the Summary phase. */
  posts: SummaryFacts['posts'] | null
  humans: string[]
}

const hasSummary = (tasks: schema.Task[]) => tasks.some((task) => autoPhaseOf(task) === 'Summary')

const humanNames = () => listActors().flatMap((a) => (a.kind === 'human' ? [a.name] : []))

/** The posts of these tickets, newest first: only what the Summary rule reads of them. */
const postsOf = (ticketIds: number[]) =>
  db
    .select({
      ticketId: schema.updates.ticketId,
      author: schema.updates.author,
      progress: schema.updates.progress,
      summary: schema.updates.summary,
      createdAt: schema.updates.createdAt,
    })
    .from(schema.updates)
    .where(inArray(schema.updates.ticketId, ticketIds))
    .orderBy(desc(schema.updates.createdAt), desc(schema.updates.id))
    .all()

/** The facts for a ticket, given its branch's push state as just read (null when there is no repo). */
function factsOf(t: FactsTicket, push: Push | null, r: Reads): AutoFacts {
  return {
    push: r.repo && push && !push.unknown ? push : null,
    pr: !r.repo
      ? undefined
      : !t.prNumber && !t.branch
        ? null
        : r.prsKnown(r.repo.id)
          ? autoPrRow(t, r.repo.id, r.prs)
          : undefined,
    preview: r.preview,
    summary: r.posts
      ? summaryWritten({
          lastCommitAt: r.lastCommitAt,
          since: t.startedAt ?? t.createdAt,
          posts: r.posts,
          humans: r.humans,
        })
      : null,
  }
}

const anyRunning = async (workspaces: Workspace[]) =>
  (await workspacePreviews(workspaces)).some((p) => p.running)

/**
 * A ticket's automatic phases, from its read: its branch's push state (null without a repo) and its own
 * workspaces with their previews. True when a task changed.
 */
export async function reconcileTicket(
  t: FactsTicket & Pick<schema.Ticket, 'archivedAt' | 'prId'>,
  push: Push | null,
  workspaces: Workspace[],
): Promise<boolean> {
  if (t.archivedAt || t.prId) return false
  const repo = ticketRepo(t)
  const posts = hasSummary(topLevelTasks(t.id)) ? postsOf([t.id]) : null
  const [preview, commit] = await Promise.all([
    anyRunning(workspaces),
    posts && repo && t.branch ? lastCommitAt(repo.repoPath, t.branch).catch(() => null) : null,
  ])
  const reads = { repo, preview, lastCommitAt: commit, prsKnown, posts, humans: posts ? humanNames() : [] }
  return reconcileAutoPhases(t.id, autoPhaseRules(factsOf(t, push, reads)))
}

/**
 * The automatic phases of a project's tickets, without anyone reading them: after a PR refresh, and on
 * the push poll (which hands over the push states it read, and its tickets in `only`). Archived,
 * cancelled and PR tickets are left out, and so are tickets without an automatic phase that were
 * already looked at for Merged. Git is read once per repo and the database once for all of them, however
 * many tickets there are, and only a ticket whose ticks differ is read again and written.
 */
export async function reconcileProject(
  projectId: number,
  opts: { only?: number[]; pushes?: ReadonlyMap<number, Push> } = {},
) {
  const stages = listStages(projectId)
  const only = opts.only && new Set(opts.only)
  const tickets = db
    .select()
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, projectId))
    .all()
    .filter(
      (t) =>
        !t.archivedAt && !t.prId && kindOf(stages, t.status) !== 'cancelled' && (!only || only.has(t.id)),
    )
  if (!tickets.length) return
  const ids = tickets.map((t) => t.id)
  const phaseTasks = () => {
    const byTicket = new Map<number, schema.Task[]>()
    for (const task of db
      .select()
      .from(schema.tasks)
      .where(and(inArray(schema.tasks.ticketId, ids), isNull(schema.tasks.parentId)))
      .orderBy(asc(schema.tasks.position), asc(schema.tasks.id))
      .all()) {
      const own = byTicket.get(task.ticketId)
      if (own) own.push(task)
      else byTicket.set(task.ticketId, [task])
    }
    return byTicket
  }
  await nextTurn()
  const first = phaseTasks()
  const pause = slices()
  const due: schema.Ticket[] = []
  for (const t of tickets) {
    if (first.get(t.id)?.some((task) => autoPhaseOf(task))) due.push(t)
    // Looked at once for Merged, even with nothing to tick.
    else if (!t.mergedPhaseChecked) {
      addMissingMerged(t)
      await pause()
    }
  }
  if (!due.length) return
  const repos = listRepos(projectId)
  const repoOf = (t: schema.Ticket) => (t.repoId ? repos.find((r) => r.id === t.repoId) : repos[0]) ?? null
  const pushes = new Map(opts.pushes)
  await Promise.all(
    repos.map(async (r) => {
      const mine = due.filter((t) => repoOf(t)?.id === r.id && !pushes.has(t.id))
      // A branch can serve tickets on other bases (a lane on its ticket's branch): merged is judged against
      // each one's base, so each base is read on its own.
      const bases = [...new Set(mine.map((t) => t.baseBranch))]
      await Promise.all(
        bases.map(async (base) => {
          const onBase = mine.filter((t) => t.baseBranch === base)
          const states = await pushStates(
            r.repoPath,
            onBase.map((t) => t.branch),
            new Map(onBase.map((t) => [t.branch, base])),
          )
          for (const t of onBase) pushes.set(t.id, states.get(t.branch)!)
        }),
      )
    }),
  )
  // The repo each ticket's facts are read from, as ticketRepo answers it.
  const gitSide = hasGitSide(getProject(projectId).kinds)
  const everyRepo = new Map(listRepos().map((r) => [r.id, r]))
  const factsRepo = (t: schema.Ticket) =>
    (t.repoId ? everyRepo.get(t.repoId) : gitSide ? repos[0] : null) ?? null
  const checkouts = [...new Map(due.map(factsRepo).flatMap((r) => (r ? [[r.id, r] as const] : []))).values()]
  const commits = new Map(
    await Promise.all(
      checkouts.map(async (r) => {
        const summed = due.filter((t) => factsRepo(t)?.id === r.id && hasSummary(first.get(t.id) ?? []))
        const dates = await lastCommitDates(
          r.repoPath,
          summed.map((t) => t.branch),
        ).catch(() => new Map<string, string>())
        return [r.id, dates] as const
      }),
    ),
  )
  const active = new Set(activeRuns().map((r) => r.workspaceId))
  const workspaces = new Map<number, Workspace[]>()
  // Only a preview that runs counts: the state of the others is not read.
  for (const w of db.select().from(schema.workspaces).where(inArray(schema.workspaces.ticketId, ids)).all())
    workspaces.set(w.ticketId, [
      ...(workspaces.get(w.ticketId) ?? []),
      { previewUrl: w.previewUrl, managedPreview: active.has(w.id) ? managedPreview(w.id) : null },
    ])
  const previews = new Map(
    await Promise.all(
      due.map(
        async (t) =>
          [t.id, await anyRunning(workspaces.get(t.id) ?? []).catch((err: unknown) => ({ err }))] as const,
      ),
    ),
  )
  // The board's own facts last, all of one moment, once nothing is waited for any more.
  const tasks = phaseTasks()
  const posts = new Map<number, SummaryFacts['posts']>()
  for (const { ticketId, ...post } of postsOf(due.map((t) => t.id))) {
    const own = posts.get(ticketId)
    if (own) own.push(post)
    else posts.set(ticketId, [post])
  }
  const humans = humanNames()
  const known = new Map(checkouts.map((r) => [r.id, prsKnown(r.id)]))
  const prs = new Map(checkouts.map((r) => [r.id, autoPrRows(r.id)]))
  for (const t of due) {
    try {
      const preview = previews.get(t.id)!
      if (typeof preview === 'object') throw preview.err
      const repo = factsRepo(t)
      const own = tasks.get(t.id) ?? []
      const rules = autoPhaseRules(
        factsOf(t, repoOf(t) ? (pushes.get(t.id) ?? null) : null, {
          repo,
          preview,
          lastCommitAt: (repo && commits.get(repo.id)?.get(t.branch)) ?? null,
          prs: repo ? prs.get(repo.id) : undefined,
          prsKnown: (id) => known.get(id) ?? false,
          posts: hasSummary(own) ? (posts.get(t.id) ?? []) : null,
          humans,
        }),
      )
      if (!t.mergedPhaseChecked || phasesToChange(own, rules, kindOf(stages, t.status) === 'done').length)
        reconcileAutoPhases(t.id, rules)
    } catch (err) {
      console.error(`ticking the automatic phases of #${t.id} failed:`, err)
    }
    await pause()
  }
}
