import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseTestBaseArgs } from './test-base.mjs'

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-base.mjs')
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('test:base arguments', () => {
  it('takes the commit, the test file and extra vitest arguments', () => {
    expect(parseTestBaseArgs(['abc1234', 'src/server/alerts/alerts.test.ts'])).toEqual({
      sha: 'abc1234',
      test: 'src/server/alerts/alerts.test.ts',
      extra: [],
    })
    expect(parseTestBaseArgs(['abc1234', 'src/a.test.ts', '-t', 'the name'])).toEqual({
      sha: 'abc1234',
      test: 'src/a.test.ts',
      extra: ['-t', 'the name'],
    })
  })

  it('refuses a missing commit or test file', () => {
    expect(() => parseTestBaseArgs([])).toThrow(/usage: pnpm test:base <sha> <test>/)
    expect(() => parseTestBaseArgs(['abc1234'])).toThrow(/usage: pnpm test:base <sha> <test>/)
  })
})

describe('test:base when it is stopped', () => {
  it('removes its temporary worktree when a stop ends the test', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-base-stop-'))
    let child = null
    try {
      // The script makes its worktree under TMPDIR, so the folder shows what it left behind.
      child = spawn(process.execPath, [SCRIPT, 'HEAD', 'scripts/board-beat.test.mjs'], {
        cwd: REPO,
        detached: true,
        env: { ...process.env, TMPDIR: tmp },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.stderr.on('data', (chunk) => (out += chunk))
      const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
      const started = Date.now()
      while (!out.includes('test:base:') && Date.now() - started < 300_000)
        await new Promise((r) => setTimeout(r, 50))
      expect(out).toContain('test:base:')
      // The stop reaches the whole group, as Ctrl+C does.
      process.kill(-child.pid, 'SIGINT')
      await exited
      const worktrees = spawnSync('git', ['worktree', 'list', '--porcelain'], {
        cwd: REPO,
        encoding: 'utf8',
      }).stdout
      expect(worktrees).not.toContain(tmp)
      expect(fs.readdirSync(tmp)).toEqual([])
    } finally {
      if (child?.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL')
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 400_000)

  it('a stop during the set-up ends the run at once, without copying node_modules in full', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-base-setup-'))
    let child = null
    try {
      child = spawn(process.execPath, [SCRIPT, 'HEAD', 'scripts/board-beat.test.mjs'], {
        cwd: REPO,
        detached: true,
        env: { ...process.env, TMPDIR: tmp },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.stderr.on('data', (chunk) => (out += chunk))
      const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
      // The set-up links node_modules into the worktree with cp, and that is when the stop comes.
      // The script makes its own folder under TMPDIR, with the worktree in it.
      const linkingNodeModules = () =>
        fs.readdirSync(tmp).some((dir) => fs.existsSync(path.join(tmp, dir, 'worktree', 'node_modules')))
      const started = Date.now()
      while (!linkingNodeModules() && Date.now() - started < 300_000)
        await new Promise((r) => setTimeout(r, 5))
      expect(linkingNodeModules(), out).toBe(true)
      process.kill(-child.pid, 'SIGINT')
      // A full copy of node_modules takes minutes: the run must end well before that.
      const ended = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 60_000))])
      expect(ended, `still running 60 s after the stop; output: ${out}`).not.toBeNull()
      expect(ended).toEqual({ code: 130, signal: null })
      expect(out).not.toContain('test:base: scripts/board-beat.test.mjs')
      const worktrees = spawnSync('git', ['worktree', 'list', '--porcelain'], {
        cwd: REPO,
        encoding: 'utf8',
      }).stdout
      expect(worktrees).not.toContain(tmp)
      expect(fs.readdirSync(tmp)).toEqual([])
    } finally {
      if (child?.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL')
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 400_000)
})
