import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { checkPreview, frameBlockedBy, isLocalUrl, previewState, previewUrl } from './preview'

describe('previewUrl', () => {
  it('keeps http and https links as given, trimmed', () => {
    expect(previewUrl(' http://localhost:47101 ')).toBe('http://localhost:47101')
    expect(previewUrl('https://127.0.0.1:5173/tickets?x=1')).toBe('https://127.0.0.1:5173/tickets?x=1')
  })

  it("clears with '' or null", () => {
    expect(previewUrl('')).toBe('')
    expect(previewUrl('  ')).toBe('')
    expect(previewUrl(null)).toBe('')
    expect(previewUrl(undefined)).toBe('')
  })

  it('refuses anything else', () => {
    expect(() => previewUrl('localhost:47101')).toThrow(/http/)
    expect(() => previewUrl('javascript:alert(1)')).toThrow(/http/)
    expect(() => previewUrl('file:///C:/secrets.txt')).toThrow(/http/)
    expect(() => previewUrl('not a url')).toThrow(/full URL/)
  })
})

describe('isLocalUrl', () => {
  it('is this machine only', () => {
    for (const url of [
      'http://localhost:47101',
      'http://127.0.0.1:3000/x',
      'http://[::1]:8080',
      'https://LOCALHOST',
    ])
      expect(isLocalUrl(url), url).toBe(true)
    for (const url of [
      'http://example.com',
      'http://192.168.1.10:3000',
      'http://10.0.0.1',
      'http://localhost.example.com',
      'http://127.0.0.1.nip.io',
      'http://user@example.com',
      'nonsense',
    ])
      expect(isLocalUrl(url), url).toBe(false)
  })

  it('is enforced before anything is fetched', async () => {
    await expect(checkPreview('http://example.com')).rejects.toThrow(/localhost/)
    expect(() => previewState('http://169.254.169.254/latest')).toThrow(/localhost/)
  })
})

describe('checkPreview', () => {
  let server: http.Server
  let port: number
  let closedPort: number
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/framed') {
        res.writeHead(200, {
          'content-type': 'text/html',
          'x-frame-options': 'DENY',
          'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        })
        return res.end('<p>no frames</p>')
      }
      res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    // A port that was free a moment ago and nothing listens on now.
    const probe = http.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    closedPort = (probe.address() as AddressInfo).port
    await new Promise((resolve) => probe.close(resolve))
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  it('is running when anything answers, an error page too', async () => {
    expect(await checkPreview(`http://127.0.0.1:${port}/`)).toMatchObject({ running: true, status: 200 })
    expect(await checkPreview(`http://localhost:${port}/missing`)).toMatchObject({
      running: true,
      status: 404,
    })
  })

  it('is running for an https address on this machine, whatever its own certificate says', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-cert-'))
    const key = path.join(dir, 'key.pem')
    const cert = path.join(dir, 'cert.pem')
    // A self-made certificate, as a dev server makes: no authority signed it.
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
      ],
      { stdio: 'ignore' },
    )
    const tls = https.createServer(
      { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('ok')
      },
    )
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve))
    try {
      const state = await checkPreview(`https://127.0.0.1:${(tls.address() as AddressInfo).port}/`)
      expect(state).toMatchObject({ running: true, status: 200 })
    } finally {
      tls.closeAllConnections()
      await new Promise((resolve) => tls.close(resolve))
    }
  })

  it('is not running when the answer keeps coming past the time limit', async () => {
    // Headers that trickle in one line at a time never finish, and each line would restart a socket timeout.
    const sockets: net.Socket[] = []
    const slow = net.createServer((socket) => {
      sockets.push(socket)
      socket.on('error', () => {})
      socket.write('HTTP/1.1 200 OK\r\n')
      const drip = setInterval(() => socket.write('X-Slow: 1\r\n'), 50)
      socket.on('close', () => clearInterval(drip))
    })
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve))
    try {
      const at = Date.now()
      const state = await checkPreview(`http://127.0.0.1:${(slow.address() as AddressInfo).port}/`, 300)
      expect(state.running).toBe(false)
      expect(Date.now() - at).toBeLessThan(5000)
    } finally {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => slow.close(resolve))
    }
  })

  it('is not running when the answer switches protocols', async () => {
    const sockets: net.Socket[] = []
    const upgrading = net.createServer((socket) => {
      sockets.push(socket)
      socket.on('error', () => {})
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    })
    await new Promise<void>((resolve) => upgrading.listen(0, '127.0.0.1', resolve))
    try {
      const at = Date.now()
      const state = await checkPreview(`http://127.0.0.1:${(upgrading.address() as AddressInfo).port}/`, 1000)
      expect(state.running).toBe(false)
      expect(Date.now() - at).toBeLessThan(5000)
    } finally {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => upgrading.close(resolve))
    }
  })

  it('is not running when the connection is refused', async () => {
    const state = await checkPreview(`http://127.0.0.1:${closedPort}/`)
    expect(state.running).toBe(false)
    expect(state.status).toBeUndefined()
    expect(Date.parse(state.checkedAt)).not.toBeNaN()
  })

  it('is not running when nothing answers in time', async () => {
    const silent = http.createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    try {
      const at = Date.now()
      const state = await checkPreview(`http://127.0.0.1:${(silent.address() as AddressInfo).port}/`, 200)
      expect(state.running).toBe(false)
      expect(Date.now() - at).toBeLessThan(1500)
    } finally {
      silent.closeAllConnections()
      await new Promise((resolve) => silent.close(resolve))
    }
  })

  it('says whether a page refuses to be framed, from its own headers (F3)', async () => {
    expect(frameBlockedBy(new Headers())).toBeNull()
    expect(frameBlockedBy(new Headers({ 'x-frame-options': 'SAMEORIGIN' }))).toBe(
      'it sends X-Frame-Options: sameorigin',
    )
    expect(frameBlockedBy(new Headers({ 'x-frame-options': 'DENY' }))).toBe('it sends X-Frame-Options: deny')
    expect(
      frameBlockedBy(
        new Headers({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }),
      ),
    ).toBe("it sends a Content-Security-Policy frame-ancestors 'none'")
    expect(
      frameBlockedBy(
        new Headers({ 'content-security-policy': "frame-ancestors 'self' https://board.example" }),
      ),
    ).toBe("it sends a Content-Security-Policy frame-ancestors 'self' https://board.example")
    // A policy without frame-ancestors, or one that allows any parent, has nothing to refuse.
    expect(frameBlockedBy(new Headers({ 'content-security-policy': "default-src 'self'" }))).toBeNull()
    expect(frameBlockedBy(new Headers({ 'content-security-policy': 'frame-ancestors *' }))).toBeNull()

    const state = await checkPreview(`http://127.0.0.1:${port}/framed`)
    expect(state).toMatchObject({ running: true, frameBlocked: 'it sends X-Frame-Options: deny' })
    expect(await checkPreview(`http://127.0.0.1:${port}/`)).toMatchObject({
      running: true,
      frameBlocked: null,
    })
  })

  it('is cached for a few seconds per URL', async () => {
    const url = `http://127.0.0.1:${port}/cached`
    const first = await previewState(url)
    expect(await previewState(url)).toBe(first)
  })
})
