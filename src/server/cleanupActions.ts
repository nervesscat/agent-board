import fs from 'node:fs'

import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import type { Warning, Why } from '#/lib/cleanupCards'
import { CLEANUP_DELETE_JOB } from '#/lib/cleanupResults'
import { logActivity } from './activity'
import {
  cleanupReport,
  clonesOfTicket,
  folderKey,
  gitCommand,
  type LeftoverBranch,
  pathKey,
  sameFolder,
} from './cleanup'
import { closedReport, deleteGithub, deleteTicket } from './cleanupTicket'
import { linksOut, takeDownTree, treeLines, type Unlinked } from './cleanupWorktree'
import {
  deleteLocalBranch,
  deleteOriginBranch,
  gitSaid,
  listWorktrees,
  originSymref,
  worktreeChanges,
} from './git'
import { HttpError } from './http'
import { runAsJob, type JobWork } from './jobWork'
import { holdPreviews } from './managedPreview'
import { getProject } from './projects'
import { dropListings, fetchRepo, fetchStatus } from './push'
import { listRepos } from './repos'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * Deleting what closed tickets left behind, by one of two rules.
 *
 * By the ticket's stage (`ticket`, `github`: `cleanupTicket.ts`): the Cleanup page's, the human's alone.
 *
 * By where the work got (`local`, `remote`, `worktrees`, here): a landed branch deleted here, on origin, or
 * with its worktrees. The human may do all three; an agent (the `cleanup_delete` tool, or the same route)
 * the local branch alone: a request of theirs with anything else in it is refused whole. Each item is checked again just before it is acted on, on git's
 * state as it is then (origin fetched first; when it cannot be, what is here is judged as of the last
 * fetch and nothing on origin goes) and against the commit the caller saw, the same checks for both;
 * the deletions in one checkout run one at a time. Nothing is forced: a worktree with changes, a branch that moved and an origin branch someone pushed to are all left alone. A worktree's
 * links are removed as links before it, so git never deletes through one what lies out of it
 * (`worktreeLinks.ts`).
 */

