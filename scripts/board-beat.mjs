#!/usr/bin/env node
// Keeps a ticket's lease alive while a long tool call runs, without the agent having to remember.
//
//   node board-beat.mjs --project <id> --ticket <id> -- <command> [args...]
//   node board-beat.mjs --project <id> --ticket <id> --once
//   node board-beat.mjs --project <id> --ticket <id> [--interval <ms>]
//
// A launcher that starts an agent passes what it started it with: the CLI, the model and the effort. The beat sends
// them, and the board keeps them for the runs that start within ten minutes of the beat (where a run has none of its
// own). Left out, a beat is a plain heartbeat, as before.
//
//   --cli <claude|codex|opencode>     the CLI the agent runs in (BOARD_CLI)
//   --model <id>                      the CLI's model id, such as claude-haiku-5-5 (BOARD_MODEL)
//   --effort <low|medium|high>        the effort the run is set to (BOARD_EFFORT)
//
// With a command it beats once, runs the command with its own stdio, beats every interval while it
// runs and once when it ends. A stop (SIGINT, SIGTERM, SIGHUP) sent to the beater is passed on to the
// command, on Linux also to what a shell or a package script started, and the beater ends once they
// have. Without a command it beats once, then every
// interval until it is stopped; use it as an OpenCode plugin's background beat for a phase. --once
// posts one heartbeat and exits, for a hook on tool start or tool end.
//
//   BOARD_URL         the board as http(s)://host[:port] (PORT, or BOARD_PORT on this machine)
//   BOARD_TOKEN       the agent token (Authorization: Bearer); read from the environment, never printed
//   BOARD_AGENT_NAME  optional sub-identity, as the board calls it
//   BOARD_BEAT_MS     default beat interval in milliseconds when --interval is not given
//                     (default 120000: two minutes)
//   BOARD_BEAT_TIMEOUT_MS  how long one beat waits for the board before it is given up
//                     (default 15000: a beat older than this is worthless)
//   BOARD_CLI, BOARD_MODEL, BOARD_EFFORT  the run's facts, when the flags are not given
//
// stdout carries the command's output only; the beater's own notes go to stderr.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const log = (msg) => process.stderr.write(`board-beat: ${msg}\n`)

export const DEFAULT_INTERVAL_MS = 120_000
/** How long a beat waits for the board before it is given up: a beat older than this is worthless. */
export const DEFAULT_BEAT_TIMEOUT_MS = 15_000

const USAGE =
  'usage: board-beat.mjs --project <id> --ticket <id> [--interval <ms>, default BOARD_BEAT_MS or 120000] [--once] [--cli <claude|codex|opencode>] [--model <id>] [--effort <low|medium|high>] [-- <command>]'

/** A problem with the run's facts as given (flags or environment), or null: each value as the board takes it. */
export function checkFacts(facts) {
  if (facts.cli && !RUN_CLIS.includes(facts.cli))
    return `--cli (BOARD_CLI) must be one of: ${RUN_CLIS.join(', ')}`
  if (facts.model && !MODEL_ID.test(facts.model))
    return '--model (BOARD_MODEL) must be a CLI model id: letters, digits and . _ : / - (1 to 100 characters)'
  if (facts.effort && !RUN_EFFORTS.includes(facts.effort))
    return `--effort (BOARD_EFFORT) must be one of: ${RUN_EFFORTS.join(', ')}`
  return null
}

/** The CLIs a run can name (the agent clients on the board, src/lib/constants.ts). */
const RUN_CLIS = ['claude', 'codex', 'opencode']
const RUN_EFFORTS = ['low', 'medium', 'high']
/** A model id as the board checks it (src/lib/runFacts.ts): letters, digits and . _ : / -, 1 to 100 characters. */
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/

/** The board this machine runs when BOARD_URL is not set: loopback and its port, never another host. */
const defaultUrl = (env) => {
  const port = env.BOARD_PORT ?? env.PORT ?? '47100'
  return `http://127.0.0.1:${port}`
}

