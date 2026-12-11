#!/usr/bin/env node
// The glibc floor of the Linux packages: no ELF file in the packaged app may need a glibc symbol version
// above GLIBC_FLOOR. The floor is the newest version Electron's own binaries use for this app's Electron
// version (measured with `objdump -T`: the electron binary needs 2.25, its shared libraries 2.17), so the
// app starts on any system that Electron itself starts on. A native module built against a newer glibc
// (the GLIBC_2.33 error of Ubuntu 20.04) fails here, in CI, before a release is published.
//
//   node desktop/glibcFloor.mjs <path>...   # a folder is scanned as a tree; a package (.AppImage, .deb,
//                                           # .rpm, .pacman) is unpacked first. Exit 1 on any offender,
//                                           # or when nothing ELF was found (a check that checks nothing).
//
// Needs binutils' objdump, and for the packages dpkg-deb, rpm2cpio + cpio, bsdtar or the AppImage itself.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The newest glibc symbol version a packaged ELF file may need (see above). */
export const GLIBC_FLOOR = '2.25'
/**
 * The newest libstdc++ symbol version (GLIBCXX) the packed driver may need: Ubuntu 20.04's libstdc++6 stops at
 * GLIBCXX_3.4.28, and the app's C++ runtime comes from the distribution, not from the package.
 */
export const LIBSTDCXX_CEILING = '3.4.28'

/** @param {string} a @param {string} b the sign of a - b, comparing dotted numbers part by part */
export function compareVersions(a, b) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/**
 * The glibc symbols an ELF file imports, from the text of `objdump -T`: its undefined dynamic symbols
 * with their version, e.g. `(GLIBC_2.28) fcntl64`. Defined symbols and other versions are not imports.
 * @param {string} objdumpOutput
 * @returns {{ symbol: string, version: string }[]}
 */
export function importedGlibcSymbols(objdumpOutput) {
  const found = []
  for (const line of objdumpOutput.split('\n')) {
    if (!line.includes('*UND*')) continue
    const m = /\(?GLIBC_(\d+(?:\.\d+)*)\)?\s+(\S+)\s*$/.exec(line)
    if (m) found.push({ symbol: m[2], version: m[1] })
  }
  return found
}

/**
 * The libstdc++ symbols an ELF file imports, from the text of `objdump -T`: the same lines as importedGlibcSymbols.
 * @param {string} objdumpOutput
 * @returns {{ symbol: string, version: string }[]}
 */
export function importedLibstdcxxSymbols(objdumpOutput) {
  const found = []
  for (const line of objdumpOutput.split('\n')) {
    if (!line.includes('*UND*')) continue
    const m = /\(?GLIBCXX_(\d+(?:\.\d+)*)\)?\s+(\S+)\s*$/.exec(line)
    if (m) found.push({ symbol: m[2], version: m[1] })
  }
  return found
}

/** @param {string} file @returns {boolean} whether the file starts with the ELF magic */
export function isElf(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4)
    return fs.readSync(fd, head, 0, 4, 0) === 4 && head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** @param {string} link @returns {boolean} whether a link leads to a folder; a loop, a broken or unreadable link does not */
function linkTargetIsDir(link) {
  try {
    return fs.statSync(link).isDirectory()
  } catch {
    return false
  }
}

/**
 * Every ELF file under a folder. Symbolic links to folders are followed, each real folder once, so a native
 * module reached through a link is checked too; links to files are skipped, as their targets are scanned where they are.
 * @param {string} root
 * @returns {string[]}
 */
export function elfFilesUnder(root) {
  const files = []
  const seen = new Set()
  const rootReal = fs.realpathSync(root)
  // Inside the tree: a link whose target is outside the scanned folder names a host folder, not part of the build.
  const inside = (/** @type {string} */ full) => {
    const target = fs.realpathSync(full)
    return target === rootReal || target.startsWith(rootReal + path.sep)
  }
  const walk = (/** @type {string} */ dir) => {
    const real = fs.realpathSync(dir)
    if (seen.has(real)) return
    seen.add(real)
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const linkedDir = entry.isSymbolicLink() && linkTargetIsDir(full) && inside(full)
      if (entry.isDirectory() || linkedDir) walk(full)
      else if (entry.isFile() && isElf(full)) files.push(full)
    }
  }
  if (fs.statSync(root).isDirectory()) walk(root)
  else if (isElf(root)) files.push(root)
  return files
}