export const DELETE_KINDS = ['local', 'remote', 'worktrees', 'ticket', 'github'] as const
export type DeleteKind = (typeof DELETE_KINDS)[number]
/** What an agent may delete (an allowlist): a local branch, never a worktree nor a branch on origin. */
export const AGENT_DELETE_KINDS = ['local'] as const satisfies readonly DeleteKind[]
const agentMay: ReadonlySet<DeleteKind> = new Set(AGENT_DELETE_KINDS)
/** What an agent asking for what is the human's alone is answered, by kind: origin's first. */
const HUMAN_ONLY: [DeleteKind, string][] = [
  ['ticket', 'only the human deletes all a ticket left, from the Cleanup page'],
  ['github', 'only the human deletes branches on GitHub, from the Cleanup page'],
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
const sha = z.string().regex(FULL_SHA, 'a full commit sha').nullable()
/** What the page showed of a row it asks for: nothing that is not in it goes. */
const Seen = z.object({
  branches: z
    .array(
      z.object({
        repoId: z.number().int(),
        /** The checkout it is in: the repo's, or another clone of it on this machine. */
        path: z.string().min(1).max(1000),
        name: z.string().min(1).max(250),
        local: sha,
        remote: sha,
      }),
    )
    .max(100),
  /** Each worktree, with the commit it was at and the key of its uncommitted changes (null when it had none). */
  worktrees: z
    .array(
      z.object({
        path: z.string().min(1).max(1000),
        head: sha,
        changes: z.string().max(100).nullable(),
      }),
    )
    .max(100),
  /** The workspaces whose folder is gone, by id. */
  entries: z.array(z.number().int()).max(500),
  /** The open PRs that close. */
  prs: z.array(z.object({ repoId: z.number().int(), number: z.number().int() })).max(100),
})
/** The warnings the human ticked the row in spite of. */
const Accept = z.array(z.enum(['unmerged', 'uncommitted'])).max(2)
/** One request's items as the route takes them: any kind, each with what the caller saw of it. */
export const DeleteItems = z
  .array(
    z.discriminatedUnion('kind', [
      deleteItem(['local', 'remote', 'worktrees']).extend({
        worktrees: z.array(z.string().min(1).max(1000)).max(50).optional(),
      }),
      deleteItem(['ticket']).extend({ branch: z.string().max(250), seen: Seen, accept: Accept }),
      deleteItem(['github']).extend({ repoId: z.number().int(), seen: Seen, accept: Accept }),
    ]),
  )
  .min(1)
  .max(1000)
  // Many rows are the page's Delete all; the other kinds keep the limit an agent's request has.
  .refine(
    (items) => items.length <= 200 || items.every((i) => i.kind === 'ticket' || i.kind === 'github'),
    'at most 200 items',
  )
/** One request's items as the `cleanup_delete` tool takes them: local branches alone, the same limits. */
export const AgentDeleteItems = z.array(deleteItem(AGENT_DELETE_KINDS)).min(1).max(200)

export interface DeleteItem {
  ticketId: number
  branch: string
  /**
   * The local branch, origin's, or the branch's worktrees and then the local branch, each only once it
   * landed; or by the ticket's stage: all the ticket left on this machine (`ticket`, `branch` is then only
   * its name in messages), or a branch it left on GitHub alone (`github`).
   */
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
  /** What the human was shown (`ticket`, `github`): what differs since is refused. */
  seen?: z.infer<typeof Seen>
  /** The warnings they were shown and went on with. */
  accept?: Warning[]
}

export interface DeleteResult extends DeleteItem {
  /** Deleted, or already gone. */
  ok: boolean
  outcome: 'deleted' | 'gone' | 'refused' | 'failed'
  /** Why it was refused or failed, or how it was already gone. */
  reason: string | null
  /** The same as a text of the page's, when there is one. */
  why?: Why
  /** The worktrees removed, also when a later step failed. */
  removed: string[]
  /**
   * The links out of a worktree removed before it, each the link alone: what it leads to (`target`,
   * as the link held it) stays.
   */
  unlinked: Unlinked[]
  /** The commands that put back what was deleted. */
  restore: string[]
}

/** How long a push to origin may take. */
export const ORIGIN_TIMEOUT = 60_000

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

/** `inTurn` in several repositories at once, taken in one order by all, so that no two wait for each other. */
async function inTurnOfAll<T>(repoPaths: string[], work: () => Promise<T>): Promise<T> {
  const keys = [...new Set(await Promise.all(repoPaths.map(repositoryOf)))].sort()
  const next = (i: number): Promise<T> => (i < keys.length ? queued(keys[i]!, () => next(i + 1)) : work())
  return next(0)
}

async function queued<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
  const tail = next.catch(() => {})
  queues.set(key, tail)
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key)
  })
  return next
}

