import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'

import { RESUME_SESSION_MAX_HOURS, isSessionId, type TemplateId } from '#/lib/resumeTemplates'

/**
 * The agent session a resume continues: the id of the CLI's own session record on this machine, read from
 * where the CLI keeps it. An id is never taken from agent text, a post or a run's output: a file the CLI wrote
 * is the only source, and its name must be the session id's form (src/lib/resumeTemplates.ts) before anything
 * else is looked at.
 */

export type SessionLookup = { ok: true; id: string; mtimeMs: number } | { ok: false; why: string }

export interface LookupOptions {
  /** The ticket's folder: the CLI keys its session records by it. */
  folder: string
  /** Only records written at or after this time (ms) count: the card's post time. */
  since: number
  /**
   * The card's question (its body), when the lookup is for an answer: among the newest records written since, the
   * one that holds it on an assistant line is preferred, then one that holds it anywhere (see lookupSession).
   */
  question?: string
  /** For tests: the clock and the environment (the CLI's config and the home folder). */
  now?: number
  env?: NodeJS.ProcessEnv
  homedir?: string
}

const NO_RECORD = 'no record'
const UNREADABLE = 'unreadable'
const INVALID = 'invalid id'
const MISMATCH = 'not the same id as its file'
const NOT_THIS_FOLDER = 'not this folder'
const TOO_OLD = `older than ${RESUME_SESSION_MAX_HOURS} hours`

/** The OpenCode versions whose store the reader reads (the session_v2 store). A newer or older version is refused by name. */
export const OPENCODE_STORAGE_VERSIONS = ['2.2.7']
const unsupportedOpencode = (found: string) =>
  `OpenCode storage not supported: supports OpenCode ${OPENCODE_STORAGE_VERSIONS.join(', ')} (found ${found})`

/** A record's head is read up to this size: its first line (the session id) and the first cwd below it are all the lookup needs. */
const FIRST_LINE_MAX = 65_536

/** The CLI's name for a folder's records: the folder resolved (no trailing separator), each character that is not a letter or a digit as `-`. */
export function claudeFolderName(folder: string): string {
  return path.resolve(folder).replace(/[^A-Za-z0-9]/g, '-')
}

/** Claude Code's folder of projects, which holds one folder of records per working folder. */
function claudeProjectsDir(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects')
}

/** Claude Code's record folder for a working folder (the name the CLI gives it when the name is at most 200 characters). */
export function claudeProjectDir(folder: string, env: NodeJS.ProcessEnv, home: string): string {
  return path.join(claudeProjectsDir(env, home), claudeFolderName(folder))
}

/** The CLI's longest folder name kept as it is; a longer one is cut to this many characters and `-<hash>` is added. */
export const CLAUDE_NAME_MAX = 200

/**
 * The paths a working folder is known by: its resolved path and, when it exists, its real path (a symlinked worktree
 * path). The CLI names a folder by its resolved path, so its records and the `cwd` it writes may carry either.
 */
export function folderPaths(folder: string): string[] {
  const resolved = path.resolve(folder)
  let real = resolved
  try {
    real = fs.realpathSync(resolved)
  } catch {
    // A folder that is gone has no real path: its own name is the only one.
  }
  return [...new Set([resolved, real])]
}

/**
 * The record folders the CLI may have written a working folder's records under. A name of at most 200 characters
 * is its own folder. A longer name is the CLI's first 200 characters and `-` and a hash: only the folders with that
 * prefix form are taken, any suffix after it, and no other folder.
 */
export function claudeRecordDirs(folder: string, env: NodeJS.ProcessEnv, home: string): string[] {
  const name = claudeFolderName(folder)
  if (name.length <= CLAUDE_NAME_MAX) return folderPaths(folder).map((p) => claudeProjectDir(p, env, home))
  const root = claudeProjectsDir(env, home)
  const prefix = `${name.slice(0, CLAUDE_NAME_MAX)}-`
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((e) => e.isDirectory() && e.name.startsWith(prefix))
    .map((e) => path.join(root, e.name))
}

/** The question scan reads a record in chunks of at most this many bytes. */
const QUESTION_READ_MAX = 4 * 1024 * 1024

/** The question scan reads at most this many bytes of one record (its own budget, not shared): the bytes past it are not searched. */
const QUESTION_READ_TOTAL = 16 * 1024 * 1024

/** The question scan searches at most this many records, the newest ones after the `since` filter. */
const QUESTION_RECORDS = 4

