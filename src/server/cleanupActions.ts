import fs from 'node:fs'
import path from 'node:path'

import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import { CLEANUP_DELETE_JOB } from '#/lib/cleanupResults'
import { logActivity } from './activity'
import {
  cleanupReport,
  folderKey,
  gitCommand,
  type LeftoverBranch,
  type LinkedPreview,
  pathKey,
  sameFolder,
  shellArg,
} from './cleanup'
import { deleteWorkspace } from './features'
import {
  deleteLocalBranch,
  deleteOriginBranch,
  eachTrackedFile,
  gitSaid,
  listWorktrees,
  originSymref,
  removeWorktree,
  worktreeChanges,
} from './git'
import { HttpError } from './http'
import { runAsJob, type JobWork } from './jobWork'
import { stopLinkPreview } from './linkPreview'
import { activePreviews, holdPreviews, type ManagedPreview, previewsSettled } from './managedPreview'
import { stopRun } from './runs'
import { getProject } from './projects'
import { dropListings, fetchRepo, fetchStatus } from './push'
import { listRepos } from './repos'
import { inBatches, removeLink, type WorktreeLink, type WorktreeRepo, worktreeLinks } from './worktreeLinks'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * The Cleanup page's delete actions: a closed ticket's worked branch deleted here, on origin, or with
 * its worktrees. The human may do all three; an agent (the `cleanup_delete` tool, or the same route)
 * the local branch alone: a request of theirs with a worktree or a branch on origin in it is refused
 * whole, those staying the human's. Each item is checked again just before it is acted on, on git's
 * state as it is then (origin fetched first; when it cannot be, what is here is judged as of the last
 * fetch and nothing on origin goes) and against the commit the caller saw, the same checks for both;
 * the deletions in one checkout run one at a time. Nothing is forced: a worktree with changes, a branch that moved and an origin branch someone pushed to are all left alone. A worktree's
 * links are removed as links before it, so git never deletes through one what lies out of it
 * (`worktreeLinks.ts`).
 */

export const DELETE_KINDS = ['local', 'remote', 'worktrees'] as const
export type DeleteKind = (typeof DELETE_KINDS)[number]
/** What an agent may delete (an allowlist): a local branch, never a worktree nor a branch on origin. */
export const AGENT_DELETE_KINDS = ['local'] as const satisfies readonly DeleteKind[]
const agentMay: ReadonlySet<DeleteKind> = new Set(AGENT_DELETE_KINDS)
/** What an agent asking for what is the human's alone is answered, by kind: origin's first. */
const HUMAN_ONLY: [DeleteKind, string][] = [
  ['remote', 'only the human deletes branches on origin, from the Cleanup page'],
  ['worktrees', 'only the human removes worktrees, from the Cleanup page'],
]
/** A full commit sha, as the report gives it (SHA-1 or SHA-256). */
export const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/** One item to delete, of the kinds the caller may ask for. */
const deleteItem = (kinds: readonly [DeleteKind, ...DeleteKind[]]) =>
  z.object({
    ticketId: z.number().int(),
    branch: z.string().min(1).max(250),
    kind: z.enum(kinds),
    sha: z.string().regex(FULL_SHA, 'a full commit sha').nullable(),
    repoId: z.number().int().optional(),
  })
/** One request's items as the route takes them: any kind, and the worktrees seen for `worktrees`. */
export const DeleteItems = z
  .array(
    deleteItem(DELETE_KINDS).extend({ worktrees: z.array(z.string().min(1).max(1000)).max(50).optional() }),
  )
  .min(1)
  .max(200)
/** One request's items as the `cleanup_delete` tool takes them: local branches alone, the same limits. */
export const AgentDeleteItems = z.array(deleteItem(AGENT_DELETE_KINDS)).min(1).max(200)

export interface DeleteItem {
  ticketId: number
  branch: string
  /** The local branch, origin's, or the branch's worktrees and then the local branch. */
  kind: DeleteKind
  /**
   * The commit the caller saw: origin's for `remote`, the local branch's otherwise (null when there
   * was none). One that moved since is not deleted.
   */
  sha: string | null
  /** The repo the branch is in, one of the ticket's (the report's `repo.id`); its first when left out. */
  repoId?: number
  /** The worktrees the caller saw listed (`worktrees`): one that is not among them is never removed. */
  worktrees?: string[]
}

