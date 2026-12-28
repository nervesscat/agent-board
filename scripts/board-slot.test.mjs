import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  claim,
  createRecorder,
  formatHolder,
  isStale,
  parseHolder,
  pidAlive,
  readSlot,
  reclaimSlot,
  release,
} from './board-slot.mjs'

const SCRIPT = fileURLToPath(new URL('./board-slot.mjs', import.meta.url))
const INSTRUCTIONS = fileURLToPath(
  new URL('../src/server/skill/review/agents/todo-review-ticket.md', import.meta.url),
)
const MIN = 60_000

// The events route as a stand-in: it records each request and answers a wait_start with a waitId.
const seen = []
let nextWaitId = 40
const stub = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const waitId = ++nextWaitId
    seen.push({
      method: req.method,
      url: req.url,
      token: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      waitId,
    })
    res.writeHead(201, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ waitId, event: {} }))
  })
})
let url
beforeAll(async () => {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${stub.address().port}`
})
afterAll(() => {
  stub.close()
})

// Every locks folder a test makes lives in its own temp folder, removed after the test.
const made = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  seen.length = 0
})
function newLocks() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-slot-test-'))
  made.push(root)
  const locks = path.join(root, 'locks')
  fs.mkdirSync(locks)
  return locks
}

/** A held slot as a test sets it up: the folder and its holder.txt, as a claim would have written them. */
function holdSlot(locks, name, { pid = process.pid, holder = '3 build', token = 'tok-' + name, at } = {}) {
  const dir = path.join(locks, name)
  fs.mkdirSync(dir)
  const started = new Date(at ?? Date.now()).toISOString()
  fs.writeFileSync(path.join(dir, 'holder.txt'), formatHolder({ holder, pid, token, started }))
  return dir
}

const deadPid = () => spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' }).pid

/** Runs the script with these arguments and environment; answers its exit code and output. */
function cli(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, BOARD_PROJECT: '', BOARD_TICKET: '', BOARD_URL: '', BOARD_TOKEN: '', ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('exit', (code) => resolve({ code, stdout, stderr }))
  })
}

/** Resolves once `check` is true; fails after `ms` (a poll every 10 ms). */
async function waitFor(check, ms = 5000) {
  const until = Date.now() + ms
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting for the condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Starts `run` on a command that prints its pid and lives for `ms`. `state.childPid` is that pid once it
 * prints, `state.exited` is set when the run process exits.
 */
function startRun(locks, ms) {
  const command = `console.log('pid ' + process.pid); setTimeout(() => {}, ${ms})`
  const child = spawn(
    process.execPath,
    [SCRIPT, 'run', '--locks', locks, '--repo', '1', '--', process.execPath, '-e', command],
    {
      env: { ...process.env, BOARD_PROJECT: '', BOARD_TICKET: '', BOARD_URL: '', BOARD_TOKEN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const state = { out: '', childPid: null, exited: null }
  child.stdout.on('data', (c) => {
    state.out += c
    const match = /^pid (\d+)$/m.exec(state.out)
    if (match && state.childPid === null) state.childPid = Number(match[1])
  })
  child.on('exit', (code, signal) => {
    state.exited = { code, signal }
  })
  return { child, state }
}

describe('claim', () => {
  it('claim takes the first free slot', async () => {
    const locks = newLocks()
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(got.ok).toBe(true)
    expect(got.slot).toBe('tests-1-1')
    expect(path.basename(got.dir)).toBe('tests-1-1')
  })

  it('with slot 1 held by a live holder, claim returns slot 2', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1')
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(got.slot).toBe('tests-1-2')
  })

  it('claim writes the holder with its pid and a token', async () => {
    const locks = newLocks()
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: 4242, pollMs: 1 })
    const parsed = parseHolder(fs.readFileSync(path.join(got.dir, 'holder.txt'), 'utf8'))
    expect(parsed.holder).toMatch(/^7 smoke \d{4}-\d\d-\d\dT/)
    expect(parsed.pid).toBe(4242)
    expect(parsed.token).toBe(got.token)
    expect(parsed.token).toMatch(/^[0-9a-f]{16}$/)
    expect(fs.readFileSync(path.join(got.dir, 'holder.txt'), 'utf8')).toMatch(/\nstarted \d{4}-/)
  })

  it('claim defaults the holder pid to its parent process', async () => {
    const locks = newLocks()
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pollMs: 1 })
    expect(parseHolder(fs.readFileSync(path.join(got.dir, 'holder.txt'), 'utf8')).pid).toBe(process.ppid)
  })

  it('claim waits in the queue until a slot frees, then takes it', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1')
    holdSlot(locks, 'tests-1-2')
    let sleeps = 0
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 10,
      sleep: async () => {
        sleeps++
        if (sleeps === 1) fs.rmSync(path.join(locks, 'tests-1-1'), { recursive: true })
      },
    })
    expect(sleeps).toBe(1)
    expect(got.slot).toBe('tests-1-1')
    expect(fs.readdirSync(path.join(locks, 'queue-1'))).toEqual([])
  })

  it('claim gives up after the timeout and names the holders', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1', { holder: '3 build' })
    holdSlot(locks, 'tests-1-2', { holder: '4 review' })
    let clock = Date.now()
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      timeoutMs: 3 * MIN,
      pollMs: MIN,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
    })
    expect(got.ok).toBe(false)
    const named = got.holders.join('\n')
    expect(named).toContain('tests-1-1')
    expect(named).toContain('#3 build')
    expect(named).toContain('#4 review')
    expect(fs.readdirSync(path.join(locks, 'queue-1'))).toEqual([])
  })

  it('a claim that gives up names the holder that keeps it waiting, whichever kind of claim it is', async () => {
    const giveUp = (locks, full) => {
      let clock = Date.now()
      return claim({
        locks,
        repo: '1',
        holder: '7 smoke',
        pid: process.pid,
        full,
        timeoutMs: 3 * MIN,
        pollMs: MIN,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        },
      })
    }
    // A full run waits for the numbered slot that is held.
    const numbered = newLocks()
    holdSlot(numbered, 'tests-1-1', { holder: '3 build' })
    const full = await giveUp(numbered, true)
    expect(full.ok).toBe(false)
    expect(full.holders.join('\n')).toContain('#3 build')
    // A numbered run waits for the full folder, while its own slots are free.
    const fullHeld = newLocks()
    holdSlot(fullHeld, 'tests-1-full', { holder: '5 e2e' })
    const waiting = await giveUp(fullHeld, false)
    expect(waiting.ok).toBe(false)
    expect(waiting.holders.join('\n')).toContain('#5 e2e')
  })

  it('claim records the wait on the ticket: wait_start, then wait_end with its waitId', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1')
    holdSlot(locks, 'tests-1-2')
    const recorder = createRecorder({ url, token: 'secret-token', project: 1, ticket: 7 })
    await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 1,
      recorder,
      sleep: async () => fs.rmSync(path.join(locks, 'tests-1-2'), { recursive: true }),
    })
    expect(seen.map((r) => [r.method, r.url, r.token])).toEqual([
      ['POST', '/api/projects/1/tickets/7/events', 'Bearer secret-token'],
      ['POST', '/api/projects/1/tickets/7/events', 'Bearer secret-token'],
    ])
    expect(seen[0].body).toEqual({ kind: 'wait_start', reason: 'lock', note: 'tests-1-1 to tests-1-2' })
    expect(seen[1].body).toEqual({ kind: 'wait_end', waitId: 41 })
  })

  it('without a ticket no request is made and the wait is not recorded', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1', { holder: '3 build' })
    holdSlot(locks, 'tests-1-2', { holder: '4 review' })
    const result = await cli(['claim', locks, '1', '7 smoke', '--timeout', '0.02'], {
      BOARD_URL: url,
      BOARD_TOKEN: 'secret-token',
      BOARD_SLOT_POLL_MS: '10',
    })
    expect(result.code).toBe(3)
    expect(result.stderr).toContain('not recorded')
    expect(result.stderr).toContain('#3 build')
    expect(seen).toHaveLength(0)
  })

  it('claim reclaims a slot whose holder pid is dead', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1', { pid: deadPid() })
    holdSlot(locks, 'tests-1-2')
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(got.slot).toBe('tests-1-1')
    expect(parseHolder(fs.readFileSync(path.join(got.dir, 'holder.txt'), 'utf8')).pid).toBe(process.pid)
  })

  it('claim never reclaims a live holder', async () => {
    const locks = newLocks()
    const one = holdSlot(locks, 'tests-1-1', { token: 'live-1' })
    const two = holdSlot(locks, 'tests-1-2', { token: 'live-2' })
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      timeoutMs: 0,
      pollMs: 1,
    })
    expect(got.ok).toBe(false)
    expect(parseHolder(fs.readFileSync(path.join(one, 'holder.txt'), 'utf8')).token).toBe('live-1')
    expect(parseHolder(fs.readFileSync(path.join(two, 'holder.txt'), 'utf8')).token).toBe('live-2')
  })

  it('claim never reclaims a holder with no pid line, however old', async () => {
    const locks = newLocks()
    const one = path.join(locks, 'tests-1-1')
    fs.mkdirSync(one)
    fs.writeFileSync(path.join(one, 'holder.txt'), '#9 build 2026-01-01T00:00:00.000Z\n')
    const old = (Date.now() - 3 * 60 * MIN) / 1000
    fs.utimesSync(one, old, old)
    holdSlot(locks, 'tests-1-2')
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      timeoutMs: 0,
      pollMs: 1,
    })
    expect(got.ok).toBe(false)
    expect(fs.readFileSync(path.join(one, 'holder.txt'), 'utf8')).toContain('#9 build')
  })

  it('claim treats a holder with a bad pid as live', async () => {
    const locks = newLocks()
    const one = path.join(locks, 'tests-1-1')
    fs.mkdirSync(one)
    fs.writeFileSync(path.join(one, 'holder.txt'), '#9 build 2026-01-01T00:00:00.000Z\npid nope\ntoken t\n')
    holdSlot(locks, 'tests-1-2')
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      timeoutMs: 0,
      pollMs: 1,
    })
    expect(got.ok).toBe(false)
    expect(fs.existsSync(one)).toBe(true)
  })

  it('claim reclaims a slot with no holder after the grace', async () => {
    const locks = newLocks()
    const one = path.join(locks, 'tests-1-1')
    fs.mkdirSync(one)
    const old = (Date.now() - 61_000) / 1000
    fs.utimesSync(one, old, old)
    holdSlot(locks, 'tests-1-2')
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(got.slot).toBe('tests-1-1')
  })

  it('claim leaves a slot with no holder inside the grace', async () => {
    const locks = newLocks()
    const one = path.join(locks, 'tests-1-1')
    fs.mkdirSync(one)
    const recent = (Date.now() - 10_000) / 1000
    fs.utimesSync(one, recent, recent)
    holdSlot(locks, 'tests-1-2')
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      timeoutMs: 0,
      pollMs: 1,
    })
    expect(got.ok).toBe(false)
    expect(fs.existsSync(one)).toBe(true)
  })

  it('a stale claim lock of a dead pid is taken over', async () => {
    const locks = newLocks()
    const lock = path.join(locks, 'claim.lock')
    fs.mkdirSync(lock)
    fs.writeFileSync(path.join(lock, 'pid'), `${deadPid()}\n`)
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(got.ok).toBe(true)
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('a claim lock with an empty pid file, older than the grace, is taken over and a claim takes a slot', async () => {
    const locks = newLocks()
    const lock = path.join(locks, 'claim.lock')
    fs.mkdirSync(lock)
    fs.writeFileSync(path.join(lock, 'pid'), '')
    const old = (Date.now() - 2 * MIN) / 1000
    fs.utimesSync(lock, old, old)
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 1,
      timeoutMs: 2000,
    })
    expect(got.ok).toBe(true)
    expect(got.slot).toBe('tests-1-1')
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('a claim whose lock is moved away before its pid is written retries and takes a slot', async () => {
    const locks = newLocks()
    const lock = path.join(locks, 'claim.lock')
    const realWrite = fs.writeFileSync
    let moved = false
    fs.writeFileSync = (file, ...rest) => {
      if (!moved && String(file) === path.join(lock, 'pid')) {
        moved = true
        // A reclaim takes the fresh lock away between the mkdir and this write.
        fs.rmSync(lock, { recursive: true })
      }
      return realWrite(file, ...rest)
    }
    let got
    try {
      got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1, timeoutMs: 2000 })
    } finally {
      fs.writeFileSync = realWrite
    }
    expect(moved).toBe(true)
    expect(got.ok).toBe(true)
    expect(got.slot).toBe('tests-1-1')
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('a claim lock held by a live pid is waited on, and the wait is not recorded as a slot wait', async () => {
    const locks = newLocks()
    const lock = path.join(locks, 'claim.lock')
    fs.mkdirSync(lock)
    fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`)
    const recorder = createRecorder({ url, token: 'secret-token', project: 1, ticket: 7 })
    let done = false
    const pending = claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 10,
      recorder,
    }).then((got) => {
      done = true
      return got
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(done).toBe(false)
    expect(fs.existsSync(path.join(locks, 'tests-1-1'))).toBe(false)
    fs.rmSync(lock, { recursive: true })
    const got = await pending
    expect(got.slot).toBe('tests-1-1')
    expect(seen).toEqual([])
  })

  it('a queue file of a live pid, not refreshed for two minutes, is dead and does not block a claim', async () => {
    const locks = newLocks()
    const queue = path.join(locks, 'queue-1')
    fs.mkdirSync(queue)
    // The pid is this process's, so it is alive; only the age of the file says the waiter is gone.
    const stale = path.join(queue, `2026-01-01T00-00-00-000Z-${process.pid}`)
    fs.writeFileSync(stale, `${process.pid}\n`)
    const old = (Date.now() - 2 * MIN) / 1000
    fs.utimesSync(stale, old, old)
    const got = await claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 1,
      timeoutMs: 2000,
    })
    expect(got.ok).toBe(true)
    expect(got.slot).toBe('tests-1-1')
    expect(fs.existsSync(stale)).toBe(false)
  })

  it('a stop signal while a claim waits ends the wait on the ticket and exits 3', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1', { holder: '3 build' })
    holdSlot(locks, 'tests-1-2', { holder: '4 review' })
    const child = spawn(
      process.execPath,
      [SCRIPT, 'claim', locks, '1', '7 smoke', '--project', '1', '--ticket', '7'],
      {
        env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: 'secret-token', BOARD_SLOT_POLL_MS: '20' },
        stdio: 'ignore',
      },
    )
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    await waitFor(() => seen.some((r) => r.body.kind === 'wait_start'))
    child.kill('SIGTERM')
    const out = await exited
    expect(out.code).toBe(3)
    const start = seen.find((r) => r.body.kind === 'wait_start')
    const end = seen.find((r) => r.body.kind === 'wait_end')
    expect(end.body.waitId).toBe(start.waitId)
    expect(fs.readdirSync(path.join(locks, 'queue-1'))).toEqual([])
  })

  it('a stop signal while the wait end is posted gives the granted slot back and exits 3', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1', { holder: '3 build' })
    const freed = holdSlot(locks, 'tests-1-2', { holder: '4 review' })
    // A board whose answer to wait_end is held until the test lets it go.
    const posted = []
    let answerEnd = null
    const slow = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        posted.push(body.kind)
        const reply = () => {
          res.writeHead(201, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ waitId: 77, event: {} }))
        }
        if (body.kind === 'wait_end') answerEnd = reply
        else reply()
      })
    })
    await new Promise((resolve) => slow.listen(0, '127.0.0.1', resolve))
    const child = spawn(
      process.execPath,
      [SCRIPT, 'claim', locks, '1', '7 smoke', '--project', '1', '--ticket', '7'],
      {
        env: {
          ...process.env,
          BOARD_URL: `http://127.0.0.1:${slow.address().port}`,
          BOARD_TOKEN: 'secret-token',
          BOARD_SLOT_POLL_MS: '20',
        },
        stdio: 'ignore',
      },
    )
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    try {
      await waitFor(() => posted.includes('wait_start'))
      fs.rmSync(freed, { recursive: true })
      // The slot is granted and wait_end is on its way: the stop arrives here.
      await waitFor(() => answerEnd !== null)
      child.kill('SIGTERM')
      // Let the signal reach the child before its wait_end answer lets the claim finish.
      await new Promise((resolve) => setTimeout(resolve, 300))
      answerEnd()
      const out = await exited
      expect(out).toEqual({ code: 3, signal: null })
      expect(posted).toEqual(['wait_start', 'wait_end'])
      expect(fs.existsSync(freed)).toBe(false)
      expect(fs.readdirSync(path.join(locks, 'queue-1'))).toEqual([])
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      slow.close()
    }
  })

  it('a newcomer queues behind a waiting claim: a freed slot goes to the queued claim', async () => {
    const locks = newLocks()
    const one = holdSlot(locks, 'tests-1-1', { token: 'held-1' })
    holdSlot(locks, 'tests-1-2', { token: 'held-2' })
    const queued = claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 2000,
    })
    const queue = path.join(locks, 'queue-1')
    await waitFor(() => fs.existsSync(queue) && fs.readdirSync(queue).length === 1)
    fs.rmSync(one, { recursive: true })
    const newcomer = claim({
      locks,
      repo: '1',
      holder: '8 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 2000,
    })
    const firstOut = await Promise.race([queued.then(() => 'queued'), newcomer.then(() => 'newcomer')])
    expect(firstOut).toBe('queued')
    const got = await queued
    expect(got.slot).toBe('tests-1-1')
    expect(release(got.dir, got.token)).toBe(true)
    const next = await newcomer
    expect(next.slot).toBe('tests-1-1')
  })

  it('a waiter for one repo does not hold back a claim for another repo whose slot is free', async () => {
    const locks = newLocks()
    const one = holdSlot(locks, 'tests-1-1', { token: 'held-1' })
    holdSlot(locks, 'tests-1-2', { token: 'held-2' })
    const waiting = claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 20000,
    })
    // The repo 1 waiter is queued once it has a file in the queue (the queue folder of its repo).
    await waitFor(() =>
      fs
        .readdirSync(locks)
        .filter((name) => name.startsWith('queue'))
        .some((name) => fs.readdirSync(path.join(locks, name)).length === 1),
    )
    const other = await claim({
      locks,
      repo: '2',
      holder: '8 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 2000,
    })
    expect(other).toMatchObject({ ok: true, slot: 'tests-2-1' })
    expect(release(other.dir, other.token)).toBe(true)
    fs.rmSync(one, { recursive: true })
    const got = await waiting
    expect(got).toMatchObject({ ok: true, slot: 'tests-1-1' })
    expect(release(got.dir, got.token)).toBe(true)
  }, 30_000)

  it('a waiter that sat out a sleep longer than the stale limit keeps its place in line', async () => {
    const locks = newLocks()
    const one = holdSlot(locks, 'tests-1-1', { token: 'held-1' })
    holdSlot(locks, 'tests-1-2', { token: 'held-2' })
    const waiting = claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 10000,
    })
    const queued = () =>
      fs
        .readdirSync(locks)
        .filter((name) => name.startsWith('queue'))
        .flatMap((name) => fs.readdirSync(path.join(locks, name)).map((file) => path.join(locks, name, file)))
    await waitFor(() => queued().length === 1)
    // The waiter slept for over a minute: its queue file was not refreshed in that time.
    const stale = (Date.now() - 65_000) / 1000
    fs.utimesSync(queued()[0], stale, stale)
    await new Promise((r) => setTimeout(r, 100))
    const newcomer = claim({
      locks,
      repo: '1',
      holder: '8 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 10000,
    })
    fs.rmSync(one, { recursive: true })
    const firstOut = await Promise.race([waiting.then(() => 'waiting'), newcomer.then(() => 'newcomer')])
    expect(firstOut).toBe('waiting')
    const got = await waiting
    expect(got).toMatchObject({ ok: true, slot: 'tests-1-1' })
    expect(release(got.dir, got.token)).toBe(true)
    const next = await newcomer
    expect(next).toMatchObject({ ok: true, slot: 'tests-1-1' })
    expect(release(next.dir, next.token)).toBe(true)
  }, 30_000)

  it('waiters that wake together keep their order: the one queued first starts first', async () => {
    const locks = newLocks()
    const one = holdSlot(locks, 'tests-1-1', { token: 'held-1' })
    holdSlot(locks, 'tests-1-2', { token: 'held-2' })
    const queued = () =>
      fs
        .readdirSync(locks)
        .filter((name) => name.startsWith('queue'))
        .flatMap((name) => fs.readdirSync(path.join(locks, name)).map((file) => path.join(locks, name, file)))
    // The first waiter polls slowly, the second quickly: the second wakes first and must not pass the first.
    const first = claim({
      locks,
      repo: '1',
      holder: '7 smoke',
      pid: process.pid,
      pollMs: 300,
      timeoutMs: 10000,
      queuePid: process.pid,
    })
    await waitFor(() => queued().length === 1)
    const second = claim({
      locks,
      repo: '1',
      holder: '8 smoke',
      pid: process.pid,
      pollMs: 5,
      timeoutMs: 10000,
      queuePid: process.ppid,
    })
    await waitFor(() => queued().length === 2)
    const stale = (Date.now() - 65_000) / 1000
    for (const file of queued()) fs.utimesSync(file, stale, stale)
    // The slot frees while both are stale: the quick waiter wakes and looks before the slow one has polled again.
    await new Promise((r) => setTimeout(r, 20))
    fs.rmSync(one, { recursive: true })
    const firstOut = await Promise.race([first.then(() => 'first'), second.then(() => 'second')])
    expect(firstOut).toBe('first')
    const got = await first
    expect(got).toMatchObject({ ok: true, slot: 'tests-1-1' })
    expect(release(got.dir, got.token)).toBe(true)
    const next = await second
    expect(next).toMatchObject({ ok: true, slot: 'tests-1-1' })
    expect(release(next.dir, next.token)).toBe(true)
  }, 30_000)

  it('a reclaim that raced a new claim gives the live slot back', () => {
    const locks = newLocks()
    const dir = holdSlot(locks, 'tests-1-1', { pid: deadPid() })
    const result = reclaimSlot(dir, {
      now: () => Date.now(),
      isAlive: pidAlive,
      // Between the stale check and the move, a new claim takes the folder with a live holder.
      beforeRename: () => {
        fs.rmSync(dir, { recursive: true })
        holdSlot(locks, 'tests-1-1', { token: 'live-new' })
      },
    })
    expect(result).toBe(false)
    expect(parseHolder(fs.readFileSync(path.join(dir, 'holder.txt'), 'utf8')).token).toBe('live-new')
    expect(fs.readdirSync(locks)).toEqual(['tests-1-1'])
  })

  it('a slot whose holder is dead is stale, a live one is not', () => {
    const locks = newLocks()
    const dead = readSlot(holdSlot(locks, 'tests-1-1', { pid: deadPid() }))
    const live = readSlot(holdSlot(locks, 'tests-1-2'))
    expect(isStale(dead, { now: () => Date.now(), isAlive: pidAlive })).toBe(true)
    expect(isStale(live, { now: () => Date.now(), isAlive: pidAlive })).toBe(false)
  })
})

