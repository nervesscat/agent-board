import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { BUILD_IMAGE, buildDriverInContainer, containerScript, patchSqliteForFloor } from './linuxDriver.mjs'

const GYP = `{
  'targets': [
    {
      'target_name': 'sqlite3',
      'type': 'static_library',
      'cflags': ['-std=c99', '-w'],
    },
  ],
}
`

describe('the Linux driver build', () => {
  let dir = ''

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-driver-test-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('builds the sqlite amalgamation without large-file mode, from a header included before it', () => {
    fs.mkdirSync(path.join(dir, 'deps'))
    fs.writeFileSync(path.join(dir, 'deps', 'sqlite3.gyp'), GYP)
    patchSqliteForFloor(dir)
    const gyp = fs.readFileSync(path.join(dir, 'deps', 'sqlite3.gyp'), 'utf8')
    expect(gyp).toContain("'cflags': ['-std=c99', '-w', '-include', '/work/deps/nolfs.h'],")
    const header = fs.readFileSync(path.join(dir, 'deps', 'nolfs.h'), 'utf8')
    expect(header).toContain('#undef _FILE_OFFSET_BITS')
    expect(header).toContain('#define SQLITE_DISABLE_LFS 1')
  })

  it('refuses to build when the sqlite line it patches is not there, rather than the unpatched source', () => {
    fs.mkdirSync(path.join(dir, 'deps'))
    fs.writeFileSync(path.join(dir, 'deps', 'sqlite3.gyp'), "{ 'cflags': ['-w'] }\n")
    expect(() => patchSqliteForFloor(dir)).toThrow(/no single/)
    expect(fs.existsSync(path.join(dir, 'deps', 'nolfs.h'))).toBe(false)
  })

  it('runs node-gyp for the given Electron version, after checking Node against its published hash', () => {
    const script = containerScript('42.11.18')
    expect(script).toContain('source /opt/rh/gcc-toolset-14/enable')
    expect(script).toContain('sha256sum -c -')
    expect(script).toContain('--runtime=electron --target=42.11.18 --arch=x64')
    expect(script).toContain('--dist-url=https://electronjs.org/headers')
  })

  it('pins the build image by digest', () => {
    expect(BUILD_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/)
  })

  it('says docker is needed when it is not there, and builds nothing', () => {
    const source = path.join(dir, 'source')
    const driver = path.join(dir, 'driver')
    fs.mkdirSync(path.join(source, 'deps'), { recursive: true })
    fs.mkdirSync(driver)
    fs.writeFileSync(path.join(source, 'deps', 'sqlite3.gyp'), GYP)
    expect(() =>
      buildDriverInContainer({
        source,
        driver,
        electronVersion: '42.11.18',
        docker: 'agent-board-no-such-docker',
      }),
    ).toThrow(/docker is needed to build the Linux driver/)
    expect(fs.existsSync(path.join(driver, 'build'))).toBe(false)
  })
})
