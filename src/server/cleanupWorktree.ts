import fs from 'node:fs'
import path from 'node:path'

import { eq, inArray } from 'drizzle-orm'

import { db, schema } from '#/db'
import {
  folderKey,
  type LeftoverWorktree,
  type LinkedPreview,
  pathKey,
  sameFolder,
  shellArg,
} from './cleanup'
import { deleteWorkspace } from './features'
import { eachTrackedFile, gitSaid, headSha, removeWorktree } from './git'
import { stopLinkPreview } from './linkPreview'
import { activePreviews, type ManagedPreview, previewsSettled } from './managedPreview'
import { stopRun } from './runs'
import { inBatches, removeLink, type WorktreeLink, type WorktreeRepo, worktreeLinks } from './worktreeLinks'

/**
 * Taking one worktree of a closed ticket down (`cleanupActions.ts` and `cleanupTicket.ts` decide which): what
 * runs from it is stopped, its links go as links, git removes it, and its workspaces are unregistered.
 */

/** A link out of a worktree removed before it, the link alone: what it leads to (`target`) stays. */
export type Unlinked = { path: string; target: string }

/** Why a worktree did not go, before git was asked (`preview`, `links`), at a link, or by git. */
export type TreeStop = { at: 'preview' | 'links' | 'link' | 'git'; said: string }

/** What taking a worktree down did, a line for the ticket's activity each. */
export const treeLines = (w: LeftoverWorktree, took: { stop: TreeStop | null; unlinked: Unlinked[] }) => [
  ...took.unlinked.map(
    (l) => `removed the link ${l.path} to ${l.target} (the link alone; ${l.target} stays)`,
  ),
  ...(took.stop ? [] : [`removed the worktree ${w.path} (${w.branch ?? `detached at ${w.head}`})`]),
]

export async function takeDownTree(
  w: LeftoverWorktree,
  ctx: {
    projectId: number
    repoPath: string
    /** `git`, or `git -C <repo>` for the restore command (`gitCommand`). */
    gitHere: string
    actor: string
    /** Its changes go with it: whether they still are what the human was shown, asked last; why not. */
    withChanges?: () => Promise<string | null>
  },
): Promise<{ stop: TreeStop | null; unlinked: Unlinked[]; restore: string | null }> {
  const { projectId, repoPath, gitHere, actor } = ctx
  const unlinked: Unlinked[] = []
  const stopped = (at: TreeStop['at'], said: string) => ({ stop: { at, said }, unlinked, restore: null })
  const late = await stopPreviews(w.path, actor)
  if (late) return stopped('preview', `a preview started from ${w.path} meanwhile, on #${late.ticketId}`)
  await stopLinkPreviews(w.linkedPreviews, actor)
  // Looked for again: a link made since the check goes as a link too.
  const links = fs.existsSync(w.path) ? await linksOut(w.path) : []
  if (typeof links === 'string') return stopped('links', links)
  const changed = (await movedOn(w)) ?? (await ctx.withChanges?.())
  if (changed) return stopped('links', changed)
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
  })
  if (stuck.length) return stopped('link', `${stuck.slice(0, 3).join(', ')}${stuck.length > 3 ? ', …' : ''}`)
  try {
    const moved = await movedOn(w)
    if (moved) return stopped('git', moved)
    await removeWorktree(repoPath, w.path, { withChanges: !!ctx.withChanges })
  } catch (err) {
    return stopped('git', `${w.path}: ${gitSaid(err)}`)
  }
  forgetWorkspaces(projectId, w.path, actor)
  const restore = w.branch
    ? `${gitHere} worktree add ${shellArg(w.path)} ${shellArg(w.branch)}`
    : `${gitHere} worktree add --detach ${shellArg(w.path)} ${w.head}`
  return { stop: null, unlinked, restore }
}

/** A commit made in the worktree meanwhile leaves it clean, and may be in no branch: it stays. */
async function movedOn(w: LeftoverWorktree): Promise<string | null> {
  if (!fs.existsSync(w.path)) return null
  // On a branch with no commit yet HEAD names none, and git lists it as zeros.
  const head = await headSha(w.path).catch(() => null)
  const none = !w.head || /^0+$/.test(w.head)
  return head === w.head || (none && !head) ? null : `${w.path} has new commits`
}

/**
 * The worktree's links to remove before it; or why it may not go: a repository or another worktree in
 * it (git would delete it with the worktree, whatever it holds), a link out of it that git tracks
 * (removing it would change the worktree), or a folder or link that could not be read.
 */
export async function linksOut(worktreePath: string): Promise<WorktreeLink[] | string> {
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