const NEWLINE = 0x0a
const ASSISTANT_LINE = Buffer.from('"type":"assistant"', 'utf8')

/**
 * Whether the line that holds the match at `at` in a chunk is an assistant line (its text has the JSON type
 * "assistant"). The line's start must lie in the chunk: a chunk that starts inside the line, or a match whose
 * line start is cut off by the chunk's start, is not an assistant line.
 */
function isAssistantLine(chunk: Buffer, chunkStart: number, at: number, needleLength: number): boolean {
  const lineBreak = at === 0 ? -1 : chunk.lastIndexOf(NEWLINE, at - 1)
  if (lineBreak < 0 && chunkStart !== 0) return false
  const end = chunk.indexOf(NEWLINE, at + needleLength)
  return chunk.subarray(lineBreak + 1, end < 0 ? chunk.length : end).includes(ASSISTANT_LINE)
}

/**
 * Whether a record contains the needle (its bytes, as the record holds them). The record is read backwards from its
 * end in chunks of at most QUESTION_READ_MAX bytes, each chunk overlapping the one after it by the needle's length
 * less one, so a needle across a chunk boundary is found. The scan stops at the record's start, at the needle, or
 * when the record's own budget (QUESTION_READ_TOTAL bytes read, the overlaps included) is spent: a record larger
 * than the budget is searched only as far as the budget reaches. With `assistantOnly`, a match counts only when its
 * line is an assistant line (see isAssistantLine). An unreadable record does not match.
 */
function holdsInRecord(file: string, needle: Buffer, assistantOnly: boolean): boolean {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    let end = fs.fstatSync(fd).size
    let left = QUESTION_READ_TOTAL
    while (end > 0 && left > 0) {
      const want = Math.min(QUESTION_READ_MAX, end, left)
      const start = end - want
      const buf = Buffer.alloc(want)
      const n = fs.readSync(fd, buf, 0, want, start)
      left -= want
      const chunk = buf.subarray(0, n)
      for (let at = chunk.indexOf(needle); at >= 0; at = chunk.indexOf(needle, at + 1)) {
        if (!assistantOnly || isAssistantLine(chunk, start, at, needle.length)) return true
      }
      if (start === 0) break
      // The next chunk ends where this one's first needle-length-minus-one bytes end, so a needle that starts
      // before this chunk and ends inside it is inside the next chunk.
      end = Math.min(end, start + needle.length - 1)
    }
    return false
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Codex's record folder. */
export function codexSessionsDir(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
}

/** The regular files in a folder (not recursive), with their mtimes; a missing folder has none. */
export function filesIn(dir: string, match: RegExp): { name: string; file: string; mtimeMs: number }[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const out: { name: string; file: string; mtimeMs: number }[] = []
  for (const name of names) {
    const m = match.exec(name)
    if (!m) continue
    const file = path.join(dir, name)
    try {
      const st = fs.statSync(file)
      if (st.isFile()) out.push({ name: m[1], file, mtimeMs: st.mtimeMs })
    } catch {
      // gone between the listing and the stat
    }
  }
  return out
}

/** The files under a folder, recursively, with their mtimes. */
export function walk(dir: string, match: RegExp): { name: string; file: string; mtimeMs: number }[] {
  const out = filesIn(dir, match)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), match))
  return out
}

/**
 * Whether a Claude Code record belongs to a working folder, given the folder's paths (folderPaths) and its head (headOf).
 * The first line in the head that carries a string `cwd` (the working folder the CLI wrote the record in) must be one of
 * the paths: real records keep a session-owner line first, with no cwd, so the cwd is on a later line. A head with no
 * cwd keeps the folder-name rule alone; for a name over the CLI's limit the head must also name one of the paths (as
 * the CLI writes it, a JSON string). Lines that are not JSON are skipped.
 */
export function belongsToFolder(head: Buffer | null, paths: string[], longName: boolean): boolean {
  // An unreadable head: a long name cannot be shown to belong, a short one is left to the first-line read.
  if (head === null) return !longName
  const text = head.toString('utf8')
  for (const line of text.split('\n')) {
    let cwd: unknown
    try {
      cwd = (JSON.parse(line) as { cwd?: unknown }).cwd
    } catch {
      continue
    }
    if (typeof cwd === 'string') return paths.includes(path.resolve(cwd))
  }
  return !longName || paths.some((p) => text.includes(JSON.stringify(p)))
}