describe('release', () => {
  it('release frees only a slot whose holder it wrote', async () => {
    const locks = newLocks()
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(release(got.dir, 'not-the-token')).toBe(false)
    expect(fs.existsSync(got.dir)).toBe(true)
    expect(release(got.dir, got.token)).toBe(true)
    expect(fs.existsSync(got.dir)).toBe(false)
  })

  it('release refuses a slot another claim now holds', async () => {
    const locks = newLocks()
    const first = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    expect(release(first.dir, first.token)).toBe(true)
    const second = await claim({ locks, repo: '1', holder: '8 smoke', pid: process.pid, pollMs: 1 })
    expect(second.dir).toBe(first.dir)
    expect(release(first.dir, first.token)).toBe(false)
    expect(parseHolder(fs.readFileSync(path.join(second.dir, 'holder.txt'), 'utf8')).token).toBe(second.token)
  })

  it('the release command answers 4 and removes nothing for a token it did not write', async () => {
    const locks = newLocks()
    const got = await claim({ locks, repo: '1', holder: '7 smoke', pid: process.pid, pollMs: 1 })
    const refused = await cli(['release', got.dir, 'wrong-token'])
    expect(refused.code).toBe(4)
    expect(fs.existsSync(got.dir)).toBe(true)
    const freed = await cli(['release', got.dir, got.token])
    expect(freed.code).toBe(0)
    expect(fs.existsSync(got.dir)).toBe(false)
  })
})

