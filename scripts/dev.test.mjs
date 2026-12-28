import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url))
const Database = createRequire(import.meta.url)('better-sqlite3')
const PORT = '49073'
const dirs = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dev-${name}-`))
  dirs.push(dir)
  return dir
}

/** A main checkout with the board's .env (`env`) and a worktree of it, where `pnpm dev` runs with the real script. */
function checkouts(env) {
  const main = tmp('main')
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
  git(main, 'init', '-q')
  git(
    main,
    '-c',
    'user.email=t@example.test',
    '-c',
    'user.name=t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  )
  fs.writeFileSync(path.join(main, '.env'), env)
  const tree = path.join(tmp('tree'), 'wt')
  git(main, 'worktree', 'add', '-q', tree)
  fs.mkdirSync(path.join(tree, 'scripts'))
  for (const name of ['dev.mjs', 'checkout.mjs', 'dotenv.mjs', 'nodeNative.mjs', 'endWith.mjs'])
    fs.copyFileSync(path.join(SCRIPTS, name), path.join(tree, 'scripts', name))
  fs.symlinkSync(path.join(SCRIPTS, '..', 'node_modules'), path.join(tree, 'node_modules'))
  return { main, tree }
}

/**
 * A stand-in pnpm: `pnpm dev` runs the script up to starting vite, which this stands in for. With `startsDb`, it
 * makes the database a board creates when it starts with no data, as vite would in DATA_DIR.
 */
function standIn({ startsDb = false } = {}) {
  const bin = tmp('bin')
  const body = startsDb ? 'mkdir -p "$DATA_DIR" && touch "$DATA_DIR/board.db"\n' : ''
  fs.writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\n${body}exit 0\n`, { mode: 0o755 })
  return bin
}

/** The board's data folder: a database with one ticket, and one upload. */
function boardData(dir) {
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true })
  const db = new Database(path.join(dir, 'board.db'))
  db.exec('create table tickets (id integer primary key, title text)')
  db.prepare('insert into tickets (title) values (?)').run('one')
  db.close()
  fs.writeFileSync(path.join(dir, 'uploads', 'a.txt'), 'upload')
}

function pnpmDev(tree, options) {
  return spawnSync(
    process.execPath,
    [path.join(tree, 'scripts', 'dev.mjs')],
    {
      cwd: tree,
      encoding: 'utf8',
      timeout: 60_000,
      env: { PATH: `${standIn(options)}${path.delimiter}${process.env.PATH}`, HOME: tree, DEV_PORT: PORT },
    },
    60_000,
  )
}

