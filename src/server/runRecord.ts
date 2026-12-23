import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'

import { MODEL_ID_PATTERN, type RunCli, sameModel } from '#/lib/runFacts'

import {
  CLAUDE_NAME_MAX,
  OPENCODE_STORAGE_VERSIONS,
  belongsToFolder,
  claudeFolderName,
  claudeRecordDirs,
  codexSessionsDir,
  filesIn,
  folderPaths,
  folderPlaceholders,
  headOf,
  opencodeDbPath,
  walk,
} from './resumeSession'

/**
 * The model a run ran on, as the CLI's own session record names it. The record is the most trusted source of a run's
 * facts: a launcher's or the agent's word is only requested. It is read from the files the CLI wrote on this machine,
 * never from text an agent wrote, and never written.
 *
 * - The ticket agent's own run (a span not briefed by a hand-off): the CLI's top-level record in the ticket's folder,
 *   its assistant lines within the run's window (Claude Code's `message.model`, OpenCode's `model` in its store).
 * - A helper's run (briefed by a hand-off): its own sub-agent record, the one whose first user line names the
 *   hand-off's runId (the brief says so). A helper never takes the parent's record: the parent's lines are not its own.
 * - Codex is not read: its record shape is not verified here (codex is not installed on the board's machine), so its
 *   runs keep the values they were requested with.
 * - Two records that name different models for the same run cannot be told apart from each other: no model is read
 *   (the run keeps what was requested), rather than one of them being guessed.
 */

/** What a run's record says: the CLI it ran in and the model it named most (its window's most used model). */
export type RecordedRun = { cli: RunCli | ''; model: string }

export interface RecordWindow {
  /** The working folders of the ticket: the CLI keys its records by the folder it ran in. */
  folders: string[]
  /** The run was briefed by a hand-off: a helper, whose own sub-agent record is read. */
  helper: boolean
  /** The hand-off's id (the runId the brief names), used to match a helper's record. */
  runId: number
  /** When the run started, and when it ended (null: still running, read up to now), in ms. */
  startMs: number
  endMs: number | null
  nowMs: number
  /** The CLI the run was asked to run in ('' when none): only that CLI's record is read, when it has a reader. */
  cli: string
  env?: NodeJS.ProcessEnv
  homedir?: string
}

/**
 * Only the last this many bytes of a record are read: a run's replies are at the end of its record, and a long session's
 * record is far larger than one run. A record larger than this is read from its tail, its first (partial) line dropped.
 */
const MAX_RECORD_BYTES = 8 * 1024 * 1024
/** A run's last reply can be flushed a moment after its span ends: its lines count up to this late. */
const END_SLOP_MS = 5_000
/**
 * A record's file time is a pre-filter only (its lines are checked by their own times): the clock that stamps a file is
 * coarser than the one that stamps a run, so a file written at a run's start can read a moment earlier than it.
 */
const MTIME_SLOP_MS = 2_000
/** Claude Code's record names: a session's id (its file name) and a sub-agent's transcript (agent-<id>.jsonl). */
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
const SUBAGENT_FILE = /^(agent-[^/\\]+)\.jsonl$/

/** A run's brief names its hand-off's id: `runId: 1234`, `runId 1234`, in any casing. */
const briefNames = (w: RecordWindow) => new RegExp(`runId\\D{0,40}?\\b${w.runId}\\b`, 'i')

function inWindow(at: number, w: RecordWindow): boolean {
  if (!Number.isFinite(at)) return false
  const end = w.endMs === null ? w.nowMs : w.endMs + END_SLOP_MS
  return at >= w.startMs && at <= end
}

/** The tail of a record's text (at most MAX_RECORD_BYTES), or null when it is missing or unreadable. */
function recordText(file: string): string | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    if (size === 0) return ''
    const want = Math.min(size, MAX_RECORD_BYTES)
    const buf = Buffer.alloc(want)
    const n = fs.readSync(fd, buf, 0, want, size - want)
    const text = buf.subarray(0, n).toString('utf8')
    if (want === size) return text
    // The first line of a tail is cut where the read began: it is not a line, so it is dropped.
    return text.slice(text.indexOf('\n') + 1)
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Adds one count per model the record's assistant lines name within the window. */
function countClaudeLines(text: string, w: RecordWindow, sidechain: boolean, count: Map<string, number>) {
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant"')) continue
    let entry: { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: { model?: unknown } }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type !== 'assistant' || Boolean(entry.isSidechain) !== sidechain) continue
    const model = entry.message?.model
    if (typeof model !== 'string' || !MODEL_ID_PATTERN.test(model)) continue
    if (typeof entry.timestamp !== 'string' || !inWindow(Date.parse(entry.timestamp), w)) continue
    count.set(model, (count.get(model) ?? 0) + 1)
  }
}