/**
 * The beater's arguments: the project and ticket it beats for, the interval, a single beat, and the
 * command it wraps (`--` and everything after it). Anything else is refused: a command's words without
 * the `--` must not be dropped as if there were none.
 */
export function parseArgs(argv) {
  // BOARD_BEAT_MS is the default interval; --interval wins over it, and either must be a whole, positive
  // number of milliseconds. BOARD_BEAT_TIMEOUT_MS bounds one beat the same way.
  const envBeatMs = (process.env.BOARD_BEAT_MS ?? '').trim()
  const defaultIntervalMs = envBeatMs === '' ? DEFAULT_INTERVAL_MS : Number(envBeatMs)
  const envTimeoutMs = (process.env.BOARD_BEAT_TIMEOUT_MS ?? '').trim()
  const defaultTimeoutMs = envTimeoutMs === '' ? DEFAULT_BEAT_TIMEOUT_MS : Number(envTimeoutMs)
  const out = {
    project: null,
    ticket: null,
    intervalMs: defaultIntervalMs,
    timeoutMs: defaultTimeoutMs,
    once: false,
    command: [],
  }
  // The run's facts as given: the flags, else the environment; an empty one is left out.
  const facts = {
    cli: (process.env.BOARD_CLI ?? '').trim(),
    model: (process.env.BOARD_MODEL ?? '').trim(),
    effort: (process.env.BOARD_EFFORT ?? '').trim(),
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      out.command = argv.slice(i + 1)
      break
    }
    if (arg === '--once') out.once = true
    else if (arg === '--cli' || arg === '--model' || arg === '--effort') {
      const value = argv[++i]
      if (value === undefined || value.trim().startsWith('--')) return { problem: `${arg} needs a value` }
      // An empty value is no value: it does not clear the environment's.
      if (value.trim() !== '') facts[arg.slice(2)] = value.trim()
    } else if (arg === '--project' || arg === '--ticket' || arg === '--interval') {
      const value = argv[++i]
      if (arg === '--project') out.project = Number(value)
      else if (arg === '--ticket') out.ticket = Number(value)
      else out.intervalMs = Number(value)
    } else return { problem: USAGE }
  }
  const factProblem = checkFacts(facts)
  if (factProblem) return { problem: `${factProblem}\n${USAGE}` }
  const whole = (n) => Number.isInteger(n) && n > 0
  if (!whole(out.project) || !whole(out.ticket)) return { problem: USAGE }
  if (!whole(out.intervalMs))
    return { problem: '--interval (or BOARD_BEAT_MS) must be a whole number of milliseconds' }
  if (!whole(out.timeoutMs))
    return { problem: 'BOARD_BEAT_TIMEOUT_MS must be a whole number of milliseconds' }
  const url = (process.env.BOARD_URL ?? defaultUrl(process.env)).trim().replace(/\/+$/, '')
  let target
  try {
    target = new URL(url)
  } catch {
    target = null
  }
  if (!target || !/^https?:$/.test(target.protocol))
    return { problem: 'BOARD_URL must be the board as http(s)://host[:port]' }
  if (!process.env.BOARD_TOKEN) return { problem: 'BOARD_TOKEN is not set' }
  return {
    ...out,
    url,
    token: process.env.BOARD_TOKEN,
    agentName: (process.env.BOARD_AGENT_NAME ?? '').trim(),
    facts: Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== '')),
  }
}

/** One heartbeat: the board's events route for that ticket, as the agent token. */
export async function beatBoard({
  url,
  token,
  agentName,
  project,
  ticket,
  at,
  facts = {},
  timeoutMs = DEFAULT_BEAT_TIMEOUT_MS,
  fetch: request = fetch,
}) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  if (agentName) headers['x-agent-name'] = agentName
  const res = await request(`${url}/api/projects/${project}/tickets/${ticket}/events`, {
    method: 'POST',
    headers,
    // The run's facts ride on the beat when the launcher gave them; a plain beat's body is as it always was.
    body: JSON.stringify({ kind: 'heartbeat', note: '', ...facts }),
    // A board that accepts the connection and never answers must not hold the wrapper before its
    // command: the beat gives up on its own timeout, as a missed beat always does.
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    let said = ''
    try {
      said = (await res.json()).error ?? ''
    } catch {}
    throw new Error(`the board answered ${res.status}${said ? `: ${said}` : ''}`)
  }
  return at
}