describe('pnpm dev: the board’s data', () => {
  it('copies the data from the DATA_DIR the board’s .env sets, and says so', () => {
    const live = tmp('live')
    boardData(live)
    const { tree } = checkouts(`DATA_DIR=${live}\n`)
    const r = pnpmDev(tree)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain(`Copying the live data from ${live}`)
    expect(r.stdout).toContain("(a copy of the board's data")
    expect(fs.existsSync(path.join(tree, 'data', 'dev', 'board.db'))).toBe(true)
    expect(fs.readFileSync(path.join(tree, 'data', 'dev', 'uploads', 'a.txt'), 'utf8')).toBe('upload')
  }, 60_000)

  it('says there is no data to copy, and starts empty, when the board’s DATA_DIR has none', () => {
    const live = tmp('empty')
    const { tree } = checkouts(`DATA_DIR=${live}\n`)
    const r = pnpmDev(tree)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).not.toContain('Copying the live data')
    expect(r.stdout).not.toContain("a copy of the board's data")
    expect(r.stdout).toContain('no board data')
    expect(fs.existsSync(path.join(tree, 'data', 'dev', 'board.db'))).toBe(false)
  }, 60_000)

  it('does not say where data already there came from, when a copy left no mark', () => {
    // A copy made before copies were marked, or the database of a preview that started empty: they look the same.
    const live = tmp('unmarked')
    boardData(live)
    const { tree } = checkouts(`DATA_DIR=${live}\n`)
    const first = pnpmDev(tree)
    expect(first.status, first.stdout + first.stderr).toBe(0)
    fs.rmSync(path.join(tree, 'data', 'dev', 'copied-from.txt'))
    const second = pnpmDev(tree)
    expect(second.status, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).not.toContain('Copying the live data')
    expect(second.stdout).not.toContain("not copied from the board's data")
    expect(second.stdout).not.toContain("a copy of the board's data")
    expect(second.stdout).toContain('(the data already in ')
  }, 60_000)

  it('does not call its own database a copy on a later run that copies nothing', () => {
    const live = tmp('own')
    const { tree } = checkouts(`DATA_DIR=${live}\n`)
    const first = pnpmDev(tree, { startsDb: true })
    expect(first.status, first.stdout + first.stderr).toBe(0)
    expect(first.stdout).toContain('no board data')
    // The board's database made by the first run is in data/dev now, but it was never copied.
    const second = pnpmDev(tree, { startsDb: true })
    expect(second.status, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).not.toContain("a copy of the board's data")
    expect(second.stdout).toContain('(the data already in ')
  }, 60_000)

  it('copies again after a first copy stopped partway, rather than keeping what it made', () => {
    const live = tmp('partial')
    boardData(live)
    // An upload the copy cannot read: the first run stops after the database and the first upload.
    const locked = path.join(live, 'uploads', 'b.txt')
    fs.writeFileSync(locked, 'locked')
    fs.chmodSync(locked, 0o000)
    const { tree } = checkouts(`DATA_DIR=${live}\n`)
    try {
      const first = pnpmDev(tree)
      expect(first.status).not.toBe(0)
      expect(fs.existsSync(path.join(tree, 'data', 'dev', 'board.db'))).toBe(false)
    } finally {
      fs.chmodSync(locked, 0o644)
    }
    const second = pnpmDev(tree)
    expect(second.status, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).toContain('Copying the live data')
    expect(fs.readFileSync(path.join(tree, 'data', 'dev', 'uploads', 'b.txt'), 'utf8')).toBe('locked')
    expect(fs.readFileSync(path.join(tree, 'data', 'dev', 'uploads', 'a.txt'), 'utf8')).toBe('upload')
  }, 60_000)

  it('copies from the checkout’s data folder when its .env sets no DATA_DIR', () => {
    const { main, tree } = checkouts('PORT=47100\n')
    boardData(path.join(main, 'data'))
    const r = pnpmDev(tree)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain(`Copying the live data from ${path.join(main, 'data')}`)
    expect(fs.existsSync(path.join(tree, 'data', 'dev', 'board.db'))).toBe(true)
  }, 60_000)
})

describe.skipIf(process.platform === 'win32')('pnpm dev: the preview ends with it', () => {
  const listens = (port) =>
    new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => resolve(socket.destroy() && true))
      socket.once('error', () => resolve(false))
    })
  async function until(check, what, ms = 40_000) {
    const end = Date.now() + ms
    while (!(await check())) {
      if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  const freePort = () =>
    new Promise((resolve) => {
      const server = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address()
        server.close(() => resolve(port))
      })
    })

  for (const [name, command, env] of [
    ['it is stopped by its process id', 'exec "$0" "$1"', {}],
    // pnpm runs a script through a shell, and a stop of pnpm ends that shell alone: the script hears nothing.
    ['the pnpm that runs it is stopped', '"$0" "$1"; true', { npm_lifecycle_event: 'dev' }],
  ])
    it(`ends the preview when ${name}`, async () => {
      const { tree } = checkouts(`DATA_DIR=${tmp('none')}\n`)
      const bin = tmp('bin')
      const port = await freePort()
      const pidFile = path.join(bin, 'pid')
      const server = `require('fs').writeFileSync('${pidFile}', String(process.pid)); require('net').createServer().listen(${port}, '127.0.0.1')`
      fs.writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\nexec "${process.execPath}" -e "${server}"\n`, {
        mode: 0o755,
      })
      const run = spawn('sh', ['-c', command, process.execPath, path.join(tree, 'scripts', 'dev.mjs')], {
        cwd: tree,
        stdio: 'ignore',
        env: {
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          HOME: tree,
          DEV_PORT: String(port),
          ...env,
        },
      })
      try {
        await until(() => listens(port), 'the preview to listen')
        run.kill('SIGTERM')
        await until(async () => !(await listens(port)), 'the preview to end', 15_000)
      } finally {
        if (await listens(port)) process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL')
      }
    }, 90_000)
})
