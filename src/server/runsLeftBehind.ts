import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { expandPath } from './config'

// The runs a board started and left running when it went down (runs.ts keeps them in previews.json). The
// board's own exit hooks (runs.ts stopRunsOnExit) run in Nitro's worker under `vite dev`, which neither the
// process's signals nor its exit reach: so the vite process ends them as it goes down (vite.config.ts), and the
// next board does so as it loads them. Both end a pid only while it still has the start time it was saved with.

const WIN = process.platform === 'win32'

/**
 * When a process started (its start time, as /proc or `ps` tells it): a pid is reused, so a saved one is
 * ended only while it still has this start time. Null where that cannot be told (Windows) or it is gone.
 */
export function processStart(pid: number): string | null {
  if (WIN) return null
  if (process.platform === 'linux') {
    try {
      // /proc/<pid>/stat: the fields after the command name in parentheses; starttime is field 22.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null
    } catch {
      return null
    }
  }
  const res = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  })
  const out = res.status === 0 ? res.stdout.trim() : ''
  return out || null
}

/** Ends the process tree of `pid`: its process group off Windows, taskkill /T there. */
export function killProcessTreeSync(pid: number): void {
  if (WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  else
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // already gone
    }
}

/** The statuses of a run whose process is still meant to run (runs.ts ACTIVE). */
const ACTIVE = new Set(['building', 'starting', 'running'])

/** The file the board keeps its runs in, where the board's data is (config.ts DATA_DIR). */
export const runsStateFile = () => path.join(expandPath(process.env.DATA_DIR || './data'), 'previews.json')

interface Held {
  pid: number
  pidStart: string
}

/** Where a process that ends the runs of `file` names them first, for the worker that still watches them. */
const endedFileOf = (file: string) => path.join(path.dirname(file), 'previews-ended.json')

/** What this process ended so far: it may go over the runs more than once as it goes down. */
const ended: Held[] = []

/** Whether the board itself, going down, ended this process of a run of `file` (its exit is no failure then). */
export function endedWithTheBoard(file: string, pid: number, pidStart: string | null): boolean {
  try {
    const named = JSON.parse(fs.readFileSync(endedFileOf(file), 'utf8')) as Held[]
    return named.some((p) => p.pid === pid && p.pidStart === pidStart)
  } catch {
    return false
  }
}

/**
 * Ends the runs `file` still has as active whose pid still has the start time they were saved with: the board
 * that started them is gone without ending them, or is going. Nothing is written back to `file`: Nitro's worker,
 * alive a little longer than its runs, or the next board settles the entries. The processes are named in a file of
 * their own before they are ended, so the worker does not take their exits for failures (endedWithTheBoard).
 */
export function endRunsLeftBehind(file: string): void {
  let saved: unknown
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return
  }
  if (!Array.isArray(saved)) return
  const ending: Held[] = []
  for (const e of saved as { status?: unknown; pid?: unknown; pidStart?: unknown }[]) {
    if (typeof e.status !== 'string' || !ACTIVE.has(e.status)) continue
    if (typeof e.pid !== 'number' || e.pid <= 0 || typeof e.pidStart !== 'string') continue
    if (processStart(e.pid) === e.pidStart) ending.push({ pid: e.pid, pidStart: e.pidStart })
  }
  if (!ending.length) return
  ended.push(...ending)
  try {
    fs.writeFileSync(endedFileOf(file), JSON.stringify(ended))
  } catch (err) {
    console.error('could not name the runs ended with the board:', err)
  }
  for (const { pid } of ending) killProcessTreeSync(pid)
}

const HOOKED = Symbol.for('agent-board.runsLeftBehind')

/**
 * Makes the process end the runs of `file` as it goes down: on exit, and on SIGINT or SIGTERM. A signal nothing
 * else listens to still ends the process, as it would without this. Once per process object, however often
 * Vite restarts its server. `proc` and `raise` are for the tests.
 */
export function endRunsWhenViteEnds(
  file: () => string,
  proc: NodeJS.EventEmitter = process,
  raise: (signal: NodeJS.Signals) => void = (signal) => process.kill(process.pid, signal),
): void {
  const g = globalThis as { [HOOKED]?: WeakSet<object> }
  const hooked = (g[HOOKED] ??= new WeakSet<object>())
  if (hooked.has(proc)) return
  hooked.add(proc)
  proc.on('exit', () => endRunsLeftBehind(file()))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const onSignal = () => {
      proc.off(signal, onSignal)
      endRunsLeftBehind(file())
      if (proc.listenerCount(signal) === 0) raise(signal)
    }
    // In front of the listeners already there: they are not left out of the count when this runs.
    proc.prependListener(signal, onSignal)
  }
}