/** The most used model of a count (null when the count is empty). */
function mostUsed(count: Map<string, number>): string | null {
  let model: string | null = null
  let n = 0
  for (const [m, c] of count) {
    if (c > n) {
      model = m
      n = c
    }
  }
  return model
}

/**
 * The run's model from the records it was read from (one count per record): the most used across them, unless two
 * records name different models for it, which no one of them can settle (null).
 */
function decided(cli: RunCli, perRecord: Map<string, Map<string, number>>): RecordedRun | null {
  const tops = new Set<string>()
  const total = new Map<string, number>()
  for (const counts of perRecord.values()) {
    const top = mostUsed(counts)
    if (top === null) continue
    tops.add(top)
    for (const [m, c] of counts) total.set(m, (total.get(m) ?? 0) + c)
  }
  if (tops.size > 1) return null
  const model = mostUsed(total)
  return model === null ? null : { cli, model }
}

/** Claude Code: the ticket agent's session record, or the helper's sub-agent transcript that its brief names. */
function claudeRecorded(w: RecordWindow, env: NodeJS.ProcessEnv, home: string): RecordedRun | null {
  const perRecord = new Map<string, Map<string, number>>()
  for (const folder of w.folders) {
    const paths = folderPaths(folder)
    const longName = claudeFolderName(folder).length > CLAUDE_NAME_MAX
    for (const dir of claudeRecordDirs(folder, env, home)) {
      if (!w.helper) {
        for (const f of filesIn(dir, SESSION_FILE)) {
          if (perRecord.has(f.file) || f.mtimeMs < w.startMs - MTIME_SLOP_MS) continue
          if (!belongsToFolder(headOf(f.file), paths, longName)) continue
          const text = recordText(f.file)
          if (text === null) continue
          const counts = new Map<string, number>()
          countClaudeLines(text, w, false, counts)
          perRecord.set(f.file, counts)
        }
        continue
      }
      // A helper's transcripts sit under each session's `subagents` folder.
      let sessions: fs.Dirent[]
      try {
        sessions = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())
      } catch {
        continue
      }
      for (const session of sessions) {
        for (const f of filesIn(path.join(dir, session.name, 'subagents'), SUBAGENT_FILE)) {
          if (perRecord.has(f.file) || f.mtimeMs < w.startMs - MTIME_SLOP_MS) continue
          const head = headOf(f.file)
          if (!head || !briefNames(w).test(head.toString('utf8'))) continue
          if (!belongsToFolder(head, paths, longName)) continue
          const text = recordText(f.file)
          if (text === null) continue
          const counts = new Map<string, number>()
          countClaudeLines(text, w, true, counts)
          perRecord.set(f.file, counts)
        }
      }
    }
  }
  return decided('claude', perRecord)
}

/** OpenCode's store, opened read-only; null when it is missing or cannot be opened. */
function openStore(env: NodeJS.ProcessEnv, home: string): Database.Database | null {
  const file = opencodeDbPath(env, home)
  try {
    return fs.existsSync(file) ? new Database(file, { readonly: true, fileMustExist: true }) : null
  } catch {
    return null
  }
}

/**
 * OpenCode: the ticket agent's top-level sessions in the folder, or a helper's child session whose first user message
 * names the runId. Only the storage version the session reader supports is read; another version gives nothing.
 */
