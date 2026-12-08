// The board's SQLite driver under Node (better-sqlite3's prebuilt binary, which `pnpm install` downloads from
// GitHub for the Node version in use) is built on a newer glibc than some Linux systems have: on Ubuntu 20.04
// (glibc 2.31) the Node 26 build needs GLIBC_2.34, and the server then stops with the loader's bare line. This
// checks the driver before the board starts, and says in plain words what the person can do.
import { spawnSync } from 'node:child_process'

/**
 * The glibc version the loader's error names, when the error is that one; null for any other failure.
 * @param {string} text the process's error output
 * @returns {string | null}
 */
export function missingGlibcVersion(text) {
  const m = /GLIBC_(\d+(?:\.\d+)*)['’]? not found/.exec(text)
  return m ? m[1] : null
}

/**
 * The plain-words message for a driver that needs a newer glibc than this system has, or null.
 * @param {{ stderr: string, nodeVersion: string, systemGlibc: string }} o
 * @returns {string | null}
 */
export function nativeProblemMessage({ stderr, nodeVersion, systemGlibc }) {
  const needed = missingGlibcVersion(stderr)
  if (!needed) return null
  return [
    `The board cannot start: its SQLite driver (better-sqlite3 for Node ${nodeVersion}) needs a newer glibc than ${needed}`,
    `and this system has glibc ${systemGlibc}.`,
    'Either run the board on a newer Linux (Ubuntu 22.04 has glibc 2.35), or build the driver on this machine',
    'for this Node, which needs python3, make and a C++ compiler:',
    '  npm_config_build_from_source=true pnpm rebuild better-sqlite3',
    'and then start the board again.',
  ].join('\n')
}

/** This system's glibc, as Node's process report names it; 'unknown' when it does not say. */
export function systemGlibc() {
  try {
    const report = process.report?.getReport()
    const header = report && typeof report === 'object' && 'header' in report ? report.header : undefined
    const version =
      header && typeof header === 'object' && 'glibcVersionRuntime' in header
        ? header.glibcVersionRuntime
        : undefined
    return typeof version === 'string' && version !== '' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * What the check runs under Node. better-sqlite3 loads its native addon in the Database constructor, not when the
 * module is required, so a plain require would pass a driver that cannot load.
 */
export const DRIVER_PROBE = "new (require('better-sqlite3'))(':memory:')"

/**
 * Loads better-sqlite3 under this Node, in `cwd` (the board's checkout), on Linux only. Any other failure is left to
 * the board's own start, as before.
 * @param {string} cwd
 * @returns {string | null} the message to stop with, or null when the driver loads (or the check does not apply)
 */
export function nodeNativeProblem(cwd, probe = DRIVER_PROBE) {
  if (process.platform !== 'linux') return null
  const res = spawnSync(process.execPath, ['-e', probe], { cwd, encoding: 'utf8' })
  if (res.status === 0) return null
  return nativeProblemMessage({
    stderr: `${res.stderr ?? ''}`,
    nodeVersion: process.version,
    systemGlibc: systemGlibc(),
  })
}