describe('run', () => {
  const runArgs = (locks, command) => [
    'run',
    '--locks',
    locks,
    '--repo',
    '1',
    '--',
    process.execPath,
    '-e',
    command,
  ]

  it('run releases the slot and passes the exit code through', async () => {
    const locks = newLocks()
    const failed = await cli(runArgs(locks, 'process.exit(3)'))
    expect(failed.code).toBe(3)
    expect(fs.readdirSync(locks)).toEqual([])
    const passed = await cli(runArgs(locks, 'process.exit(0)'))
    expect(passed.code).toBe(0)
    expect(fs.readdirSync(locks)).toEqual([])
  })

  it('run releases the slot when the command is killed', async () => {
    const locks = newLocks()
    const killed = await cli(runArgs(locks, 'process.kill(process.pid, "SIGKILL")'))
    expect(killed.code).toBe(128 + 9)
    expect(fs.readdirSync(locks)).toEqual([])
  })

  it('run hands the slot to its command: holder.txt names the command pid', async () => {
    const locks = newLocks()
    const { state } = startRun(locks, 1500)
    const holderFile = path.join(locks, 'tests-1-1', 'holder.txt')
    const holderPid = () =>
      fs.existsSync(holderFile) ? parseHolder(fs.readFileSync(holderFile, 'utf8')).pid : null
    await waitFor(() => state.childPid !== null && holderPid() === state.childPid)
    expect(holderPid()).toBe(state.childPid)
    await waitFor(() => state.exited !== null)
    expect(state.exited.code).toBe(0)
    expect(fs.readdirSync(locks)).toEqual([])
  })

  it('a killed run keeps its slot while its command lives, and frees it when the command exits', async () => {
    const locks = newLocks()
    const { child, state } = startRun(locks, 2500)
    // Slot 2 is held by this test process, so the run's slot (slot 1) is the only one a claim could take.
    holdSlot(locks, 'tests-1-2')
    const holderFile = path.join(locks, 'tests-1-1', 'holder.txt')
    const holderPid = () =>
      fs.existsSync(holderFile) ? parseHolder(fs.readFileSync(holderFile, 'utf8')).pid : null
    await waitFor(() => state.childPid !== null && holderPid() === state.childPid)
    child.kill('SIGKILL')
    await waitFor(() => state.exited !== null)
    const held = await claim({
      locks,
      repo: '1',
      holder: '8 smoke',
      pid: process.pid,
      timeoutMs: 200,
      pollMs: 20,
    })
    expect(held.ok).toBe(false)
    await waitFor(() => !pidAlive(state.childPid), 10_000)
    const got = await claim({
      locks,
      repo: '1',
      holder: '8 smoke',
      pid: process.pid,
      timeoutMs: 2000,
      pollMs: 20,
    })
    expect(got.ok).toBe(true)
    expect(got.slot).toBe('tests-1-1')
  }, 20_000)
})