export interface DeleteResult extends DeleteItem {
  /** Deleted, or already gone. */
  ok: boolean
  outcome: 'deleted' | 'gone' | 'refused' | 'failed'
  /** Why it was refused or failed, or how it was already gone. */
  reason: string | null
  /** The worktrees removed, also when a later step failed. */
  removed: string[]
  /**
   * The links out of a worktree removed before it, each the link alone: what it leads to (`target`,
   * as the link held it) stays.
   */
  unlinked: { path: string; target: string }[]
  /** The commands that put back what was deleted. */
  restore: string[]
}

/** How long a push to origin may take. */
const ORIGIN_TIMEOUT = 60_000

/**
 * Each repository's deletions, one after the other, whichever of its worktrees they are asked
 * through: git's ref and worktree locks never collide. They outlive this module: the board hot-reloads
 * its server code (`vite dev`), and a deletion asked after a reload waits for one asked before it.
 */
type Queues = Map<string, Promise<unknown>>
const QUEUES = Symbol.for('agent-board.cleanupQueues')
const queues: Queues = ((globalThis as { [QUEUES]?: Queues })[QUEUES] ??= new Map())

/** A repository by its main checkout, the first worktree git lists; a path git cannot read is its own. */
const repositoryOf = (repoPath: string) =>
  listWorktrees(repoPath).then(
    (trees) => pathKey(trees[0]?.path ?? repoPath),
    () => pathKey(repoPath),
  )

async function inTurn<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
  const key = await repositoryOf(repoPath)
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
  const tail = next.catch(() => {})
  queues.set(key, tail)
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key)
  })
  return next
}

const result = (
  item: DeleteItem,
  outcome: DeleteResult['outcome'],
  reason: string | null,
  done: { removed?: string[]; unlinked?: DeleteResult['unlinked']; restore?: string[] } = {},
): DeleteResult => ({
  ...item,
  ok: outcome === 'deleted' || outcome === 'gone',
  outcome,
  reason,
  removed: done.removed ?? [],
  unlinked: done.unlinked ?? [],
  restore: done.restore ?? [],
})

const short = (sha: string) => sha.slice(0, 7)

/** One item landed: how many of the request's are done, and which one it was (`#12 lane/47: deleted`). */
export interface DeleteProgress {
  done: number
  step: string
}

/**
 * What a request may not ask for, before anything is looked at: an agent's worktree or branch on
 * origin (403, the human's alone), and a project that does not exist (404). Kept apart so a job is
 * never started for a request that is refused whole.
 */
function checkRequest(projectId: number, items: DeleteItem[], opts: { agent?: boolean }) {
  if (opts.agent) {
    const refused = new Set(items.map((item) => item.kind).filter((kind) => !agentMay.has(kind)))
    if (refused.size)
      throw new HttpError(
        403,
        HUMAN_ONLY.find(([kind]) => refused.has(kind))?.[1] ??
          'only the human deletes that, from the Cleanup page',
      )
  }
  getProject(projectId)
}

/**
 * Deletes what the caller confirmed, item by item: one refused or failing does not stop the rest.
 * Answers each item's outcome, in the order asked. An agent's request with anything but a local branch
 * in it, a worktree or a branch on origin, is refused whole (403), before anything is looked at.
 *
 * `onProgress` hears each item as it lands, whichever repository it is in (`done` counts them as they
 * land; one item is reported once, with the outcome it got).
 */
