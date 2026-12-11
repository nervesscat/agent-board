import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { containerScript, placeDriver, prepareDriverSource } from './linuxDriver.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const GYP = `{ 'targets': [ { 'target_name': 'sqlite3', 'sources': ['sqlite3.c'],
    'cflags': ['-std=c99', '-w'],
  } ] }\n`

describe('the driver build in steps (linuxDriver.mjs)', () => {
  /** @type {string} */
  let work

  beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'driver-steps-'))
  })

  afterEach(() => {
    fs.rmSync(work, { recursive: true, force: true })
  })

  it('makes a failed checksum fatal, and stops a download only when it stalls', () => {
    const recipe = containerScript('42.11.18')
    expect(recipe).toContain('sha256sum -c -')
    expect(recipe).not.toContain('|| true')
    // A download is stopped when it stalls (under 1 kB/s for 2 minutes), never when it is only slow.
    expect(recipe.split('curl -fsSLO').length - 1).toBe(recipe.split('--speed-time 120').length - 1)
    expect(recipe).not.toContain('--max-time')
    expect(recipe.split('--speed-limit 1000 --speed-time 120').length - 1).toBe(
      recipe.split('curl -fsSLO').length - 1,
    )
  })

  it('stops the docker-test build with its own message when the driver image is not pinned in the code', () => {
    const dockerTest = fs.readFileSync(path.join(here, 'linux', 'docker-test.sh'), 'utf8')
    expect(dockerTest).toContain('head -n 1 || true)')
    // The guard is a live line, before the first call that starts a container: a comment or a line moved below the
    // docker run would leave the text in place and still pass a substring check.
    const dockerLines = dockerTest.split('\n')
    const guard = dockerLines.findIndex((l) => /^\s*\[ -n "\$image" \] \|\| \{\s*$/.test(l))
    const firstContainer = dockerLines.findIndex((l) =>
      /^\s*(container (build|driver)|docker run --rm --name "ab-linux-driver")/.test(l),
    )
    expect(guard).toBeGreaterThan(-1)
    expect(firstContainer).toBeGreaterThan(guard)
    expect(dockerTest).toContain('no driver build image in desktop/linuxDriver.mjs')
    // Every container that runs as the builder creates the user first: a fresh container has none.
    expect(dockerTest.split('runuser -u builder').length).toBe(dockerTest.split('useradd -m builder').length)
  })

  it('builds the container script in the folder it is given, and in /work by default', () => {
    expect(containerScript('42.11.18', '/work/better-sqlite3')).toContain('cd /work/better-sqlite3\n')
    expect(containerScript('42.11.18')).toContain('cd /work\n')
  })

  it('copies better-sqlite3 without its build folder and patches the copy for the floor, naming the folder it is built in', () => {
    const source = path.join(work, 'package')
    fs.mkdirSync(path.join(source, 'deps'), { recursive: true })
    fs.mkdirSync(path.join(source, 'build', 'Release'), { recursive: true })
    fs.writeFileSync(path.join(source, 'deps', 'sqlite3.gyp'), GYP)
    fs.writeFileSync(path.join(source, 'build', 'Release', 'stale.node'), 'old')
    const dest = path.join(work, 'better-sqlite3')
    expect(prepareDriverSource(source, dest, '/work/better-sqlite3')).toBe(dest)
    expect(fs.existsSync(path.join(dest, 'build'))).toBe(false)
    expect(fs.readFileSync(path.join(dest, 'deps', 'sqlite3.gyp'), 'utf8')).toContain(
      "'-include', '/work/better-sqlite3/deps/nolfs.h'",
    )
    expect(fs.readFileSync(path.join(source, 'deps', 'sqlite3.gyp'), 'utf8')).toBe(GYP)
  })

  it('refuses to place a file that is not an ELF binary, and places nothing', () => {
    const built = path.join(work, 'better_sqlite3.node')
    fs.writeFileSync(built, 'not a binary')
    const driver = path.join(work, 'staged')
    expect(() => placeDriver(built, driver)).toThrow(/not an ELF file/)
    expect(fs.existsSync(path.join(driver, 'build', 'Release', 'better_sqlite3.node'))).toBe(false)
  })

  it('refuses a driver that needs a glibc above the floor, and places nothing', () => {
    // The repo's own Node build of better-sqlite3 needs GLIBC_2.34: exactly the file the floor exists to refuse.
    const nodeBuild = path.join(
      path.dirname(createRequire(import.meta.url).resolve('better-sqlite3/package.json')),
      'build',
      'Release',
      'better_sqlite3.node',
    )
    if (!fs.existsSync(nodeBuild)) return // a checkout without its dependencies installed
    const driver = path.join(work, 'staged')
    expect(() => placeDriver(nodeBuild, driver)).toThrow(/needs GLIBC_2\.\d+[^;]*above 2\.25/)
    expect(fs.existsSync(path.join(driver, 'build', 'Release', 'better_sqlite3.node'))).toBe(false)
  })
})

describe('docker-test.sh keeps the Docker socket out of the containers that run the build', () => {
  const script = fs.readFileSync(path.join(here, 'linux', 'docker-test.sh'), 'utf8')

  it('mounts the host Docker socket into no container', () => {
    expect(script).not.toContain('/var/run/docker.sock')
  })

  it('installs no Docker client in the containers (nothing there could start a container)', () => {
    expect(script).not.toMatch(/\bdocker\.io\b/)
  })

  it('hands the volume root to the builder, which writes the driver source into it', () => {
    expect(script).toMatch(/^\s+chown builder \/work$/m)
  })

  it('builds the driver in its own step, from the build script the package container wrote', () => {
    expect(script).toContain('node desktop/linuxDriver.mjs prepare /work')
    expect(script).toContain('bash /work/driver-build.sh')
    expect(script).toContain(
      'AGENT_BOARD_LINUX_DRIVER=/work/better-sqlite3/build/Release/better_sqlite3.node',
    )
  })
})

// The retry of a packaging step (ci.yml's desktop-linux build, release.yml's Linux build) must catch the network
// failures the download tools print, and must not retry a 404: the greps are read from the workflows themselves.
describe('the retry of the Linux packaging steps catches the network failures and nothing else', () => {
  const workflows = ['ci.yml', 'release.yml'].map((name) =>
    fs.readFileSync(path.join(here, '..', '.github', 'workflows', name), 'utf8'),
  )
  const patterns = workflows.map((text) => {
    // The Linux packaging step's grep: the one that also names curl's name-resolution failure (the Windows job has no curl).
    const line = text.split('\n').find((l) => l.includes('grep -Eqi') && l.includes('Could not resolve host'))
    const match = line ? /grep -Eqi '([^']*)'/.exec(line) : null
    if (!match) throw new Error('no packaging retry grep found')
    return new RegExp(match[1], 'i')
  })
  const transient = [
    'curl: (6) Could not resolve host: quay.io',
    'curl: (28) Operation timed out after 300000 milliseconds',
    'Error response from daemon: Get "https://quay.io/v2/": net/http: TLS handshake timeout',
    'Response code 503 (Service Unavailable)',
    'Response code 429 (Too Many Requests)',
    'npm ERR! code E503',
    'Error: read ECONNRESET',
  ]
  for (const [i, pattern] of patterns.entries())
    it(`matches every transient sample (workflow ${i + 1})`, () => {
      for (const sample of transient) expect(pattern.test(sample), sample).toBe(true)
    })
  for (const [i, pattern] of patterns.entries())
    it(`does not retry a 404 (workflow ${i + 1})`, () => {
      for (const sample of [
        'curl: (22) The requested URL returned error: 404',
        'Response code 404 (Not Found)',
        'npm ERR! code E404',
      ])
        expect(pattern.test(sample), sample).toBe(false)
    })
})
