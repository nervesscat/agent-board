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

/** Every non-test source file under src, as a path relative to src. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, out)
    else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name))
      out.push(path.relative(SRC, full))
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
      matches: (text) => /https?:\/\/localhost:\$\{/.test(text),
      allowed: {
        'server/previewLink.ts':
          "the preview's proxy path on this machine, labelled as this machine's link (proxyUrl)",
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
