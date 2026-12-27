import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { readAuthMode } from './config'
import { readReleaseCheckConfig } from './releaseCheck'
import { BRIDGE, type DesktopChannel, listenForDesktop } from './updates'

const MODULE = path.join(import.meta.dirname, 'updates.ts')

/**
 * A real Node process with an IPC channel, as the server is under the desktop app: it listens for the
 * app (listenForDesktop on the process itself), holds a listening HTTP server, and on SIGTERM closes it
 * and nothing else, as Nitro's graceful shutdown does. How it ended, or 'alive' if it had not within 5 s.
 */
async function serverUnderTheApp(listen: boolean) {
  const script = [
    `import http from 'node:http'`,
    `import { runnerImport } from 'vite'`,
    `const { module: { BRIDGE, listenForDesktop } } = await runnerImport(${JSON.stringify(MODULE)})`,
    listen ? 'listenForDesktop()' : '',
    `const server = http.createServer().listen(0, '127.0.0.1')`,
    `process.on('SIGTERM', () => server.close())`,
    `server.on('listening', () => process.send({ channel: BRIDGE, ready: true }))`,
  ].join('\n')
  // The module through Vite's module runner (it is TypeScript), which leaves nothing open behind it.
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    cwd: path.dirname(path.dirname(import.meta.dirname)),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ended = new Promise<string>((resolve) =>
    child.once('exit', (code, sig) => resolve(`exit ${code ?? sig}`)),
  )
  try {
    await new Promise((resolve) => child.once('message', resolve))
    // The app's hello and a message that is not for the board: listened to, and still no reason to stay.
    child.send({ channel: 'agent-board:updates', hello: true })
    child.send({ other: true })
    child.kill('SIGTERM')
    return await Promise.race([ended, new Promise<string>((r) => setTimeout(() => r('alive'), 5000))])
  } finally {
    child.kill('SIGKILL')
  }
}

describe('listening for the desktop app', () => {
  it('lets the server end on SIGTERM once it closed what it holds, as it does without the app', async () => {
    expect(await serverUnderTheApp(false)).toBe('exit 0')
    expect(await serverUnderTheApp(true)).toBe('exit 0')
  }, 30_000)

  it('ends when the app goes without stopping it: its channel closes, and nothing else would end the server', async () => {
    expect(await serverWhenTheAppIsGone()).toBe('exit 0')
  }, 30_000)
})

/**
 * As serverUnderTheApp, but the app is gone without a SIGTERM (a crash, kill -9): its end closes the IPC
 * channel, which the server hears as 'disconnect'. How it ended, or 'alive' if it had not within 5 s.
 */
