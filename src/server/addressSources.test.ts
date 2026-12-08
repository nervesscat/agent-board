import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// The guard for "the address agents are handed": the board's address comes from one place, `addressFor` in agents.ts
// (the tailnet origin when asked and served, else the board's own). A text or endpoint that builds the board's
// origin on its own, from `config.boardUrl` or from the served entrance, skips the choice and hands out the local
// address while a tailnet is served (the bug of ticket 1273). This test fails on any such line outside the files
// that own the choice, so the next setup text has to go through `addressFor`.

const SERVER = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(SERVER, '..')

/**
 * Whether the guard scans a file by its name: every script (.ts, .tsx, .mts, .js, .jsx, .mjs, .cjs) and declaration
 * file (.d.ts, .d.mts) under src, except a test (`.test.` in the name), which may build an origin to check it.
 */
export function isSourceFile(name: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(name) && !/\.test\./.test(name)
}

/** Every non-test source file under src, as a path relative to src. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, out)
    else if (isSourceFile(entry.name)) out.push(path.relative(SRC, full))
  }
  return out
}

/** Every file under a directory, tests included, as a path relative to src. */
function allFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) allFiles(full, out)
    else out.push(path.relative(SRC, full))
  }
  return out
}

/**
 * A way of building a board origin on its own, and the files allowed to do it, each with its reason. A rule
 * matches a file's text; the files it matches must be allowed, and each allowance must still match (so a fixed
 * file drops its allowance).
 */
const BUILDS_ORIGIN: { name: string; matches: (text: string) => boolean; allowed: Record<string, string> }[] =
  [
    {
      name: 'the board address from config.boardUrl',
      matches: (text) => /config\.boardUrl\b/.test(text),
      allowed: {
        'server/boardAddress.ts': 'addressFor: the one place the address in use is chosen',
      },
    },
    {
      name: 'an origin read from the served tailnet entrance',
      matches: (text) => /servedEntrance\(\)/.test(text) && /\.origin\b/.test(text),
      allowed: {
        'server/boardAddress.ts':
          'addressFor and servedAddress: the served origin, chosen against the local one',
        'server/tailnetEntrance.ts':
          'the Settings page reads the saved and served entrance (the human sees both)',
        'server/authApi.ts': 'the sign-in page lists the tailnet and this machine (the human signs in there)',
        'server/previewLink.ts': 'a preview link for the human (remoteUrl beside the local proxyUrl)',
        'server/previewProxy.ts': 'the WebAuthn site origin the proxy checks (not an address handed out)',
        'server/entrance.ts': 'the origins the entrance guard accepts (not an address handed out)',
      },
    },
    {
      name: 'the local board origin built from the port',
      matches: (text) => /https?:\/\/(?:localhost|127\.0\.0\.1):\$\{/.test(text),
      allowed: {
        'server/previewLink.ts':
          "the preview's proxy path on this machine, labelled as this machine's link (proxyUrl)",
        'server/previewProxy.ts': "the Origin a preview run is given: its own run port, never the board's",
        'server/runs.ts': "a preview run's health-check base: its own run port, never the board's",
        'server/tailnetEntrance.ts':
          'the loopback target tailscale serve proxies to (not an address handed out)',
      },
    },
    {
      name: 'a board address the type brand is asserted on, not made by addressFor',
      matches: (text) => /\basBoardAddress\(|\bas BoardAddress\b/.test(text),
      allowed: {
        'server/boardAddress.ts':
          'the brand itself: addressFor and asBoardAddress are the only ways to make one',
        'server/alerts/setup.ts':
          'an address a copy on this machine already names (kept as it is), and the marker a fixture uses',
      },
    },
  ]

describe('the board address is chosen in one place', () => {
  const files = sourceFiles(SRC)

  it('scans the server and client source (not an empty list)', () => {
    expect(files).toContain(path.join('server', 'agents.ts'))
    expect(files.length).toBeGreaterThan(100)
  })

  for (const rule of BUILDS_ORIGIN) {
    it(`builds ${rule.name} only where the choice lives`, () => {
      const offenders = files.filter((file) => {
        const key = file.split(path.sep).join('/')
        if (rule.allowed[key]) return false
        return rule.matches(fs.readFileSync(path.join(SRC, file), 'utf8'))
      })
      expect(
        offenders,
        `${offenders.join(', ')} build ${rule.name} on their own: take the address from addressFor (boardAddress.ts)`,
      ).toEqual([])
    })
  }

  it('lists only files that still build the origin (a stale allowance fails here)', () => {
    for (const rule of BUILDS_ORIGIN) {
      for (const file of Object.keys(rule.allowed)) {
        const text = fs.readFileSync(path.join(SRC, file), 'utf8')
        expect(rule.matches(text), `${file} no longer builds ${rule.name}: drop its allowance`).toBe(true)
      }
    }
  })
})

describe('the guard scans every kind of source file', () => {
  it.each(['a.ts', 'a.tsx', 'a.mts', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.d.ts', 'a.d.mts'])(
    '%s is a source file',
    (name) => {
      expect(isSourceFile(name)).toBe(true)
    },
  )

  it.each([
    'a.test.ts',
    'a.test.tsx',
    'a.test.mts',
    'a.test.js',
    'a.test.mjs',
    'a.css',
    'a.json',
    'a.md',
    'a.py',
  ])('%s is not a source file (a test, or not a script)', (name) => {
    expect(isSourceFile(name)).toBe(false)
  })

  it('scans at least one file of each source kind the repo has', () => {
    const scanned = sourceFiles(SRC)
    const everyFile = allFiles(SRC)
    for (const kind of ['ts', 'tsx', 'mts', 'js', 'jsx', 'mjs', 'cjs']) {
      const present = everyFile.some((file) => !/\.test\./.test(file) && file.endsWith(`.${kind}`))
      if (present)
        expect(
          scanned.some((file) => file.endsWith(`.${kind}`)),
          `the repo has a .${kind} file under src that the guard does not scan`,
        ).toBe(true)
    }
  })
})

describe('the rules flag each way of building a board origin', () => {
  const flagged = (sample: string) => BUILDS_ORIGIN.some((rule) => rule.matches(sample))

  it('flags a board address asserted with asBoardAddress outside the helper', () => {
    expect(flagged("const board = asBoardAddress('http://localhost:47100')")).toBe(true)
  })

  it('flags a board address asserted with an `as BoardAddress` cast outside the helper', () => {
    expect(flagged("const board = 'http://localhost:47100' as BoardAddress")).toBe(true)
  })

  it('flags a loopback origin built from the port on 127.0.0.1', () => {
    expect(flagged('const origin = `http://127.0.0.1:${config.port}`')).toBe(true)
  })
})
