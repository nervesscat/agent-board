import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  checkFloor,
  elfFilesUnder,
  importedGlibcSymbols,
  importedLibstdcxxSymbols,
  objdumpDynamic,
  unpackPackage,
} from './glibcFloor.mjs'

// objdump -T prints the version of an undefined symbol in parentheses (binutils 2.35 and later) or without them
// (binutils 2.34, Ubuntu 20.04's). Both must be read, or the floor passes every file on that build host.
describe('the floor reads objdump -T from every binutils the build host may have', () => {
  it('reads a glibc import whose version is in parentheses', () => {
    expect(importedGlibcSymbols('0000  DF *UND*  0000 (GLIBC_2.34) pthread_once')).toEqual([
      { symbol: 'pthread_once', version: '2.34' },
    ])
  })

  it('reads a glibc import whose version is printed without parentheses', () => {
    expect(importedGlibcSymbols('0000  DF *UND*  0000 GLIBC_2.34 pthread_once')).toEqual([
      { symbol: 'pthread_once', version: '2.34' },
    ])
  })

  it('reads a libstdc++ import in both forms too', () => {
    expect(importedLibstdcxxSymbols('0000  DF *UND*  0000 GLIBCXX_3.4.29 _ZSt28x')).toEqual([
      { symbol: '_ZSt28x', version: '3.4.29' },
    ])
    expect(importedLibstdcxxSymbols('0000  DF *UND*  0000 (GLIBCXX_3.4.29) _ZSt28x')).toEqual([
      { symbol: '_ZSt28x', version: '3.4.29' },
    ])
  })
})

describe('a static binary, which objdump -T refuses as not dynamic, has no imports to check', () => {
  it('reads it as no imports, and still counts it as an ELF file', () => {
    const cc = spawnSync('gcc', ['--version'])
    if (cc.status !== 0) return // no C compiler here: the CI job that runs this has one
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-elf-'))
    try {
      const src = path.join(dir, 'main.c')
      const file = path.join(dir, 'static')
      fs.writeFileSync(src, 'int main(void) { return 0; }\n')
      const built = spawnSync('gcc', ['-static', '-o', file, src])
      if (built.status !== 0) return
      expect(objdumpDynamic(file)).toBe('')
      const { checked, offenders } = checkFloor([file])
      expect(checked).toEqual([file])
      expect(offenders).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the floor check stays inside the tree it scans', () => {
  it('does not follow a folder link that leads out of the tree, and does follow one that stays inside', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-links-'))
    try {
      const tree = path.join(base, 'tree')
      const outside = path.join(base, 'outside')
      fs.mkdirSync(path.join(tree, 'inner'), { recursive: true })
      fs.mkdirSync(outside)
      fs.writeFileSync(
        path.join(outside, 'host.node'),
        Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]),
      )
      fs.writeFileSync(
        path.join(tree, 'inner', 'own.node'),
        Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]),
      )
      fs.symlinkSync(outside, path.join(tree, 'to-host'))
      fs.symlinkSync(path.join(tree, 'inner'), path.join(tree, 'to-inner'))
      const found = elfFilesUnder(tree)
        .map((f) => path.relative(tree, f))
        .sort()
      expect(found).toEqual([path.join('inner', 'own.node')])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})

describe('a package whose extension is upper case is unpacked as any other', () => {
  it('unpacks a real .deb named in capitals', () => {
    if (spawnSync('dpkg-deb', ['--version']).status !== 0) return
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-upper-'))
    try {
      const tree = path.join(base, 'pkg')
      fs.mkdirSync(path.join(tree, 'DEBIAN'), { recursive: true })
      fs.mkdirSync(path.join(tree, 'usr', 'lib'), { recursive: true })
      fs.writeFileSync(
        path.join(tree, 'DEBIAN', 'control'),
        'Package: upper\nVersion: 1.0\nArchitecture: amd64\nMaintainer: t <t@example.invalid>\nDescription: upper\n',
      )
      fs.writeFileSync(
        path.join(tree, 'usr', 'lib', 'x.node'),
        Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]),
      )
      const deb = path.join(base, 'UPPER_1.0_AMD64.DEB')
      spawnSync('dpkg-deb', ['--build', tree, deb])
      const dest = path.join(base, 'out')
      fs.mkdirSync(dest)
      const folder = unpackPackage(deb, dest)
      expect(fs.existsSync(path.join(folder, 'usr', 'lib', 'x.node'))).toBe(true)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})