/** The head of a file, bounded to FIRST_LINE_MAX bytes: null when it cannot be read. */
export function headOf(file: string): Buffer | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(FIRST_LINE_MAX)
    const n = fs.readSync(fd, buf, 0, FIRST_LINE_MAX, 0)
    return buf.subarray(0, n)
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** The first line of a head: null when the head is null or has no line end within the bound. */
export function firstLineOf(head: Buffer | null): string | null {
  if (head === null) return null
  const end = head.indexOf(10)
  if (end < 0 && head.length === FIRST_LINE_MAX) return null
  return head.subarray(0, end < 0 ? head.length : end).toString('utf8')
}

/** The first line of a file, bounded: null when it cannot be read or has no line end within the bound. */
function firstLine(file: string): string | null {
  return firstLineOf(headOf(file))
}

/**
 * The working folder a Codex record was written in: the `cwd` of its first line's `session_meta` payload, or null.
 * UNVERIFIED: the Codex record format is taken from the CLI's public output, and codex is not installed on the
 * board's machine, so a record of another shape is refused ("not this folder") rather than guessed at.
 */
function codexCwd(file: string): string | null {
  const line = firstLine(file)
  if (line === null) return null
  try {
    const head = JSON.parse(line) as { type?: unknown; payload?: { cwd?: unknown } }
    const cwd = head.type === 'session_meta' ? head.payload?.cwd : undefined
    return typeof cwd === 'string' && cwd ? path.resolve(cwd) : null
  } catch {
    return null
  }
}

/** The one check every found id passes: its form, and that it is recent enough to resume. */
function finish(template: TemplateId, id: string, mtimeMs: number, now: number): SessionLookup {
  if (!isSessionId(template, id)) return { ok: false, why: INVALID }
  if (now - mtimeMs > RESUME_SESSION_MAX_HOURS * 3_600_000) return { ok: false, why: TOO_OLD }
  return { ok: true, id, mtimeMs }
}

/** OpenCode's store: its SQLite database under the XDG data folder (`opencode/opencode.db`), as OpenCode 2.2.7 keeps it. */
export function opencodeDbPath(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db')
}

/** The columns the reader uses: a store of another version has other tables or columns, and is refused by name. */
const OPENCODE_SESSION_COLUMNS = ['id', 'directory', 'version', 'parent_id', 'time_updated', 'time_archived']
const OPENCODE_MESSAGE_COLUMNS = ['session_id', 'type', 'data']

/** The reason a store has no 2.2.7 tables or columns the reader uses, or null when it has them. */
function opencodeStoreProblem(db: Database.Database): string | null {
  const columnsOf = (table: string) =>
    new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name))
  const session = columnsOf('session_v2')
  if (session.size === 0) return unsupportedOpencode('no session_v2 table')
  const message = columnsOf('session_message')
  const complete =
    OPENCODE_SESSION_COLUMNS.every((c) => session.has(c)) &&
    OPENCODE_MESSAGE_COLUMNS.every((c) => message.has(c))
  return complete ? null : unsupportedOpencode('a session_v2 table without the 2.2.7 columns')
}

/**
 * Runs one read of OpenCode's store, read-only: the store is opened without write access and closed after the read.
 * A missing store, a store of another version or schema (opencodeStoreProblem), and a store that cannot be opened or
 * queried are each refused with its reason.
 */
export function readOpencodeStore(
  env: NodeJS.ProcessEnv,
  home: string,
  read: (store: Database.Database) => SessionLookup,
): SessionLookup {
  const file = opencodeDbPath(env, home)
  if (!fs.existsSync(file)) return { ok: false, why: NO_RECORD }
  let store: Database.Database | undefined
  try {
    store = new Database(file, { readonly: true, fileMustExist: true })
    const problem = opencodeStoreProblem(store)
    if (problem !== null) return { ok: false, why: problem }
    return read(store)
  } catch {
    return { ok: false, why: UNREADABLE }
  } finally {
    store?.close()
  }
}

/** The SQL list of the folder's paths (one placeholder per path): OpenCode keys a session by its resolved or real directory. */
export const folderPlaceholders = (dirs: string[]) => dirs.map(() => '?').join(', ')

/**
 * The OpenCode session of a folder, read from OpenCode's own store (never from text an agent wrote). The top-level
 * sessions (no parent_id, the child sessions are never resumed) that are not archived, whose `directory` is the folder
 * (its resolved or real path) and that were updated at or after `since` are the candidates, newest first. With a
 * question, the newest QUESTION_RECORDS candidates are searched: the one whose assistant message holds the question is
 * taken, else one holding it in any message, else the newest. The chosen session's version must be in
 * OPENCODE_STORAGE_VERSIONS; its id must be OpenCode's form (src/lib/resumeTemplates.ts) and its last update within the
 * age limit (finish). The store is opened read-only and never written, and only session_v2 and session_message are
 * queried.
 */
