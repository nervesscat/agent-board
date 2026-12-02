import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { claudeProjectDir, lookupSession, savedSessionAge } from './resumeSession'

const FOLDER = '/home/someone/Projects/my.repo'
const ID = '3f2b8c1e-9a4d-4e7b-8f10-2c5d6e7f8a9b'
const OTHER = '7d1e0c4a-2b3f-4a5c-9d6e-8f7a6b5c4d3e'
const HOUR = 3_600_000

let root: string
let env: NodeJS.ProcessEnv

/** A Codex rollout's first line: its session_meta names the working folder the session ran in. */
const codexHead = (cwd: string) =>
  `${JSON.stringify({ type: 'session_meta', payload: { cwd } })}\n{"more":true}\n`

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

/** Spies on the reads of the record files (not the first-line reads of the lookup's own): the files opened, the bytes read per file. */
function trackReads() {
  const realOpen = fs.openSync
  const realRead = fs.readSync
  const current = new Map<number, string>()
  const perFile = new Map<string, number>()
  let max = 0
  vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
    const fd = (realOpen as (...a: unknown[]) => number)(file, ...rest)
    current.set(fd, String(file))
    return fd
  }) as typeof fs.openSync)
  vi.spyOn(fs, 'readSync').mockImplementation(((
    fd: number,
    buf: Buffer,
    off: number,
    len: number,
    pos: number,
  ) => {
    const file = current.get(fd) ?? ''
    perFile.set(file, (perFile.get(file) ?? 0) + len)
    max = Math.max(max, len)
    return realRead(fd, buf, off, len, pos)
  }) as typeof fs.readSync)
  return {
    files: () => [...perFile.keys()],
    perFile: () => perFile,
    max: () => max,
  }
}