/**
 * The beater itself: `start` posts one beat then one every interval, `stop` posts the last one and
 * clears the timer. `post` and the clock and timer are injected so a test can drive it without a
 * board or wall time; each beat records `{at, why}`.
 */
export function createBeater({
  post,
  now = () => Date.now(),
  intervalMs = DEFAULT_INTERVAL_MS,
  setTimer = setInterval,
  clearTimer = clearInterval,
  log: report = log,
}) {
  const beats = []
  const pending = new Set()
  let timer = null
  let running = false
  const beat = (why) => {
    const at = new Date(now()).toISOString()
    const p = (async () => {
      try {
        await post(at, why)
        beats.push({ at, why })
        return at
      } catch (err) {
        // A missed beat is never fatal: the next one tries again, and the wrapped command runs on.
        report(`beat failed (${why}): ${err.message}`)
        return null
      }
    })()
    pending.add(p)
    p.finally(() => pending.delete(p))
    return p
  }
  const idle = () => Promise.allSettled([...pending])
  const start = async () => {
    if (running) return
    running = true
    await beat('start')
    // The interval timer stays referenced: with no command to run, it is what keeps a backgrounded
    // beater's process alive between its beats.
    timer = setTimer(() => {
      void beat('interval')
    }, intervalMs)
  }
  const stop = async () => {
    if (!running) return
    running = false
    if (timer) clearTimer(timer)
    timer = null
    await beat('end')
  }
  return {
    beats,
    beat,
    start,
    stop,
    idle,
    get running() {
      return running
    },
  }
}

// ---- Running a command that a stop reaches: the same in board-beat.mjs and board-slot.mjs, each served alone ----

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
/** How often a stopped command's processes are looked at until they are gone. */
const LOOK_MS = 50
/** How long a stop of the whole group answers for the next one: two in a row can come before there is a new witness. */
const SAME_STOP_MS = 1000
/** How long a command that a stop ended waits for this process to hear of the stop: its end can be heard first. */
const LATE_STOP_MS = 50
/** In the environment of the command and what it starts: the wrapper they run under. On Linux only. */
const WRAPPER_ENV = 'BOARD_WRAPPER'

/**
 * Tells a stop sent to this process alone from one sent to its whole group (a terminal's Ctrl+C, a kill of the
 * group), which its command got as well. The witness is a `cat` in the same group: the group's stop ends it, and
 * otherwise it echoes what it is sent. `sentToGroup` says whether the group was sent that signal.
 */
function watchGroup() {
  const sent = new Map()
  let cat
  const start = () => {
    cat = spawn('cat', { stdio: ['pipe', 'pipe', 'ignore'] })
    cat.on('error', () => {})
    cat.stdin.on('error', () => {})
    cat.once('exit', (_code, signal) => {
      if (!signal) return
      sent.set(signal, performance.now())
      start()
    })
  }
  start()
  // Whether the witness is still there: false once a signal has ended it. With no `cat` to run there is none to ask,
  // so every stop counts as sent to this process alone.
  const echoes = () =>
    new Promise((resolve) => {
      if (cat.pid === undefined || cat.exitCode !== null) return resolve(true)
      cat.once('exit', (_code, signal) => resolve(!signal))
      cat.stdout.once('data', () => resolve(true))
      // One that was stopped (Ctrl+Z) and not continued would not answer.
      cat.kill('SIGCONT')
      cat.stdin.write('.')
    })
  return {
    async sentToGroup(signal) {
      const justSent = () => performance.now() - sent.get(signal) < SAME_STOP_MS
      while (!justSent()) if (await echoes()) return false
      return true
    },
    close() {
      cat.removeAllListeners('exit')
      cat.kill('SIGKILL')
    },
  }
}

