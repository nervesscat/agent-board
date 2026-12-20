import fs from 'node:fs'
import path from 'node:path'

import { and, asc, eq, max } from 'drizzle-orm'

import { db, schema } from '#/db'
import { logActivity } from './activity'
import { HttpError, notFound } from './http'
import { getProject } from './projects'
import { hasGitSide } from '#/lib/kinds'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * The named folders of a project with no software kind: the plain folders on this machine its agents
 * work in (music, writing, legal files). A project may list several; a ticket may name one of them.
 * Each folder is an absolute path to an existing directory, given a name, and belongs to its project.
 */

export function listFolders(projectId: number) {
  return db
    .select({
      id: schema.projectFolders.id,
      name: schema.projectFolders.name,
      path: schema.projectFolders.path,
      position: schema.projectFolders.position,
    })
    .from(schema.projectFolders)
    .where(eq(schema.projectFolders.projectId, projectId))
    .orderBy(asc(schema.projectFolders.position), asc(schema.projectFolders.id))
    .all()
}

/** The project's first folder: where its work goes when a ticket names none (null when it has none). */
export function firstFolder(projectId: number) {
  return listFolders(projectId)[0] ?? null
}

/** The folder of `projectId` a write names: another project's (or an unknown one) is 404, as if it were not there. */
export function folderOfProject(projectId: number, folderId: number) {
  const folder = db
    .select()
    .from(schema.projectFolders)
    .where(and(eq(schema.projectFolders.id, folderId), eq(schema.projectFolders.projectId, projectId)))
    .get()
  if (!folder) throw notFound('folder')
  return folder
}

