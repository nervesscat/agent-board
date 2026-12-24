import fs from 'node:fs'
import path from 'node:path'

import { and, asc, eq, inArray, isNull, ne, notInArray, or } from 'drizzle-orm'

import { db, schema } from '#/db'
import { logActivity } from './activity'
import { folderKey } from './cleanup'
import { hasGitSide } from '#/lib/kinds'
import { assertRepo, originUrl, repoNameWithOwner } from './git'
import { HttpError, notFound } from './http'
import { forgetPreview } from './managedPreview'
import { createProject, getProject } from './projects'
import { seedRepo } from './runConfig'
import { approvalPatch, listStages, movePatch, stageOf } from './stages'
import { relinkMergeTime } from './prs'
import { noteStageMove } from './workTimeline'
import { forgetRepoRuns, stopRunsFor } from './runs'
import { removeFilesOf, repliesUnder } from './unattached'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { deleteThreadsOf } from './threadRemoval'

/** A local git checkout the board reads with git and gh. Every repo belongs to one project. */

export function listRepos(projectId?: number) {
  const q = db.select().from(schema.repos)
  return (projectId ? q.where(eq(schema.repos.projectId, projectId)) : q)
    .orderBy(asc(schema.repos.name), asc(schema.repos.id))
    .all()
}

export function getRepo(id: number) {
  const r = db.select().from(schema.repos).where(eq(schema.repos.id, id)).get()
  if (!r) throw notFound('repo')
  return r
}

/**
 * The repo a project-level write refers to: the one given (which must be in the project), or the
 * project's only repo. A project with several repos needs it spelled out.
 */
export function resolveRepo(projectId: number, repoId?: number | null) {
  if (repoId) {
    const r = getRepo(repoId)
    if (r.projectId !== projectId) throw new HttpError(400, `repo ${repoId} is not in project ${projectId}`)
    return r
  }
  const repos = listRepos(projectId)
  if (repos.length === 1) return repos[0]!
  if (!repos.length) throw new HttpError(400, 'this project has no repos yet')
  throw new HttpError(
    400,
    `this project has ${repos.length} repos; give repoId (${repos.map((r) => `${r.id} ${r.name}`).join(', ')})`,
  )
}

/** The checkout a ticket's branch lives in: its own repo, else the project's first. */
export function ticketRepo(ticket: Pick<schema.Ticket, 'projectId' | 'repoId'>) {
  if (ticket.repoId) return getRepo(ticket.repoId)
  // A project with no software kind keeps its repos out of a ticket that names none.
  const kinds = db
    .select({ kinds: schema.projects.kinds })
    .from(schema.projects)
    .where(eq(schema.projects.id, ticket.projectId))
    .get()?.kinds
  if (!hasGitSide(kinds)) return null
  return listRepos(ticket.projectId)[0] ?? null
}

/**
 * The `owner/name` of a github.com remote URL, as git gives it: `https://github.com/o/n(.git)` (a user
 * before the host allowed), `git@github.com:o/n(.git)` or `ssh://git@github.com(:port)/o/n(.git)`. Null for
 * any other host or shape.
 */
export function githubSlug(url: string): string | null {
  const m =
    /^(?:(?:https?|ssh):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    )
  return m ? `${m[1]}/${m[2]}` : null
}

/**
 * A checkout's GitHub `owner/name`: what gh says, else the GitHub origin the checkout has (read from git, so it needs
 * no gh). Null when neither says: no GitHub remote, or gh out of reach and no GitHub origin.
 */
export async function githubNameOf(repoPath: string): Promise<string | null> {
  const named = await repoNameWithOwner(repoPath)
  if (named) return named
  const origin = await originUrl(repoPath)
  return origin ? githubSlug(origin) : null
}

/** A GitHub `owner/name`, as `githubRepo` is given. */
const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/

/**
 * Why the repo an agent adds, or a card it posted asks for, cannot be added now, or null when it can: its path is an
 * existing git checkout, given whole; `origin` (the checkout's origin URL, as `originUrl` read it) is
 * github.com's `githubRepo`, owner and name in any casing; the project has no repo of that name (trimmed,
 * any casing); and no repo of the board is registered at that folder (`folderKey`: in any spelling, `.`,
 * `..`, doubled or either slashes, a trailing one, links, and on Windows any casing). Checked when it is
 * added, and again when the human answers Add on a card an agent posted before, since the checkout or the
 * board may have changed in between.
 */
