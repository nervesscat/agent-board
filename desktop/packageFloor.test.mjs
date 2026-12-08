import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { packageFloorProblems } from './glibcFloor.mjs'

// The same `objdump -T` line shape the floor reads: an undefined symbol from a glibc version.
const ABOVE = `
0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.34) pthread_once
`
const UNDER = `
0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.14) memcpy
`

describe('the floor of a build as it ships (packageFloorProblems, run by desktop/package.mjs)', () => {
  /** @type {string} */
  let dir

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-build-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Writes a file that starts with the ELF magic, under `dir`, and returns its path. */
  /** @param {string} rel @returns {string} */
  const elf = (rel) => {
    const file = path.join(dir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]))
    return file
  }

  /** objdump stands in for binutils: each file gets the text given for its name. */
  /** @param {Record<string, string>} texts @returns {(file: string) => string} */
  const objdumpFor = (texts) => (file) => {
    const key = Object.keys(texts).find((k) => file.endsWith(k))
    if (!key) throw new Error(`no fake objdump text for ${file}`)
    return texts[key]
  }

  it('reports a native module of the unpacked app that needs a glibc above the floor, by its place in the folder', () => {
    elf('linux-unpacked/resources/board/better_sqlite3.node')
    const problems = packageFloorProblems(dir, {
      objdump: objdumpFor({ 'better_sqlite3.node': ABOVE }),
    })
    expect(problems).toEqual([
      expect.stringContaining(
        'linux-unpacked/resources/board/better_sqlite3.node needs GLIBC_2.34 (pthread_once), above 2.25',
      ),
    ])
  })

  it('passes a folder whose ELF files all need glibc at or below the floor', () => {
    elf('linux-unpacked/agent-board')
    expect(packageFloorProblems(dir, { objdump: objdumpFor({ 'agent-board': UNDER }) })).toEqual([])
  })

  it('fails a build with nothing to check: no unpacked app and no package', () => {
    expect(packageFloorProblems(dir)).toEqual([expect.stringContaining('no Linux package or unpacked app')])
  })

  it('fails an unpacked app with no ELF file in it, rather than passing it unchecked', () => {
    fs.mkdirSync(path.join(dir, 'linux-unpacked'))
    fs.writeFileSync(path.join(dir, 'linux-unpacked', 'readme.txt'), 'no binaries')
    expect(packageFloorProblems(dir)).toEqual(['no ELF file found in linux-unpacked, so nothing was checked'])
  })

  it('reports a package it cannot unpack as a problem of its own, instead of throwing past the other packages', () => {
    fs.writeFileSync(path.join(dir, 'agent-board_1.0.0_amd64.deb'), 'not a package')
    const problems = packageFloorProblems(dir)
    expect(problems).toEqual([expect.stringContaining('agent-board_1.0.0_amd64.deb could not be unpacked')])
  })

  it('checks each Linux package of the folder and ignores the other files', () => {
    fs.writeFileSync(path.join(dir, 'latest-linux.yml'), 'files: []')
    fs.writeFileSync(path.join(dir, 'agent-board-setup-1.0.0.exe'), 'windows')
    elf('linux-unpacked/agent-board')
    expect(packageFloorProblems(dir, { objdump: objdumpFor({ 'agent-board': UNDER }) })).toEqual([])
  })
})

// dpkg-deb is on every Linux CI runner; a machine without it skips this one test rather than passing it unchecked.
const hasDpkgDeb = spawnSync('dpkg-deb', ['--version']).status === 0

describe('a package named by a relative path (the unpack tools run in their own folder)', () => {
  it.skipIf(!hasDpkgDeb)(
    'unpacks a real .deb given relative to the working folder, and checks the ELF files inside it',
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-relative-'))
      try {
        const tree = path.join(root, 'pkg')
        fs.mkdirSync(path.join(tree, 'DEBIAN'), { recursive: true })
        fs.mkdirSync(path.join(tree, 'usr', 'lib'), { recursive: true })
        fs.writeFileSync(
          path.join(tree, 'DEBIAN', 'control'),
          'Package: floortest\nVersion: 1.0\nArchitecture: amd64\nMaintainer: test <test@example.invalid>\nDescription: floor test\n',
        )
        fs.writeFileSync(
          path.join(tree, 'usr', 'lib', 'driver.node'),
          Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]),
        )
        const dist = path.join(root, 'dist')
        fs.mkdirSync(dist)
        execFileSync('dpkg-deb', ['--build', tree, path.join(dist, 'floortest_1.0_amd64.deb')], {
          stdio: 'ignore',
        })
        const relative = path.relative(process.cwd(), dist)
        expect(path.isAbsolute(relative)).toBe(false)
        const problems = packageFloorProblems(relative, { objdump: () => ABOVE })
        expect(problems).toEqual([
          expect.stringContaining(
            'floortest_1.0_amd64.deb/usr/lib/driver.node needs GLIBC_2.34 (pthread_once), above 2.25',
          ),
        ])
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    },
  )
})

describe('an AppImage is checked as a file too: its runtime is an ELF file of its own', () => {
  it('reports a runtime that needs a glibc above the floor, even when the AppImage cannot be unpacked', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-appimage-'))
    try {
      fs.writeFileSync(
        path.join(dir, 'agent-board-0.0.1-x86_64.AppImage'),
        Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]),
      )
      const problems = packageFloorProblems(dir, { objdump: () => ABOVE })
      expect(problems).toContainEqual(
        expect.stringContaining(
          'agent-board-0.0.1-x86_64.AppImage runtime needs GLIBC_2.34 (pthread_once), above 2.25',
        ),
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('an unpack failure says what to do when the temporary folder refuses to run an AppImage', () => {
  it('names TMPDIR in the problem when the unpack is refused with a permission error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-noexec-'))
    try {
      fs.writeFileSync(path.join(dir, 'x-1.0-x86_64.AppImage'), 'not runnable')
      const problems = packageFloorProblems(dir, { objdump: () => UNDER })
      expect(
        problems.some(
          (p) =>
            p.includes('could not be unpacked') &&
            p.includes('TMPDIR') === /EACCES|Permission denied/.test(p),
        ),
      ).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
