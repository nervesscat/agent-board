import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkFloor, importedGlibcSymbols, importedLibstdcxxSymbols, objdumpDynamic } from './glibcFloor.mjs'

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