export function repoRequestProblem(req: schema.RepoRequest, origin: string | null): HttpError | null {
  return (
    checkoutProblem(req.repoPath, req.githubRepo, origin) ??
    nameProblem(req.projectId, req.name) ??
    pathProblem(req.repoPath)
  )
}

/**
 * Why `repoPath` is not an existing git checkout, given whole, whose `origin` (as `originUrl` read it) is
 * github.com's `githubRepo` in any casing; null when it is.
 */
function checkoutProblem(repoPath: string, githubRepo: string, origin: string | null): HttpError | null {
  if (!path.isAbsolute(repoPath))
    return new HttpError(400, `give the checkout's absolute path, not "${repoPath}"`)
  try {
    assertRepo(repoPath)
  } catch (err) {
    return err as HttpError
  }
  if (!fs.statSync(repoPath).isDirectory()) return new HttpError(400, `${repoPath} is not a folder`)
  if (!origin) return new HttpError(400, `${repoPath} has no origin remote`)
  const slug = githubSlug(origin)
  // Any credentials in the URL stay out of the message.
  const shown = origin.replace(/\/\/[^@/]+@/, '//')
  if (!slug) return new HttpError(400, `${repoPath}'s origin, ${shown}, is not a github.com repository`)
  if (slug.toLowerCase() !== githubRepo.toLowerCase())
    return new HttpError(400, `${repoPath}'s origin is ${slug}, not ${githubRepo}`)
  return null
}

/** Why the project has a repo of this name already (trimmed, any casing; `exceptRepoId` is not counted). */
function nameProblem(projectId: number, name: string, exceptRepoId?: number): HttpError | null {
  const named = listRepos(projectId).find(
    (r) => r.id !== exceptRepoId && r.name.trim().toLowerCase() === name.toLowerCase(),
  )
  return named
    ? new HttpError(409, `this project already has a repo named ${named.name} (repo ${named.id})`)
    : null
}

/** Why a repo of the board is registered at this folder already (`exceptRepoId` is not counted). */
function pathProblem(repoPath: string, exceptRepoId?: number): HttpError | null {
  const key = folderKey(repoPath)
  const there = listRepos().find((r) => r.id !== exceptRepoId && folderKey(r.repoPath) === key)
  return there
    ? new HttpError(
        409,
        `${repoPath} is already registered as repo ${there.id} ${there.name} of project ${getProject(there.projectId).name}`,
      )
    : null
}

/** The checkout's origin URL for `repoRequestProblem`; null when it is no checkout to ask git in. */
export async function requestOrigin(repoPath: string): Promise<string | null> {
  if (!path.isAbsolute(repoPath) || !fs.existsSync(`${repoPath}/.git`)) return null
  return originUrl(repoPath)
}