function lookupOpencode(opts: LookupOptions, now: number): SessionLookup {
  const env = opts.env ?? process.env
  const home = opts.homedir ?? os.homedir()
  return readOpencodeStore(env, home, (store) => {
    const dirs = folderPaths(opts.folder)
    const rows = store
      .prepare(
        `SELECT id, time_updated AS updated, version FROM session_v2
          WHERE directory IN (${folderPlaceholders(dirs)}) AND time_updated >= ?
            AND parent_id IS NULL AND time_archived IS NULL
          ORDER BY time_updated DESC LIMIT ?`,
      )
      .all(...dirs, opts.since, opts.question ? QUESTION_RECORDS : 1) as {
      id: string
      updated: number
      version: string
    }[]
    if (rows.length === 0) return { ok: false, why: NO_RECORD }
    let found = rows[0]
    if (opts.question && rows.length > 1) {
      // The question as the JSON text holds it, the same needle the Claude Code record search uses.
      const needle = JSON.stringify(opts.question).slice(1, -1)
      const holds = (id: string, assistantOnly: boolean) =>
        store
          .prepare(
            `SELECT 1 FROM session_message WHERE session_id = ?${assistantOnly ? " AND type = 'assistant'" : ''}
              AND instr(data, ?) > 0 LIMIT 1`,
          )
          .get(id, needle) !== undefined
      found = rows.find((r) => holds(r.id, true)) ?? rows.find((r) => holds(r.id, false)) ?? rows[0]
    }
    if (!OPENCODE_STORAGE_VERSIONS.includes(found.version))
      return { ok: false, why: unsupportedOpencode(found.version) }
    return finish('opencode-run', found.id, found.updated, now)
  })
}

/**
 * The saved OpenCode id of a card, checked at answer time: its row must still be in the store under that id, in the
 * folder, top-level and not archived, from a supported version, and last updated within the age limit. Only the row's
 * own columns are read (no message), as the Claude Code and Codex checks read only the record's name and time.
 */
function savedOpencodeAge(
  id: string,
  folder: string,
  env: NodeJS.ProcessEnv,
  home: string,
  now: number,
): SessionLookup {
  return readOpencodeStore(env, home, (store) => {
    const dirs = folderPaths(folder)
    const row = store
      .prepare(
        `SELECT version, time_updated AS updated FROM session_v2
          WHERE id = ? AND directory IN (${folderPlaceholders(dirs)})
            AND parent_id IS NULL AND time_archived IS NULL`,
      )
      .get(id, ...dirs) as { version: string; updated: number } | undefined
    if (!row) return { ok: false, why: NO_RECORD }
    if (!OPENCODE_STORAGE_VERSIONS.includes(row.version))
      return { ok: false, why: unsupportedOpencode(row.version) }
    return finish('opencode-run', id, row.updated, now)
  })
}

/**
 * Whether a session id saved for a card (read from the CLI's record when the card was posted, see lookupSession) can
 * still be resumed from a folder: its record is there under that id and is at most RESUME_SESSION_MAX_HOURS old. Only the
 * record's name and mtime are looked at, never its content (a record that grew since is still the same session). Claude
 * Code's record is `<id>.jsonl` in the folder's record folders; Codex's is the rollout file named with the id; OpenCode's
 * is its session row in the store (savedOpencodeAge), read for its own columns only.
 */
export function savedSessionAge(
  template: TemplateId,
  id: string,
  opts: { folder: string; now?: number; env?: NodeJS.ProcessEnv; homedir?: string },
): SessionLookup {
  if (!isSessionId(template, id)) return { ok: false, why: INVALID }
  const env = opts.env ?? process.env
  const home = opts.homedir ?? os.homedir()
  const now = opts.now ?? Date.now()
  if (template === 'opencode-run') return savedOpencodeAge(id, opts.folder, env, home, now)
  const mtimes: number[] = []
  if (template === 'claude-code') {
    for (const dir of claudeRecordDirs(opts.folder, env, home)) {
      try {
        const st = fs.statSync(path.join(dir, `${id}.jsonl`))
        if (st.isFile()) mtimes.push(st.mtimeMs)
      } catch {
        // no record of this id in that folder
      }
    }
  } else if (template === 'codex-exec') {
    for (const f of walk(codexSessionsDir(env, home), /^rollout-.*-([0-9a-fA-F-]{36})\.jsonl$/))
      if (f.name === id) mtimes.push(f.mtimeMs)
  }
  if (mtimes.length === 0) return { ok: false, why: NO_RECORD }
  return finish(template, id, Math.max(...mtimes), now)
}

