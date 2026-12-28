// Starting the version an update put in place on Linux (updates.mjs). Two copies must never run at once: they
// share the window's profile folder, and Chromium opens an empty localStorage in the copy that finds the
// database held by the other. So this copy ends first, and a process of its own starts the new version then.
// It is made only as this copy closes for good (main.mjs, will-quit), so none waits while the app stays open.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'

/**
 * How long the installed version gets to answer on its port before the log says it did not come back: the
 * minute READY_MS gives the app's own start (main.mjs).
 */
export const RELAUNCH_READY_MS = 60_000
/** How often the new version's board is asked while it starts. */
const RELAUNCH_PROBE_MS = 500
/** How long this copy may take to end; one still there after it gets no second copy beside it, but a log line. */
const EXIT_MS = 60_000
/** Read at start: the install replaces the app's files while this copy runs. */
const relauncher = fs.readFileSync(new URL('./relauncher.mjs', import.meta.url), 'utf8')

/**
 * Has the binary a package manager installed started once this process has ended, and a start that does not
 * come back reported in `logFile` (relauncher.mjs). Resolves when the process that does it runs and waits, so
 * the caller can end; rejects when it cannot be run, as nobody would start the new version then.
 * @param {{ binary: string, health: string, logFile: string, readyMs?: number, probeMs?: number,
 *   exitMs?: number }} o `health`: the /api/health of the new version's board.
 * @returns {Promise<void>}
 */
export function startAfterExit({
  binary,
  health,
  logFile,
  readyMs = RELAUNCH_READY_MS,
  probeMs = RELAUNCH_PROBE_MS,
  exitMs = EXIT_MS,
}) {
  return new Promise((resolve, reject) => {
    const input = JSON.stringify({ binary, health, logFile, readyMs, probeMs, exitMs, pid: process.pid })
    // Electron's own executable as Node, as the board's server runs. Detached, so it outlives this copy.
    const child = spawn(process.execPath, ['--input-type=module', '-e', relauncher, input], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      detached: true,
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`no answer within ${RELAUNCH_READY_MS / 1000} s`))
    }, RELAUNCH_READY_MS)
    child.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`it exited with ${code ?? signal}`))
    })
    child.once('message', () => {
      clearTimeout(timer)
      child.unref()
      child.channel?.unref()
      resolve()
    })
  })
}

/**
 * The shell script that starts an AppImage once the process `$0` has ended, or is a zombie nobody has reaped
 * whose last thread is gone (relauncher.mjs, running). Its arguments: the log, the tenths of a second to wait at most, the AppImage and what it takes.
 */
const START_IMAGE = `log=$1 left=$2; shift 2
while kill -0 "$0" 2>/dev/null && [ "$(grep -cE "^(State:.Z|Threads:.[01]$)" "/proc/$0/status" 2>/dev/null)" != 2 ]; do
  if [ "$left" -le 0 ]; then
    echo "[agent-board desktop $(date -u +%Y-%m-%dT%H:%M:%SZ)] agent-board desktop: updates: the old version did not close, so the new one was not started; start $1 by hand to use it." >> "$log"
    exit 1
  fi
  left=$((left - 1)); sleep 0.1
done
exec "$@"`

/**
 * Has a new AppImage started once the process `pid` (this copy) has ended. By the shell: this copy's own files,
 * Electron among them, go with its mount when it ends. Resolves once the shell waits.
 * @param {{ image: string, args: string[], env: NodeJS.ProcessEnv, logFile: string, pid?: number,
 *   exitMs?: number }} o
 * @returns {Promise<void>}
 */
export async function startImageAfterExit({
  image,
  args,
  env,
  logFile,
  pid = process.pid,
  exitMs = EXIT_MS,
}) {
  const tenths = String(Math.ceil(exitMs / 100))
  const child = spawn('/bin/sh', ['-c', START_IMAGE, String(pid), logFile, tenths, image, ...args], {
    env,
    stdio: 'ignore',
    detached: true,
  })
  await once(child, 'spawn')
  child.unref()
}