/** Whether `text` has a control character (U+0000 to U+001F, or DEL): a line break, a tab, an escape. */
const hasControl = (text: string) => [...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

const cleanName = (raw: string) => {
  const name = raw.trim()
  if (!name || name.length > 100) throw new HttpError(400, 'give the repo a name: 1 to 100 characters')
  // The name is quoted in the activity: a line break in it would write lines of its own.
  if (hasControl(name)) throw new HttpError(400, 'the repo name is one line, with no control characters')
  return name
}

/**
 * A path as given, exactly: a space at either end is part of it (a folder may end in one). An absolute one is
 * resolved, so its `.`, `..` and doubled slashes go; a relative one stays, for the checks to refuse.
 */
const cleanPath = (raw: string) => {
  const repoPath = raw
  if (!repoPath.trim()) throw new HttpError(400, "give the checkout's path")
  // A folder may be named with a line break on Linux; the activity would show it as lines of its own.
  if (hasControl(repoPath))
    throw new HttpError(400, "the checkout's path is one line, with no control characters")
  return path.isAbsolute(repoPath) ? path.resolve(repoPath) : repoPath
}

const cleanGithubRepo = (raw: string) => {
  const githubRepo = raw.trim()
  if (!GITHUB_REPO.test(githubRepo))
    throw new HttpError(400, `githubRepo is the GitHub owner/name (like acme/shop), not ${githubRepo}`)
  return githubRepo
}

const cleanBaseBranch = (raw: string | undefined) => {
  const baseBranch = raw?.trim() || 'main'
  if (baseBranch.length > 200) throw new HttpError(400, 'the base branch is 200 characters at most')
  // As in git, a branch name has no whitespace or control characters.
  if (/\s/.test(baseBranch) || hasControl(baseBranch))
    throw new HttpError(400, 'the base branch is a branch name: no spaces, line breaks or control characters')
  return baseBranch
}

/**
 * The repo to add to `projectId`, cleaned (the name and base branch trimmed; an absolute path resolved; base
 * branch main when left out) and checked (`repoRequestProblem`): what a card names and its Add creates, and what a direct add
 * inserts. A problem is thrown.
 */
export async function checkRepoRequest(
  projectId: number,
  input: { name: string; repoPath: string; githubRepo: string; baseBranch?: string },
): Promise<schema.RepoRequest> {
  const req = {
    projectId,
    name: cleanName(input.name),
    repoPath: cleanPath(input.repoPath),
    githubRepo: cleanGithubRepo(input.githubRepo),
    baseBranch: cleanBaseBranch(input.baseBranch),
  }
  const problem = repoRequestProblem(req, await requestOrigin(req.repoPath))
  if (problem) throw problem
  return req
}

/**
 * An agent adds a repo to `projectId` at once: it passes the checks of `checkRepoRequest` (nothing is added
 * otherwise) and goes in the project's activity under the agent's name.
 */
export async function addRepoDirect(
  projectId: number,
  input: { name: string; repoPath: string; githubRepo: string; baseBranch?: string },
  actor: string,
) {
  getProject(projectId)
  const row = insertRequestedRepo(await checkRepoRequest(projectId, input))
  logActivity({
    projectId,
    actor,
    kind: 'project',
    text: `added repo ${escapeMarkdown(row.name)} (${escapeMarkdown(row.githubRepo ?? '')})`,
    refType: 'repo',
    refId: row.id,
  })
  return row
}

/** The repo of `projectId` an agent's write names: another project's is refused (403), an unknown one is 404. */
function repoOfProject(projectId: number, repoId: number) {
  const repo = getRepo(repoId)
  if (repo.projectId !== projectId)
    throw new HttpError(
      403,
      `repo ${repoId} is in another project, not project ${projectId}: it is left alone`,
    )
  return repo
}

/**
 * An agent changes a repo of `projectId`: the fields given, cleaned as when adding, and only what changes
 * is checked. A new name is unique in the project (any casing); a new path or GitHub repo is the full
 * check of an add (the path is a git checkout whose origin is the GitHub repo, given or current, and no
 * other repo is at that path). Written through `updateRepo`, so a new path forgets the old checkout's
 * origin looks; the repo never leaves its project.
 */
export async function editRepo(
  projectId: number,
  repoId: number,
  input: { name?: string; repoPath?: string; githubRepo?: string; baseBranch?: string },
  actor: string,
) {
  const before = repoOfProject(projectId, repoId)
  if (
    input.name === undefined &&
    input.repoPath === undefined &&
    input.githubRepo === undefined &&
    input.baseBranch === undefined
  )
    throw new HttpError(400, 'give at least one of name, repoPath, githubRepo and baseBranch')
  const name = input.name === undefined ? undefined : cleanName(input.name)
  const repoPath = input.repoPath === undefined ? undefined : cleanPath(input.repoPath)
  const githubRepo = input.githubRepo === undefined ? undefined : cleanGithubRepo(input.githubRepo)
  const baseBranch = input.baseBranch === undefined ? undefined : cleanBaseBranch(input.baseBranch)
  const patch: Parameters<typeof updateRepo>[1] = {}
  if (name !== undefined && name !== before.name) {
    const problem = nameProblem(projectId, name, repoId)
    if (problem) throw problem
    patch.name = name
  }
  const pathChanged = repoPath !== undefined && repoPath !== before.repoPath
  const slugChanged =
    githubRepo !== undefined && githubRepo.toLowerCase() !== (before.githubRepo ?? '').toLowerCase()
  if (pathChanged || slugChanged) {
    const where = repoPath ?? before.repoPath
    const slug = githubRepo ?? before.githubRepo
    if (!slug) throw new HttpError(400, `give githubRepo: ${before.name} has none stored`)
    const problem =
      checkoutProblem(where, slug, await requestOrigin(where)) ??
      (pathChanged ? pathProblem(where, repoId) : null)
    if (problem) throw problem
    if (pathChanged) patch.repoPath = where
    if (slugChanged) patch.githubRepo = githubRepo
    // A new path keeps the stored slug as checked, not looked up again with gh.
    else if (pathChanged) patch.githubRepo = slug
  }
  if (baseBranch !== undefined && baseBranch !== before.baseBranch) patch.baseBranch = baseBranch
  if (!Object.keys(patch).length) return before
  return updateRepo(repoId, patch, actor)
}

/** An agent removes a repo of `projectId`: exactly the Repositories page's Remove (`deleteRepo`). Returns the removed repo. */
export async function deleteRepoIn(projectId: number, repoId: number, actor: string) {
  const repo = repoOfProject(projectId, repoId)
  await deleteRepo(repoId, actor)
  return repo
}

/**
 * A repo-less ticket is on the project's first repo. When another repo became the first (a rename or an add),
 * the ticket follows it, and its PR number, which was in the old first repo, no longer names a PR of its repo:
 * it goes, and the merge time is relinked. Called after the write; a first repo that did not change does nothing.
 */
function followFirstRepo(projectId: number, firstBefore: number | undefined) {
  if (listRepos(projectId)[0]?.id === firstBefore) return
  unlinkRepoLessPrs(projectId)
}

/**
 * The repo-less tickets of a project lose their PR numbers, which were in whatever repo they were on, and
 * their merge times are relinked. Called after the write that moved them off that repo, or that changed
 * the project's git side (`updateProject`).
 */
export function unlinkRepoLessPrs(projectId: number) {
  const repoLess = and(eq(schema.tickets.projectId, projectId), isNull(schema.tickets.repoId))
  const ids = db.select({ id: schema.tickets.id }).from(schema.tickets).where(repoLess).all()
  db.update(schema.tickets).set({ prNumber: null }).where(repoLess).run()
  for (const t of ids) {
    const fresh = db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id)).get()
    if (fresh) relinkMergeTime(fresh)
  }
}

