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
    expect(() => placeDriver(nodeBuild, driver)).toThrow(/needs GLIBC_2\.3\d[^;]*above 2\.25/)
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
