import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { buildTimeline } from '#/lib/workTimeline'

import { beatBoard, createBeater, DEFAULT_INTERVAL_MS, parseArgs } from './board-beat.mjs'

// The board's events route as a stand-in: it records each heartbeat and answers as the case says.
const seen = []
let status = 201
let answer = { at: '2026-11-12T17:15:00.000Z', lastSignalAt: '2026-11-12T17:15:00.000Z' }
const board = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    seen.push({
      method: req.method,
      url: req.url,
      token: req.headers.authorization,
      agent: req.headers['x-agent-name'],
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    })
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(answer))
  })
})
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)))
let url
beforeAll(async () => {
  url = `http://127.0.0.1:${await listen(board)}`
})
afterAll(() => {
  board.close()
})

const MIN = 60_000
const T0 = Date.parse('2026-11-12T17:15:00.000Z')

/** A beater with a fake clock and fake timer: `advance` moves both and fires the interval once. */
function fakeBeater(intervalMs = 2 * MIN) {
  let clock = T0
  let tick = null
  // When the fake timer is due next: its setInterval fires then and every interval after, never before.
  let due = null
  const posts = []
  const beater = createBeater({
    post: async (at, why) => posts.push({ at, why }),
    now: () => clock,
    intervalMs,
    setTimer: (fn) => {
      tick = fn
      due = clock + intervalMs
      return { unref() {} }
    },
    clearTimer: () => {
      tick = null
      due = null
    },
    log: () => {},
  })
  return {
    beater,
    posts,
    get clock() {
      return clock
    },
    async advance(ms) {
      clock += ms
      if (tick && due !== null && clock >= due) {
        due += intervalMs
        tick()
      }
      await beater.idle()
    },
    hasTimer: () => tick !== null,
  }
}

describe('the beater', () => {
  it('beats when it starts, every interval while the tool runs, and once when it ends', async () => {
    const f = fakeBeater(2 * MIN)
    await f.beater.start()
    expect(f.posts.map((p) => p.why)).toEqual(['start'])
    expect(f.posts[0].at).toBe(new Date(T0).toISOString())

    await f.advance(2 * MIN)
    await f.advance(2 * MIN)
    expect(f.posts.map((p) => [p.why, p.at])).toEqual([
      ['start', new Date(T0).toISOString()],
      ['interval', new Date(T0 + 2 * MIN).toISOString()],
      ['interval', new Date(T0 + 4 * MIN).toISOString()],
    ])

    await f.beater.stop()
    expect(f.posts.map((p) => p.why)).toEqual(['start', 'interval', 'interval', 'end'])
    // The tool ended: the beater stops, and a clock that runs on without a tool posts nothing more.
    expect(f.hasTimer()).toBe(false)
    await f.advance(10 * MIN)
    expect(f.posts).toHaveLength(4)
  })

  it('beats every two minutes by default: a beat shorter than the ten-minute lease', () => {
    expect(DEFAULT_INTERVAL_MS).toBe(2 * 60_000)
    expect(DEFAULT_INTERVAL_MS).toBeLessThan(10 * 60_000)
  })

  it('a missed beat is not fatal: the next one tries again', async () => {
    let calls = 0
    const errors = []
    const beater = createBeater({
      post: async () => {
        if (++calls === 1) throw new Error('the board is down')
      },
      intervalMs: MIN,
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {},
      log: (m) => errors.push(m),
    })
    await beater.start()
    expect(errors[0]).toContain('the board is down')
    expect(await beater.beat('again')).toBeTruthy()
    expect(beater.beats).toHaveLength(1)
  })

  it('posts a heartbeat for the ticket it names, as the agent token, through the events route', async () => {
    seen.length = 0
    status = 201
    await beatBoard({
      url,
      token: 'secret',
      agentName: 'orch/builder-1',
      project: 1,
      ticket: 7,
      at: new Date(T0).toISOString(),
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/api/projects/1/tickets/7/events',
      token: 'Bearer secret',
      agent: 'orch/builder-1',
      body: { kind: 'heartbeat' },
    })
  })

  it('reports a refused beat with what the board said', async () => {
    status = 401
    answer = { error: 'the agent token is wrong' }
    await expect(
      beatBoard({ url, token: 'secret', project: 1, ticket: 7, at: new Date(T0).toISOString() }),
    ).rejects.toThrow('the board answered 401: the agent token is wrong')
    status = 201
    answer = { at: '2026-11-12T17:15:00.000Z', lastSignalAt: '2026-11-12T17:15:00.000Z' }
  })
})