/**
 * A repo's add: the repo is created as it was asked (its `githubRepo` as checked, not looked up
 * again with gh). The caller checked it just before (`repoRequestProblem`) and logs it.
 */
export function insertRequestedRepo(req: schema.RepoRequest) {
  const firstBefore = listRepos(req.projectId)[0]?.id
  const row = db
    .insert(schema.repos)
    .values({
      projectId: req.projectId,
      name: req.name,
      repoPath: req.repoPath,
      githubRepo: req.githubRepo,
      baseBranch: req.baseBranch,
    })
    .returning()
    .get()
  followFirstRepo(req.projectId, firstBefore)
  // As createRepo: a checkout of the board gets the board's own preview run.
  seedRepo(row)
  return row
}

/** The repo a card's Add created already: the same name and folder (`folderKey`) in its project. */
export function requestedRepo(req: schema.RepoRequest) {
  const key = folderKey(req.repoPath)
  return (
    listRepos(req.projectId).find(
      (r) => r.name.trim().toLowerCase() === req.name.toLowerCase() && folderKey(r.repoPath) === key,
    ) ?? null
  )
}

const dirName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

export async function createRepo(
  input: { projectId?: number; projectName?: string; name?: string; repoPath: string; baseBranch?: string },
  actor: string,
) {
  assertRepo(input.repoPath)
  const projectId = input.projectId
    ? getProject(input.projectId).id
    : input.projectName
      ? createProject({ name: input.projectName }, actor).id
      : null
  if (!projectId) throw new HttpError(400, 'give projectId or projectName')
  const githubRepo = await githubNameOf(input.repoPath)
  const firstBefore = listRepos(projectId)[0]?.id
  const row = db
    .insert(schema.repos)
    .values({
      projectId,
      name: input.name || githubRepo?.split('/').pop() || dirName(input.repoPath),
      repoPath: input.repoPath,
      githubRepo,
      baseBranch: input.baseBranch || 'main',
    })
    .returning()
    .get()
  followFirstRepo(projectId, firstBefore)
  logActivity({
    projectId,
    actor,
    kind: 'project',
    text: `added repo ${escapeMarkdown(row.name)}`,
    refType: 'repo',
    refId: row.id,
  })
  // A checkout of the board gets the board's own preview run.
  seedRepo(row)
  return row
}