/** @param {string} file @returns {string} `objdump -T` of the file */
export function objdumpDynamic(file) {
  try {
    return execFileSync('objdump', ['-T', file], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT')
      throw new Error('objdump is needed to check the glibc floor: install binutils (apt install binutils)')
    // A static binary (a Go or busybox build, say) has no dynamic symbols and so imports no glibc symbol: that is a
    // file with nothing to check against the floor, not a failure to check it.
    if (/not a dynamic object/.test(String(/** @type {{ stderr?: unknown }} */ (err).stderr ?? ''))) return ''
    throw err
  }
}

/** A Linux package the floor check reads, by its file name. */
/** The Linux packages the floor reads, by name: the same four the release publishes and the updater is offered. */
export const PACKAGE = /\.(AppImage|deb|rpm|pacman)$/i

/**
 * Checks the ELF files under each path against the GLIBC floor and the GLIBCXX ceiling.
 * @param {string[]} paths folders (scanned as trees) or files
 * @param {{ floor?: string, ceiling?: string, objdump?: (file: string) => string }} [options]
 * @returns {{ checked: string[], offenders: { file: string, lib: 'GLIBC' | 'GLIBCXX', symbol: string, version: string, limit: string }[] }}
 */
export function checkFloor(
  paths,
  { floor = GLIBC_FLOOR, ceiling = LIBSTDCXX_CEILING, objdump = objdumpDynamic } = {},
) {
  const checked = []
  /** @type {{ file: string, lib: 'GLIBC' | 'GLIBCXX', symbol: string, version: string, limit: string }[]} */
  const offenders = []
  for (const p of paths)
    for (const file of elfFilesUnder(p)) {
      checked.push(file)
      const dump = objdump(file)
      for (const imp of importedGlibcSymbols(dump))
        if (compareVersions(imp.version, floor) > 0)
          offenders.push({ file, lib: 'GLIBC', symbol: imp.symbol, version: imp.version, limit: floor })
      for (const imp of importedLibstdcxxSymbols(dump))
        if (compareVersions(imp.version, ceiling) > 0)
          offenders.push({ file, lib: 'GLIBCXX', symbol: imp.symbol, version: imp.version, limit: ceiling })
    }
  return { checked, offenders }
}

/**
 * Unpacks a Linux package into `dest` and returns the folder to scan. Each format is read by the tool that
 * the release workflow installs for it.
 * @param {string} file
 * @param {string} dest an empty folder
 * @returns {string}
 */
export function unpackPackage(file, dest) {
  // The tools below run in `dest`, so the package's path has to be absolute before they see it.
  file = path.resolve(file)
  const name = path.basename(file)
  const run = (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {string} */ cwd) => {
    const res = spawnSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    if (res.status !== 0)
      throw new Error(`${command} failed on ${name}: ${res.stderr || res.stdout || res.error}`)
  }
  if (/\.deb$/i.test(name)) run('dpkg-deb', ['-x', file, dest], dest)
  else if (/\.rpm$/i.test(name)) {
    const cpio = spawnSync('sh', ['-c', 'rpm2cpio "$1" | cpio -idm --quiet', 'sh', file], {
      cwd: dest,
      encoding: 'utf8',
    })
    if (cpio.status !== 0) throw new Error(`rpm2cpio | cpio failed on ${name}: ${cpio.stderr}`)
  } else if (/\.pacman$/i.test(name)) run('bsdtar', ['-xf', file, '-C', dest], dest)
  else if (/\.appimage$/i.test(name)) {
    // An AppImage unpacks itself with --appimage-extract (no FUSE needed) into squashfs-root.
    const copy = path.join(dest, 'app.AppImage')
    fs.copyFileSync(file, copy)
    fs.chmodSync(copy, 0o755)
    run(copy, ['--appimage-extract'], dest)
    return path.join(dest, 'squashfs-root')
  } else throw new Error(`not a Linux package: ${name}`)
  return dest
}

/**
 * The one line that says why a package could not be unpacked: the tool's reason on one line, and the TMPDIR fix when a
 * noexec temporary folder is the cause (an AppImage runs from there).
 * @param {string} label the package as it is named
 * @param {unknown} err
 * @returns {string}
 */
export function unpackProblem(label, err) {
  const raw = err instanceof Error ? err.message : String(err)
  const detail = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('; ')
  const hint = /EACCES|Permission denied/.test(detail)
    ? ' (an AppImage runs from the temporary folder: if that folder is mounted noexec, set TMPDIR to one that can run programs)'
    : ''
  return `${label} could not be unpacked to check it: ${detail}${hint}`
}

/**
 * The floor of one build as it ships: the unpacked app (`linux-unpacked`) and every Linux package in `dir`
 * (desktop/dist). Run by desktop/package.mjs after it packs them, so every way of building the packages
 * (a checkout, CI, the release, docker-test.sh) is held to it. Fails closed: a package or folder with no ELF
 * file is a problem, not a pass, and so is a `dir` with nothing to check.
 * @param {string} dir
 * @param {{ objdump?: (file: string) => string }} [options]
 * @returns {string[]} one line per problem; empty when the floor holds
 */
export function packageFloorProblems(dir, { objdump = objdumpDynamic } = {}) {
  /** @type {{ label: string, path: string }[]} */
  const targets = []
  const unpacked = path.join(dir, 'linux-unpacked')
  if (fs.existsSync(unpacked)) targets.push({ label: 'linux-unpacked', path: unpacked })
  for (const name of fs.readdirSync(dir).sort())
    if (PACKAGE.test(name)) targets.push({ label: name, path: path.join(dir, name) })
  if (targets.length === 0)
    return [`no Linux package or unpacked app in ${dir}, so the glibc floor was not checked`]
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-floor-'))
  const problems = []
  try {
    for (const [i, target] of targets.entries()) {
      let scan = target.path
      // An AppImage starts with its own ELF runtime, which the unpacked tree does not contain: it is checked as a file.
      if (/\.appimage$/i.test(target.label)) {
        const runtime = checkFloor([target.path], { objdump })
        for (const o of runtime.offenders)
          problems.push(`${target.label} runtime needs ${o.lib}_${o.version} (${o.symbol}), above ${o.limit}`)
      }
      if (PACKAGE.test(target.label)) {
        const dest = path.join(tmp, `${i}-${target.label}`)
        fs.mkdirSync(dest)
        try {
          scan = unpackPackage(target.path, dest)
        } catch (err) {
          problems.push(unpackProblem(target.label, err))
          continue
        }
      }
      const { checked, offenders } = checkFloor([scan], { objdump })
      if (checked.length === 0) problems.push(`no ELF file found in ${target.label}, so nothing was checked`)
      for (const o of offenders) {
        // A file unpacked from a package is named by where it sits in that package.
        const shown = o.file.startsWith(scan) ? path.join(target.label, path.relative(scan, o.file)) : o.file
        problems.push(`${shown} needs ${o.lib}_${o.version} (${o.symbol}), above ${o.limit}`)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  return problems
}

// The command line.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.error('usage: node desktop/glibcFloor.mjs <folder | package>...')
    process.exit(2)
  }
  const scan = []
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-glibc-'))
  try {
    let unpackFailed = false
    for (const [i, arg] of args.entries()) {
      if (PACKAGE.test(arg) && !fs.existsSync(arg)) {
        console.error(`glibc floor ${GLIBC_FLOOR}: ${arg} does not exist, so nothing was checked`)
        unpackFailed = true
        continue
      }
      if (PACKAGE.test(arg)) {
        // An AppImage is an ELF file too: its runtime (before the unpacked tree) is checked as a file of its own.
        if (/\.appimage$/i.test(arg)) scan.push({ label: `${arg} (its runtime)`, path: path.resolve(arg) })
        const dest = path.join(tmp, `${i}-${path.basename(arg)}`)
        fs.mkdirSync(dest)
        try {
          scan.push({ label: arg, path: unpackPackage(path.resolve(arg), dest) })
        } catch (err) {
          // A package that will not unpack is a failure to check it: said in one line, and the command fails.
          console.error(`glibc floor ${GLIBC_FLOOR}: ${unpackProblem(arg, err)}`)
          unpackFailed = true
        }
      } else scan.push({ label: arg, path: arg })
    }
    let bad = unpackFailed
    let total = 0
    for (const s of scan) {
      const { checked, offenders } = checkFloor([s.path])
      total += checked.length
      if (checked.length === 0) {
        console.error(`glibc floor ${GLIBC_FLOOR}: no ELF file found in ${s.label}, so nothing was checked`)
        bad = true
      }
      for (const o of offenders) {
        console.error(
          `glibc floor ${GLIBC_FLOOR}: ${o.file} needs ${o.lib}_${o.version} (${o.symbol}), above ${o.limit}`,
        )
        bad = true
      }
      console.log(
        `glibc floor ${GLIBC_FLOOR}: ${checked.length} ELF file(s) in ${s.label}, ${offenders.length} above it`,
      )
    }
    if (total === 0) bad = true
    process.exitCode = bad ? 1 : 0
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