export async function deleteLeftovers(
  projectId: number,
  items: DeleteItem[],
  actor: string,
  opts: { agent?: boolean; onProgress?: (progress: DeleteProgress) => void } = {},
): Promise<DeleteResult[]> {
  checkRequest(projectId, items, opts)
  const repos = listRepos(projectId)
  const results: DeleteResult[] = []
  let landed = 0
  const landedNow = (i: number) => {
    const r = results[i]!
    opts.onProgress?.({ done: ++landed, step: `#${r.ticketId} ${r.branch}: ${r.outcome}` })
  }
  const byRepo = new Map<string, { repoPath: string; at: number[] }>()
  items.forEach((item, i) => {
    const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, item.ticketId)).get()
    if (!t || t.projectId !== projectId) {
      results[i] = result(item, 'refused', `#${item.ticketId} is no ticket of this project`)
      return landedNow(i)
    }
    const repoId = item.repoId ?? t.repoId
    const repo = (repoId ? repos.find((r) => r.id === repoId) : repos[0]) ?? null
    if (!repo) {
      results[i] = result(
        item,
        'refused',
        item.repoId ? `repo ${item.repoId} is no repo of this project` : 'the ticket has no repo',
      )
      return landedNow(i)
    }
    const key = pathKey(repo.repoPath)
    if (!byRepo.has(key)) byRepo.set(key, { repoPath: repo.repoPath, at: [] })
    byRepo.get(key)!.at.push(i)
  })
  await Promise.all(
    [...byRepo.values()].map(({ repoPath, at }) =>
      inTurn(repoPath, async () => {
        // Origin's branches as they are now, not as of the last fetch: what goes here may have landed only
        // in a branch deleted there since. A fetch that fails (no network) stops origin's items alone.
        // One already under way may have read origin before that: a new one follows it.
        if (fetchStatus(repoPath).fetching) await fetchRepo(repoPath, { force: true })
        await fetchRepo(repoPath, { force: true })
        const fetchError = fetchStatus(repoPath).error
        for (const i of at) {
          const item = items[i]!
          try {
            results[i] = await deleteOne(projectId, item, actor, fetchError)
          } catch (err) {
            results[i] = result(item, 'failed', gitSaid(err))
          } finally {
            // The ticket's git panel and the push dots read the checkout afresh.
            dropListings(repoPath)
            landedNow(i)
          }
        }
      }),
    ),
  )
  return results
}

/**
 * The same deletion as a job: the request is checked first (403 for an agent's worktree or branch on
 * origin, 404 for an unknown project, nothing started), then the work runs behind a job of the
 * registry that reports each item as it lands and ends with the results themselves. The route answers
 * the job at once; a caller that waits (`results`, the MCP tool) gets the array or the throw.
 */
export function startCleanupDelete(
  projectId: number,
  items: DeleteItem[],
  actor: string,
  opts: { agent?: boolean } = {},
): JobWork<DeleteResult[]> {
  checkRequest(projectId, items, opts)
  return runAsJob(
    {
      kind: CLEANUP_DELETE_JOB,
      title: items.length === 1 ? 'Delete 1 branch' : `Delete ${items.length} branches`,
      projectId,
      actor,
      total: items.length,
      href: `/projects/${projectId}/cleanup`,
    },
    (report) =>
      deleteLeftovers(projectId, items, actor, {
        ...opts,
        onProgress: ({ done, step }) => report(done, step),
      }),
  )
}