export async function updateRepo(
  id: number,
  patch: Partial<Pick<schema.Repo, 'name' | 'repoPath' | 'githubRepo' | 'baseBranch' | 'projectId'>>,
  actor: string,
) {
  const before = getRepo(id)
  if (patch.projectId) getProject(patch.projectId)
  const set: Partial<schema.Repo> = { ...patch }
  const repath = !!patch.repoPath && patch.repoPath !== before.repoPath
  let sameOrigin = false
  if (patch.repoPath && repath) {
    assertRepo(patch.repoPath)
    // A slug the caller checked is stored as given, not looked up again with gh. The new checkout's own name is read,
    // from gh or else its GitHub origin: the old checkout's name says nothing about this one. Null when neither says.
    set.githubRepo = patch.githubRepo ?? (await githubNameOf(patch.repoPath))
    // Another checkout of the same origin is the same GitHub repo, whatever name a lookup gave it.
    const [was, now] = await Promise.all([originUrl(before.repoPath), originUrl(patch.repoPath)])
    sameOrigin = !!was && was === now
  }
  const moved = patch.projectId !== undefined && patch.projectId !== before.projectId
  // The project's first repo is the one a ticket with no repo of its own is on, so its leaving unlinks those too.
  const implicitPrimary = moved && listRepos(before.projectId)[0]?.id === id
  const firstBefore = listRepos(before.projectId)[0]?.id
  // A move in: a repo that sorts first in the destination takes its repo-less tickets.
  const firstIntoBefore = moved ? listRepos(patch.projectId!)[0]?.id : undefined
  // A project's stages are written when they are first read: the destination's are read before its tickets move in.
  const stagesFrom = moved ? listStages(before.projectId) : []
  const stagesInto = moved ? listStages(patch.projectId!) : []
  // A ticket's repos are all of its project: what the move splits apart leaves the ticket, and its
  // runs for that ticket stop once the rows are gone.
  const left: { ticketId: number; repoId: number }[] = []
  const moves: { ticketId: number; from: string; to: string; fromKind: string }[] = []
  const row = db.transaction((tx) => {
    const r = tx.update(schema.repos).set(set).where(eq(schema.repos.id, id)).returning().get()!
    // The repo's PRs, tickets and review results move with it; threads follow their parents.
    if (moved) {
      // The tickets it leaves behind no longer span it; the ones it takes no longer span the repos
      // that stay.
      const stays = tx
        .select({ ticketId: schema.ticketRepos.ticketId, repoId: schema.ticketRepos.repoId })
        .from(schema.ticketRepos)
        .innerJoin(schema.tickets, eq(schema.tickets.id, schema.ticketRepos.ticketId))
        .where(
          and(
            eq(schema.ticketRepos.repoId, id),
            or(isNull(schema.tickets.repoId), ne(schema.tickets.repoId, id)),
          ),
        )
        .all()
      const goes = tx
        .select({ ticketId: schema.ticketRepos.ticketId, repoId: schema.ticketRepos.repoId })
        .from(schema.ticketRepos)
        .innerJoin(schema.tickets, eq(schema.tickets.id, schema.ticketRepos.ticketId))
        .where(and(eq(schema.tickets.repoId, id), ne(schema.ticketRepos.repoId, id)))
        .all()
      for (const e of [...stays, ...goes]) {
        tx.delete(schema.ticketRepos)
          .where(and(eq(schema.ticketRepos.ticketId, e.ticketId), eq(schema.ticketRepos.repoId, e.repoId)))
          .run()
        left.push(e)
      }
      const to = { projectId: patch.projectId! }
      tx.update(schema.prs).set(to).where(eq(schema.prs.repoId, id)).run()
      // On the other project's board they arrive unplaced in their columns, in a stage that project has: the one with
      // their key and kind, else its first stage of their kind (its last open stage when it has none of that kind).
      const lastOpen = stagesInto.filter((s) => s.kind === 'open').at(-1) ?? stagesInto[0]!
      for (const t of tx
        .select({ id: schema.tickets.id, status: schema.tickets.status, startedAt: schema.tickets.startedAt })
        .from(schema.tickets)
        .where(eq(schema.tickets.repoId, id))
        .all()) {
        const was = stageOf(stagesFrom, t.status)
        const stage =
          stagesInto.find((s) => s.key === t.status && s.kind === was.kind) ??
          stagesInto.find((s) => s.kind === was.kind) ??
          lastOpen
        // The move's own rules (the approval taken back, the start of work) read the stage it left and the one it lands in.
        const between = [was, stage]
        moves.push({ ticketId: t.id, from: t.status, to: stage.key, fromKind: was.kind })
        tx.update(schema.tickets)
          .set({
            ...to,
            ...approvalPatch(between, t.status, stage.key, actor, { noCall: true }),
            ...movePatch(between, t.status, stage.key, t.startedAt),
            status: stage.key,
            rank: null,
          })
          .where(eq(schema.tickets.id, t.id))
          .run()
      }
      tx.update(schema.reviewResults).set(to).where(eq(schema.reviewResults.repoId, id)).run()
      // A ticket's own rows carry its project too (the project-wide reads filter on it), and that project's
      // delete cascades to them: they move with the ticket.
      const own = tx
        .select({ id: schema.tickets.id })
        .from(schema.tickets)
        .where(eq(schema.tickets.repoId, id))
        .all()
        .map((t) => t.id)
      if (own.length) {
        // A lane and its parent are of one project: a lane that left its parent behind, or a parent whose lanes stayed,
        // leaves them top-level (as a deleted parent does).
        tx.update(schema.tickets)
          .set({ parentId: null, rank: null })
          .where(and(inArray(schema.tickets.id, own), notInArray(schema.tickets.parentId, own)))
          .run()
        tx.update(schema.tickets)
          .set({ parentId: null, rank: null })
          .where(and(inArray(schema.tickets.parentId, own), notInArray(schema.tickets.id, own)))
          .run()
        tx.update(schema.ticketEvents).set(to).where(inArray(schema.ticketEvents.ticketId, own)).run()
        tx.update(schema.ticketSendBacks).set(to).where(inArray(schema.ticketSendBacks.ticketId, own)).run()
        tx.update(schema.runReports).set(to).where(inArray(schema.runReports.ticketId, own)).run()
        tx.update(schema.workflowChanges).set(to).where(inArray(schema.workflowChanges.ticketId, own)).run()
      }
      // A repo-less ticket is on the project's first repo: a PR number it had was in this one, and goes with it.
      if (implicitPrimary)
        tx.update(schema.tickets)
          .set({ prNumber: null })
          .where(and(eq(schema.tickets.projectId, before.projectId), isNull(schema.tickets.repoId)))
          .run()
    }
    // Another checkout: what origin's branches were in the old one says nothing about it, so the
    // board's next look at it is a first look (pushed today).
    if (repath) {
      tx.delete(schema.originRefs).where(eq(schema.originRefs.repoId, id)).run()
      tx.delete(schema.originRefMoves).where(eq(schema.originRefMoves.repoId, id)).run()
      tx.delete(schema.originLooks).where(eq(schema.originLooks.repoId, id)).run()
      // Another GitHub repo: the PRs the repo had are that one's, not the new checkout's, so their rows (holds,
      // notes, merge states) go, and so do their own tickets: a PR's own ticket is for its PR, and would read as a
      // feature ticket naming the new repo's PR of its number. A ticket that named one keeps its own fields, and a
      // refresh brings the new PRs in. The same GitHub repo in another checkout keeps them.
      if (set.githubRepo !== before.githubRepo && !sameOrigin) {
        const repoPrIds = tx.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, id))
        for (const w of tx
          .select({ id: schema.workspaces.id })
          .from(schema.workspaces)
          .innerJoin(schema.tickets, eq(schema.workspaces.ticketId, schema.tickets.id))
          .where(inArray(schema.tickets.prId, repoPrIds))
          .all()) {
          forgetPreview(w.id, actor)
        }
        tx.delete(schema.tickets).where(inArray(schema.tickets.prId, repoPrIds)).run()
        tx.delete(schema.prs).where(eq(schema.prs.repoId, id)).run()
      }
    }
    return r
  })
  // The board moved them to the stages they landed in: each move is in its ticket's stage history, as deleting a stage's is.
  for (const m of moves)
    noteStageMove(m.ticketId, m.from, m.to, { by: actor, how: 'board', fromKind: m.fromKind })
  // A rename that makes another repo the first: its repo-less tickets follow it.
  if (!moved) followFirstRepo(row.projectId, firstBefore)
  else followFirstRepo(row.projectId, firstIntoBefore)
  const relink = new Set(left.map((e) => e.ticketId))
  if (implicitPrimary)
    for (const t of db
      .select({ id: schema.tickets.id })
      .from(schema.tickets)
      .where(and(eq(schema.tickets.projectId, before.projectId), isNull(schema.tickets.repoId)))
      .all())
      relink.add(t.id)
  // A ticket that lost a link to the repo takes the merge time of its remaining links, as a relink does.
  for (const ticketId of relink) {
    const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
    if (t) relinkMergeTime(t)
  }
  logActivity({
    projectId: row.projectId,
    actor,
    kind: 'project',
    text: moved
      ? `moved repo ${escapeMarkdown(row.name)} here from ${escapeMarkdown(getProject(before.projectId).name)}`
      : `updated repo ${escapeMarkdown(row.name)}`,
    refType: 'repo',
    refId: id,
  })
  if (left.length) {
    const from = getProject(before.projectId).name
    const to = getProject(row.projectId).name
    const names = new Map(listRepos(before.projectId).map((r) => [r.id, r.name]))
    for (const e of left)
      stopRunsFor(
        [e.ticketId],
        e.repoId === id
          ? `${row.name} moved to project ${to}`
          : `the ticket moved to project ${to} with ${row.name}; ${names.get(e.repoId) ?? `repo ${e.repoId}`} stays in ${from}`,
        actor,
        { repoId: e.repoId, lanes: false },
      )
    const behind = [...new Set(left.filter((e) => e.repoId === id).map((e) => e.ticketId))]
    if (behind.length)
      logActivity({
        projectId: before.projectId,
        actor,
        kind: 'project',
        text: `moved repo ${escapeMarkdown(row.name)} to ${escapeMarkdown(to)}: ${behind.map((id) => `#${id}`).join(', ')} no longer span it`,
        refType: 'repo',
        refId: id,
      })
  }
  if (moved) {
    // A ticket that stays can be running the repo without a row of it (one with no repo of its own
    // runs the project's first): those runs stop too.
    const stopped = new Set(left.filter((e) => e.repoId === id).map((e) => e.ticketId))
    const staying = db
      .select({ id: schema.tickets.id })
      .from(schema.tickets)
      .where(eq(schema.tickets.projectId, before.projectId))
      .all()
      .map((t) => t.id)
      .filter((t) => !stopped.has(t))
    if (staying.length)
      stopRunsFor(staying, `${row.name} moved to project ${getProject(row.projectId).name}`, actor, {
        repoId: id,
        lanes: false,
      })
  }
  return row
}

