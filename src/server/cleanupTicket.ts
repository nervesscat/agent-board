import fs from 'node:fs'

import { and, eq, inArray } from 'drizzle-orm'

import { db, schema } from '#/db'
import { goesOnGithub, pendingRow, githubRows, type Why, why } from '#/lib/cleanupCards'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { logActivity } from './activity'
import {
  type CleanupReport,
  cleanupReport,
  gitCache,
  gitCommand,
  githubOwner,
  folderKey,
  type LeftoverBranch,
  type LeftoverTicket,
  type LeftoverWorktree,
  pathKey,
  sameFolder,
  sharersOf,
  takenUp,
  whySaid,
} from './cleanup'
import { type DeleteItem, type DeleteResult, ORIGIN_TIMEOUT, result } from './cleanupActions'
import { noteAnswer } from './cleanupStops'
import { linksOut, takeDownTree, treeLines, type Unlinked } from './cleanupWorktree'
import { deleteWorkspace } from './features'
import {
  type BranchPr,
  closePr,
  deleteLocalBranch,
  deleteOriginBranch,
  gitSaid,
  listWorktrees,
  openPrsOn,
  originDefault,
  originSymref,
  protectedOnGithub,
  uncommittedIn,
} from './git'
import { activePreviews, holdPreviews } from './managedPreview'
import { refreshPrsInBackground } from './prs'
import { stopRun } from './runs'

/**
 * The human's deletes, by the ticket's stage: all a closed ticket left on this machine, with each branch's
 * copy on GitHub and its open PR (`ticket`), or a branch it left on GitHub alone (`github`).
 *
 * Everything is read again first, and nothing goes that the human was not shown: a ticket reopened, a branch
 * that moved or that other work took up, a folder edited since, a new PR, a warning they did not go on with.
 * Each is a refusal, with nothing touched. Then what can be brought back goes first: the PR closed (reopened
 * while its branch can be put back), the branch on GitHub, the worktrees, the ones with uncommitted changes
 * last, the local branch (git holds it while a worktree is on it, and its commits put GitHub's copy back
 * meanwhile), then the board's own entries. The first step that fails ends it: the row then has what is left,
 * and the same delete goes on from there.
 */

interface Ctx {
  projectId: number
  actor: string
  /** Why origin could not be fetched just now, by the checkout's `pathKey`. */
  fetchErrors: Map<string, string | null>
}

/** Ends an item: refused while nothing was touched, failed once something was. */
class Stop extends Error {
  constructor(readonly why: Why) {
    super(whySaid(why))
  }
}
const refuse = (w: Why): never => {
  throw new Stop(w)
}

/** What went so far, for the result however it ends. */
interface Done {
  removed: string[]
  unlinked: Unlinked[]
  branches: string[]
  trees: string[]
  pushes: string[]
  prs: string[]
  entries: number
}

async function settle(
  projectId: number,
  item: DeleteItem,
  work: (done: Done) => Promise<void>,
): Promise<DeleteResult> {
  const done: Done = { removed: [], unlinked: [], branches: [], trees: [], pushes: [], prs: [], entries: 0 }
  const facts = (w?: Why) => ({
    removed: done.removed,
    unlinked: done.unlinked,
    // In the order they work in: a worktree and a PR need their branch back first.
    restore: [...done.branches, ...done.trees, ...done.pushes, ...done.prs],
    why: w,
  })
  const touched = () => facts().restore.length > 0 || done.unlinked.length > 0 || done.entries > 0
  try {
    await work(done)
    return noteAnswer(projectId, result(item, touched() ? 'deleted' : 'gone', null, facts()))
  } catch (err) {
    const w = err instanceof Stop ? err.why : why('said', { said: gitSaid(err) })
    const outcome = err instanceof Stop && !touched() ? 'refused' : 'failed'
    return noteAnswer(projectId, result(item, outcome, whySaid(w), facts(w)))
  }
}

/** The closed tickets of these items as they are now. */
export const closedReport = (projectId: number, items: DeleteItem[]) =>
  cleanupReport(projectId, { only: items.map((item) => item.ticketId) })