async function deleteOne(
  projectId: number,
  item: DeleteItem,
  actor: string,
  fetchError: string | null,
): Promise<DeleteResult> {
  const report = await cleanupReport(projectId, { only: [item.ticketId] })
  const t = report.tickets[0]
  if (!t) return result(item, 'refused', `#${item.ticketId} is not done, cancelled or archived any more`)
  // One name may be a branch in each of the ticket's repos: only the one asked for is acted on.
  const repoId = item.repoId ?? t.repo?.id
  const b = t.branches.find((x) => x.name === item.branch && x.repo?.id === repoId)
  if (!b) {
    const elsewhere = t.branches.filter((x) => x.name === item.branch && x.repo).map((x) => x.repo!)
    const where = elsewhere.map((r) => `${r.name} (repoId ${r.id})`).join(', ')
    return result(
      item,
      'refused',
      `${item.branch} is no branch of #${t.id}${where ? ` in that repo: it is in ${where}` : ''}`,
    )
  }
  // Before anything else: a listing git could not make says nothing about what is gone.
  const blocked = report.deleteOff ?? report.repos.find((r) => r.id === b.repo?.id)?.error ?? null
  if (blocked || !b.repo) return result(item, 'refused', blocked ?? 'the ticket has no repo')
  // A protected branch is never deleted, in any form, nor anything with it.
  if (b.protected) return result(item, 'refused', b.protected)
  const repoPath = b.repo.path
  const gitHere = gitCommand(b.repo, t.repo)
  const inRepo = b.repo.id === t.repo?.id ? '' : ` in ${b.repo.name}`
  const log = (text: string) =>
    logActivity({
      projectId,
      actor,
      kind: 'git',
      text: `${escapeMarkdown(`${text}${inRepo}`)} of #${t.id}`,
      refType: 'ticket',
      refId: t.id,
    })

  if (item.kind === 'remote') {
    if (fetchError) return result(item, 'refused', `origin could not be fetched to check it: ${fetchError}`)
    if (!b.remote) return result(item, 'gone', `origin has no ${b.name} any more`)
    if (b.remote !== item.sha)
      return result(item, 'refused', `origin's ${b.name} moved since: now at ${short(b.remote)}`)
    if (!b.can.remote.ok) return result(item, 'refused', b.can.remote.reason)
    // Looked at on origin just before the push: a symbolic ref there is an alias, and the push would
    // delete the branch it points at too.
    const alias = await originSymref(repoPath, b.name, ORIGIN_TIMEOUT)
    if (alias)
      return result(
        item,
        'refused',
        `origin's ${b.name} is a symbolic ref to ${alias}: deleting it would delete ${alias} too`,
      )
    await deleteOriginBranch(repoPath, b.name, b.remote, ORIGIN_TIMEOUT)
    log(`deleted origin's branch ${b.name} @ ${b.remote}`)
    return result(item, 'deleted', null, { restore: [b.restoreRemote!] })
  }

  if (item.kind === 'local') return deleteLocal(item, b, repoPath, log)

  // The worktrees, then the local branch.
  const sent = item.worktrees ?? []
  if (sent.some((p) => sameFolder(p, repoPath) || b.worktrees.some((w) => w.main && sameFolder(w.path, p))))
    return result(item, 'refused', 'the main checkout is never removed')
  const trees = b.worktrees.filter((w) => !w.main)
  if (!trees.length) {
    if (!b.local) return result(item, 'gone', `${b.name} and its worktrees are gone already`)
    return deleteLocal(item, b, repoPath, log)
  }
  if (b.local && b.local !== item.sha)
    return result(item, 'refused', `${b.name} moved since: now at ${short(b.local)}`)
  const unseen = trees.filter((w) => !sent.some((p) => sameFolder(p, w.path)))
  if (unseen.length)
    return result(
      item,
      'refused',
      `${unseen.map((w) => w.path).join(', ')} came up since: refresh and confirm again`,
    )
  if (!b.can.worktrees.ok) return result(item, 'refused', b.can.worktrees.reason)
  // No preview starts from them until the item is done: one would build in a folder going away.
  const keys = new Set(trees.map((w) => folderKey(w.path)))
  const release = holdPreviews((p) => keys.has(folderKey(p)))
  try {
    // All of them are checked before any is removed: git refuses one with changes, and a refusal
    // half-way would leave the rest removed for nothing.
    for (const w of trees) {
      // A folder deleted by hand leaves git a worktree to prune (`git worktree prune`), not one to remove.
      if (!fs.existsSync(w.path))
        return result(item, 'refused', `${w.path} is gone: git worktree prune drops it`)
      const changes = await worktreeChanges(w.path).catch((err: unknown) => [gitSaid(err)])
      if (changes.length)
        return result(
          item,
          'refused',
          `${w.path} has changes or untracked files: ${changes.slice(0, 3).join(', ')}${changes.length > 3 ? ', …' : ''}`,
        )
      const links = await linksOut(w.path)
      if (typeof links === 'string') return result(item, 'refused', links)
    }
    const removed: string[] = []
    const unlinked: DeleteResult['unlinked'] = []
    // A worktree on the branch can only be added back once the branch is.
    const restore: string[] = []
    for (const w of trees) {
      const late = await stopPreviews(w.path, actor)
      if (late) {
        const why = `a preview started from ${w.path} meanwhile, on #${late.ticketId}`
        return removed.length
          ? result(item, 'failed', `${why}; ${w.path} and ${b.name} are kept`, { removed, unlinked, restore })
          : result(item, 'refused', why)
      }
      await stopLinkPreviews(w.linkedPreviews, actor)
      // Looked for again: a link made since the check goes as a link too.
      const links = await linksOut(w.path)
      if (typeof links === 'string')
        return result(item, 'failed', `${links}; ${b.name} is kept`, { removed, unlinked, restore })
      const stuck: string[] = []
      await inBatches(links, async (l) => {
        try {
          await removeLink(l)
        } catch (err) {
          return stuck.push(fsSaid(err))
        }
        // The ones within go with the worktree anyway.
        if (!l.outward) return
        unlinked.push({ path: l.path, target: l.target })
        log(`removed the link ${l.path} to ${l.target} (the link alone; ${l.target} stays)`)
      })
      if (stuck.length)
        return result(
          item,
          'failed',
          `${stuck.slice(0, 3).join(', ')}${stuck.length > 3 ? ', …' : ''}; ${w.path} and ${b.name} are kept`,
          { removed, unlinked, restore },
        )
      try {
        await removeWorktree(repoPath, w.path)
      } catch (err) {
        return result(item, 'failed', `${w.path}: ${gitSaid(err)}; ${b.name} is kept`, {
          removed,
          unlinked,
          restore,
        })
      }
      removed.push(w.path)
      restore.push(
        w.branch
          ? `${gitHere} worktree add ${shellArg(w.path)} ${shellArg(w.branch)}`
          : `${gitHere} worktree add --detach ${shellArg(w.path)} ${w.head}`,
      )
      log(`removed the worktree ${w.path} (${w.branch ?? `detached at ${w.head}`})`)
      forgetWorkspaces(projectId, w.path, actor)
    }
    if (b.local) {
      try {
        await deleteLocalBranch(repoPath, b.name, b.local)
      } catch (err) {
        return result(item, 'failed', `${b.name}: ${gitSaid(err)}`, { removed, unlinked, restore })
      }
      log(`deleted the branch ${b.name} @ ${b.local}`)
      restore.unshift(b.restore!)
    }
    return result(item, 'deleted', null, { removed, unlinked, restore })
  } finally {
    release()
  }
}