/** Whether the command leads a group of its own, as `timeout` does: a stop of this process's group misses it. */
const leadsOwnGroup = (child) => {
  try {
    return process.kill(-child.pid, 0)
  } catch {
    return false
  }
}

/** A process as Linux's /proc shows it; null when it has ended, and on a system without /proc. */
function readProcess(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const nameEnd = stat.lastIndexOf(')')
    const fields = stat.slice(nameEnd + 2).split(' ')
    if (fields[0] === 'Z' || fields[0] === 'X') return null
    const [ppid, group, session] = fields.slice(1, 4).map(Number)
    return {
      pid,
      ppid,
      group,
      session,
      name: stat.slice(stat.indexOf('(') + 1, nameEnd),
      started: fields[19],
    }
  } catch {
    return null
  }
}

/** Whether it still runs: the same process, not a later one that was given its pid. */
const isThere = (p) => readProcess(p.pid)?.started === p.started

/** What a process does with `signal`, and whether it is one of the two wrappers, which see to their own command. */
function addHandling(p, signal) {
  let status = ''
  let args = []
  let program = ''
  try {
    status = fs.readFileSync(`/proc/${p.pid}/status`, 'utf8')
    args = fs.readFileSync(`/proc/${p.pid}/cmdline`, 'utf8').split('\0')
    program = path.basename(fs.readlinkSync(`/proc/${p.pid}/exe`))
  } catch {}
  const has = (set, name) => {
    const mask = new RegExp(`^${set}:\\s*([0-9a-f]+)`, 'm').exec(status)?.[1] ?? '0'
    return ((BigInt(`0x${mask}`) >> BigInt(os.constants.signals[name] - 1)) & 1n) === 1n
  }
  p.ignores = has('SigIgn', signal)
  // bash and dash always catch SIGINT, to end after the program they wait for. One that catches SIGTERM too has a
  // trap, which may pass the stop on; when it does not, its program is not told while the shell is there.
  p.waitsOut = signal === 'SIGINT' && /^(ba|da)?sh$/.test(program) && !has('SigCgt', 'SIGTERM')
  // It cannot pass on what it does not catch.
  p.keepsStop = p.waitsOut || !has('SigCgt', signal)
  // Every node program shows SIGINT and SIGTERM as caught, only to end by them. One that listens for SIGHUP too has
  // listeners of its own (pnpm). One that has them for the others only looks the same as one with none: when it
  // passes the stop on and ends before its program does, the program gets the stop twice.
  p.endsAlone = p.keepsStop || (program === 'node' && !has('SigCgt', 'SIGHUP'))
  p.wraps = /^board-(beat|slot)\.mjs$/.test(
    path.basename(args.slice(1).find((arg) => !arg.startsWith('-')) ?? ''),
  )
}

/** The ids of all processes; none where there is no /proc. */
function processIds() {
  try {
    return fs
      .readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map(Number)
  } catch {
    return []
  }
}

const readProcesses = (pids) => pids.map(readProcess).filter((p) => p !== null)

/**
 * Adds to `found` those of `all` that its processes started, and notes who started each. Left out are a process that
 * moved to a session of its own (a daemon) and one that ignores the signal (nohup), with what they started: they are
 * meant to outlive the command. `relay` is the process that brings the stop to this one by itself: a wrapper to its
 * command, `timeout` to its whole group.
 */
function addStarted(found, all, signal) {
  // The list grows as it is read: each process adds the ones it started.
  for (const parent of found)
    for (const p of all) {
      if (p.ppid !== parent.pid || p.session !== parent.session) continue
      if (found.some((known) => known.pid === p.pid) || !isThere(parent)) continue
      addHandling(p, signal)
      if (!p.ignores) found.push(p)
    }
  const byPid = new Map(found.map((p) => [p.pid, p]))
  for (const p of found) p.parent ??= byPid.get(p.ppid)
  for (const p of found) {
    const leader = byPid.get(p.group)
    for (let up = p.parent; up && !p.relay; up = up.parent) if (up.wraps) p.relay = up
    if (!p.relay && leader !== p && leader?.name === 'timeout') p.relay = leader
  }
}

