// The process that starts an installed version once the copy that installed it has ended. Not imported:
// relaunch.mjs reads this file at start and hands its text to the installed Electron run as Node, so it uses
// nothing but Node's own modules. Its one argument is startAfterExit's input, with `pid`, as JSON.
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const { binary, health, logFile, pid, readyMs, probeMs, exitMs } = JSON.parse(process.argv[1] ?? '')
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A line in the board's error log, as the app writes its own (main.mjs, appendLog). @param {string} text */
function report(text) {
  try {
    fs.appendFileSync(
      logFile,
      `[agent-board desktop ${new Date().toISOString()}] agent-board desktop: updates: ${text}; start ${binary} by hand to use it.\n`,
    )
  } catch {
    // not written
  }
}

/**
 * Whether the old copy still runs. One that ended and nobody has reaped (a zombie) does not, once its last
 * thread is gone: until then its files, the window's profile among them, are still open.
 */
function running() {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    return !(/^State:\s*Z/m.test(status) && /^Threads:\s*[01]$/m.test(status))
  } catch {
    return false
  }
}

async function answers() {
  try {
    return (await fetch(health, { signal: AbortSignal.timeout(2000) })).ok
  } catch {
    return false
  }
}

async function start() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  /** @type {Error | undefined} */
  let failed
  const app = spawn(binary, [], { detached: true, stdio: 'ignore', env })
  app.on('error', (err) => (failed = err))
  app.unref()
  // An answer can only be the new version's: the old board was stopped before the old copy ended.
  for (const until = Date.now() + readyMs; Date.now() < until; ) {
    if (await answers()) return
    if (failed) return report(`the new version could not be started: ${failed.message}`)
    await sleep(probeMs)
  }
  report(`the new version did not answer on ${health} within ${readyMs / 1000} s`)
}

// The callback: the old copy may have closed the channel already, which is no failure.
process.send?.('waiting', () => {})
const until = Date.now() + exitMs
while (running() && Date.now() < until) await sleep(50)
if (running()) report('the old version did not close, so the new one was not started')
else await start()