describe('resume session: the Claude Code record', () => {
  it('maps the folder with every non-alphanumeric character to a dash, under CLAUDE_CONFIG_DIR', () => {
    expect(claudeProjectDir('/home/someone/Projects/agent-board', env, root)).toBe(
      path.join(env.CLAUDE_CONFIG_DIR!, 'projects', '-home-someone-Projects-agent-board'),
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

  it('finds the same record for a folder with a trailing separator as for the folder without', () => {
    const now = Date.now()
    expect(claudeProjectDir(`${FOLDER}/`, env, root)).toBe(projectDir)
    writeClaudeRecord(ID, ID, new Date(now - 60_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: `${FOLDER}/` })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('finds a record under the 200-character prefix plus a dash and any suffix, for a longer folder name', () => {
    const now = Date.now()
    const long = `/${'x'.repeat(206)}` // 207 characters once every non-alphanumeric character is a dash
    const name = claudeProjectDir(long, env, root).split(path.sep).pop()!
    const dir = path.join(env.CLAUDE_CONFIG_DIR!, 'projects', `${name.slice(0, 200)}-abc123`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${ID}.jsonl`), `${JSON.stringify({ sessionId: ID, cwd: long })}\n`)
    fs.utimesSync(path.join(dir, `${ID}.jsonl`), new Date(now - 60_000), new Date(now - 60_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: long })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('does not take a folder whose name has another prefix, for a longer folder name', () => {
    const now = Date.now()
    const long = `/${'x'.repeat(206)}`
    const other = `-${'x'.repeat(198)}y-abc123` // the 200-character prefix differs at its last character
    const dir = path.join(env.CLAUDE_CONFIG_DIR!, 'projects', other)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${ID}.jsonl`), `${JSON.stringify({ sessionId: ID })}\n`)
    expect(lookupSession('claude-code', { ...opts(0, now), folder: long })).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('for a folder name over 200 characters, refuses a record of a sibling folder with the same 200-character prefix', () => {
    const now = Date.now()
    const mine = `/${'q'.repeat(219)}/ticket-a` // 230 characters: its name is cut to 200 and a hash is added
    const sibling = `/${'q'.repeat(219)}/ticket-b`
    const name = claudeProjectDir(mine, env, root).split(path.sep).pop()!
    const dir = path.join(env.CLAUDE_CONFIG_DIR!, 'projects', `${name.slice(0, 200)}-0badc0de`)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(file, `${JSON.stringify({ sessionId: ID, cwd: sibling })}\n`)
    fs.utimesSync(file, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: mine })).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('for a folder name over 200 characters, takes its own record (naming its path) and not a newer sibling record', () => {
    const now = Date.now()
    const mine = `/${'q'.repeat(219)}/ticket-a`
    const sibling = `/${'q'.repeat(219)}/ticket-b`
    const name = claudeProjectDir(mine, env, root).split(path.sep).pop()!
    const base = path.join(env.CLAUDE_CONFIG_DIR!, 'projects')
    const mineDir = path.join(base, `${name.slice(0, 200)}-0badc0de`)
    const siblingDir = path.join(base, `${name.slice(0, 200)}-facefeed`)
    fs.mkdirSync(mineDir, { recursive: true })
    fs.mkdirSync(siblingDir, { recursive: true })
    const mineFile = path.join(mineDir, `${ID}.jsonl`)
    const siblingFile = path.join(siblingDir, `${OTHER}.jsonl`)
    fs.writeFileSync(mineFile, `${JSON.stringify({ sessionId: ID, cwd: mine })}\n`)
    fs.writeFileSync(siblingFile, `${JSON.stringify({ sessionId: OTHER, cwd: sibling })}\n`)
    fs.utimesSync(mineFile, new Date(now - 60_000), new Date(now - 60_000))
    fs.utimesSync(siblingFile, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: mine })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('for two folders whose names differ only in characters the CLI maps to a dash, refuses the other folder record', () => {
    const now = Date.now()
    const dashed = path.join(root, 'w', 'feat-a')
    const dotted = path.join(root, 'w', 'feat.a')
    expect(claudeProjectDir(dashed, env, root)).toBe(claudeProjectDir(dotted, env, root))
    const dir = claudeProjectDir(dotted, env, root)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(file, `${JSON.stringify({ sessionId: ID, cwd: dotted })}\n`)
    fs.utimesSync(file, new Date(now - 60_000), new Date(now - 60_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: dashed })).toEqual({
      ok: false,
      why: 'no record',
    })
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: dotted })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('for a folder name over 200 characters, takes a record whose cwd is on a later line than the session-owner line', () => {
    const now = Date.now()
    const mine = `/${'q'.repeat(219)}/ticket-a`
    const name = claudeProjectDir(mine, env, root).split(path.sep).pop()!
    const dir = path.join(env.CLAUDE_CONFIG_DIR!, 'projects', `${name.slice(0, 200)}-0badc0de`)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(
      file,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'user', cwd: mine })}\n`,
    )
    fs.utimesSync(file, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: mine })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('for a folder name over 200 characters, refuses a record whose later-line cwd is another folder', () => {
    const now = Date.now()
    const mine = `/${'q'.repeat(219)}/ticket-a`
    const sibling = `/${'q'.repeat(219)}/ticket-b`
    const name = claudeProjectDir(mine, env, root).split(path.sep).pop()!
    const dir = path.join(env.CLAUDE_CONFIG_DIR!, 'projects', `${name.slice(0, 200)}-0badc0de`)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(
      file,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'user', cwd: sibling })}\n`,
    )
    fs.utimesSync(file, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: mine })).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('for two folders whose names differ only in punctuation, refuses the other folder record whose cwd is on line 3', () => {
    const now = Date.now()
    const dashed = path.join(root, 'w', 'feat-a')
    const dotted = path.join(root, 'w', 'feat.a')
    const dir = claudeProjectDir(dotted, env, root)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(
      file,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'summary' })}\n${JSON.stringify({ type: 'user', cwd: dotted })}\n`,
    )
    fs.utimesSync(file, new Date(now - 60_000), new Date(now - 60_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: dashed })).toEqual({
      ok: false,
      why: 'no record',
    })
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: dotted })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('finds the record of a symlinked folder under the real path folder, which the CLI keys its records by', () => {
    const now = Date.now()
    const base = path.join(fs.realpathSync(root), 'wt')
    const real = path.join(base, 'real')
    const link = path.join(base, 'link')
    fs.mkdirSync(real, { recursive: true })
    fs.symlinkSync(real, link)
    const dir = claudeProjectDir(real, env, root)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${ID}.jsonl`)
    fs.writeFileSync(file, `${JSON.stringify({ sessionId: ID, cwd: real })}\n`)
    fs.utimesSync(file, new Date(now - 60_000), new Date(now - 60_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), folder: link })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it("with one record since the card, the question is not searched: only that record's first line is read", () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 60_000))
    const spy = vi.spyOn(fs, 'readSync')
    try {
      expect(
        lookupSession('claude-code', { ...opts(now - 120_000, now), question: 'Not searched for' }),
      ).toEqual({ ok: true, id: ID, mtimeMs: expect.any(Number) })
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('with several records, the newest one that contains the question wins', () => {
    const now = Date.now()
    const question = 'Which repo?'
    const body = `${JSON.stringify({ type: 'assistant', text: question })}\n`
    const oldest = path.join(projectDir, `${ID}.jsonl`)
    const middle = path.join(projectDir, `${OTHER}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(oldest, `${JSON.stringify({ sessionId: ID })}\n${body}`)
    fs.writeFileSync(middle, `${JSON.stringify({ sessionId: OTHER })}\n${body}`)
    fs.utimesSync(oldest, new Date(now - 90_000), new Date(now - 90_000))
    fs.utimesSync(middle, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(
      '4c5d6e7f-8a9b-4c0d-8e1f-2a3b4c5d6e7f',
      '4c5d6e7f-8a9b-4c0d-8e1f-2a3b4c5d6e7f',
      new Date(now - 10_000),
    )
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: OTHER,
      mtimeMs: expect.any(Number),
    })
  })

  it('reads at most 4 MB of a record and 16 MB in all for one lookup, so the oldest of five large records is not reached', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The question in the oldest'
    const ids = [
      ID,
      OTHER,
      '4c5d6e7f-8a9b-4c0d-8e1f-2a3b4c5d6e7f',
      '5d6e7f8a-9b0c-4d1e-8f2a-3b4c5d6e7f80',
      '6e7f8a9b-0c1d-4e2f-8a3b-4c5d6e7f8091',
    ]
    fs.mkdirSync(projectDir, { recursive: true })
    ids.forEach((id, i) => {
      const head = `${JSON.stringify({ sessionId: id })}\n${i === 0 ? `${JSON.stringify({ text: question })}\n` : ''}`
      const file = path.join(projectDir, `${id}.jsonl`)
      fs.writeFileSync(file, head + 'x'.repeat(5 * MB))
      fs.utimesSync(file, new Date(now - (60 - i) * 1000), new Date(now - (60 - i) * 1000))
    })
    const reads = trackReads()
    try {
      const r = lookupSession('claude-code', { ...opts(now - 120_000, now), question })
      // The newest record is taken: only the 4 newest records are searched, so the oldest (where the question is) is not read.
      expect(r).toEqual({ ok: true, id: ids[4], mtimeMs: expect.any(Number) })
      expect(reads.files()).not.toContain(path.join(projectDir, `${ids[0]}.jsonl`))
      expect(reads.files().length).toBeLessThanOrEqual(4)
      expect(reads.max()).toBeLessThanOrEqual(4 * MB)
      for (const bytes of reads.perFile().values()) expect(bytes).toBeLessThanOrEqual(16 * MB + 65_536)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('takes the asking record older than a newer 17 MB record that does not hold the question', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The card in a record older than a big sibling'
    const asking = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asking,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'assistant', text: question })}\n`,
    )
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    const sibling = path.join(projectDir, `${OTHER}.jsonl`)
    fs.writeFileSync(sibling, `${JSON.stringify({ sessionId: OTHER })}\n${'x'.repeat(17 * MB)}\n`)
    fs.utimesSync(sibling, new Date(now - 10_000), new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('takes the asking record whose assistant line holds the question, over a newer record whose user line quotes it', () => {
    const now = Date.now()
    const question = 'Which repo for the "fix"?'
    const asking = path.join(projectDir, `${ID}.jsonl`)
    const quoting = path.join(projectDir, `${OTHER}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asking,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'assistant', text: question })}\n`,
    )
    fs.writeFileSync(
      quoting,
      `${JSON.stringify({ sessionId: OTHER })}\n${JSON.stringify({ type: 'user', text: `tool result: ${question}` })}\n`,
    )
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    fs.utimesSync(quoting, new Date(now - 10_000), new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('finds the question in an assistant line that a chunk boundary cuts, through the fallback scan', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The card whose line a chunk boundary cuts'
    const head = `${JSON.stringify({ sessionId: ID })}\n`
    const prefix = '{"type":"assistant","text":"'
    // The question starts at byte 2000, 10 bytes into the last 4 MB chunk: its line starts before that chunk, so the
    // line is cut by the chunk boundary and the question is in the file's last 4 MB only.
    const lead = 2000 - head.length - prefix.length
    const before = head + prefix + 'y'.repeat(lead) + question
    const tail = `"}\n${'x'.repeat(4 * MB - 10 - question.length - 3)}`
    const asking = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(asking, before + tail)
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('takes the record that contains the card question when a newer record does not', () => {
    const now = Date.now()
    const question = 'Which "repo" to use?'
    const asked = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asked,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'assistant', text: question })}\n`,
    )
    fs.utimesSync(asked, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('takes the newest record when no record written since the card contains the question', () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(
      lookupSession('claude-code', { ...opts(now - 120_000, now), question: 'Not in any record at all' }),
    ).toEqual({ ok: true, id: OTHER, mtimeMs: expect.any(Number) })
  })

  it('takes the asking record when its question is near the start of a 10 MB record, over a newer sibling record', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The card near the start of a long record'
    const asking = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asking,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'assistant', text: question })}\n${'x'.repeat(10 * MB)}\n`,
    )
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('does not find a question beyond the 16 MB read budget: the newest record is taken', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The card beyond the read budget'
    const asking = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asking,
      `${JSON.stringify({ sessionId: ID })}\n${JSON.stringify({ type: 'assistant', text: question })}\n${'x'.repeat(20 * MB)}\n`,
    )
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: OTHER,
      mtimeMs: expect.any(Number),
    })
  })

  it('takes the asking record when its question is past 4 MB into it, over a newer sibling record', () => {
    const MB = 1024 * 1024
    const now = Date.now()
    const question = 'The card written at the end of a long record'
    const asking = path.join(projectDir, `${ID}.jsonl`)
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(
      asking,
      `${JSON.stringify({ sessionId: ID })}\n${'x'.repeat(5 * MB)}\n${JSON.stringify({ type: 'assistant', text: question })}\n`,
    )
    fs.utimesSync(asking, new Date(now - 60_000), new Date(now - 60_000))
    writeClaudeRecord(OTHER, OTHER, new Date(now - 10_000))
    expect(lookupSession('claude-code', { ...opts(now - 120_000, now), question })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })
})

describe('resume session: the Codex record (not verified: codex is not installed here)', () => {
  it('takes the newest rollout file whose trailing uuid is the id, recursively', () => {
    const now = Date.now()
    const day = path.join(env.CODEX_HOME!, 'sessions', '2026', '11', '30')
    fs.mkdirSync(day, { recursive: true })
    const older = path.join(day, `rollout-2026-11-30T10-00-00-${ID}.jsonl`)
    const newer = path.join(day, `rollout-2026-11-30T11-00-00-${OTHER}.jsonl`)
    fs.writeFileSync(older, codexHead(FOLDER))
    fs.writeFileSync(newer, codexHead(FOLDER))
    fs.utimesSync(older, new Date(now - 60_000), new Date(now - 60_000))
    fs.utimesSync(newer, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('codex-exec', opts(now - 120_000, now))).toEqual({
      ok: true,
      id: OTHER,
      mtimeMs: expect.any(Number),
    })
  })

  it('a rollout whose working folder is another folder is refused, and one of this folder is accepted', () => {
    const now = Date.now()
    const dir = path.join(env.CODEX_HOME!, 'sessions', '2026', '11', '30')
    fs.mkdirSync(dir, { recursive: true })
    const elsewhere = path.join(dir, `rollout-2026-11-30T11-00-00-${OTHER}.jsonl`)
    fs.writeFileSync(elsewhere, codexHead('/elsewhere/other-project'))
    fs.utimesSync(elsewhere, new Date(now - 1000), new Date(now - 1000))
    expect(lookupSession('codex-exec', opts(now - 120_000, now))).toEqual({
      ok: false,
      why: 'not this folder',
    })
    // An older record of this folder is the one, past the other folder's newer record.
    const mine = path.join(dir, `rollout-2026-11-30T10-00-00-${ID}.jsonl`)
    fs.writeFileSync(mine, codexHead(`${FOLDER}/`))
    fs.utimesSync(mine, new Date(now - 60_000), new Date(now - 60_000))
    expect(lookupSession('codex-exec', opts(now - 120_000, now))).toEqual({
      ok: true,
      id: ID,
      mtimeMs: expect.any(Number),
    })
  })

  it('a record with no readable working folder is refused as not this folder', () => {
    const now = Date.now()
    const dir = path.join(env.CODEX_HOME!, 'sessions')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `rollout-x-${ID}.jsonl`), 'not json\n')
    expect(lookupSession('codex-exec', opts(now - 60_000, now))).toEqual({
      ok: false,
      why: 'not this folder',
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
    fs.writeFileSync(file, codexHead(FOLDER))
    fs.utimesSync(file, new Date(now - 11 * HOUR), new Date(now - 11 * HOUR))
    expect(lookupSession('codex-exec', opts(now - 12 * HOUR, now))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })
})

const SCRATCH = '/work/scratch-folder'
const OTHER_FOLDER = '/work/other-folder'
const REAL_ID = 'ses_dca8d5e7affek29I2gkOA7kpEP'
const OTHER_ID = 'ses_5e6f7a8b9c0dQ1w2E3r4T5y6U7'
const REAL_UPDATED = 1796193093310
const QUESTION = 'Which branch should the resume continue on?'
/** A valid OpenCode id for test row n: 12 hex digits, then 14 base62 characters. */
const sid = (n: number) => `ses_${n.toString(16).padStart(12, '0')}Qa1Bz9Xy8Wv7Ut`

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opencode-2.2.7-session.fixture.sql')
const storePath = () => path.join(root, 'xdg', 'opencode', 'opencode.db')
const ocOpts = (folder: string, since: number, now = REAL_UPDATED + HOUR, question?: string) => ({
  folder,
  since,
  now,
  env: { XDG_DATA_HOME: path.join(root, 'xdg') },
  homedir: root,
  ...(question === undefined ? {} : { question }),
})

/** A store made from the fixture, open for the test to change (the caller closes it). */
function openStore(): Database.Database {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true })
  const db = new Database(storePath())
  db.exec(fs.readFileSync(FIXTURE, 'utf8'))
  return db
}

/** A top-level session row with its messages, as [type, text] pairs. */
function addSession(
  db: Database.Database,
  id: string,
  directory: string,
  updated: number,
  messages: [string, string][] = [],
) {
  db.prepare(
    `INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
     VALUES (?, 'global', 'test', ?, 'test', '2.2.7', ?, ?)`,
  ).run(id, directory, updated, updated)
  messages.forEach(([type, text], i) =>
    db
      .prepare(
        `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(`msg_${id}_${i}`, id, type, i + 1, updated, updated, JSON.stringify({ text })),
  )
}

describe('resume session: OpenCode', () => {
  it('reads the 2.2.7 session record: the real scratch session of the fixture', () => {
    openStore().close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({
      ok: true,
      id: REAL_ID,
      mtimeMs: REAL_UPDATED,
    })
    expect(lookupSession('opencode-run', ocOpts(OTHER_FOLDER, 0))).toMatchObject({ ok: true, id: OTHER_ID })
  })

  it('takes the newest top-level session of the folder updated at or after since', () => {
    const db = openStore()
    addSession(db, sid(1), SCRATCH, REAL_UPDATED + 1000)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: sid(1) })
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, REAL_UPDATED + 1000))).toMatchObject({
      ok: true,
      id: sid(1),
    })
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, REAL_UPDATED + 1001))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('ignores a newer session in another folder, and takes that folder its own', () => {
    const db = openStore()
    addSession(db, sid(2), OTHER_FOLDER, REAL_UPDATED + 2000)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: REAL_ID })
    expect(lookupSession('opencode-run', ocOpts(OTHER_FOLDER, 0))).toMatchObject({ ok: true, id: sid(2) })
  })

  it('never takes a child session, even when it is the newest of the folder', () => {
    // The fixture's child (parent_id set) is updated after the real session, in the same folder.
    openStore().close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: REAL_ID })
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, REAL_UPDATED + 5000))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('refuses an archived session: the newest archived one is skipped, and an archived only one gives no record', () => {
    const db = openStore()
    addSession(db, sid(3), SCRATCH, REAL_UPDATED + 1000)
    db.prepare('UPDATE session_v2 SET time_archived = ? WHERE id = ?').run(REAL_UPDATED + 1000, sid(3))
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: REAL_ID })
    const again = new Database(storePath())
    again.prepare('UPDATE session_v2 SET time_archived = ? WHERE id = ?').run(REAL_UPDATED, REAL_ID)
    again.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'no record' })
  })

  it('the id is the session row own id, never a value found in a message', () => {
    const db = openStore()
    addSession(db, sid(4), SCRATCH, REAL_UPDATED + 1000, [['assistant', `resume it as ${sid(5)} please`]])
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: sid(4) })
  })

  it('finds the session of a symlinked folder under its real path, which OpenCode keys it by', () => {
    const real = path.join(root, 'real-folder')
    const link = path.join(root, 'link-folder')
    fs.mkdirSync(real)
    fs.symlinkSync(real, link)
    const db = openStore()
    addSession(db, sid(6), fs.realpathSync(real), REAL_UPDATED + 1000)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(link, 0))).toMatchObject({ ok: true, id: sid(6) })
  })

  it('with the question, takes the session whose assistant message holds it over a newer one whose user message quotes it', () => {
    const db = openStore()
    addSession(db, sid(7), SCRATCH, REAL_UPDATED + 2000, [['user', `You asked: ${QUESTION}`]])
    addSession(db, sid(8), SCRATCH, REAL_UPDATED + 1000, [['assistant', QUESTION]])
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))).toMatchObject({
      ok: true,
      id: sid(8),
    })
  })

  it('with the question, then takes a session holding it in any message, else the newest', () => {
    const db = openStore()
    addSession(db, sid(9), SCRATCH, REAL_UPDATED + 2000, [['user', `You asked: ${QUESTION}`]])
    addSession(db, sid(10), SCRATCH, REAL_UPDATED + 3000)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))).toMatchObject({
      ok: true,
      id: sid(9),
    })
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, 'Nothing holds this?'))).toMatchObject(
      {
        ok: true,
        id: sid(10),
      },
    )
  })

  it('with the question, searches only the newest 4 sessions', () => {
    const db = openStore()
    addSession(db, sid(24), SCRATCH, REAL_UPDATED + 1050, [['assistant', QUESTION]])
    for (const n of [20, 21, 22, 23]) addSession(db, sid(n), SCRATCH, REAL_UPDATED + 1100 + (n - 20) * 10)
    db.close()
    // sid(23) is the newest; the fifth, sid(24), holds the question but is not searched.
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))).toMatchObject({
      ok: true,
      id: sid(23),
    })
  })

  it('no store file gives no record', () => {
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'no record' })
  })

  it('no row updated since gives no record', () => {
    openStore().close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, REAL_UPDATED + 1))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('a store path that is a directory is unreadable', () => {
    fs.mkdirSync(storePath(), { recursive: true })
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'unreadable' })
  })

  it('a file that is not SQLite is unreadable', () => {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    fs.writeFileSync(storePath(), 'this is not a database\n'.repeat(64))
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'unreadable' })
  })

  it('a row updated more than 10 hours before now gives the age reason', () => {
    openStore().close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0, REAL_UPDATED + 11 * HOUR))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })

  it('a session of OpenCode 2.2.6 is refused, naming 2.2.7', () => {
    const db = openStore()
    db.prepare("UPDATE session_v2 SET version = '2.2.6' WHERE id = ?").run(REAL_ID)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'OpenCode storage not supported: supports OpenCode 2.2.7 (found 2.2.6)',
    })
  })

  it('a store with only an older session table is refused, naming 2.2.7', () => {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    const db = new Database(storePath())
    db.exec('CREATE TABLE session (id text PRIMARY KEY, directory text, time_updated integer);')
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'OpenCode storage not supported: supports OpenCode 2.2.7 (found no session_v2 table)',
    })
  })

  it('a session_v2 table without the 2.2.7 columns is refused, naming 2.2.7', () => {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    const db = new Database(storePath())
    db.exec('CREATE TABLE session_v2 (id text PRIMARY KEY, directory text, time_updated integer);')
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'OpenCode storage not supported: supports OpenCode 2.2.7 (found a session_v2 table without the 2.2.7 columns)',
    })
  })

  it('reads only session_v2 and session_message: no statement names credential or kv, and the sentinel never shows', () => {
    openStore().close()
    const spy = vi.spyOn(Database.prototype, 'prepare')
    let result: unknown
    let statements: string[] = []
    try {
      result = lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))
      statements = spy.mock.calls.map((c) => String(c[0]))
    } finally {
      spy.mockRestore()
    }
    expect(statements.some((s) => s.includes('session_v2'))).toBe(true)
    for (const s of statements) expect(s).not.toMatch(/\b(credential|kv)\b/)
    expect(JSON.stringify(result)).not.toMatch(/SENTINEL-NOT-A-SECRET-1175|kv-test-only/)
  })

  it("refuses a session id that is not OpenCode's form, with the invalid id reason", () => {
    const db = openStore()
    db.prepare('UPDATE session_v2 SET id = ? WHERE id = ?').run('ses_NOT-A-VALID-ID', REAL_ID)
    db.close()
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'invalid id' })
  })

  it('leaves the store file byte-identical after a lookup, with and without a question', () => {
    openStore().close()
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(storePath())).digest('hex')
    const before = hash()
    lookupSession('opencode-run', ocOpts(SCRATCH, 0))
    expect(hash()).toBe(before)
    lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))
    expect(hash()).toBe(before)
  })

  it('closes the store database handle after a lookup', () => {
    openStore().close()
    const spy = vi.spyOn(Database.prototype, 'close')
    try {
      lookupSession('opencode-run', ocOpts(SCRATCH, 0, undefined, QUESTION))
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('the fixture holds no local path, account name, bearer token or key-looking text', () => {
    const text = fs.readFileSync(FIXTURE, 'utf8')
    const found = ['/home/', '/root/', '/tmp/', 'saramad', '.local/share', 'Bearer ', 'sk-'].filter((s) =>
      text.includes(s),
    )
    expect(found).toEqual([])
  })

  it('the real session row carries version 2.2.7, and the reader reads that version', () => {
    const db = openStore()
    const row = db.prepare('SELECT version FROM session_v2 WHERE id = ?').get(REAL_ID) as { version: string }
    db.close()
    expect(row.version).toBe('2.2.7')
    expect(lookupSession('opencode-run', ocOpts(SCRATCH, 0))).toMatchObject({ ok: true, id: REAL_ID })
  })
})

describe('resume session: the saved id at answer time (its record age only, no lookup)', () => {
  it('a saved id whose record is in the folder is found again, whatever the record now says', () => {
    const now = Date.now()
    writeClaudeRecord(ID, OTHER, new Date(now - 60_000))
    expect(savedSessionAge('claude-code', ID, { ...opts(0, now) })).toEqual({
      ok: true,
      id: ID,
      mtimeMs: now - 60_000,
    })
  })

  it('the record of the id that is too old gives the age reason', () => {
    const now = Date.now()
    writeClaudeRecord(ID, ID, new Date(now - 11 * HOUR))
    expect(savedSessionAge('claude-code', ID, opts(0, now))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })

  it('no record of the id in the folder gives no record, and a record of another id is not it', () => {
    const now = Date.now()
    writeClaudeRecord(OTHER, OTHER, new Date(now))
    expect(savedSessionAge('claude-code', ID, opts(0, now))).toEqual({ ok: false, why: 'no record' })
  })

  it('an id that is not in the template form is refused before any file is looked at', () => {
    const now = Date.now()
    writeClaudeRecord('$(touch pwned)', '$(touch pwned)', new Date(now))
    expect(savedSessionAge('claude-code', '$(touch pwned)', opts(0, now))).toEqual({
      ok: false,
      why: 'invalid id',
    })
  })

  it('a Codex rollout named with the id under the sessions folder is found, and its age is checked', () => {
    const now = Date.now()
    const day = path.join(env.CODEX_HOME!, 'sessions', '2026', '11', '30')
    fs.mkdirSync(day, { recursive: true })
    const file = path.join(day, `rollout-2026-11-30T10-00-00-${ID}.jsonl`)
    fs.writeFileSync(file, codexHead(FOLDER))
    fs.utimesSync(file, new Date(now - 60_000), new Date(now - 60_000))
    expect(savedSessionAge('codex-exec', ID, opts(0, now))).toEqual({
      ok: true,
      id: ID,
      mtimeMs: now - 60_000,
    })
    expect(savedSessionAge('codex-exec', OTHER, opts(0, now))).toEqual({ ok: false, why: 'no record' })
  })

  it("an id that is not OpenCode's form is refused before the store is opened", () => {
    expect(savedSessionAge('opencode-run', ID, ocOpts(SCRATCH, 0))).toEqual({ ok: false, why: 'invalid id' })
  })
})

describe('resume session: the saved OpenCode id at answer time (its store row, read for its columns)', () => {
  it('a saved id whose session is in the folder is found again, with its last update as its time', () => {
    openStore().close()
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: true,
      id: REAL_ID,
      mtimeMs: REAL_UPDATED,
    })
  })

  it('a saved id is found even when a newer session of the folder exists: only its own row counts', () => {
    const db = openStore()
    addSession(db, sid(7), SCRATCH, REAL_UPDATED + 9000)
    db.close()
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toMatchObject({
      ok: true,
      id: REAL_ID,
    })
  })

  it('the row of the id that is more than 10 hours old gives the age reason', () => {
    openStore().close()
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0, REAL_UPDATED + 11 * HOUR))).toEqual({
      ok: false,
      why: 'older than 10 hours',
    })
  })

  it('no row of the id gives no record', () => {
    openStore().close()
    expect(savedSessionAge('opencode-run', sid(8), ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it("a session of another folder is not this folder's, and gives no record", () => {
    openStore().close()
    expect(savedSessionAge('opencode-run', OTHER_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('an archived session gives no record, and so does a child session', () => {
    const db = openStore()
    db.prepare('UPDATE session_v2 SET time_archived = ? WHERE id = ?').run(REAL_UPDATED, REAL_ID)
    addSession(db, sid(9), SCRATCH, REAL_UPDATED)
    db.prepare('UPDATE session_v2 SET parent_id = ? WHERE id = ?').run(REAL_ID, sid(9))
    db.close()
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'no record',
    })
    expect(savedSessionAge('opencode-run', sid(9), ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'no record',
    })
  })

  it('a session of OpenCode 2.2.6 is refused by name, as at card time', () => {
    const db = openStore()
    db.prepare("UPDATE session_v2 SET version = '2.2.6' WHERE id = ?").run(REAL_ID)
    db.close()
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'OpenCode storage not supported: supports OpenCode 2.2.7 (found 2.2.6)',
    })
  })

  it('no store gives no record, and a store that is not a database is unreadable', () => {
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'no record',
    })
    fs.mkdirSync(path.dirname(storePath()), { recursive: true })
    fs.writeFileSync(storePath(), 'this is not a database\n'.repeat(64))
    expect(savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))).toEqual({
      ok: false,
      why: 'unreadable',
    })
  })

  it('leaves the store file byte-identical after the saved-id check', () => {
    openStore().close()
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(storePath())).digest('hex')
    const before = hash()
    savedSessionAge('opencode-run', REAL_ID, ocOpts(SCRATCH, 0))
    expect(hash()).toBe(before)
  })
})