/** Whether `text` has a control character (U+0000 to U+001F, or DEL): a line break, a tab, an escape. */
const hasControl = (text: string) => [...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

const cleanName = (raw: string) => {
  const name = raw.trim()
  if (!name || [...name].length > 80) throw new HttpError(400, 'give the folder a name: 1 to 80 characters')
  // The name is quoted in the activity: a line break in it would write lines of its own.
  if (hasControl(name)) throw new HttpError(400, 'the folder name is one line, with no control characters')
  return name
}

/**
 * A folder's path as given, exactly: a space at either end is part of the name (a folder may end in one).
 * An absolute path is resolved (its `.`, `..`, doubled and trailing slashes go).
 */
const cleanPath = (raw: string) => {
  if (!raw.trim()) throw new HttpError(400, "give the folder's absolute path")
  if (hasControl(raw)) throw new HttpError(400, "the folder's path is one line, with no control characters")
  if (!path.isAbsolute(raw)) throw new HttpError(400, `give the folder's absolute path, not "${raw}"`)
  return path.resolve(raw)
}

/** Why `folderPath` is not an existing folder on this machine; null when it is. */
function pathProblem(folderPath: string): HttpError | null {
  let stat: fs.Stats
  try {
    stat = fs.statSync(folderPath)
  } catch {
    return new HttpError(400, `${folderPath} does not exist on this machine`)
  }
  return stat.isDirectory() ? null : new HttpError(400, `${folderPath} is not a folder`)
}

/** Why the project has a folder of this name already (trimmed, any casing; `exceptFolderId` is not counted). */
function nameProblem(projectId: number, name: string, exceptFolderId?: number): HttpError | null {
  const named = listFolders(projectId).find(
    (f) => f.id !== exceptFolderId && f.name.trim().toLowerCase() === name.toLowerCase(),
  )
  return named
    ? new HttpError(409, `this project already has a folder named ${named.name} (folder ${named.id})`)
    : null
}

/**
 * The key two listed paths are compared by: the resolved path. On Windows the separators and the case are
 * the file system's, so they are normalised; on POSIX a backslash is part of the name, not a separator.
 */
export function listKey(folderPath: string, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  // The same folder by any link to it (a symbolic link or, on Windows, a junction) is the same key: the real
  // path of the nearest folder that is there. On Windows the case is the file system's, so it is lowered.
  const abs = p.resolve(folderPath)
  const key = (real: string) => (platform === 'win32' ? real.toLowerCase() : real)
  let rest = ''
  for (let dir = abs; ; ) {
    try {
      return key(p.join(fs.realpathSync.native(dir), rest))
    } catch {
      // Not there: its parent is asked.
    }
    const up = p.dirname(dir)
    if (up === dir) return key(abs)
    rest = p.join(p.basename(dir), rest)
    dir = up
  }
}

/** Why the project lists this folder already (`listKey`: the same path); `exceptFolderId` is not counted. */
function listedProblem(projectId: number, folderPath: string, exceptFolderId?: number): HttpError | null {
  const key = listKey(folderPath)
  const listed = listFolders(projectId).find((f) => f.id !== exceptFolderId && listKey(f.path) === key)
  return listed
    ? new HttpError(400, `${folderPath} is already folder ${listed.id} ${listed.name} of this project`)
    : null
}

/** A folder's position: after the project's last one. */
function nextPosition(projectId: number) {
  const row = db
    .select({ top: max(schema.projectFolders.position) })
    .from(schema.projectFolders)
    .where(eq(schema.projectFolders.projectId, projectId))
    .get()
  return row?.top == null ? 0 : row.top + 1
}

/**
 * A project with a software kind keeps its repos, not folders: its folders are not shown, so none is added,
 * changed or removed. (Folders kept from before a switch to a software kind stay in the database.)
 */
function assertNoSoftwareKind(projectId: number) {
  if (hasGitSide(getProject(projectId).kinds))
    throw new HttpError(400, 'this project has a software kind: its work is in its repos, not in folders')
}

/**
 * Adds a folder to `projectId`: the name and path are cleaned and checked (the path is an existing folder,
 * given whole; the name and the folder are not listed in the project already). Logged under the actor's name.
 */
export function createFolder(projectId: number, input: { name: string; path: string }, actor: string) {
  assertNoSoftwareKind(projectId)
  const name = cleanName(input.name)
  const folderPath = cleanPath(input.path)
  const problem =
    pathProblem(folderPath) ?? nameProblem(projectId, name) ?? listedProblem(projectId, folderPath)
  if (problem) throw problem
  const row = db
    .insert(schema.projectFolders)
    .values({ projectId, name, path: folderPath, position: nextPosition(projectId) })
    .returning()
    .get()
  logActivity({
    projectId,
    actor,
    kind: 'project',
    text: `added folder ${escapeMarkdown(row.name)} (${escapeMarkdown(row.path)})`,
    refType: 'folder',
    refId: row.id,
  })
  return row
}

/**
 * Changes a folder of `projectId`: the name and/or the path, cleaned and checked as when adding (only what
 * changes is checked). Another project's folder is 404. Logged under the actor's name.
 */
export function updateFolder(
  projectId: number,
  folderId: number,
  input: { name?: string; path?: string },
  actor: string,
) {
  const before = folderOfProject(projectId, folderId)
  assertNoSoftwareKind(projectId)
  if (input.name === undefined && input.path === undefined)
    throw new HttpError(400, 'give at least one of name and path')
  const name = input.name === undefined ? before.name : cleanName(input.name)
  const folderPath = input.path === undefined ? before.path : cleanPath(input.path)
  if (name === before.name && folderPath === before.path) return before
  const problem =
    (folderPath !== before.path ? pathProblem(folderPath) : null) ??
    (name !== before.name ? nameProblem(projectId, name, folderId) : null) ??
    (folderPath !== before.path ? listedProblem(projectId, folderPath, folderId) : null)
  if (problem) throw problem
  const row = db
    .update(schema.projectFolders)
    .set({ name, path: folderPath })
    .where(eq(schema.projectFolders.id, folderId))
    .returning()
    .get()
  const changes = [
    name !== before.name ? `renamed folder ${escapeMarkdown(before.name)} to ${escapeMarkdown(name)}` : null,
    folderPath !== before.path
      ? `changed folder ${escapeMarkdown(name)} to ${escapeMarkdown(folderPath)}`
      : null,
  ].filter(Boolean)
  logActivity({
    projectId,
    actor,
    kind: 'project',
    text: changes.join('; '),
    refType: 'folder',
    refId: folderId,
  })
  return row
}

/**
 * Removes a folder of `projectId`. The tickets that named it keep working: their folder is cleared (the
 * foreign key sets it to null). Another project's folder is 404. Logged under the actor's name.
 */
export function deleteFolder(projectId: number, folderId: number, actor: string) {
  const folder = folderOfProject(projectId, folderId)
  assertNoSoftwareKind(projectId)
  db.delete(schema.projectFolders).where(eq(schema.projectFolders.id, folderId)).run()
  logActivity({
    projectId,
    actor,
    kind: 'project',
    text: `removed folder ${escapeMarkdown(folder.name)}`,
    refType: 'folder',
    refId: folderId,
  })
  return folder
}

/** The folder a ticket names, as a read shows it ({id, name, path}); null when it names none. */
export function ticketFolderOf(folderId: number | null) {
  if (folderId === null) return null
  return (
    db
      .select({
        id: schema.projectFolders.id,
        name: schema.projectFolders.name,
        path: schema.projectFolders.path,
      })
      .from(schema.projectFolders)
      .where(eq(schema.projectFolders.id, folderId))
      .get() ?? null
  )
}

/** A ticket names a folder of its own project, or none: another project's folder is a 400 (nothing is written). */
export function assertFolderOfProject(projectId: number, folderId: number | null | undefined) {
  if (folderId === null || folderId === undefined) return
  const folder = db
    .select({ projectId: schema.projectFolders.projectId })
    .from(schema.projectFolders)
    .where(eq(schema.projectFolders.id, folderId))
    .get()
  if (!folder || folder.projectId !== projectId)
    throw new HttpError(400, `folder ${folderId} is not a folder of project ${projectId}`)
}

/**
 * A project with a software kind shows no ticket folder, so a ticket of it names none: a non-null folder is a
 * 400 (nothing is written). Null is accepted, and so is no folder at all.
 */
export function assertNoFolderInSoftware(projectId: number, folderId: number | null | undefined) {
  if (folderId === null || folderId === undefined) return
  if (hasGitSide(getProject(projectId).kinds))
    throw new HttpError(400, `project ${projectId} has a software kind: its tickets have no folder`)
}
