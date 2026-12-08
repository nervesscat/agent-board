import { describe, expect, it } from 'vitest'

import { importedGlibcSymbols, importedLibstdcxxSymbols } from './glibcFloor.mjs'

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
