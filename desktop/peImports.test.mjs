import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ALLOWED_DLLS, peImportedDlls, peImportProblems } from './peImports.mjs'

/**
 * A minimal PE32+ image with one import table, naming `dlls` in order: what a Windows native module carries.
 * The import table sits in one section at RVA 0x1000, raw offset 0x200.
 * @param {string[]} dlls
 * @returns {Buffer}
 */
function peWithImports(dlls) {
  const pe = 0x40
  const optional = pe + 24
  const optionalSize = 240
  const sectionAt = optional + optionalSize
  const raw = 0x200
  const size = 0x400
  const buf = Buffer.alloc(raw + size)
  buf.write('MZ', 0, 'latin1')
  buf.writeUInt32LE(pe, 0x3c)
  buf.write('PE\0\0', pe, 'latin1')
  buf.writeUInt16LE(1, pe + 6) // one section
  buf.writeUInt16LE(optionalSize, pe + 20)
  buf.writeUInt16LE(0x20b, optional) // PE32+
  // Data directory 1, the import table: its RVA and size.
  buf.writeUInt32LE(0x1000, optional + 112 + 8)
  buf.writeUInt32LE(20 * (dlls.length + 1), optional + 112 + 12)
  buf.write('.idata', sectionAt, 'latin1')
  buf.writeUInt32LE(size, sectionAt + 8)
  buf.writeUInt32LE(0x1000, sectionAt + 12)
  buf.writeUInt32LE(size, sectionAt + 16)
  buf.writeUInt32LE(raw, sectionAt + 20)
  // Descriptors, then the zero descriptor, then the names.
  let nameAt = 20 * (dlls.length + 1)
  dlls.forEach((dll, i) => {
    buf.writeUInt32LE(0x1000 + nameAt, raw + i * 20 + 12)
    buf.write(`${dll}\0`, raw + nameAt, 'latin1')
    nameAt += dll.length + 1
  })
  return buf
}

describe('the DLL imports of a Windows native module (peImports.mjs)', () => {
  it('reads each imported DLL name from the import table, in order', () => {
    expect(peImportedDlls(peWithImports(['KERNEL32.dll', 'VCRUNTIME140.dll']))).toEqual([
      'KERNEL32.dll',
      'VCRUNTIME140.dll',
    ])
  })

  it('reads nothing from an import table that names no DLL', () => {
    expect(peImportedDlls(peWithImports([]))).toEqual([])
  })

  it('refuses a file that is not a PE image, saying so', () => {
    expect(() => peImportedDlls(Buffer.from('not a native module at all, just text'))).toThrow(
      /not a PE file/,
    )
  })

  it('allows the Windows runtime the app ships with, and flags a DLL outside it', () => {
    expect(ALLOWED_DLLS.some((re) => re.test('KERNEL32.dll'))).toBe(true)
    for (const dll of ['VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'MSVCP140.dll', 'ucrtbase.dll']) {
      expect(
        ALLOWED_DLLS.some((re) => re.test(dll)),
        dll,
      ).toBe(true)
    }
    expect(ALLOWED_DLLS.some((re) => re.test('api-ms-win-crt-runtime-l1-1-0.dll'))).toBe(true)
    expect(ALLOWED_DLLS.some((re) => re.test('bcrypt.dll'))).toBe(false)
    expect(ALLOWED_DLLS.some((re) => re.test('api-ms-win-core-synch-l1-2-0.dll'))).toBe(false)
  })
})

describe('the Windows import check of a packed folder (peImportProblems)', () => {
  /** @type {string} */
  let dir

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-check-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('passes a native module that imports only the allowed DLLs', () => {
    fs.mkdirSync(path.join(dir, 'board', 'Release'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'board', 'Release', 'better_sqlite3.node'),
      peWithImports(['KERNEL32.dll']),
    )
    expect(peImportProblems(dir)).toEqual([])
  })

  it('reports a native module that imports a DLL the app does not ship with, by its place in the folder', () => {
    fs.mkdirSync(path.join(dir, 'board'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'board', 'x.node'), peWithImports(['KERNEL32.dll', 'bcrypt.dll']))
    expect(peImportProblems(dir)).toEqual([
      path.join('board', 'x.node') + ' imports bcrypt.dll, which is not in the allowed list',
    ])
  })

  it('fails a folder with no native module, so the check cannot pass an empty build', () => {
    fs.writeFileSync(path.join(dir, 'readme.txt'), 'nothing here')
    expect(peImportProblems(dir)).toEqual([expect.stringContaining('no native module (.node)')])
  })

  it('reports a .node file that is not a PE image as a problem, not as a pass', () => {
    fs.writeFileSync(path.join(dir, 'odd.node'), 'text, not a PE image')
    expect(peImportProblems(dir)).toEqual([expect.stringContaining('odd.node: not a PE file')])
  })
})
