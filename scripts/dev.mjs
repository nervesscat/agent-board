#!/usr/bin/env node
// A hot-reload copy of the board for a branch, run in its worktree: its own port and its own data,
// so it never answers on the board's address or writes into its database. The first run copies the
// board's database and uploads (its DATA_DIR) into data/dev; --fresh copies them again. In
// the main checkout it refuses: that checkout is the board itself (`pnpm start`, hot reload too), and
// a second copy there is a second board people end up using by mistake.
//
//   pnpm dev            # the first free port from 47101, or DEV_PORT
//   pnpm dev --fresh    # start over from a copy of the live data
//   AUTH=off pnpm dev   # with sign-in off: every request is the human (README: "Test mode")
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMainCheckout, mainCheckout } from './checkout.mjs'
import { readDotenv } from './dotenv.mjs'
import { endWith } from './endWith.mjs'
import { nodeNativeProblem } from './nodeNative.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)

/** Free on both loopbacks: Vite binds `localhost`, which may be ::1 while the board holds 127.0.0.1. */
async function isFree(port) {
  for (const host of ['127.0.0.1', '::1']) {
    const ok = await new Promise((resolve) => {
      const probe = net.createServer()
      probe.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'))
      probe.once('listening', () => probe.close(() => resolve(true)))
      probe.listen(port, host)
    })
    if (!ok) return false
  }
  return true
}

async function pickPort() {
  if (process.env.DEV_PORT) {
    const port = Number(process.env.DEV_PORT)
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error(`DEV_PORT must be a port, got ${process.env.DEV_PORT}`)
    return port
  }
  for (let port = 47101; port < 47200; port++) if (await isFree(port)) return port
  throw new Error('no free port between 47101 and 47199; set DEV_PORT')
}

if (isMainCheckout(root)) {
  console.error(
    'This checkout is the board itself: `pnpm start` runs it on :47100 with hot reload. `pnpm dev` is ' +
      'for a branch, in its worktree: git worktree add ../agent-board-<branch> <branch>',
  )
  process.exit(1)
}

// After the main-checkout refusal: on Linux, a driver the glibc cannot load stops here, in plain words, before
// better-sqlite3 is loaded (a static import would fail first, with the loader's bare line).
const nativeProblem = nodeNativeProblem(root)
if (nativeProblem) {
  console.error(nativeProblem)
  process.exit(1)
}
const { default: Database } = await import('better-sqlite3')

const port = await pickPort()
// The board's data: its DATA_DIR (the shell's, else the main checkout's .env), relative to that checkout as the board reads it.
const liveRoot = mainCheckout(root)
const dataDir = process.env.DATA_DIR || readDotenv(path.join(liveRoot, '.env')).DATA_DIR || './data'
const live = path.resolve(liveRoot, dataDir.startsWith('~') ? os.homedir() + dataDir.slice(1) : dataDir)
const dev = path.join('data', 'dev')
// Written into a copy when it is made. vite creates a database too when it starts with no data, so the database
// alone does not say the data was copied; nor does a missing mark say it was not (older copies have none).
const COPY_MARK = 'copied-from.txt'

if (process.argv.includes('--fresh')) fs.rmSync(dev, { recursive: true, force: true })
if (!fs.existsSync(path.join(dev, 'board.db')) && fs.existsSync(path.join(live, 'board.db'))) {
  console.log(`Copying the live data from ${live} into ${dev}...`)
  // The copy is made beside data/dev and moved into place once whole: a run stopped partway leaves no half
  // copy there, so the next run copies again.
  const staging = `${dev}.copying`
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(staging, { recursive: true })
  // A backup, not a file copy: the live database is in WAL mode and may be open.
  const db = new Database(path.join(live, 'board.db'), { readonly: true })
  await db.backup(path.join(staging, 'board.db'))
  db.close()
  if (fs.existsSync(path.join(live, 'uploads')))
    fs.cpSync(path.join(live, 'uploads'), path.join(staging, 'uploads'), { recursive: true })
  fs.writeFileSync(path.join(staging, COPY_MARK), `${live}\n`)
  fs.rmSync(dev, { recursive: true, force: true })
  fs.renameSync(staging, dev)
}

const copied = fs.existsSync(path.join(dev, COPY_MARK))
const there = fs.existsSync(path.join(dev, 'board.db'))
const data = copied
  ? `a copy of the board's data, in ${path.join(root, dev)}`
  : there
    ? `the data already in ${path.join(root, dev)}, nothing copied now`
    : `no board data in ${live} to copy: it starts empty, in ${path.join(root, dev)}`
console.log(`Preview: http://localhost:${port} (${data})`)
// PORT has to be set here: the PORT in .env would otherwise win over --port. BOARD_ENV is always
// development, whatever the shell says; AUTH (off turns sign-in off) comes through as it is.
// BOARD_DATA_COPY keeps the copy from deleting files in an S3 bucket it shares with the live board.
// The tailnet entrance is the board's alone: set empty here, a copy of the board's .env cannot turn it
// on (the environment wins over .env), so the copy answers on loopback only.
// `exec`, so a stop of the child reaches pnpm, which passes it on to vite, and not a shell around it.
const command = `pnpm exec vite dev --port ${port} --strictPort`
const child = spawn(process.platform === 'win32' ? command : `exec ${command}`, {
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    BOARD_ENV: 'development',
    PORT: String(port),
    BOARD_URL: `http://localhost:${port}`,
    DATA_DIR: `./${dev}`,
    BOARD_DATA_COPY: '1',
    PUBLIC_ORIGIN: '',
  },
})
endWith(child, 'dev')