function ticketIn(report: CleanupReport, item: DeleteItem): LeftoverTicket {
  if (report.deleteOff) refuse(why('off'))
  return report.tickets.find((t) => t.id === item.ticketId) ?? refuse(why('reopened'))
}

/** What each repository's branches are asked with, read once for an item. */
async function placeOf(report: CleanupReport, b: LeftoverBranch) {
  const repoPath = b.repo!.path
  const listed = await gitCache()(repoPath)
  const { rows, clones, everyRepo } = await sharersOf(repoPath, listed)
  const row = everyRepo.find((r) => r.id === b.repo!.id)
  const github = !!report.repos.find((r) => r.id === b.repo!.id)?.github
  return { repoPath, rows, clones, github, slug: row?.githubRepo ?? null, owner: await githubOwner(repoPath) }
}
type Place = Awaited<ReturnType<typeof placeOf>>

/** Writes on the ticket's activity, the whole text escaped, with the repo when it is not the ticket's first. */
function logOf(ctx: Ctx, t: LeftoverTicket, b: LeftoverBranch) {
  const where = b.repo && b.repo.id !== t.repo?.id ? ` in ${b.repo.name}` : ''
  const log = (text: string) =>
    logActivity({
      projectId: ctx.projectId,
      actor: ctx.actor,
      kind: 'git',
      text: `${escapeMarkdown(`${text}${where}`)} of #${t.id}`,
      refType: 'ticket',
      refId: t.id,
    })
  return log
}

/** Checks a branch's copy on origin as origin has it now; answers the open PRs that close with it. */
async function checkRemote(
  b: LeftoverBranch,
  at: Place,
  ctx: Ctx,
  shown: { repoId: number; number: number }[],
): Promise<BranchPr[]> {
  const host = at.github ? 'GitHub' : 'origin'
  const offline = (said: string) => refuse(why('offline', { host, said }))
  const error = ctx.fetchErrors.get(pathKey(at.repoPath))
  if (error) offline(error)
  const [alias, main] = await Promise.all([
    originSymref(at.repoPath, b.name, ORIGIN_TIMEOUT),
    originDefault(at.repoPath, ORIGIN_TIMEOUT),
  ]).catch((err: unknown) => offline(gitSaid(err)))
  if (alias) refuse(why('alias', { branch: alias }))
  if (main === b.name) refuse(why('default'))
  if (!at.github) return []
  if (at.slug && (await protectedOnGithub(at.repoPath, at.slug, b.name))) refuse(why('protected'))
  const prs = await openPrsOn(at.repoPath, b.name, { repo: at.slug, owner: at.owner }).catch((err: unknown) =>
    offline(gitSaid(err)),
  )
  if (prs.base[0]) refuse(why('prBase', { number: prs.base[0].number }))
  const repoId = b.repo!.id
  const unseen = prs.head.find((pr) => !shown.some((s) => s.repoId === repoId && s.number === pr.number))
  if (unseen) refuse(why('prAppeared', { number: unseen.number, name: b.name, repoId }))
  return prs.head
}

/** Closes the PRs, then deletes the branch there, each only while the ticket is still done with it. */
async function dropRemote(
  b: LeftoverBranch,
  prs: BranchPr[],
  at: Place,
  held: () => Why | null,
  done: Done,
  log: (text: string) => void,
  projectId: number,
) {
  for (const pr of prs) {
    const taken = held()
    if (taken) refuse(taken)
    await closePr(at.repoPath, pr.number, at.slug).catch((err: unknown) =>
      refuse(why('prStuck', { number: pr.number, said: gitSaid(err) })),
    )
    done.prs.push(`gh pr reopen ${at.slug ? `${pr.number} --repo ${at.slug}` : pr.url}`)
    log(`closed PR #${pr.number}`)
  }
  const taken = held()
  if (taken) refuse(taken)
  await deleteOriginBranch(at.repoPath, b.name, b.remote!, ORIGIN_TIMEOUT)
  done.pushes.push(b.restoreRemote!)
  log(`deleted ${at.github ? "GitHub's" : "origin's"} branch ${b.name} @ ${b.remote}`)
  if (prs.length) refreshPrsInBackground(projectId)
}