/**
 * The worktree's links to remove before it; or why it may not go: a repository or another worktree in
 * it (git would delete it with the worktree, whatever it holds), a link out of it that git tracks
 * (removing it would change the worktree), or a folder or link that could not be read.
 */
async function linksOut(worktreePath: string): Promise<WorktreeLink[] | string> {
  let links: WorktreeLink[]
  try {
    const found = await worktreeLinks(worktreePath)
    if (found.repos.length) return reposSaid(worktreePath, found.repos)
    links = found.links
  } catch (err) {
    return `${worktreePath} could not be searched for links out of it: ${fsSaid(err)}`
  }
  const relative = links.map((l) => path.relative(worktreePath, l.path).split(path.sep).join('/'))
  // What git tracks in the top folders the links are in (one git call for all of node_modules'), each
  // file looked at as it comes for a link on its way: a link git tracks, or one over a folder of
  // tracked files. Not a call per link: matching in any case, git takes seconds for a few hundred
  // links over a big index.
  const keys = new Set(relative.map((r) => pathKey(r)))
  const held = new Set<string>()
  try {
    const tops = [...new Set(relative.map((r) => r.split('/')[0]!))]
    await eachTrackedFile(worktreePath, tops, (file) => {
      const key = pathKey(file)
      for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1))
        if (keys.has(key.slice(0, i))) held.add(key.slice(0, i))
      if (keys.has(key)) held.add(key)
    })
  } catch (err) {
    return `${worktreePath}: ${gitSaid(err)}`
  }
  const isTracked = relative.map((r) => held.has(pathKey(r)))
  const tracked = links.filter((l, i) => l.outward && isTracked[i])
  if (tracked.length)
    return `${tracked.map((l) => `${l.path} (to ${l.target})`).join(', ')} leads out of the worktree and git tracks it: removing the link would change the worktree`
  // One within that git tracks is a link git checked out: git deletes it as one.
  return links.filter((l, i) => l.outward || !isTracked[i])
}