/** Sets env values for one test and gives back what restores them, deleting the ones that were unset. */
function withEnv(values) {
  const before = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  return () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

describe('the interval', () => {
  const args = ['--project', '1', '--ticket', '7']

  it('defaults from BOARD_BEAT_MS, and --interval wins over it', async () => {
    const restore = withEnv({ BOARD_TOKEN: 'secret', BOARD_BEAT_MS: '45000', BOARD_URL: undefined })
    try {
      expect(parseArgs(args).intervalMs).toBe(45_000)
      expect(parseArgs([...args, '--interval', '60000']).intervalMs).toBe(60_000)

      // The environment's cadence drives the beats: one at 45 seconds, not at the old two minutes.
      const fromEnv = fakeBeater(parseArgs(args).intervalMs)
      await fromEnv.beater.start()
      await fromEnv.advance(44_999)
      expect(fromEnv.posts).toHaveLength(1)
      await fromEnv.advance(1)
      expect(fromEnv.posts.map((p) => p.at)).toEqual([
        new Date(T0).toISOString(),
        new Date(T0 + 45_000).toISOString(),
      ])
      await fromEnv.beater.stop()

      // --interval replaces it: 45 seconds is not a beat now, a minute is.
      const overridden = fakeBeater(parseArgs([...args, '--interval', '60000']).intervalMs)
      await overridden.beater.start()
      await overridden.advance(45_000)
      expect(overridden.posts).toHaveLength(1)
      await overridden.advance(15_000)
      expect(overridden.posts.map((p) => p.at)).toEqual([
        new Date(T0).toISOString(),
        new Date(T0 + 60_000).toISOString(),
      ])
      await overridden.beater.stop()
    } finally {
      restore()
    }
  })

  it('reports an invalid BOARD_BEAT_MS as the usage problem, not silently ignored', () => {
    const restore = withEnv({ BOARD_TOKEN: 'secret', BOARD_BEAT_MS: 'soon' })
    try {
      expect(parseArgs(args)).toEqual({
        problem: expect.stringContaining(
          '--interval (or BOARD_BEAT_MS) must be a whole number of milliseconds',
        ),
      })
      process.env.BOARD_BEAT_MS = '0'
      expect(parseArgs(args)).toEqual({
        problem: expect.stringContaining(
          '--interval (or BOARD_BEAT_MS) must be a whole number of milliseconds',
        ),
      })
    } finally {
      restore()
    }
  })
})

const SCRIPT = path.join(import.meta.dirname, 'board-beat.mjs')

/** The script as an operator runs it: a real child process, its own clock, the stub board as its board. */
function runBeat(args, env = {}) {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: 'secret', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  let exited = null
  child.on('exit', (code, signal) => (exited = { code, signal }))
  return { child, stderr: () => stderr, exited: () => exited }
}

/** Waits for `done`, or fails saying what the run looked like instead. */
async function until(done, what, ms = 4000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (done()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`waited ${ms}ms for ${what}`)
}

describe('the wrapper as an operator runs it', () => {
  it('keeps beating with no command until it is stopped, and posts the last beat then', async () => {
    seen.length = 0
    status = 201
    const run = runBeat(['--project', '1', '--ticket', '7'], { BOARD_BEAT_MS: '120' })
    try {
      // Several intervals of a backgrounded phase: a beat each, and the process still up for them.
      await until(
        () => seen.length >= 3 || run.exited() !== null,
        `3 beats (beats=${seen.length} exit=${JSON.stringify(run.exited())} stderr=${run.stderr()})`,
      )
      expect(run.exited(), 'a background beat must stay up between its beats').toBeNull()
      expect(seen.length).toBeGreaterThanOrEqual(3)
    } finally {
      run.child.kill('SIGTERM')
      await until(() => run.exited() !== null, 'the beater to stop')
    }
    expect(run.exited()).toEqual({ code: 0, signal: null })
    expect(seen.length).toBeGreaterThanOrEqual(4)
    expect(seen.every((s) => s.url === '/api/projects/1/tickets/7/events')).toBe(true)
  })

  it('refuses a command that is not behind --, instead of dropping it silently', async () => {
    seen.length = 0
    status = 201
    const run = runBeat(['--project', '1', '--ticket', '7', 'pnpm', 'build'])
    await until(() => run.exited() !== null, 'the bad invocation to exit')
    expect(run.exited()).toEqual({ code: 2, signal: null })
    expect(run.stderr()).toContain('usage: board-beat.mjs')
    // Nothing ran and nothing was beaten: the invocation is refused before it starts.
    expect(seen).toHaveLength([])
  })

  it('starts the wrapped command even when the board accepts and never answers', async () => {
    const hang = http.createServer(() => {})
    const port = await listen(hang)
    const marker = path.join(os.tmpdir(), `board-beat-ran-${process.pid}-${Date.now()}`)
    try {
      const started = Date.now()
      const run = runBeat(
        [
          '--project',
          '1',
          '--ticket',
          '7',
          '--',
          process.execPath,
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`,
        ],
        { BOARD_URL: `http://127.0.0.1:${port}`, BOARD_BEAT_TIMEOUT_MS: '150' },
      )
      try {
        await until(() => run.exited() !== null, 'the wrapper to finish')
        expect(run.exited()).toEqual({ code: 0, signal: null })
        expect(fs.readFileSync(marker, 'utf8')).toBe('ran')
        // One start beat and one end beat, each given up: the board never delays the command for long.
        expect(Date.now() - started).toBeLessThan(5000)
      } finally {
        run.child.kill('SIGKILL')
      }
    } finally {
      fs.rmSync(marker, { force: true })
      hang.closeAllConnections()
      await new Promise((r) => hang.close(r))
    }
  })

  it('gives a beat its own timeout, so a board that never answers cannot hold it', async () => {
    const hang = http.createServer(() => {})
    const port = await listen(hang)
    try {
      const started = Date.now()
      const outcome = await Promise.race([
        beatBoard({
          url: `http://127.0.0.1:${port}`,
          token: 'secret',
          project: 1,
          ticket: 7,
          at: new Date(T0).toISOString(),
          timeoutMs: 100,
        }).then(
          () => 'beat',
          (err) => err,
        ),
        new Promise((r) => setTimeout(() => r('still-waiting'), 3000)),
      ])
      expect(outcome, 'the beat must give up on its own, not wait out undici').not.toBe('still-waiting')
      expect(outcome).toBeInstanceOf(Error)
      expect(Date.now() - started).toBeLessThan(2000)
    } finally {
      hang.closeAllConnections()
      await new Promise((r) => hang.close(r))
    }
  })

  it('asks for the beat with an abort signal of its own timeout', async () => {
    let init
    await beatBoard({
      url,
      token: 'secret',
      project: 1,
      ticket: 7,
      at: new Date(T0).toISOString(),
      timeoutMs: 250,
      fetch: async (_url, options) => {
        init = options
        return new Response(JSON.stringify({ at: new Date(T0).toISOString() }), { status: 201 })
      },
    })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
})

/** Whether a process with this pid is there. */
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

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
      if (pid() && isRunning(pid())) process.kill(pid(), 'SIGKILL')
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

// Windows has no such signals: there a kill of the wrapper cannot be heard, and a console's Ctrl+C reaches everything.
describe.skipIf(process.platform === 'win32')('a stop of the wrapper and its command', () => {
  const SLOW = 150_000
  const WAIT = 40_000
  const BEAT = [SCRIPT, '--project', '1', '--ticket', '7', '--']
  let counter
  let run
  beforeEach(() => {
    status = 201
    counter = stopCounter()
  })
  afterEach(() => {
    if (run?.child.exitCode === null && run.child.signalCode === null) process.kill(-run.child.pid, 'SIGKILL')
    run = undefined
    counter.remove()
  })

  /** Starts the beater on `command` as the leader of a process group, as a terminal's shell does, until it runs. */
  async function start(
    command,
    [file, ...args] = [process.execPath, ...BEAT],
    isUp = () => counter.pid() > 0,
  ) {
    const child = spawn(file, [...args, ...command], {
      cwd: counter.dir,
      env: { ...process.env, BOARD_URL: url, BOARD_TOKEN: 'secret' },
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
    })
    let exited = null
    child.on('exit', (code, signal) => (exited = { code, signal }))
    run = { child, exited: () => exited }
    await until(isUp, 'the command to start', WAIT)
  }
  const ended = () => until(() => run.exited() !== null, 'the wrapper to end', WAIT)
  // The wrapper too: its last beat must not be counted in the next test.
  const cleaned = async () => {
    await until(() => counter.cleaned(), 'the command to finish its clean-up', WAIT)
    await ended()
  }

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    it(
      `${signal} by process id ends the command with the wrapper, with one last beat`,
      async () => {
        seen.length = 0
        const pidFile = path.join(counter.dir, 'log')
        const plain = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, 'pid ' + process.pid + '\\n'); setInterval(() => {}, 1000)`
        await start([process.execPath, '-e', plain])
        run.child.kill(signal)
        await ended()
        expect(isRunning(counter.pid())).toBe(false)
        expect(run.exited()).toEqual({ code: 128 + os.constants.signals[signal], signal: null })
        expect(seen).toHaveLength(2)
      },
      SLOW,
    )

    it(
      `${signal} by process id is one stop, and the wrapper waits for the clean-up`,
      async () => {
        await start([...counter.command, 'wait'])
        run.child.kill(signal)
        await until(() => counter.stops().length > 0, 'the command to hear the stop', WAIT)
        expect(run.exited()).toBeNull()
        counter.letGo()
        await ended()
        expect(counter.cleaned()).toBe(true)
        expect(counter.stops()).toEqual([signal])
        expect(run.exited()).toEqual({ code: 0, signal: null })
      },
      SLOW,
    )

    it(
      `${signal} to the whole group is one stop for the command`,
      async () => {
        await start(counter.command)
        process.kill(-run.child.pid, signal)
        await cleaned()
        expect(counter.stops()).toEqual([signal])
      },
      SLOW,
    )
  }

  it(
    'a command run through pnpm exec gets one stop and finishes its clean-up',
    async () => {
      await start(['pnpm', 'exec', ...counter.command])
      run.child.kill('SIGTERM')
      await cleaned()
      expect(counter.stops()).toEqual(['SIGTERM'])
    },
    SLOW,
  )

  it(
    'a pnpm script runs, and a stop of the group reaches its command once',
    async () => {
      await start(['pnpm', 'count'])
      process.kill(-run.child.pid, 'SIGINT')
      await cleaned()
      expect(counter.stops()).toEqual(['SIGINT'])
    },
    SLOW,
  )

  it(
    'a stop by process id is passed on after the group was sent another one',
    async () => {
      await start([...counter.command, 'wait'])
      process.kill(-run.child.pid, 'SIGINT')
      await until(() => counter.stops().length === 1, 'the command to hear the first stop', WAIT)
      run.child.kill('SIGTERM')
      await until(() => counter.stops().length === 2, 'the command to hear the second stop', WAIT)
      counter.letGo()
      await ended()
      expect(counter.stops()).toEqual(['SIGINT', 'SIGTERM'])
    },
    SLOW,
  )

  it(
    'a stop by process id is passed on after the group was sent the same one',
    async () => {
      await start([...counter.command, 'wait'])
      process.kill(-run.child.pid, 'SIGINT')
      await until(() => counter.stops().length === 1, 'the command to hear the first stop', WAIT)
      // A second stop of the group right after the first would be hard to tell from it.
      await new Promise((resolve) => setTimeout(resolve, 2000))
      run.child.kill('SIGINT')
      await until(() => counter.stops().length === 2, 'the command to hear the second stop', WAIT)
      counter.letGo()
      await ended()
      expect(counter.stops()).toEqual(['SIGINT', 'SIGINT'])
    },
    SLOW,
  )

  it(
    'two stops of the group in a row are not passed on as a third',
    async () => {
      await start([...counter.command, 'wait'])
      process.kill(-run.child.pid, 'SIGINT')
      await until(() => counter.stops().length === 1, 'the command to hear the first stop', WAIT)
      process.kill(-run.child.pid, 'SIGINT')
      // Time for one that is passed on to come.
      await new Promise((resolve) => setTimeout(resolve, 2000))
      counter.letGo()
      await ended()
      expect(counter.stops()).toEqual(['SIGINT', 'SIGINT'])
    },
    SLOW,
  )

  it(
    'a group that was suspended and continued still passes on a stop by process id',
    async () => {
      const state = (pid) => execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })[0]
      const pids = () => [run.child.pid, counter.pid()]
      await start(counter.command)
      // SIGSTOP: the kernel drops the SIGTSTP of a Ctrl+Z for a group with no shell to continue it.
      process.kill(-run.child.pid, 'SIGSTOP')
      await until(() => pids().every((pid) => state(pid) === 'T'), 'both to be suspended', WAIT)
      // By process id, so that what the wrapper keeps in its group for itself is not continued with them.
      for (const pid of pids()) process.kill(pid, 'SIGCONT')
      await until(() => pids().every((pid) => state(pid) !== 'T'), 'both to continue', WAIT)
      run.child.kill('SIGTERM')
      await ended()
      expect(counter.stops()).toEqual(['SIGTERM'])
      expect(counter.cleaned()).toBe(true)
    },
    SLOW,
  )

  // `timeout` puts itself in a group of its own, and `script` gives its command a terminal: both as Linux has them.
  // What a command started is known from /proc.
  describe.skipIf(process.platform !== 'linux')('on Linux', () => {
    const node = `'${process.execPath}'`
    const parentOf = (pid) =>
      Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }))

    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      it(
        `${signal} by process id is one stop for the program of a pnpm script, and the wrapper waits for it`,
        async () => {
          await start(['pnpm', 'count', 'wait'])
          run.child.kill(signal)
          await until(() => counter.stops().length > 0, 'the program to hear the stop', WAIT)
          expect(run.exited()).toBeNull()
          counter.letGo()
          await ended()
          expect(counter.cleaned()).toBe(true)
          expect(counter.stops()).toEqual([signal])
          expect(run.exited()).toEqual({ code: 128 + os.constants.signals[signal], signal: null })
        },
        SLOW,
      )

      it(
        `${signal} by process id ends a shell's line: its first program ends and the second does not start`,
        async () => {
          const plain = `require("fs").writeFileSync("log", "pid " + process.pid + "\\n"); setInterval(() => {}, 1000)`
          await start(['bash', '-c', `${node} -e '${plain}'; touch second`])
          run.child.kill(signal)
          await ended()
          expect(isRunning(counter.pid())).toBe(false)
          expect(fs.existsSync(path.join(counter.dir, 'second'))).toBe(false)
          expect(run.exited()).toEqual({ code: 128 + os.constants.signals[signal], signal: null })
        },
        SLOW,
      )
    }

    for (const signal of ['SIGTERM', 'SIGINT'])
      it(
        `${signal} by process id reaches the program of a node script that does not listen for it`,
        async () => {
          const script = `require('child_process').spawnSync(process.execPath, ['count.mjs'], { stdio: 'inherit' })`
          await start([process.execPath, '-e', script])
          run.child.kill(signal)
          await cleaned()
          expect(counter.stops()).toEqual([signal])
          expect(run.exited()).toEqual({ code: 128 + os.constants.signals[signal], signal: null })
        },
        SLOW,
      )

    for (const signal of ['SIGTERM', 'SIGINT'])
      it(
        `${signal} by process id reaches a program that its shell starts just before it is told`,
        async () => {
          // The wrapper asks its `cat` before it passes a stop on. This one answers once the program runs.
          const cat = `#!/bin/sh\nhead -c 1 >/dev/null\n: > asked\nuntil [ -s log ]; do sleep 0.02; done\necho\nexec sleep 600\n`
          fs.writeFileSync(path.join(counter.dir, 'cat'), cat, { mode: 0o755 })
          const up = path.join(counter.dir, 'up')
          await start(
            ['bash', '-c', `: > up; until [ -e asked ] || [ ! -e up ]; do :; done; ${node} count.mjs; :`],
            ['env', `PATH=${counter.dir}:${process.env.PATH}`, process.execPath, ...BEAT],
            () => fs.existsSync(up),
          )
          run.child.kill(signal)
          await ended()
          expect(counter.stops()).toEqual([signal])
          expect(counter.cleaned()).toBe(true)
        },
        SLOW,
      )

    it(
      'what a trap runs to clean up is waited for and not stopped',
      async () => {
        const script = `trap 'sleep 1 && : > swept; exit 130' INT; ${node} count.mjs & wait`
        await start(['bash', '-c', script])
        run.child.kill('SIGINT')
        await ended()
        expect(fs.existsSync(path.join(counter.dir, 'swept'))).toBe(true)
        expect(counter.stops()).toEqual(['SIGINT'])
      },
      SLOW,
    )

    it(
      'a program the command had left behind before the stop is not stopped, and the wrapper does not wait for it',
      async () => {
        await start(['bash', '-c', `(${node} count.mjs &); sleep 600; :`])
        run.child.kill('SIGTERM')
        await ended()
        expect(isRunning(counter.pid())).toBe(true)
        expect(counter.stops()).toEqual([])
      },
      SLOW,
    )

    it(
      'a shell script that passes the stop on by a trap of its own gives its program one stop',
      async () => {
        await start(['bash', '-c', `trap 'kill -TERM $!; wait' TERM; ${node} count.mjs & wait`])
        run.child.kill('SIGTERM')
        await cleaned()
        expect(counter.stops()).toEqual(['SIGTERM'])
      },
      SLOW,
    )

    it(
      '`timeout` brings the stop to all of its group: a program of its shell gets one',
      async () => {
        await start(['timeout', '600', 'sh', '-c', `${node} count.mjs; :`])
        run.child.kill('SIGTERM')
        await cleaned()
        expect(counter.stops()).toEqual(['SIGTERM'])
      },
      SLOW,
    )

    it(
      'the wrapper waits for a command that pnpm exec left cleaning up, and a second stop still reaches it',
      async () => {
        await start(['pnpm', 'exec', ...counter.command, 'wait'])
        const pnpm = parentOf(counter.pid())
        run.child.kill('SIGTERM')
        await until(() => counter.stops().length === 1 && !isRunning(pnpm), 'pnpm to end', WAIT)
        run.child.kill('SIGHUP')
        await until(() => counter.stops().length === 2, 'the command to hear the second stop', WAIT)
        expect(run.exited()).toBeNull()
        counter.letGo()
        await ended()
        expect(counter.cleaned()).toBe(true)
        expect(counter.stops()).toEqual(['SIGTERM', 'SIGHUP'])
        expect(run.exited()).toEqual({ code: 128 + os.constants.signals.SIGTERM, signal: null })
      },
      SLOW,
    )

    it(
      'a daemon that left the session is not stopped, and the wrapper does not wait for it',
      async () => {
        await start(['bash', '-c', `setsid ${node} count.mjs & sleep 600; :`])
        run.child.kill('SIGTERM')
        await ended()
        expect(isRunning(counter.pid())).toBe(true)
        expect(counter.stops()).toEqual([])
      },
      SLOW,
    )

    it(
      'a stop of the group reaches a command that leads a group of its own',
      async () => {
        await start(['timeout', '600', ...counter.command])
        process.kill(-run.child.pid, 'SIGINT')
        await ended()
        // `timeout` signals its command and then its own group, so the command may get it twice, with or without the wrapper.
        expect(new Set(counter.stops())).toEqual(new Set(['SIGINT']))
        expect(counter.cleaned()).toBe(true)
      },
      SLOW,
    )

    it(
      'Ctrl+C in a terminal is one stop for the command',
      async () => {
        const line = [process.execPath, ...BEAT, ...counter.command].map((word) => `'${word}'`).join(' ')
        await start([], ['script', '-qec', line, '/dev/null'])
        run.child.stdin.write('\x03')
        await cleaned()
        expect(counter.stops().filter((signal) => signal === 'SIGINT')).toHaveLength(1)
      },
      SLOW,
    )
  })
})

describe('the arguments a command must come behind', () => {
  const env = { BOARD_TOKEN: 'secret' }

  it('takes only a command after --, and refuses an argument it does not know', () => {
    const restore = withEnv(env)
    try {
      // Without the -- the command's words are stray arguments: refused, never run.
      expect(parseArgs(['--project', '1', '--ticket', '7', 'pnpm', 'build'])).toEqual({
        problem: expect.stringContaining('usage: board-beat.mjs'),
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--watch'])).toEqual({
        problem: expect.stringContaining('usage: board-beat.mjs'),
      })
      // Behind it they are the command, as before.
      expect(parseArgs(['--project', '1', '--ticket', '7', '--', 'pnpm', 'build'])).toMatchObject({
        command: ['pnpm', 'build'],
      })
    } finally {
      restore()
    }
  })
})

describe('what the beats buy a long phase', () => {
  const ticket = {
    status: 'in_progress',
    archivedAt: null,
    prId: null,
    assignee: 'opencode',
    createdAt: new Date(T0).toISOString(),
    startedAt: new Date(T0).toISOString(),
  }
  const stages = [{ key: 'in_progress', kind: 'active' }]
  const span = {
    id: 1,
    kind: 'span_start',
    agent: 'opencode',
    by: 'opencode',
    phase: 'review',
    round: 4,
    refId: null,
    fromAgent: '',
    toAgent: '',
    reason: '',
    note: '',
    fromStage: '',
    toStage: '',
    at: new Date(T0).toISOString(),
  }

  it('a span whose only signals are the beater stays working past the lease TTL', async () => {
    // The agent starts the span, then says nothing itself: only the beater beats every two minutes.
    const beats = []
    const f = fakeBeater(2 * MIN)
    await f.beater.start()
    for (let i = 0; i < 8; i++) await f.advance(2 * MIN)
    await f.beater.stop()
    for (const b of f.posts) beats.push({ at: b.at, agent: 'opencode', human: false })

    // Read at 17:31 (16 minutes in, well past the 10-minute lease) while the phase still runs.
    const running = buildTimeline([span], {
      now: T0 + 16 * MIN,
      stages,
      ticket,
      stallMinutes: 30,
      posts: beats.filter((b) => Date.parse(b.at) <= T0 + 16 * MIN),
    })
    expect(running.liveness?.state).toBe('working')

    // The tool ended at 17:47 and nothing came after: at 17:58 the lease is long gone, the span is open.
    const killed = buildTimeline([span], {
      now: T0 + 43 * MIN,
      stages,
      ticket,
      stallMinutes: 30,
      posts: beats,
    })
    expect(killed.liveness?.state).toBe('lost')
    expect(killed.stalled).toBeNull()
  })
})

describe('the run facts a launcher passes', () => {
  const env = { BOARD_TOKEN: 'secret' }

  it('takes --cli, --model and --effort, or their environment variables, and refuses a value the board would refuse', () => {
    const restore = withEnv({ ...env, BOARD_CLI: 'codex', BOARD_MODEL: 'gpt-5-codex' })
    try {
      expect(parseArgs(['--project', '1', '--ticket', '7']).facts).toEqual({
        cli: 'codex',
        model: 'gpt-5-codex',
      })
      expect(
        parseArgs(['--project', '1', '--ticket', '7', '--cli', 'claude', '--effort', 'high']).facts,
      ).toEqual({ cli: 'claude', model: 'gpt-5-codex', effort: 'high' })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--cli', 'gemini'])).toEqual({
        problem: expect.stringContaining('--cli'),
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model', 'opus; rm'])).toEqual({
        problem: expect.stringContaining('--model'),
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--effort', 'max'])).toEqual({
        problem: expect.stringContaining('--effort'),
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model'])).toEqual({
        problem: '--model needs a value',
      })
    } finally {
      restore()
    }
  })

  it('sends the facts on the beat, and a plain beat sends exactly the body it always did', async () => {
    const sent = []
    const fake = async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ at: '2026-12-22T10:00:00.000Z' }), { status: 201 })
    }
    const base = { url: 'http://127.0.0.1:1', token: 'secret', project: 1, ticket: 7, fetch: fake }
    const at = new Date(T0).toISOString()
    await beatBoard({ ...base, at, facts: { cli: 'claude', model: 'claude-haiku-5-5' } })
    await beatBoard({ ...base, at })
    expect(sent[0].body).toEqual({ kind: 'heartbeat', note: '', cli: 'claude', model: 'claude-haiku-5-5' })
    expect(sent[1].body).toEqual({ kind: 'heartbeat', note: '' })
  })
})