/** The command's processes among `all`: `pid`, those of `earlier` that still run, and everything they started. */
function commandProcesses(pid, earlier, signal, all) {
  const before = new Map(earlier.map((p) => [p.pid, p]))
  const found = all.filter((p) => p.pid === pid || before.get(p.pid)?.started === p.started)
  for (const p of found) addHandling(p, signal)
  addStarted(found, all, signal)
  for (const p of found) p.relay ??= before.get(p.pid)?.relay
  return found
}

/**
 * Adds to `found` those of `all` that the command started and whose parent is gone. Only the environment still tells
 * them from a neighbour's, which can be in the same group; one that was started with another environment is missed.
 */
function addOrphans(found, all, signal, own) {
  const isOurs = (pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`${WRAPPER_ENV}=${own.mark}\0`)
    } catch {
      return false
    }
  }
  for (const p of all) {
    if (p.session !== own.session || found.some((known) => known.pid === p.pid)) continue
    if (!isOurs(p.pid) || isOurs(p.ppid)) continue
    addHandling(p, signal)
    if (!p.ignores) found.push(p)
  }
}

/**
 * Brings a stop to the processes that cannot have heard it, once each, and resolves when all of them are gone.
 * A process that catches the stop is trusted to pass it on (`pnpm exec`). One that does not ends without a word to
 * what it started (a shell), so those get the stop once it is gone, not before: `a; b` must not go on to b.
 * `addNew` adds the processes that began since the stop came and returns them: a shell may start one just before it
 * is told. One that began after who started it was told is its answer to the stop (a trap that cleans up): it is
 * waited for, and not stopped.
 */