/**
 * Why a worktree holding these repositories may not go: git would delete them with it, whatever they
 * hold. A bare one has no `.git` of its own: its folder is the repository.
 */
function reposSaid(worktreePath: string, repos: WorktreeRepo[]): string {
  const n = repos.length
  const bare = repos.filter((r) => r.bare).length
  const plural = n === 1 ? 'its' : 'their'
  let what = `a .git of ${plural} own`
  if (bare === n) what = `a bare repository, with no .git of ${plural} own`
  else if (bare) what = `a .git of ${plural} own, or a bare repository`
  const list = repos
    .slice(0, 3)
    .map((r) => r.path)
    .join(', ')
  return `${list}${n > 3 ? ', …' : ''}: a git repository or worktree in ${worktreePath} (${what}), which would go with it`
}

const fsSaid = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function deleteLocal(
  item: DeleteItem,
  b: LeftoverBranch,
  repoPath: string,
  log: (text: string) => void,
): Promise<DeleteResult> {
  if (!b.local) return result(item, 'gone', `${b.name} is gone already`)
  if (b.local !== item.sha) return result(item, 'refused', `${b.name} moved since: now at ${short(b.local)}`)
  if (!b.can.local.ok) return result(item, 'refused', b.can.local.reason)
  await deleteLocalBranch(repoPath, b.name, b.local)
  log(`deleted the branch ${b.name} @ ${b.local}`)
  return result(item, 'deleted', null, { restore: [b.restore!] })
}

/**
 * A preview the board builds or runs from the worktree stops first, and is waited for until its run
 * settles: one stopped while it copies the live data into the worktree goes on writing there, and git
 * could not delete a folder still filling. The runs waited for are those there before the first stop.
 * The delete holds the folder against new starts (`holdPreviews`); one that runs from it after the
 * stops all the same (one started while a stop waited for taskkill, on Windows) is not waited for but
 * answered, so the worktree stays. Null when no preview runs from it any more.
 */
async function stopPreviews(worktreePath: string, actor: string): Promise<ManagedPreview | null> {
  const here = folderKey(worktreePath)
  const at = (p: string) => folderKey(p) === here
  const settled = previewsSettled(at)
  for (const p of activePreviews().filter((p) => at(p.path)))
    await stopRun(p.workspaceId, p.runId, 'its worktree was removed', actor)
  await settled
  return activePreviews().find((p) => at(p.path)) ?? null
}

/**
 * A server an agent started from the worktree and linked on a workspace registered at it stops too,
 * when the rule of `linkPreview.ts` tells it is that worktree's (that stop logs it): the ones the
 * report read for this delete lists for it (`linkedPreviews`), as it listed them before the worktree's
 * own preview stopped. That list judged each link as once that preview stopped: a link to its port was
 * the preview's, and once the port is free it is no server to ask about; another link on its workspace
 * is an agent's own server, asked about now. One the rule leaves alone, or a link nothing listens on,
 * changes nothing: the removal stays within the worktree.
 */
async function stopLinkPreviews(linked: LinkedPreview[], actor: string) {
  for (const l of linked) await stopLinkPreview(l.workspaceId, actor).catch(() => null)
}

/** The project's workspaces registered at a removed worktree go too. */
function forgetWorkspaces(projectId: number, worktreePath: string, actor: string) {
  const ids = db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, projectId))
    .all()
    .map((x) => x.id)
  const at = db
    .select()
    .from(schema.workspaces)
    .where(inArray(schema.workspaces.ticketId, ids))
    .all()
    .filter((w) => w.path && sameFolder(w.path, worktreePath))
  for (const w of at) deleteWorkspace(w.id, actor)
}
