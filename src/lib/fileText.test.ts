import { describe, expect, it } from 'vitest'

import { textOf } from './fileText'

const bytes = (b: Buffer) => new Uint8Array(b).buffer

describe('textOf', () => {
  it('reads UTF-8, without its mark', () => {
    expect(textOf(bytes(Buffer.from('\uFEFFGrün, 5 €')))).toBe('Grün, 5 €')
    expect(textOf(bytes(Buffer.from('')))).toBe('')
  })

  it('reads the UTF-16 PowerShell writes', () => {
    expect(textOf(bytes(Buffer.from('\uFEFFGrün, 5 €', 'utf16le')))).toBe('Grün, 5 €')
    expect(textOf(bytes(Buffer.from('\uFEFFGrün, 5 €', 'utf16le').swap16()))).toBe('Grün, 5 €')
  })

  it('reads a table saved in the one-byte Windows encoding', () => {
    expect(textOf(bytes(Buffer.from([0x47, 0x72, 0xfc, 0x6e, 0x3b, 0x35, 0x20, 0x80])))).toBe('Grün;5 €')
  })
})