export async function deleteRepo(id: number, actor: string) {
  const r = getRepo(id)
  // The project's first repo is the one a ticket with no repo of its own is on.
  const implicitPrimary = listRepos(r.projectId)[0]?.id === id
  // The files of the PR tickets that go with it are removed before their rows, as deleteTicket does.
  const prTickets = db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(
      inArray(
        schema.tickets.prId,
        db.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, id)),
      ),
    )
  await removeFilesOf(
    db
      .select({ storedAs: schema.attachments.storedAs })
      .from(schema.attachments)
      .where(
        or(
          inArray(schema.attachments.ticketId, prTickets),
          inArray(
            schema.attachments.updateId,
            db
              .select({ id: schema.updates.id })
              .from(schema.updates)
              .where(inArray(schema.updates.ticketId, prTickets)),
          ),
          inArray(schema.attachments.commentId, repliesUnder(prTickets)),
        ),
      )
      .all(),
  )
  // What runs from its worktrees goes with it: its run configs and ticket rows go with the row.
  forgetRepoRuns(id, actor)
  // The tickets that lose a link to the repo, primary or not: each takes the merge time of what is left.
  const unlinked = new Set<number>()
  db.transaction(
    (tx) => {
      // The repo's PR rows go with it, and so do their tickets: a PR's own ticket is for its PR, and would read as a
      // feature ticket without one. Their workspaces' previews stop, as deleting a ticket stops them.
      const repoPrIds = tx.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, id))
      const prTicketIds = tx
        .select({ id: schema.tickets.id })
        .from(schema.tickets)
        .where(inArray(schema.tickets.prId, repoPrIds))
      const workspaces = tx
        .select({ id: schema.workspaces.id })
        .from(schema.workspaces)
        .where(inArray(schema.workspaces.ticketId, prTicketIds))
        .all()
      for (const w of workspaces) forgetPreview(w.id, actor)
      deleteThreadsOf(tx, inArray(schema.tickets.prId, repoPrIds))
      tx.delete(schema.tickets).where(inArray(schema.tickets.prId, repoPrIds)).run()
      // Its review results go too: left without a repo, they would count for every repo's PR with the same number.
      tx.delete(schema.reviewResults).where(eq(schema.reviewResults.repoId, id)).run()
      for (const t of tx
        .select({ id: schema.ticketRepos.ticketId })
        .from(schema.ticketRepos)
        .where(eq(schema.ticketRepos.repoId, id))
        .all()) {
        unlinked.add(t.id)
      }
      if (implicitPrimary) {
        const repoLess = and(eq(schema.tickets.projectId, r.projectId), isNull(schema.tickets.repoId))
        // Their PR numbers were in the removed repo, and go with it (as a ticket's own primary's do below).
        tx.update(schema.tickets).set({ prNumber: null }).where(repoLess).run()
        for (const t of tx.select({ id: schema.tickets.id }).from(schema.tickets).where(repoLess).all())
          unlinked.add(t.id)
      }
      // A ticket whose primary it was gets its next repo as the primary, with that repo's own branch,
      // base and PR. One with no other repo falls back to the project's, as a ticket without a repo does.
      const primaryOf = tx
        .select({ id: schema.tickets.id })
        .from(schema.tickets)
        .where(
          or(
            eq(schema.tickets.repoId, id),
            inArray(
              schema.tickets.id,
              tx
                .select({ id: schema.ticketRepos.ticketId })
                .from(schema.ticketRepos)
                .where(and(eq(schema.ticketRepos.repoId, id), eq(schema.ticketRepos.position, 0))),
            ),
          ),
        )
        .all()
      for (const t of primaryOf) {
        unlinked.add(t.id)
        const next = tx
          .select()
          .from(schema.ticketRepos)
          .where(and(eq(schema.ticketRepos.ticketId, t.id), ne(schema.ticketRepos.repoId, id)))
          .orderBy(asc(schema.ticketRepos.position), asc(schema.ticketRepos.repoId))
          .get()
        // Its PR was in the removed repo and goes with it: the number would name the fallback repo's PR.
        if (!next) {
          tx.update(schema.tickets).set({ prNumber: null }).where(eq(schema.tickets.id, t.id)).run()
          continue
        }
        tx.update(schema.tickets)
          .set({
            repoId: next.repoId,
            branch: next.branch,
            baseBranch: next.baseBranch,
            prNumber: next.prNumber,
          })
          .where(eq(schema.tickets.id, t.id))
          .run()
        tx.update(schema.ticketRepos)
          .set({ position: 0 })
          .where(and(eq(schema.ticketRepos.ticketId, t.id), eq(schema.ticketRepos.repoId, next.repoId)))
          .run()
      }
      tx.delete(schema.repos).where(eq(schema.repos.id, id)).run()
    },
    { behavior: 'immediate' },
  )
  // A ticket that lost a link takes the merge time of its remaining links, as a relink does.
  for (const ticketId of unlinked) {
    const moved = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
    if (moved) relinkMergeTime(moved)
  }
  logActivity({
    projectId: r.projectId,
    actor,
    kind: 'project',
    text: `removed repo ${escapeMarkdown(r.name)}`,
  })
}
