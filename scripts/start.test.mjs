import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url))
const dirs = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync(process.execPath, [path.join(dir, 'scripts', 'start.mjs'), '--stop'], {
      cwd: dir,
      encoding: 'utf8',
    })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const freePort = () =>
  new Promise((resolve) => {
    const server = http.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

/**
 * A throwaway main checkout: the real start script, a stand-in pnpm for the install, and a stand-in vite that
 * answers each request with the next status in `answers` (the last one again after them), as the board's dev
 * server does while the board's own server code is not loaded yet, or when it throws. With `errorMs`, it answers
 * 500 for that many milliseconds after it starts, whatever `answers` says.
 */
function checkout(answers, { errorMs = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-test-'))
  dirs.push(dir)
  spawnSync('git', ['init', '-q', dir])
  fs.mkdirSync(path.join(dir, 'scripts'))
  for (const name of ['start.mjs', 'checkout.mjs', 'dotenv.mjs', 'nodeNative.mjs'])
    fs.copyFileSync(path.join(SCRIPTS, name), path.join(dir, 'scripts', name))
  fs.mkdirSync(path.join(dir, 'node_modules', 'vite', 'bin'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'node_modules', 'vite', 'bin', 'vite.js'),
    `const http = require('node:http')
const args = process.argv.slice(2)
const host = args[args.indexOf('--host') + 1]
const port = Number(args[args.indexOf('--port') + 1])
const answers = ${JSON.stringify(answers)}
const errorMs = ${errorMs}
const started = Date.now()
let seen = 0
http.createServer((req, res) => {
  const status = Date.now() - started < errorMs ? 500 : answers[Math.min(seen++, answers.length - 1)]
  res.writeHead(status, { 'content-type': 'text/plain' })
  res.end('vite')
}).listen(port, host)
setTimeout(() => process.exit(0), 170000)
`,
  )
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.writeFileSync(path.join(dir, 'bin', 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return dir
}

function startBoard(dir, port) {
  fs.writeFileSync(path.join(dir, '.env'), `PORT=${port}\nHOST=127.0.0.1\n`)
  return spawnSync(process.execPath, [path.join(dir, 'scripts', 'start.mjs')], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 170_000,
    env: { PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`, HOME: dir },
  })
}

describe('pnpm start: a board that did not come up', () => {
  it('says it is up when the board answers', async () => {
    const dir = checkout([200])
    const r = startBoard(dir, await freePort())
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('Up, with hot reload')
  }, 60_000)

  it('waits through the 500s of a board still starting, and says it is up once it answers', async () => {
    const dir = checkout([500, 500, 200])
    const r = startBoard(dir, await freePort())
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('Up, with hot reload')
  }, 60_000)

  it('waits through a board that answers 500 for seconds before it loads, and says it is up once it answers', async () => {
    const dir = checkout([200], { errorMs: 15_000 })
    const r = startBoard(dir, await freePort())
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('Up, with hot reload')
  }, 60_000)

  it('fails, and does not say it is up, when the board answers 500 to everything', async () => {
    const dir = checkout([500])
    const r = startBoard(dir, await freePort())
    expect(r.stdout).not.toContain('Up, with hot reload')
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.stderr).toContain('The board did not answer')
  }, 170_000)
})