async function serverWhenTheAppIsGone() {
  const script = [
    `import http from 'node:http'`,
    `import { runnerImport } from 'vite'`,
    `const { module: { BRIDGE, listenForDesktop } } = await runnerImport(${JSON.stringify(MODULE)})`,
    'listenForDesktop()',
    `const server = http.createServer().listen(0, '127.0.0.1')`,
    `process.on('SIGTERM', () => server.close())`,
    `server.on('listening', () => process.send({ channel: BRIDGE, ready: true }))`,
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    cwd: path.dirname(path.dirname(import.meta.dirname)),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ended = new Promise<string>((resolve) =>
    child.once('exit', (code, sig) => resolve(`exit ${code ?? sig}`)),
  )
  try {
    await new Promise((resolve) => child.once('message', resolve))
    // The app's end, as the server sees it: the channel closes with no message and no SIGTERM.
    child.disconnect()
    return await Promise.race([ended, new Promise<string>((r) => setTimeout(() => r('alive'), 5000))])
  } finally {
    child.kill('SIGKILL')
  }
}

/**
 * A real Node process with an IPC channel that listens for the app, which never says hello: what it
 * reports of two state requests, the first of them waiting out HELLO_WAIT_MS.
 */
async function serverNeverGreeted() {
  const script = [
    `import { runnerImport } from 'vite'`,
    `const { module: { HELLO_WAIT_MS, listenForDesktop, updatesState } } = await runnerImport(${JSON.stringify(MODULE)})`,
    'listenForDesktop()',
    // What a server holds open (its HTTP server): the wait itself holds nothing.
    'const held = setInterval(() => {}, 1000)',
    'let t = Date.now()',
    'const first = await updatesState()',
    'const waited = Date.now() - t',
    't = Date.now()',
    'const second = await updatesState()',
    `process.send({ bound: HELLO_WAIT_MS, first, waited, second, again: Date.now() - t })`,
    'clearInterval(held)',
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    cwd: path.dirname(path.dirname(import.meta.dirname)),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  try {
    return await new Promise<Record<string, unknown>>((resolve) =>
      child.once('message', (m) => resolve(m as Record<string, unknown>)),
    )
  } finally {
    child.kill('SIGKILL')
  }
}

/**
 * As serverUnderTheApp, with a state request waiting for a hello that has not come when SIGTERM does:
 * how it ended, and how long after the SIGTERM.
 */
async function serverStoppedWhileWaiting() {
  const script = [
    `import http from 'node:http'`,
    `import { runnerImport } from 'vite'`,
    `const { module: { BRIDGE, listenForDesktop, updatesState } } = await runnerImport(${JSON.stringify(MODULE)})`,
    'listenForDesktop()',
    'void updatesState()',
    `const server = http.createServer().listen(0, '127.0.0.1')`,
    `process.on('SIGTERM', () => server.close())`,
    `server.on('listening', () => process.send({ channel: BRIDGE, ready: true }))`,
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    cwd: path.dirname(path.dirname(import.meta.dirname)),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ended = new Promise<string>((resolve) =>
    child.once('exit', (code, sig) => resolve(`exit ${code ?? sig}`)),
  )
  try {
    await new Promise((resolve) => child.once('message', resolve))
    const t = Date.now()
    child.kill('SIGTERM')
    const how = await Promise.race([ended, new Promise<string>((r) => setTimeout(() => r('alive'), 5000))])
    return { how, after: Date.now() - t }
  } finally {
    child.kill('SIGKILL')
  }
}

describe('a request before the app says hello', () => {
  /**
   * A board outside the app as it answers before its release check has run: on or off as the
   * environment the child inherits says.
   */
  const checkout = {
    mode: 'checkout',
    installed: (
      JSON.parse(
        fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'desktop', 'app', 'package.json'), 'utf8'),
      ) as { version: string }
    ).version,
    status: readReleaseCheckConfig(process.env, readAuthMode(process.env).boardEnv).on ? 'idle' : 'off',
    newest: null,
    checkedAt: null,
    error: null,
  }

  it('answers as a checkout once HELLO_WAIT_MS passes with no hello, and waits no more after that', async () => {
    const r = await serverNeverGreeted()
    expect(r.first).toEqual(checkout)
    expect(r.waited).toBeGreaterThanOrEqual((r.bound as number) - 50)
    expect(r.waited).toBeLessThan((r.bound as number) + 2000)
    expect(r.second).toEqual(checkout)
    expect(r.again).toBeLessThan(100)
  }, 30_000)

  it('does not keep the server from ending on SIGTERM while it waits', async () => {
    const { how, after } = await serverStoppedWhileWaiting()
    expect(how).toBe('exit 0')
    expect(after).toBeLessThan(2000)
  }, 30_000)
})

/**
 * What the built server holds for the app: a stand-in channel that records what is sent over it and
 * lets the test say what comes back.
 */
function fakeApp() {
  const listeners: ((message: unknown) => void)[] = []
  const sent: { id: string }[] = []
  const channel: DesktopChannel = {
    send: (message) => {
      sent.push(message as { id: string })
      return true
    },
    on(_event, listener) {
      listeners.push(listener)
    },
    // The app does not go in these tests: its channel never closes.
    once() {},
  }
  return { channel, sent, say: (message: unknown) => listeners.forEach((l) => l(message)) }
}

const KEPT = Symbol.for('agent-board.desktopUpdates')

describe('a refusal from the app, through the routes', () => {
  it('reaches the browser as the app said it, with its status, though the build holds two copies of the module', async () => {
    // The built server bundles the plugin that listens for the app apart from the routes that ask it:
    // each copy has its own HttpError class, so an `instanceof` check in the routes misses the other's.
    try {
      const app = fakeApp()
      listenForDesktop(app.channel)
      app.say({ channel: BRIDGE, hello: true })
      vi.resetModules()
      const routes = await import('./updates')
      const { api } = await import('./http')
      const handler = api(async () => {
        await routes.installUpdate()
        return new Response('installed')
      })
      const answered = handler({
        request: new Request('http://localhost/api/updates/install', { method: 'POST' }),
      })
      await vi.waitFor(() => expect(app.sent).toHaveLength(1))
      app.say({ channel: BRIDGE, id: app.sent[0].id, ok: false, status: 409, error: 'nothing to install' })
      const res = await answered
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'nothing to install' })
    } finally {
      delete (globalThis as Record<symbol, unknown>)[KEPT]
    }
  })
})