export const result = (
  item: DeleteItem,
  outcome: DeleteResult['outcome'],
  reason: string | null,
  done: { removed?: string[]; unlinked?: Unlinked[]; restore?: string[]; why?: Why } = {},
): DeleteResult => ({
  ...item,
  ok: outcome === 'deleted' || outcome === 'gone',
  outcome,
  reason,
  removed: done.removed ?? [],
  unlinked: done.unlinked ?? [],
  restore: done.restore ?? [],
  ...(done.why ? { why: done.why } : {}),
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
    opts.onProgress?.({ done: ++landed, step: `${`#${r.ticketId} ${r.branch}`.trim()}: ${r.outcome}` })
  }
  /** The human's by the ticket's stage: one after the other, a lane before the tickets above it. */
  const byStage = (item: DeleteItem) => item.kind === 'ticket' || item.kind === 'github'
  type Group = { key: string; repoPaths: string[]; at: number[] }
  const groups: Group[] = []
  const rows: { i: number; depth: number; key: string; repoPaths: string[] }[] = []
  const clones = await Promise.all(
    items.map((item) => (item.kind === 'ticket' ? clonesOfTicket(projectId, item.ticketId) : [])),
  )
  items.forEach((item, i) => {
    const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, item.ticketId)).get()
    if (!t || t.projectId !== projectId) {
      results[i] = result(item, 'refused', `#${item.ticketId} is no ticket of this project`)
      return landedNow(i)
    }
    // A ticket's row may be in several repos, or in none when only old workspaces are left of it.
    const asked =
      item.kind === 'ticket'
        ? [...new Set((item.seen?.branches ?? []).map((b) => b.repoId))]
        : [item.repoId ?? t.repoId]
    const found = asked.map((id) => (id ? repos.find((r) => r.id === id) : repos[0]) ?? null)
    if (found.includes(null)) {
      results[i] = result(
        item,
        'refused',
        item.repoId ? `repo ${item.repoId} is no repo of this project` : 'the ticket has no repo',
      )
      return landedNow(i)
    }
    const repoPaths = [...found.map((r) => r!.repoPath), ...clones[i]!].sort()
    const key = repoPaths.map((p) => pathKey(p)).join('\0')
    if (byStage(item)) return rows.push({ i, depth: depthOf(t), key, repoPaths })
    const group = groups.find((g) => g.key === key)
    if (group) group.at.push(i)
    else groups.push({ key, repoPaths, at: [i] })
  })
  // A lane's work was merged into the branch above it, and is judged by it: that one goes after.
  const inOrder: Group[] = []
  for (const { i, key, repoPaths } of rows.sort((a, b) => b.depth - a.depth || a.i - b.i)) {
    const last = inOrder.at(-1)
    if (last?.key === key) last.at.push(i)
    else inOrder.push({ key, repoPaths, at: [i] })
  }
  // Origin's branches as they are now, not as of the last fetch: what goes here may have landed only
  // in a branch deleted there since. A fetch that fails (no network) stops origin's items alone.
  // One already under way may have read origin before that: a new one follows it. Once per request.
  const fetchErrors = new Map<string, string | null>()
  const fetchNow = async (repoPath: string) => {
    if (fetchErrors.has(pathKey(repoPath))) return
    if (fetchStatus(repoPath).fetching) await fetchRepo(repoPath, { force: true })
    await fetchRepo(repoPath, { force: true })
    fetchErrors.set(pathKey(repoPath), fetchStatus(repoPath).error)
  }
  const run = ({ repoPaths, at }: Group) =>
    inTurnOfAll(repoPaths, async () => {
      for (const repoPath of repoPaths) await fetchNow(repoPath)
      // Only the board's own entries: one look at the project answers for all of them.
      const asked = at.map((i) => items[i]!)
      const entriesOnly = repoPaths.length ? null : await closedReport(projectId, asked)
      for (const i of at) {
        const item = items[i]!
        const ctx = { projectId, actor, fetchErrors }
        try {
          results[i] =
            item.kind === 'ticket'
              ? await deleteTicket(item, ctx, entriesOnly)
              : item.kind === 'github'
                ? await deleteGithub(item, ctx)
                : await deleteOne(projectId, item, actor, fetchErrors.get(pathKey(repoPaths[0]!)) ?? null)
        } catch (err) {
          results[i] = result(item, 'failed', gitSaid(err))
        } finally {
          // The ticket's git panel and the push dots read the checkout afresh.
          for (const repoPath of repoPaths) dropListings(repoPath)
          landedNow(i)
        }
      }
    })
  await Promise.all(groups.map(run))
  for (const group of inOrder) await run(group)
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
      title: titleOf(items),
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

/** How many tickets a ticket is under. */
function depthOf(t: schema.Ticket): number {
  let n = 0
  for (let up = t.parentId; up && n < 50; n++)
    up =
      db.select({ up: schema.tickets.parentId }).from(schema.tickets).where(eq(schema.tickets.id, up)).get()
        ?.up ?? null
  return n
}

function titleOf(items: DeleteItem[]) {
  const n = items.length
  if (items.every((item) => item.kind === 'ticket'))
    return n === 1 ? `Clean up after #${items[0]!.ticketId}` : `Clean up after ${n} tickets`
  const where = items.every((item) => item.kind === 'github') ? ' on GitHub' : ''
  return `Delete ${n === 1 ? '1 branch' : `${n} branches`}${where}`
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
  const b = t.branches.find((x) => x.name === item.branch && x.repo?.id === repoId && !x.elsewhere)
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
      const took = await takeDownTree(w, { projectId, repoPath, gitHere, actor })
      for (const line of treeLines(w, took)) log(line)
      unlinked.push(...took.unlinked)
      if (took.stop) {
        const { at, said } = took.stop
        // Nothing was touched yet: the preview that came up is why, not a half-done removal.
        if (at === 'preview' && !removed.length) return result(item, 'refused', said)
        const kept =
          at === 'preview' || at === 'link' ? `${w.path} and ${b.name} are kept` : `${b.name} is kept`
        return result(item, 'failed', `${said}; ${kept}`, { removed, unlinked, restore })
      }
      removed.push(w.path)
      restore.push(took.restore!)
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
