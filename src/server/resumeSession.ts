import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
const NO_READER = "the board does not read OpenCode's session store yet"

/** A first line is read up to this size: a session record's header is short, and the rest is not needed. */
const FIRST_LINE_MAX = 65_536

/** Claude Code's record folder: every character that is not a letter or a digit becomes `-`. */
export function claudeProjectDir(folder: string, env: NodeJS.ProcessEnv, home: string): string {
  const base = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')
  return path.join(base, 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'))
}

/** Codex's record folder. */
export function codexSessionsDir(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
}

/** The newest file of the candidates (name and mtime), or null. */
function newest(
  files: { name: string; file: string; mtimeMs: number }[],
  since: number,
): { name: string; file: string; mtimeMs: number } | null {
  let best: { name: string; file: string; mtimeMs: number } | null = null
  for (const f of files) if (f.mtimeMs >= since && (!best || f.mtimeMs > best.mtimeMs)) best = f
  return best
}

/** The regular files in a folder (not recursive), with their mtimes; a missing folder has none. */
function filesIn(dir: string, match: RegExp): { name: string; file: string; mtimeMs: number }[] {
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
function walk(dir: string, match: RegExp): { name: string; file: string; mtimeMs: number }[] {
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

/** The first line of a file, bounded: null when it cannot be read or has no line end within the bound. */
function firstLine(file: string): string | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(FIRST_LINE_MAX)
    const n = fs.readSync(fd, buf, 0, FIRST_LINE_MAX, 0)
    const end = buf.subarray(0, n).indexOf(10)
    if (end < 0 && n === FIRST_LINE_MAX) return null
    return buf.subarray(0, end < 0 ? n : end).toString('utf8')
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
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

/**
 * The session to resume for a template in a folder, from the CLI's record on this machine: the newest record
 * written at or after `since`. Claude Code's record must also say, on its first line, the id its file is named
 * for. Codex is NOT verified (codex is not installed on the board's machine): its records are read as
 * `rollout-*-<uuid>.jsonl` under its sessions folder, with the id taken from the file name. OpenCode has no
 * reader yet, so no session is found for it.
 */
export function lookupSession(template: TemplateId, opts: LookupOptions): SessionLookup {
  const env = opts.env ?? process.env
  const home = opts.homedir ?? os.homedir()
  const now = opts.now ?? Date.now()
  if (template === 'opencode-run') return { ok: false, why: NO_READER }

  if (template === 'claude-code') {
    const dir = claudeProjectDir(opts.folder, env, home)
    const uuid = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
    const found = newest(filesIn(dir, uuid), opts.since)
    if (!found) return { ok: false, why: NO_RECORD }
    const line = firstLine(found.file)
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
