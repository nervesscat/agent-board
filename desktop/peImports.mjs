// The Windows counterpart of glibcFloor.mjs: the DLLs a native module (a .node or .dll file) imports, read from
// its PE import table, checked against the ones the packaged app may need. The Windows Electron prebuild of
// better-sqlite3 comes from GitHub, built on a runner of its own, like the Linux one that failed on Ubuntu
// 20.04: a newer build could import a DLL the app's Windows does not have (an API set of a newer Windows, or a
// runtime the app does not ship). Such a file stops the Windows package here, for a person to read.
import fs from 'node:fs'
import path from 'node:path'

/**
 * The DLLs a packaged native module may import. KERNEL32 is the Windows API every Windows the app runs on has
 * (the functions the pinned better-sqlite3 uses date from Windows 2000 and XP). The C runtime comes with
 * Electron (VCRUNTIME, MSVCP) or is the universal CRT (ucrtbase, api-ms-win-crt-*, Windows 10 and later).
 * Anything else is a new dependency on the system, and it is read before it ships.
 */
export const ALLOWED_DLLS = [
  /^KERNEL32\.dll$/i,
  /^(VCRUNTIME140|VCRUNTIME140_1|MSVCP140|ucrtbase)\.dll$/i,
  /^api-ms-win-crt-[a-z-]+-l1-1-0\.dll$/i,
]

/**
 * The DLL names a PE file imports (its import table: one entry per DLL, as written there).
 * @param {Buffer} buf the whole file
 * @returns {string[]} empty when the file imports nothing
 */
export function peImportedDlls(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) throw new Error('not a PE file: no MZ header')
  const pe = buf.readUInt32LE(0x3c)
  if (pe + 24 > buf.length || buf.toString('latin1', pe, pe + 4) !== 'PE\0\0')
    throw new Error('not a PE file: no PE signature')
  const sectionCount = buf.readUInt16LE(pe + 6)
  const optionalSize = buf.readUInt16LE(pe + 20)
  const optional = pe + 24
  const magic = buf.readUInt16LE(optional)
  if (magic !== 0x10b && magic !== 0x20b) throw new Error(`not a PE image: optional header magic ${magic}`)
  // The data directories start at 96 bytes into PE32's optional header and at 112 into PE32+'s; entry 1 is the import table.
  const importEntry = optional + (magic === 0x20b ? 112 : 96) + 8
  const importRva = buf.readUInt32LE(importEntry)
  if (importRva === 0) return []
  /** @type {{ va: number, size: number, raw: number }[]} */
  const sections = []
  for (let i = 0; i < sectionCount; i++) {
    const s = optional + optionalSize + i * 40
    sections.push({
      va: buf.readUInt32LE(s + 12),
      size: Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16)),
      raw: buf.readUInt32LE(s + 20),
    })
  }
  const offsetOf = (/** @type {number} */ rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + x.size)
    if (!s) throw new Error(`the import table points outside the sections (RVA 0x${rva.toString(16)})`)
    return rva - s.va + s.raw
  }
  const names = []
  // One 20-byte descriptor per DLL; the last one is all zeros. Its Name (offset 12) is the DLL's name's RVA.
  for (let at = offsetOf(importRva); ; at += 20) {
    if (at + 20 > buf.length) throw new Error('the import table runs past the end of the file')
    const nameRva = buf.readUInt32LE(at + 12)
    if (nameRva === 0) break
    const start = offsetOf(nameRva)
    const end = buf.indexOf(0, start)
    names.push(buf.toString('latin1', start, end === -1 ? buf.length : end))
  }
  return names
}

/**
 * The imports of each native module under `dir` that the allowlist does not cover. Fails closed: a `dir` with no
 * native module at all is a problem too, so a packaging step that lost its module cannot pass.
 * @param {string} dir a folder, scanned as a tree (symbolic links are not followed)
 * @param {RegExp[]} [allowed]
 * @returns {string[]} one line per problem; empty when every module imports only allowed DLLs
 */
export function peImportProblems(dir, allowed = ALLOWED_DLLS) {
  /** @type {string[]} */
  const modules = []
  const walk = (/** @type {string} */ folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && /\.node$/i.test(entry.name)) modules.push(full)
    }
  }
  walk(dir)
  if (modules.length === 0) return [`no native module (.node) under ${dir}, so the imports were not checked`]
  const problems = []
  for (const file of modules) {
    let dlls
    try {
      dlls = peImportedDlls(fs.readFileSync(file))
    } catch (err) {
      problems.push(`${path.relative(dir, file)}: ${err instanceof Error ? err.message : err}`)
      continue
    }
    for (const dll of dlls)
      if (!allowed.some((re) => re.test(dll)))
        problems.push(`${path.relative(dir, file)} imports ${dll}, which is not in the allowed list`)
  }
  return problems
}