/**
 * The session to resume for a template in a folder, from the CLI's record on this machine: the newest record
 * written at or after `since`. Claude Code's record must also say, on its first line, the id its file is named
 * for. Codex is NOT verified (codex is not installed on the board's machine): its records are read as
 * `rollout-*-<uuid>.jsonl` under its sessions folder, with the id taken from the file name. OpenCode's sessions
 * are read from its store (lookupOpencode).
 */
export function lookupSession(template: TemplateId, opts: LookupOptions): SessionLookup {
  const env = opts.env ?? process.env
  const home = opts.homedir ?? os.homedir()
  const now = opts.now ?? Date.now()
  if (template === 'opencode-run') return lookupOpencode(opts, now)

  if (template === 'claude-code') {
    const uuid = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
    const files = claudeRecordDirs(opts.folder, env, home).flatMap((dir) => filesIn(dir, uuid))
    // Newest first, among the records written since the card. Folders whose names differ only in characters the CLI
    // maps to a dash share a record folder, so a record is taken only when it belongs to this folder (belongsToFolder).
    // Each record's head is read once, and only as far down the list as the lookup needs: the ownership check (its
    // cwd) and the session id check (the first line) both use it.
    const sorted = files.filter((f) => f.mtimeMs >= opts.since).sort((a, b) => b.mtimeMs - a.mtimeMs)
    const heads = new Map<string, Buffer | null>()
    const headFor = (file: string) => {
      if (!heads.has(file)) heads.set(file, headOf(file))
      return heads.get(file) ?? null
    }
    const longName = claudeFolderName(opts.folder).length > CLAUDE_NAME_MAX
    const paths = folderPaths(opts.folder)
    const takeOwned = (n: number) => {
      const out: { name: string; file: string; mtimeMs: number }[] = []
      for (const f of sorted) {
        if (out.length >= n) break
        if (belongsToFolder(headFor(f.file), paths, longName)) out.push(f)
      }
      return out
    }
    // Reading (the card's own agent): several records written since the card can be one worktree's conversations.
    // The record the asking agent wrote holds the card's question on an assistant line (its ask_decision call), so
    // the newest of the newest QUESTION_RECORDS records that has the question on an assistant line is resumed. Only
    // when none has it there, the newest of them that holds the question anywhere (a tool result that quoted the
    // card, say) is taken; when none holds it, the newest record is taken, as before. The question is searched as the
    // JSON string the record holds it in. One record alone is the answer: nothing is read for it.
    const searched = takeOwned(opts.question ? QUESTION_RECORDS : 1)
    let found = searched[0]
    if (opts.question && searched.length > 1) {
      const needle = Buffer.from(JSON.stringify(opts.question).slice(1, -1), 'utf8')
      found =
        searched.find((f) => holdsInRecord(f.file, needle, true)) ??
        searched.find((f) => holdsInRecord(f.file, needle, false)) ??
        searched[0]
    }
    if (!found) return { ok: false, why: NO_RECORD }
    const line = firstLineOf(headFor(found.file))
    if (line === null) return { ok: false, why: UNREADABLE }
    let sessionId: unknown
    try {
      sessionId = (JSON.parse(line) as { sessionId?: unknown }).sessionId
    } catch {
      return { ok: false, why: UNREADABLE }
    }
    if (sessionId !== found.name) return { ok: false, why: MISMATCH }
    return finish(template, found.name, found.mtimeMs, now)
  }

  // Codex (unverified, see above): the id is the 36 characters before `.jsonl`, after the `rollout-<time>-`. The
  // newest record written since `since` whose first line names this folder as its working folder is the one.
  const dir = codexSessionsDir(env, home)
  const recent = walk(dir, /^rollout-.*-([0-9a-fA-F-]{36})\.jsonl$/)
    .filter((f) => f.mtimeMs >= opts.since)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (recent.length === 0) return { ok: false, why: NO_RECORD }
  const folder = path.resolve(opts.folder)
  const found = recent.find((f) => codexCwd(f.file) === folder)
  if (!found) return { ok: false, why: NOT_THIS_FOLDER }
  return finish(template, found.name, found.mtimeMs, now)
}