/**
 * A command that writes down each stop it gets and cleans up on the first, slowly, or once the file `go` is there
 * when it is given `wait`. `stops` are the ones it got, `cleaned` whether its clean-up came to its end, `pid` its
 * process while it runs. The folder is also a package whose script `count` runs the command.
 */
function stopCounter() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-counter-'))
  const file = path.join(dir, 'count.mjs')
  fs.writeFileSync(
    file,
    `import fs from 'node:fs'
const note = (line) => fs.appendFileSync(${JSON.stringify(path.join(dir, 'log'))}, line + '\\n')
const done = () => { note('cleaned'); process.exit(0) }
const cleanUp = () => {
  if (process.argv[2] !== 'wait') return setTimeout(done, 1000)
  setInterval(() => { if (fs.existsSync(${JSON.stringify(path.join(dir, 'go'))})) done() }, 20)
}
let stopped = false
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => { note(signal); if (!stopped) cleanUp(); stopped = true })
setInterval(() => {}, 1000)
note('pid ' + process.pid)
`,
  )
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true,"scripts":{"count":"node count.mjs"}}')
  const lines = () => {
    const log = path.join(dir, 'log')
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').slice(0, -1) : []
  }
  const pid = () => Number(lines()[0]?.slice(4) ?? 0)
  return {
    dir,
    command: [process.execPath, file],
    pid,
    stops: () => lines().filter((line) => line.startsWith('SIG')),
    cleaned: () => lines().includes('cleaned'),
    letGo: () => fs.writeFileSync(path.join(dir, 'go'), ''),
    remove: () => {
      if (pid() && pidAlive(pid())) process.kill(pid(), 'SIGKILL')
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

// Windows has no such signals: there a kill of the wrapper cannot be heard.
describe.skipIf(process.platform === 'win32')('a stop of a run and its command', () => {
  const BEAT_SCRIPT = fileURLToPath(new URL('./board-beat.mjs', import.meta.url))
  const beat = [process.execPath, BEAT_SCRIPT, '--project', '1', '--ticket', '7', '--']
  const SLOW = 150_000
  const WAIT = 40_000
  let counter
  let child
  let exited
  beforeEach(() => {
    counter = stopCounter()
    exited = null
  })
  afterEach(async () => {
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL')
    // Its end must not be taken for the end of the next test's run.
    await waitFor(() => exited !== null, WAIT)
    counter.remove()
  })

  /** Starts a run on `command` as the leader of a process group, until the command runs. */
  async function start(locks, command) {
    child = spawn(process.execPath, [SCRIPT, 'run', '--locks', locks, '--repo', '1', '--', ...command], {
      cwd: counter.dir,
      env: { ...process.env, BOARD_PROJECT: '', BOARD_TICKET: '', BOARD_URL: url, BOARD_TOKEN: 'secret' },
      stdio: 'ignore',
      detached: true,
    })
    child.on('exit', (code, signal) => (exited = { code, signal }))
    await waitFor(() => counter.pid() > 0, WAIT)
  }

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'])
    it(
      `${signal} to a run around the beater keeps the slot until the command is gone`,
      async () => {
        const locks = newLocks()
        await start(locks, [...beat, ...counter.command, 'wait'])
        child.kill(signal)
        await waitFor(() => counter.stops().length > 0, WAIT)
        expect(exited).toBeNull()
        expect(fs.readdirSync(locks)).toEqual(['tests-1-1'])
        counter.letGo()
        await waitFor(() => exited !== null, WAIT)
        expect(counter.cleaned()).toBe(true)
        expect(counter.stops()).toEqual([signal])
        expect(pidAlive(counter.pid())).toBe(false)
        expect(exited).toEqual({ code: 0, signal: null })
        expect(fs.readdirSync(locks)).toEqual([])
      },
      SLOW,
    )

  it(
    'a run around the beater exits as 128 plus the signal that ended its command',
    async () => {
      const locks = newLocks()
      const log = path.join(counter.dir, 'log')
      const plain = `require('fs').writeFileSync(${JSON.stringify(log)}, 'pid ' + process.pid + '\\n'); setInterval(() => {}, 1000)`
      await start(locks, [...beat, process.execPath, '-e', plain])
      child.kill('SIGTERM')
      await waitFor(() => exited !== null, WAIT)
      expect(pidAlive(counter.pid())).toBe(false)
      expect(exited).toEqual({ code: 128 + os.constants.signals.SIGTERM, signal: null })
    },
    SLOW,
  )

  for (const [name, wrapper] of [
    ['a run', []],
    ['a run around the beater', beat],
  ])
    it(
      `${name} gives a command under pnpm exec one stop, and its clean-up finishes`,
      async () => {
        await start(newLocks(), [...wrapper, 'pnpm', 'exec', ...counter.command])
        child.kill('SIGTERM')
        await waitFor(() => counter.cleaned(), WAIT)
        expect(counter.stops()).toEqual(['SIGTERM'])
      },
      SLOW,
    )

  it(
    'a stop of the whole group is one stop for the command of a run',
    async () => {
      await start(newLocks(), counter.command)
      process.kill(-child.pid, 'SIGINT')
      await waitFor(() => counter.cleaned(), WAIT)
      expect(counter.stops()).toEqual(['SIGINT'])
    },
    SLOW,
  )

  it(
    'a stop of the whole group is one stop for the command of a run around the beater',
    async () => {
      await start(newLocks(), [...beat, ...counter.command])
      process.kill(-child.pid, 'SIGINT')
      await waitFor(() => counter.cleaned(), WAIT)
      expect(counter.stops()).toEqual(['SIGINT'])
    },
    SLOW,
  )

  it(
    'a pnpm script runs under a run around the beater, and a stop of the group reaches its command once',
    async () => {
      await start(newLocks(), [...beat, 'pnpm', 'count'])
      process.kill(-child.pid, 'SIGINT')
      await waitFor(() => counter.cleaned(), WAIT)
      expect(counter.stops()).toEqual(['SIGINT'])
    },
    SLOW,
  )

  // What a command started is known from /proc.
  describe.skipIf(process.platform !== 'linux')('on Linux', () => {
    const holderPid = (locks) => readSlot(path.join(locks, 'tests-1-1'))?.holder?.pid
    const parentOf = (pid) =>
      Number(spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).stdout)

    for (const [name, wrapper] of [
      ['a run', []],
      ['a run around the beater', beat],
    ])
      for (const [signal, ...command] of [
        ['SIGTERM', 'pnpm', 'count', 'wait'],
        ['SIGINT', 'pnpm', 'count', 'wait'],
        ['SIGHUP', 'pnpm', 'count', 'wait'],
        ['SIGTERM', 'pnpm', 'exec', process.execPath, 'count.mjs', 'wait'],
      ])
        it(
          `${signal} to ${name} of ${command.slice(0, 2).join(' ')} keeps the slot until the program is gone`,
          async () => {
            const locks = newLocks()
            await start(locks, [...wrapper, ...command])
            const parent = parentOf(counter.pid())
            child.kill(signal)
            await waitFor(() => counter.stops().length > 0, WAIT)
            // On SIGINT a shell ends after its program, on the others what started the program is gone before it.
            if (signal !== 'SIGINT') await waitFor(() => !pidAlive(parent), WAIT)
            expect(exited).toBeNull()
            await waitFor(() => pidAlive(holderPid(locks)), WAIT)
            counter.letGo()
            await waitFor(() => exited !== null, WAIT)
            expect(counter.cleaned()).toBe(true)
            expect(counter.stops()).toEqual([signal])
            expect(exited).toEqual({ code: 128 + os.constants.signals[signal], signal: null })
            expect(fs.readdirSync(locks)).toEqual([])
          },
          SLOW,
        )

    it(
      'a stopped run that is killed while its command cleans up leaves the slot with the command',
      async () => {
        const locks = newLocks()
        await start(locks, ['timeout', '600', ...counter.command, 'wait'])
        child.kill('SIGTERM')
        await waitFor(() => counter.stops().length > 0, WAIT)
        child.kill('SIGKILL')
        await waitFor(() => exited !== null, WAIT)
        expect(pidAlive(counter.pid())).toBe(true)
        expect(pidAlive(holderPid(locks))).toBe(true)
      },
      SLOW,
    )

    it(
      'a stop of the whole group keeps the slot until the program of a pnpm script is gone',
      async () => {
        const locks = newLocks()
        await start(locks, ['pnpm', 'count', 'wait'])
        const parent = parentOf(counter.pid())
        process.kill(-child.pid, 'SIGTERM')
        await waitFor(() => counter.stops().length > 0 && !pidAlive(parent), WAIT)
        // Time for a run that does not wait to end.
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(exited).toBeNull()
        expect(pidAlive(holderPid(locks))).toBe(true)
        counter.letGo()
        await waitFor(() => exited !== null, WAIT)
        expect(counter.cleaned()).toBe(true)
        expect(fs.readdirSync(locks)).toEqual([])
      },
      SLOW,
    )

    it(
      'after a stop of the whole group that ends the shell at once the slot names a live process',
      async () => {
        const locks = newLocks()
        const line = counter.command.map((word) => `'${word}'`).join(' ')
        await start(locks, ['bash', '-c', `${line} wait; :`])
        const parent = parentOf(counter.pid())
        process.kill(-child.pid, 'SIGTERM')
        await waitFor(() => counter.stops().length > 0 && !pidAlive(parent), WAIT)
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(exited).toBeNull()
        expect(pidAlive(holderPid(locks))).toBe(true)
        counter.letGo()
        await waitFor(() => exited !== null, WAIT)
        expect(counter.cleaned()).toBe(true)
      },
      SLOW,
    )

    it(
      'a neighbour in the group whose shell is gone is not waited for and gets no stop of the command',
      async () => {
        const neighbour = stopCounter()
        try {
          const quote = (words) => words.map((word) => `'${word}'`).join(' ')
          const slot = [process.execPath, SCRIPT, 'run', '--locks', newLocks(), '--repo', '1', '--']
          // The neighbour starts after the command, in the group of the shell that started both.
          const line = `${quote([...slot, ...counter.command, 'wait'])} & echo $! > run
until [ -s log ]; do sleep 0.02; done
${quote([...neighbour.command, 'wait'])} & wait`
          child = spawn('bash', ['-c', line], {
            cwd: counter.dir,
            env: { ...process.env, BOARD_PROJECT: '', BOARD_TICKET: '' },
            stdio: 'ignore',
            detached: true,
          })
          child.on('exit', (code, signal) => (exited = { code, signal }))
          await waitFor(() => counter.pid() > 0 && neighbour.pid() > 0, WAIT)
          const run = Number(fs.readFileSync(path.join(counter.dir, 'run'), 'utf8'))
          process.kill(-child.pid, 'SIGTERM')
          await waitFor(() => exited !== null && counter.stops().length === 1, WAIT)
          process.kill(run, 'SIGHUP')
          await waitFor(() => counter.stops().length === 2, WAIT)
          counter.letGo()
          await waitFor(() => !pidAlive(run), WAIT)
          expect(pidAlive(neighbour.pid())).toBe(true)
          expect(neighbour.stops()).toEqual(['SIGTERM'])
        } finally {
          neighbour.remove()
        }
      },
      SLOW,
    )

    it(
      'a shell script that passes the stop on by a trap of its own gives its program one stop',
      async () => {
        const script = `trap 'kill -TERM $!; wait' TERM; '${process.execPath}' count.mjs & wait`
        await start(newLocks(), ['bash', '-c', script])
        child.kill('SIGTERM')
        await waitFor(() => counter.cleaned() && exited !== null, WAIT)
        expect(counter.stops()).toEqual(['SIGTERM'])
      },
      SLOW,
    )

    it(
      'a daemon that left the session is not stopped and does not keep the slot',
      async () => {
        const locks = newLocks()
        await start(locks, ['bash', '-c', `setsid '${process.execPath}' count.mjs & sleep 600; :`])
        child.kill('SIGTERM')
        await waitFor(() => exited !== null, WAIT)
        expect(pidAlive(counter.pid())).toBe(true)
        expect(counter.stops()).toEqual([])
        expect(fs.readdirSync(locks)).toEqual([])
      },
      SLOW,
    )
  })
})

it('the part that runs a command is the same in the slot script and the beater', () => {
  const shared = (name) => {
    const text = fs.readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
    return /^\/\/ ---- Running a command[^]*^\/\/ ---- The end of the part both files share ----$/m.exec(
      text,
    )?.[0]
  }
  expect(shared('./board-slot.mjs')).toBeTruthy()
  expect(shared('./board-slot.mjs')).toBe(shared('./board-beat.mjs'))
})

describe('the slots under concurrency and full runs', () => {
  it('three concurrent claims never hold the same slot', async () => {
    const locks = newLocks()
    const runs = await Promise.all(
      [0, 1, 2].map(() =>
        cli(['claim', locks, '1', '7 smoke', '--timeout', '0.05'], { BOARD_SLOT_POLL_MS: '50' }),
      ),
    )
    const won = runs.filter((r) => r.code === 0)
    expect(won).toHaveLength(2)
    expect(runs.filter((r) => r.code === 3)).toHaveLength(1)
    const slots = won.map((r) => r.stdout.split('\t')[0]).sort()
    expect(slots.map((dir) => path.basename(dir))).toEqual(['tests-1-1', 'tests-1-2'])
    expect(
      fs
        .readdirSync(locks)
        .filter((name) => name.startsWith('tests-'))
        .sort(),
    ).toEqual(['tests-1-1', 'tests-1-2'])
  }, 30_000)

  it('a full run waits for every numbered slot and blocks new claims', async () => {
    const locks = newLocks()
    holdSlot(locks, 'tests-1-1')
    const full = await claim({
      locks,
      repo: '1',
      holder: '9 full',
      pid: process.pid,
      full: true,
      pollMs: 1,
      sleep: async () => fs.rmSync(path.join(locks, 'tests-1-1'), { recursive: true }),
    })
    expect(full.ok).toBe(true)
    expect(full.slot).toBe('tests-1-full')

    // While the full folder exists, a numbered claim waits: both numbered folders are free, nothing is taken.
    let fullWhileWaiting = null
    let numberedWhileWaiting = null
    const numbered = await claim({
      locks,
      repo: '1',
      holder: '5 build',
      pid: process.pid,
      pollMs: 1,
      sleep: async () => {
        fullWhileWaiting = fs.existsSync(path.join(locks, 'tests-1-full'))
        numberedWhileWaiting = fs
          .readdirSync(locks)
          .filter((name) => name.startsWith('tests-1-') && !name.endsWith('full'))
        fs.rmSync(path.join(locks, 'tests-1-full'), { recursive: true })
      },
    })
    expect(fullWhileWaiting).toBe(true)
    expect(numberedWhileWaiting).toEqual([])
    expect(numbered.slot).toBe('tests-1-1')
  })
})

describe('the ticket agent instructions', () => {
  it('the ticket agent takes its slots with the script', () => {
    const text = fs.readFileSync(INSTRUCTIONS, 'utf8')
    const start = text.indexOf('## Shared with the other tickets of this repo')
    expect(start).toBeGreaterThan(-1)
    const next = text.indexOf('\n## ', start + 1)
    const section = text.slice(start, next === -1 ? undefined : next)
    expect(section).toContain('board-slot.mjs')
    expect(section).toContain('run --')
    expect(section).not.toMatch(/mkdir\b[^\n]*tests-/)
    expect(section).not.toMatch(/rm -r[^\n]*tests-/)
    expect(section).not.toMatch(/write[^\n]*holder\.txt/i)
    // The lock-error rule and the priority rule stay as they were.
    expect(section).toContain('Unable to create')
    expect(section).toContain('**Priority.**')
    // Light checks take no slot.
    expect(section).toMatch(/light ones take no slot/)
  })
})