async function followStop(processes, signal, heard, addNew) {
  // The processes there were when the last one was told.
  let there = processes.find((p) => p.there)?.there
  const tell = (p) => {
    if (heard.has(p)) return
    heard.add(p)
    p.there = there = new Set(processIds())
    try {
      if (isThere(p)) process.kill(p.pid, signal)
    } catch {}
  }
  const isAnswer = (p) => {
    let up = p.parent
    while (up && !up.there) up = up.parent
    return up !== undefined && !up.there.has(p.pid)
  }
  for (const p of processes) if (!p.parent && !(p.relay && isThere(p.relay))) tell(p)
  for (;;) {
    // Asked first: the last one may start another just before it ends.
    const running = processes.some(isThere)
    const added = addNew()
    if (!added.length && !running) return
    // Who started an orphan is not known: it is an answer when it began after the last one was told.
    for (const p of added) if (!p.parent && there && !there.has(p.pid)) heard.add(p)
    for (const p of processes) {
      if (p.relay) continue
      // A second copy means nothing to a process that keeps the stop, so it is told even if it may have heard.
      const missed =
        !p.parent || (isThere(p.parent) ? p.parent.waitsOut || p.waitsOut : p.parent.endsAlone || p.keepsStop)
      if (missed && !isAnswer(p)) tell(p)
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
  }
}

/**
 * Runs the command with this process's own stdio; resolves with its exit code, 128 plus the signal when one ended
 * it. A stop sent to this process alone is passed on, and after a stop the command counts as ended only when its
 * processes are gone too, but for one it had left behind before the stop. `onStart` gets the command's pid, `onLeft`
 * is called when a stopped command has ended, before what it started is waited for. On Windows a console's Ctrl+C
 * reaches the command by itself and a kill of this process cannot be heard; `windowsSignals` are the ones passed on
 * there.
 */
function runWithStops(command, { onStart, onLeft, windowsSignals = [] } = {}) {
  return new Promise((resolve) => {
    const windows = process.platform === 'win32'
    const own = readProcess(process.pid)
    if (own) own.mark = `${own.pid}.${own.started}`
    let child
    let witness
    let seen = []
    let asked = Promise.resolve()
    let passed = Promise.resolve()
    let stopped = false
    const pass = (signal) => {
      if (windows) return child.kill(signal)
      stopped = true
      // Before anything else: a process that ends takes with it who started what.
      const pids = processIds()
      const all = readProcesses(pids)
      const processes = commandProcesses(child.pid, seen, signal, all)
      seen = processes
      // One at a time: each asks the witness, and its answer must not be taken for another's.
      const toGroup = (asked = asked.then(() => witness.sentToGroup(signal)))
      const followed = toGroup.then((group) => {
        const inGroup = (p) => group && p.group === own?.group
        // The group's stop may have ended who started them before the processes were read.
        if (group && own) addOrphans(processes, all.filter(inGroup), signal, own)
        const heard = new Set(processes.filter((p) => p.pid === child.pid || inGroup(p)))
        if (!group || leadsOwnGroup(child)) {
          const command = processes.find((p) => p.pid === child.pid)
          if (command) command.there = new Set(processIds())
          child.kill(signal)
        }
        const atStop = new Set(pids)
        return followStop(processes, signal, heard, () => {
          const known = processes.length
          const later = readProcesses(processIds().filter((pid) => !atStop.has(pid)))
          if (own) addOrphans(processes, later, signal, own)
          addStarted(processes, later, signal)
          const added = processes.slice(known)
          // The group's stop missed none: what began after it was started by one that heard it and goes on.
          if (group) for (const p of added) heard.add(p)
          return added
        })
      })
      passed = Promise.all([passed, followed])
    }
    // Heard before the command starts, so that a stop never ends this process alone while the command begins.
    const signals = windows ? windowsSignals : STOP_SIGNALS
    for (const signal of signals) process.on(signal, pass)
    const end = async (code) => {
      // Whatever was seen of it: a stop of the group can end the command before its processes are read.
      const endedByStop = !windows && STOP_SIGNALS.some((name) => code === 128 + os.constants.signals[name])
      if (stopped || endedByStop) onLeft?.()
      if (!stopped && endedByStop) await new Promise((resolve) => setTimeout(resolve, LATE_STOP_MS))
      const note = setTimeout(() => {
        const pids = seen.filter(isThere).map((p) => p.pid)
        log(
          `${command[0]} has ended; waiting for what it started (pid ${pids.join(', ')}). Stop again to insist.`,
        )
      }, 5000)
      // Another stop may come while the last ones are followed.
      for (let last; last !== passed; ) await (last = passed)
      clearTimeout(note)
      for (const signal of signals) process.off(signal, pass)
      witness?.close()
      resolve(code)
    }
    const env = own ? { ...process.env, [WRAPPER_ENV]: own.mark } : process.env
    child = spawn(command[0], command.slice(1), { stdio: 'inherit', env })
    // After the command: a stop of the group that the witness gets is one the command got too.
    if (!windows) witness = watchGroup()
    child.on('error', (err) => {
      log(`could not start ${command[0]}: ${err.message}`)
      void end(127)
    })
    child.on('exit', (code, signal) => void end(code ?? 128 + (os.constants.signals[signal] ?? 0)))
    if (child.pid !== undefined) onStart?.(child.pid)
  })
}

// ---- The end of the part both files share ----

async function main() {
  const cfg = parseArgs(process.argv.slice(2))
  if (cfg.problem) {
    log(cfg.problem)
    process.exit(2)
  }
  const http = (at) =>
    beatBoard({
      url: cfg.url,
      token: cfg.token,
      agentName: cfg.agentName,
      project: cfg.project,
      ticket: cfg.ticket,
      timeoutMs: cfg.timeoutMs,
      facts: cfg.facts,
      at,
    })
  const beater = createBeater({ post: http, intervalMs: cfg.intervalMs })
  if (cfg.once) {
    await beater.beat('start')
    process.exit(beater.beats.length ? 0 : 1)
  }
  await beater.start()
  if (cfg.command.length) {
    const code = await runWithStops(cfg.command)
    await beater.stop()
    process.exit(code)
  }
  const finish = async () => {
    await beater.stop()
    process.exit(0)
  }
  process.on('SIGINT', finish)
  process.on('SIGTERM', finish)
}

const isMain = () => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}
if (isMain()) main()