/** A row of the first card. `shared` is a report already read for a row that is in no repo. */
export function deleteTicket(
  item: DeleteItem,
  ctx: Ctx,
  shared: CleanupReport | null,
): Promise<DeleteResult> {
  return settle(ctx.projectId, item, async (done) => {
    const seen = item.seen!
    const accepts = new Set(item.accept)
    const report = shared ?? (await closedReport(ctx.projectId, [item]))
    const t = ticketIn(report, item)
    const row = pendingRow(t)
    const branches = row?.branches ?? []
    const trees = row?.worktrees ?? []

    // What was shown, against what is there now.
    for (const was of seen.branches) {
      const b = t.branches.find((x) => x.name === was.name && x.repo?.path === was.path)
      if (!b) continue
      if (b.stays) refuse(b.stays)
      if (was.remote && b.remote && b.remoteStays) refuse(b.remoteStays)
      if ((b.local && b.local !== was.local) || (goesOnGithub(b) && b.remote !== was.remote))
        refuse(why('moved', { name: b.name }))
    }
    for (const b of branches)
      if (!seen.branches.some((was) => was.name === b.name && was.path === b.repo!.path))
        refuse(why('appeared', { name: b.name }))
    for (const was of seen.worktrees) {
      const now = t.branches.flatMap((b) => b.worktrees).filter((w) => sameFolder(w.path, was.path))
      const stays = now[0] && !trees.some((w) => sameFolder(w.path, was.path)) ? now[0].stays : null
      if (stays) refuse(stays)
    }
    const shownChanges = (w: LeftoverWorktree) => seen.worktrees.find((was) => sameFolder(was.path, w.path))
    for (const w of trees) {
      const was = shownChanges(w) ?? refuse(why('appeared', { name: w.path }))
      if (!w.gone && was.head !== w.head) refuse(why('moved', { name: w.path }))
      if (!w.changes) continue
      if (!was.changes || !accepts.has('uncommitted')) refuse(why('uncommitted', { path: w.path }))
      if (was.changes !== w.changes.key) refuse(why('changed', { path: w.path }))
    }
    if (row?.warnings.includes('unmerged') && !accepts.has('unmerged')) refuse(why('unmerged'))

    // What could stop it half-way, before anything goes.
    const places = new Map<string, Place>()
    for (const b of branches)
      if (!places.has(b.repo!.path)) places.set(b.repo!.path, await placeOf(report, b))
    const placeAt = (b: LeftoverBranch) => places.get(b.repo!.path)!
    const branchOf = (w: LeftoverWorktree) =>
      branches.find((b) => b.worktrees.some((x) => x.path === w.path))!
    const paths = trees.map((w) => w.path)
    const going = [...places].map(([at, { rows, clones }]) => {
      const mine = branches.filter((b) => b.repo!.path === at)
      const named = (list: LeftoverBranch[]) => list.map((b) => b.name)
      return { rows, clones, names: named(mine), onOrigin: named(mine.filter(goesOnGithub)) }
    })
    const held = () => takenUp(t.id, going, paths)
    const remotes: { b: LeftoverBranch; prs: BranchPr[] }[] = []
    for (const b of branches.filter(goesOnGithub))
      remotes.push({ b, prs: await checkRemote(b, placeAt(b), ctx, seen.prs) })
    for (const w of trees) {
      const links = w.gone ? [] : await linksOut(w.path)
      if (typeof links === 'string') refuse(why('said', { said: links }))
    }

    // No preview starts from a worktree until the item is done: one would build in a folder going away.
    const keys = new Set(paths.map(folderKey))
    const release = holdPreviews((p) => keys.has(folderKey(p)))
    try {
      for (const { b, prs } of remotes)
        await dropRemote(b, prs, placeAt(b), held, done, logOf(ctx, t, b), ctx.projectId)
      // The only copy of something goes after all that is not.
      for (const w of [...trees].sort((a, b) => Number(!!a.changes) - Number(!!b.changes))) {
        const b = branchOf(w)
        const taken = held()
        if (taken) refuse(taken)
        const { repoPath } = placeAt(b)
        // Read once more, right before git is asked: with nothing to lose git itself refuses a late edit.
        const unchanged = async () => {
          const now = await uncommittedIn(w.path)
          return now && now.key !== w.changes!.key ? whySaid(why('changed', { path: w.path })) : null
        }
        const took = await takeDownTree(w, {
          projectId: ctx.projectId,
          repoPath,
          gitHere: gitCommand(b.repo, t.repo),
          actor: ctx.actor,
          ...(w.changes ? { withChanges: unchanged } : {}),
        })
        for (const line of treeLines(w, took)) logOf(ctx, t, b)(line)
        done.unlinked.push(...took.unlinked)
        if (took.stop)
          refuse(
            took.stop.at === 'preview'
              ? why('preview', { path: w.path })
              : why('said', { said: took.stop.said }),
          )
        done.removed.push(w.path)
        done.trees.push(took.restore!)
      }
      for (const b of branches) {
        if (!b.local) continue
        const { repoPath } = placeAt(b)
        // `update-ref` deletes a branch wherever it is checked out: asked of git once more.
        const on = (await listWorktrees(repoPath)).find(
          (w) => w.branch === b.name || w.updates?.includes(b.name),
        )
        if (on) refuse(why('said', { said: `${b.name} is checked out in ${on.path}` }))
        const taken = held()
        if (taken) refuse(taken)
        await deleteLocalBranch(repoPath, b.name, b.local)
        done.branches.push(b.restore!)
        logOf(ctx, t, b)(`deleted the branch ${b.name} @ ${b.local}`)
      }
      await dropEntries(t, seen.entries, ctx, done, held)
    } finally {
      release()
    }
  })
}

