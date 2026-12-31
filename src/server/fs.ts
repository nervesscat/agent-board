import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { HttpError } from './http'

/**
 * Folders on the machine the board runs on, for the folder picker (the checkout picker and the project
 * folders). A browser cannot hand a page the real path of a folder it picked, and the board may run
 * inside WSL, so the board lists them. Read-only apart from creating one folder inside a writable
 * parent: names, paths and flags only, never files, contents or sizes.
 */

/** Entries past this many are not listed; the listing says so (`truncated`). */
export const LISTING_LIMIT = 1000

export interface DirEntry {
  name: string
  path: string
  isRepo: boolean
}

const isRepo = (dir: string) => fs.existsSync(path.join(dir, '.git'))

const isFolder = (dir: string) => {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

const writable = (dir: string) => {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

const errorCode = (err: unknown) => (err as NodeJS.ErrnoException).code

// Unicode control characters (\p{Cc}): C0, DEL and the C1 range U+0080 to U+009F.
const CONTROL = /\p{Cc}/u
const hasControl = (text: string) => CONTROL.test(text)

/** A path the board can resolve: absolute. A relative one would resolve against the board's own folder. */
function absolute(requested: string) {
  if (!path.isAbsolute(requested))
    throw new HttpError(400, `give an absolute path, not "${requested}"`, 'relative')
  if (hasControl(requested))
    throw new HttpError(400, 'the path has a character a folder name cannot have', 'control-character')
  return path.resolve(requested)
}

const missing = (dir: string) => new HttpError(404, `${dir} does not exist on this machine`, 'missing')
const unreadable = (dir: string) => new HttpError(403, `the board's user cannot read ${dir}`, 'unreadable')
const loops = () => new HttpError(400, 'this folder is a link that loops back on itself', 'loop')
const tooLong = () => new HttpError(400, 'the path is too long for this machine', 'too-long')

export function listDirs(requested?: string, options: { hidden?: boolean } = {}) {
  // The path is used exactly as given: a folder's name may end in a space, and the listing shows that name.
  const dir = requested ? absolute(requested) : os.homedir()
  let stat: fs.Stats
  try {
    stat = fs.statSync(dir)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') throw missing(dir)
    if (code === 'EACCES' || code === 'EPERM') throw unreadable(dir)
    if (code === 'ELOOP') throw loops()
    if (code === 'ENAMETOOLONG') throw tooLong()
    throw err
  }
  if (!stat.isDirectory()) throw new HttpError(400, `${dir} is not a folder`, 'not-folder')
  let names: fs.Dirent[]
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    const code = errorCode(err)
    if (code === 'EACCES' || code === 'EPERM') throw unreadable(dir)
    if (code === 'ENOENT' || code === 'ENOTDIR') throw missing(dir)
    throw err
  }
  const candidates = names
    // node_modules is never a checkout worth picking; dot folders (.git, .cache, …) only with the toggle.
    .filter((d) => (options.hidden || !d.name.startsWith('.')) && d.name !== 'node_modules')
    // A name with a control character (a tab, a newline) cannot be opened or named by the board: not offered.
    .filter((d) => !hasControl(d.name))
    // A symlink counts when it points at a folder; a link to a file or a broken link does not.
    .filter((d) => d.isDirectory() || (d.isSymbolicLink() && isFolder(path.join(dir, d.name))))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
  const truncated = candidates.length > LISTING_LIMIT
  const entries: DirEntry[] = candidates.slice(0, LISTING_LIMIT).map((d) => {
    const child = path.join(dir, d.name)
    return { name: d.name, path: child, isRepo: isRepo(child) }
  })
  const parent = path.dirname(dir)
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    home: os.homedir(),
    isRepo: isRepo(dir),
    writable: writable(dir),
    truncated,
    entries,
  }
}

export type DirListing = ReturnType<typeof listDirs>

/** A folder name is one path segment with no control characters, at most 255 bytes (UTF-8). */
const NAME_PROBLEM =
  'a folder name is one name: not empty, no / or \\, not . or .., no control characters, 255 bytes at most'

function nameProblem(name: string) {
  // The file system's limit is in bytes: a name of 255 characters can be more than 255 bytes (non-ASCII).
  if (name.length === 0 || Buffer.byteLength(name) > 255) return true
  if (name === '.' || name === '..') return true
  if (/[/\\]/.test(name)) return true
  return hasControl(name)
}

/** Creates one folder named `name` inside `parent`, which must be an existing folder the board's user can write to. */
export function createDir(parent: string, name: string) {
  // The parent is used exactly as given, as the listing names it (a folder's name may end in a space).
  const dir = absolute(parent)
  const folderName = name.trim()
  if (nameProblem(folderName)) throw new HttpError(400, NAME_PROBLEM, 'invalid-name')
  let stat: fs.Stats
  try {
    stat = fs.statSync(dir)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') throw missing(dir)
    if (code === 'EACCES' || code === 'EPERM') throw unreadable(dir)
    if (code === 'ELOOP') throw loops()
    if (code === 'ENAMETOOLONG') throw tooLong()
    throw err
  }
  if (!stat.isDirectory()) throw new HttpError(400, `${dir} is not a folder`, 'not-folder')
  if (!writable(dir)) throw new HttpError(403, `the board's user cannot write to ${dir}`, 'not-writable')
  const target = path.join(dir, folderName)
  try {
    fs.mkdirSync(target)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'EEXIST') throw new HttpError(409, `${folderName} already exists in ${dir}`, 'exists')
    if (code === 'ENAMETOOLONG') throw tooLong()
    if (code === 'EACCES' || code === 'EPERM')
      throw new HttpError(403, `the board's user cannot write to ${dir}`, 'not-writable')
    throw err
  }
  return { name: folderName, path: target, parent: dir }
}