describe('the run facts from the environment', () => {
  it('trims the values it reads, and a bad one is refused with the usage line', () => {
    const restore = withEnv({
      BOARD_TOKEN: 'secret',
      BOARD_MODEL: 'claude-haiku-5-5 ',
      BOARD_CLI: ' claude',
      BOARD_EFFORT: undefined,
    })
    try {
      expect(parseArgs(['--project', '1', '--ticket', '7']).facts).toEqual({
        model: 'claude-haiku-5-5',
        cli: 'claude',
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--effort', 'max'])).toEqual({
        problem: expect.stringContaining('usage: board-beat.mjs'),
      })
    } finally {
      restore()
    }
  })
})

describe('an empty flag keeps the environment’s value', () => {
  it('leaves a value the environment gave when the flag is empty', () => {
    const restore = withEnv({ BOARD_TOKEN: 'secret', BOARD_MODEL: 'claude-haiku-5-5' })
    try {
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model', '  ']).facts).toEqual({
        model: 'claude-haiku-5-5',
      })
    } finally {
      restore()
    }
  })
})

describe('a flag’s value is never another flag', () => {
  it('refuses a model flag followed by a flag, and takes a dash-led model id as a value', () => {
    const restore = withEnv({ BOARD_TOKEN: 'secret' })
    try {
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model', ' --once'])).toEqual({
        problem: '--model needs a value',
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model', '--once'])).toEqual({
        problem: '--model needs a value',
      })
      expect(parseArgs(['--project', '1', '--ticket', '7', '--model', '-x']).facts).toEqual({ model: '-x' })
    } finally {
      restore()
    }
  })
})