/**
 * As serverStoppedWhileWaiting, but with an HTTP request in flight when SIGTERM comes, as the server
 * has under a poll: its shutdown closes the HTTP server, which waits for that request. How it ended,
 * and how long after the SIGTERM.
 */
async function serverStoppedWithRequestInFlight() {
  const script = [
    `import http from 'node:http'`,
    `import { runnerImport } from 'vite'`,
    `const { module: { BRIDGE, listenForDesktop, updatesState } } = await runnerImport(${JSON.stringify(MODULE)})`,
    'listenForDesktop()',
    `const server = http.createServer(async (req, res) => {`,
    `  process.send({ channel: BRIDGE, inFlight: true })`,
    `  res.end(JSON.stringify(await updatesState()))`,
    `}).listen(0, '127.0.0.1')`,
    `process.on('SIGTERM', () => server.close())`,
    `server.on('listening', () => process.send({ channel: BRIDGE, port: server.address().port }))`,
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    cwd: path.dirname(path.dirname(import.meta.dirname)),
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ended = new Promise<string>((resolve) =>
    child.once('exit', (code, sig) => resolve(`exit ${code ?? sig}`)),
  )
  const listening = new Promise<number>((resolve) =>
    child.on('message', (m) => {
      if (isPort(m)) resolve(m.port)
    }),
  )
  const inFlight = new Promise<void>((resolve) =>
    child.on('message', (m) => {
      if (isInFlight(m)) resolve()
    }),
  )
  try {
    const port = await listening
    // One request on its own connection: a keep-alive socket would hold the server for Node's keep-alive
    // timeout whatever the wait does.
    http
      .get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => res.resume())
      .on('error', () => {})
    await inFlight
    const t = Date.now()
    child.kill('SIGTERM')
    const how = await Promise.race([ended, new Promise<string>((r) => setTimeout(() => r('alive'), 5000))])
    return { how, after: Date.now() - t }
  } finally {
    child.kill('SIGKILL')
  }
}

const isPort = (m: unknown): m is { port: number } =>
  typeof m === 'object' && m !== null && typeof (m as { port?: unknown }).port === 'number'
const isInFlight = (m: unknown): boolean =>
  typeof m === 'object' && m !== null && (m as { inFlight?: unknown }).inFlight === true

describe('a request still waiting for the hello when the server stops', () => {
  it('lets the server end at once on SIGTERM, not after HELLO_WAIT_MS', async () => {
    const { how, after } = await serverStoppedWithRequestInFlight()
    expect(how).toBe('exit 0')
    expect(after).toBeLessThan(1000)
  }, 30_000)
})