function opencodeRecorded(w: RecordWindow, env: NodeJS.ProcessEnv, home: string): RecordedRun | null {
  const store = openStore(env, home)
  if (!store) return null
  try {
    const dirs = [...new Set(w.folders.flatMap((f) => folderPaths(f)))]
    const parent = w.helper ? 'parent_id IS NOT NULL' : 'parent_id IS NULL'
    const sessions = store
      .prepare(
        `SELECT id FROM session_v2
          WHERE directory IN (${folderPlaceholders(dirs)}) AND ${parent} AND time_archived IS NULL
            AND time_updated >= ? AND version IN (${OPENCODE_STORAGE_VERSIONS.map(() => '?').join(', ')})
          ORDER BY time_updated DESC LIMIT 20`,
      )
      .all(...dirs, w.startMs, ...OPENCODE_STORAGE_VERSIONS) as { id: string }[]
    const perRecord = new Map<string, Map<string, number>>()
    for (const { id } of sessions) {
      if (w.helper) {
        const first = store
          .prepare(
            `SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 1`,
          )
          .get(id) as { data: string } | undefined
        if (!first || !briefNames(w).test(first.data)) continue
      }
      const messages = store
        .prepare(
          `SELECT data, time_created AS at FROM session_message
            WHERE session_id = ? AND type = 'assistant' AND time_created >= ? AND time_created <= ? ORDER BY seq`,
        )
        .all(id, w.startMs, w.endMs === null ? w.nowMs : w.endMs + END_SLOP_MS) as {
        data: string
        at: number
      }[]
      const counts = new Map<string, number>()
      for (const m of messages) {
        if (!inWindow(Number(m.at), w)) continue
        // A row whose data is not JSON is skipped: it does not discard the rest of the store's record.
        let model: { id?: unknown; providerID?: unknown } | undefined
        try {
          model = (JSON.parse(m.data) as { model?: { id?: unknown; providerID?: unknown } }).model
        } catch {
          continue
        }
        if (typeof model?.id !== 'string') continue
        const name =
          typeof model.providerID === 'string' && model.providerID
            ? `${model.providerID}/${model.id}`
            : model.id
        if (!MODEL_ID_PATTERN.test(name)) continue
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
      if (counts.size > 0) perRecord.set(id, counts)
    }
    return decided('opencode', perRecord)
  } catch {
    return null
  } finally {
    store.close()
  }
}

/**
 * Codex (asked for by name only): the own run's rollout whose first line names the run's folder, and its `turn_context`
 * lines that name a model, within the window. The rollout's shape is the one the CLI's open-source rollout writer produces (its session line's `payload.cwd`, and a
 * turn-context line's top-level `timestamp` and `payload.model`); codex is not installed on the board's machine, so no run was read,
 * and a rollout of another shape gives no value (never a guess). A helper
 * run is not read here.
 */
function codexRecorded(w: RecordWindow, env: NodeJS.ProcessEnv, home: string): RecordedRun | null {
  if (w.helper) return null
  const paths = w.folders.flatMap((f) => folderPaths(f))
  const perRecord = new Map<string, Map<string, number>>()
  for (const f of walk(codexSessionsDir(env, home), /^rollout-.*\.jsonl$/)) {
    if (f.mtimeMs < w.startMs - MTIME_SLOP_MS) continue
    const head = headOf(f.file)
    const first = head?.toString('utf8').split('\n', 1)[0] ?? ''
    let cwd: unknown
    try {
      const meta = JSON.parse(first) as { type?: unknown; payload?: { cwd?: unknown } }
      cwd = meta.type === 'session_meta' ? meta.payload?.cwd : undefined
    } catch {
      continue
    }
    if (typeof cwd !== 'string' || !paths.includes(path.resolve(cwd))) continue
    const text = recordText(f.file)
    if (text === null) continue
    const counts = new Map<string, number>()
    for (const line of text.split('\n')) {
      if (!line.includes('turn_context')) continue
      let entry: { type?: unknown; timestamp?: unknown; payload?: { model?: unknown } }
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      const model = entry.payload?.model
      if (entry.type !== 'turn_context' || typeof model !== 'string' || !MODEL_ID_PATTERN.test(model))
        continue
      if (typeof entry.timestamp !== 'string' || !inWindow(Date.parse(entry.timestamp), w)) continue
      counts.set(model, (counts.get(model) ?? 0) + 1)
    }
    perRecord.set(f.file, counts)
  }
  return decided('codex', perRecord)
}

/**
 * The CLI and model a run's record names, or null when no record of the run is on this machine. Claude Code is read
 * first, then OpenCode; a run no record covers is null, and the caller keeps what was requested.
 */
export function recordedRun(w: RecordWindow): RecordedRun | null {
  if (w.folders.length === 0) return null
  const env = w.env ?? process.env
  const home = w.homedir ?? os.homedir()
  if (w.cli === 'claude') return claudeRecorded(w, env, home)
  if (w.cli === 'opencode') return opencodeRecorded(w, env, home)
  if (w.cli === 'codex') return codexRecorded(w, env, home)
  // Only a CLI the run asked for has its record read here: a folder's rollouts are not known to be this run's otherwise.
  if (w.cli !== '') return null
  // No CLI asked for: each CLI's record is read. Two that name different models for the run settle neither; two that name
  // the same model settle the model, and not the CLI (the same model runs in more than one CLI).
  const claude = claudeRecorded(w, env, home)
  const opencode = opencodeRecorded(w, env, home)
  if (claude && opencode)
    return sameModel(claude.model, opencode.model) ? { cli: '', model: claude.model } : null
  return claude ?? opencode
}