/** The ticket's workspaces whose folder is gone, each looked at again: only the board's entry goes. */
async function dropEntries(t: LeftoverTicket, shown: number[], ctx: Ctx, done: Done, held: () => Why | null) {
  const ids = t.entries.filter((e) => !e.stays && shown.includes(e.id)).map((e) => e.id)
  if (!ids.length) return
  for (const p of activePreviews().filter((p) => ids.includes(p.workspaceId)))
    await stopRun(p.workspaceId, p.runId, 'its workspace was removed', ctx.actor)
  const taken = held()
  if (taken) refuse(taken)
  const rows = db
    .select()
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.ticketId, t.id), inArray(schema.workspaces.id, ids)))
    .all()
  for (const w of rows) {
    if (w.path && fs.existsSync(w.path)) continue
    deleteWorkspace(w.id, ctx.actor)
    done.entries++
  }
}

/** A row of the second card. */
export function deleteGithub(item: DeleteItem, ctx: Ctx): Promise<DeleteResult> {
  return settle(ctx.projectId, item, async (done) => {
    const report = await closedReport(ctx.projectId, [item])
    const t = ticketIn(report, item)
    const named = t.branches.filter((x) => x.name === item.branch && x.repo?.id === item.repoId)
    // Of two clones that know it, the one it is listed under.
    const b = named.find((x) => x.remote) ?? named[0]
    if (!b) return
    if (b.stays) refuse(b.stays)
    if (!b.remote) {
      const at = report.repos.find((r) => r.id === b.repo?.id)
      const error = at && ctx.fetchErrors.get(pathKey(at.path))
      if (error) refuse(why('offline', { host: at.github ? 'GitHub' : 'origin', said: error }))
      return
    }
    if (b.remoteStays) refuse(b.remoteStays)
    if (b.remote !== item.sha) refuse(why('moved', { name: b.name }))
    // It is here again: it goes from the first card, with what is here.
    const row = githubRows(t).find((r) => r.branch === b) ?? refuse(why('appeared', { name: b.name }))
    if (row.warnings.includes('unmerged') && !item.accept?.includes('unmerged')) refuse(why('unmerged'))
    const at = await placeOf(report, b)
    const prs = await checkRemote(b, at, ctx, item.seen!.prs)
    const held = () => takenUp(t.id, [{ ...at, names: [b.name], onOrigin: [b.name] }], [])
    await dropRemote(b, prs, at, held, done, logOf(ctx, t, b), ctx.projectId)
  })
}
