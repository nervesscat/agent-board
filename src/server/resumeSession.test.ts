import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { claudeProjectDir, lookupSession } from './resumeSession'

const FOLDER = '/home/someone/Projects/my.repo'
const ID = '3f2b8c1e-9a4d-4e7b-8f10-2c5d6e7f8a9b'
const OTHER = '7d1e0c4a-2b3f-4a5c-9d6e-8f7a6b5c4d3e'
const HOUR = 3_600_000

let root: string
let env: NodeJS.ProcessEnv
let projectDir: string

/** A Claude Code record: `<config>/projects/<folder>/<id>.jsonl` whose first line names the id. */
function writeClaudeRecord(name: string, sessionId: string, mtime: Date) {
  fs.mkdirSync(projectDir, { recursive: true })
  const file = path.join(projectDir, `${name}.jsonl`)
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', sessionId })}\n{"more":true}\n`)
  fs.utimesSync(file, mtime, mtime)
  return file
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-session-'))
  env = { CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }
  projectDir = claudeProjectDir(FOLDER, env, root)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const opts = (since: number, now = Date.now()) => ({ folder: FOLDER, since, now, env, homedir: root })

describe('resume session: the Claude Code record', () => {
  it('maps the folder with every non-alphanumeric character to a dash, under CLAUDE_CONFIG_DIR', () => {
    expect(claudeProjectDir('/home/saramad/Documents/programming/WebDev/agent-board', env, root)).toBe(
      path.join(env.CLAUDE_CONFIG_DIR!, 'projects', '-home-saramad-Documents-programming-WebDev-agent-board'),
    )
    expect(claudeProjectDir(FOLDER, { CLAUDE_CONFIG_DIR: '' }, '/h')).toBe(
      path.join('/h', '.claude', 'projects', '-home-someone-Projects-my-repo'),
    )
  })

  it('takes the newest valid record written at or after since', () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 30_000))
    const r = lookupSession('claude-code', opts(now - 120_000, now))
    expect(r).toEqual({ ok: true, id: OTHER, mtimeMs: expect.any(Number) })
  })

  it('ignores a record older than since', () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 10 * 60_000))
    expect(lookupSession('claude-code', opts(now - 5 * 60_000, now))).toEqual({ ok: false, why: 'no record' })
  })

  it('refuses a first line whose sessionId is not the file name', () => {
    const now = Date.now()
    writeClaudeRecord(ID, OTHER, new Date(now - 1000))
    expect(lookupSession('claude-code', opts(now - 60_000, now))).toEqual({
      ok: false,
      why: 'not the same id as its file',
    })
  })

  it('refuses a first line that is not JSON', () => {
    const now = Date.now()
    fs.mkdirSync(projectDir, { recursive: true })
    const file = path.join(projectDir, `${ID}.jsonl`)
    fs.writeFileSync(file, 'not json\n')
    expect(lookupSession('claude-code', opts(now - 60_000, now))).toEqual({ ok: false, why: 'unreadable' })
  })

  it('refuses a record older than the limit, with the age reason', () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 11 * HOUR))
    expect(lookupSession('claude-code', opts(now - 12 * HOUR, now))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })

  it('a missing folder gives no record', () => {
    expect(lookupSession('claude-code', opts(0))).toEqual({ ok: false, why: 'no record' })
  })

  it('ignores files whose name is not a session id, so a planted name never reaches the command', () => {
    const now = Date.now()
    fs.mkdirSync(projectDir, { recursive: true })
    const evil = path.join(projectDir, '$(touch pwned).jsonl')
    fs.writeFileSync(evil, `${JSON.stringify({ sessionId: '$(touch pwned)' })}\n`)
    fs.writeFileSync(path.join(projectDir, 'notes.txt'), ID)
    expect(lookupSession('claude-code', opts(0, now))).toEqual({ ok: false, why: 'no record' })
  })
})

describe('resume session: the Codex record (not verified: codex is not installed here)', () => {
  it('takes the newest rollout file whose trailing uuid is the id, recursively', () => {
    const now = Date.now()
    const day = path.join(env.CODEX_HOME!, 'sessions', '2026', '11', '30')
    fs.mkdirSync(day, { recursive: true })
    const older = path.join(day, `rollout-2026-11-30T10-00-00-${ID}.jsonl`)
    const newer = path.join(day, `rollout-2026-11-30T11-00-00-${OTHER}.jsonl`)
    fs.writeFileSync(older, '{}\n')
    fs.writeFileSync(newer, '{}\n')
    fs.utimesSync(older, new Date(now - 60_000), new Date(now - 60_000))
    fs.utimesSync(newer, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('codex-exec', opts(now - 120_000, now))).toEqual({
      ok: true,
      id: OTHER,
      mtimeMs: expect.any(Number),
    })
  })

  it('refuses a rollout file whose trailing part is not a uuid', () => {
    const now = Date.now()
    const dir = path.join(env.CODEX_HOME!, 'sessions')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'rollout-2026-11-30-not-an-id.jsonl'), '{}\n')
    expect(lookupSession('codex-exec', opts(0, now))).toEqual({ ok: false, why: 'no record' })
  })

  it('a record older than the limit gives the age reason', () => {
    const now = Date.now()
    const dir = path.join(env.CODEX_HOME!, 'sessions')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `rollout-x-${ID}.jsonl`)
    fs.writeFileSync(file, '{}\n')
    fs.utimesSync(file, new Date(now - 11 * HOUR), new Date(now - 11 * HOUR))
    expect(lookupSession('codex-exec', opts(now - 12 * HOUR, now))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })
})

describe('resume session: OpenCode', () => {
  it('has no reader yet, and says so', () => {
    expect(lookupSession('opencode-run', opts(0))).toEqual({
      ok: false,
      why: "the board does not read OpenCode's session store yet",
    })
  })
})
