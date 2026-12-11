import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  checkFloor,
  compareVersions,
  elfFilesUnder,
  GLIBC_FLOOR,
  importedGlibcSymbols,
  importedLibstdcxxSymbols,
  isElf,
  LIBSTDCXX_CEILING,
  unpackPackage,
} from './glibcFloor.mjs'

// `objdump -T` lines as binutils prints them: defined symbols, and undefined ones with their version.
const OBJDUMP = `
better_sqlite3.node:     file format elf64-x86-64

DYNAMIC SYMBOL TABLE:
0000000000000000      DF *UND*	0000000000000000 (GLIBC_2.14) memcpy
0000000000000000      DF *UND*	0000000000000000 (GLIBC_2.2.5) pthread_create
0000000000000000      DF *UND*	0000000000000000 (GLIBC_2.28) fcntl64
0000000000000000      DF *UND*	0000000000000000 (GLIBCXX_3.4.21) foo
0000000000000000 g    DF .text	0000000000000000 (GLIBC_2.34) defined_here
`

describe('the glibc floor', () => {
  let dir = ''

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glibc-floor-test-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('is the newest version the Electron binary needs, 2.25', () => {
    expect(GLIBC_FLOOR).toBe('2.25')
  })

  it('compares dotted versions part by part', () => {
    expect(compareVersions('2.28', '2.25')).toBeGreaterThan(0)
    expect(compareVersions('2.25', '2.25')).toBe(0)
    expect(compareVersions('2.2.5', '2.14')).toBeLessThan(0)
    expect(compareVersions('2.34', '2.4')).toBeGreaterThan(0)
  })

  it('reads the glibc imports of objdump -T, not the defined symbols or other versions', () => {
    expect(importedGlibcSymbols(OBJDUMP)).toEqual([
      { symbol: 'memcpy', version: '2.14' },
      { symbol: 'pthread_create', version: '2.2.5' },
      { symbol: 'fcntl64', version: '2.28' },
    ])
  })

  it('reads the libstdc++ imports separately, against their own ceiling', () => {
    expect(importedLibstdcxxSymbols(OBJDUMP)).toEqual([{ symbol: 'foo', version: '3.4.21' }])
    expect(LIBSTDCXX_CEILING).toBe('3.4.28')
  })

  it("flags a libstdc++ symbol above Ubuntu 20.04's ceiling", () => {
    const file = path.join(dir, 'driver.node')
    fs.writeFileSync(file, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    const dump =
      '0000000000000000      DF *UND*\t0000000000000000 (GLIBCXX_3.4.29) _ZSt28__throw_bad_array_new_lengthv\n'
    const { offenders } = checkFloor([file], { objdump: () => dump })
    expect(offenders).toEqual([
      {
        file,
        lib: 'GLIBCXX',
        symbol: '_ZSt28__throw_bad_array_new_lengthv',
        version: '3.4.29',
        limit: '3.4.28',
      },
    ])
  })

  it('recognises ELF files by their magic and nothing else', () => {
    const elf = path.join(dir, 'a.node')
    const text = path.join(dir, 'b.txt')
    fs.writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]))
    fs.writeFileSync(text, 'not a binary')
    expect(isElf(elf)).toBe(true)
    expect(isElf(text)).toBe(false)
    expect(isElf(path.join(dir, 'missing'))).toBe(false)
    expect(elfFilesUnder(dir)).toEqual([elf])
  })

  it('reports each ELF file that imports a version above the floor, and counts the files it checked', () => {
    const fine = path.join(dir, 'nested', 'fine.so')
    const bad = path.join(dir, 'bad.node')
    fs.mkdirSync(path.dirname(fine))
    for (const f of [fine, bad]) fs.writeFileSync(f, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    const objdump = (/** @type {string} */ file) =>
      file === bad ? OBJDUMP : '0000000000000000      DF *UND*\t0000000000000000 (GLIBC_2.17) open64\n'
    const { checked, offenders } = checkFloor([dir], { floor: '2.25', objdump })
    expect(checked.sort()).toEqual([bad, fine].sort())
    expect(offenders).toEqual([
      { file: bad, lib: 'GLIBC', symbol: 'fcntl64', version: '2.28', limit: '2.25' },
    ])
  })

  it('finds nothing to check in a folder with no ELF file, so the command can refuse it', () => {
    fs.writeFileSync(path.join(dir, 'readme.txt'), 'text')
    expect(checkFloor([dir]).checked).toEqual([])
  })

  it('refuses a package it does not know how to unpack', () => {
    const file = path.join(dir, 'app.zip')
    fs.writeFileSync(file, 'x')
    expect(() => unpackPackage(file, dir)).toThrow(/not a Linux package/)
  })
})