describe('the release check across a hot reload', () => {
  const CHECK = Symbol.for('agent-board.releaseCheck')
  const INSTALLED = Symbol.for('agent-board.installedVersion')
  const kept = globalThis as Record<symbol, unknown>
  /** An evaluation of the module as desktop/app/package.json says `version`, as a hot reload makes one. */
  async function evaluateAs(version: string) {
    vi.resetModules()
    vi.doMock('../../desktop/app/package.json', () => ({ default: { version } }))
    return import('./updates')
  }

  it('compares with the version a reload brought in, and stops offering the release the board now runs', async () => {
    // `git pull` of a release on a running `pnpm start` board: its hot reload evaluates the server
    // modules again with the new desktop/app/package.json, in the same process as the kept check.
    const feedVersion = '0.3.0'
    const server = http.createServer((req, res) => {
      if (req.url === '/latest-linux.yml')
        res.writeHead(200, { 'content-type': 'text/yaml' }).end(`version: ${feedVersion}\n`)
      else res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const feedBefore = process.env.AGENT_BOARD_UPDATE_FEED
    process.env.AGENT_BOARD_UPDATE_FEED = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
    delete kept[KEPT]
    delete kept[CHECK]
    delete kept[INSTALLED]
    try {
      const before = (await evaluateAs('0.2.9')).releaseCheck()
      await before.check()
      expect(before.state()).toMatchObject({
        installed: '0.2.9',
        status: 'available',
        newest: { version: '0.3.0' },
      })

      const after = (await evaluateAs('0.3.0')).releaseCheck()
      // The one check of the process, now comparing with the version the reload brought in: the
      // release it found is the one installed, no longer offered, before any new check.
      expect(after).toBe(before)
      expect(after.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
      await after.check()
      expect(after.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
      const { updatesState } = await import('./updates')
      expect(await updatesState()).toMatchObject({ mode: 'checkout', installed: '0.3.0', status: 'none' })
    } finally {
      vi.doUnmock('../../desktop/app/package.json')
      vi.resetModules()
      ;(kept[CHECK] as { stop?: () => void } | undefined)?.stop?.()
      delete kept[CHECK]
      delete kept[INSTALLED]
      delete kept[KEPT]
      if (feedBefore === undefined) delete process.env.AGENT_BOARD_UPDATE_FEED
      else process.env.AGENT_BOARD_UPDATE_FEED = feedBefore
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('stays started while the copies from before the reload keep calling in', async () => {
    // The old app's alert evaluator is not stopped by a reload: the copy of before it (0.2.9) keeps
    // asking for the check after the new copy (0.3.0) has, every minute.
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    const feedBefore = process.env.AGENT_BOARD_UPDATE_FEED
    process.env.AGENT_BOARD_UPDATE_FEED = 'http://feed.test/'
    const fetched = vi.fn(async () => new Response('version: 0.3.0\n'))
    vi.stubGlobal('fetch', fetched)
    delete kept[KEPT]
    delete kept[CHECK]
    delete kept[INSTALLED]
    try {
      const oldCopy = await evaluateAs('0.2.9')
      const check = oldCopy.releaseCheck()
      check.start() // the plugin, as the server starts
      const newCopy = await evaluateAs('0.3.0')
      newCopy.releaseCheck().start() // the plugin, evaluated again by the reload
      expect(vi.getTimerCount()).toBe(1)

      newCopy.releaseCheckOn()
      oldCopy.releaseCheckOn()
      // A third evaluation of the old version (another copy of before the reload) cannot lower it.
      await evaluateAs('0.2.9')
      expect(oldCopy.releaseCheck()).toBe(check)
      expect(newCopy.releaseCheck()).toBe(check)
      expect(check.state().installed).toBe('0.3.0')
      expect(vi.getTimerCount()).toBe(1)

      // Still started: its first check runs when due, against 0.3.0 (the feed's 0.3.0 is not offered),
      // and the tick keeps going after it.
      expect(fetched).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fetched).toHaveBeenCalledOnce()
      expect(check.state()).toMatchObject({ installed: '0.3.0', status: 'none', newest: null })
      expect(vi.getTimerCount()).toBe(1)
    } finally {
      vi.doUnmock('../../desktop/app/package.json')
      vi.resetModules()
      ;(kept[CHECK] as { stop?: () => void } | undefined)?.stop?.()
      delete kept[CHECK]
      delete kept[INSTALLED]
      delete kept[KEPT]
      vi.useRealTimers()
      vi.unstubAllGlobals()
      if (feedBefore === undefined) delete process.env.AGENT_BOARD_UPDATE_FEED
      else process.env.AGENT_BOARD_UPDATE_FEED = feedBefore
    }
  })
})
