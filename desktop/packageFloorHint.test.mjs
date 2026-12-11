import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

// A temporary folder mounted noexec refuses to run the AppImage: spawnSync of the copy fails with EACCES. The stub
// makes that happen here, so the hint's branch is the one under test.
vi.mock('node:child_process', async (importOriginal) => {
  /** @type {typeof import('node:child_process')} */
  const actual = await importOriginal()
  return {
    ...actual,
    spawnSync: (
      /** @type {string} */ command,
      /** @type {string[]} */ args,
      /** @type {object} */ options,
    ) => {
      if (String(command).endsWith('app.AppImage'))
        return {
          status: null,
          stdout: '',
          stderr: '',
          error: Object.assign(new Error('spawnSync EACCES'), { code: 'EACCES' }),
        }
      return actual.spawnSync(command, args, options)
    },
  }
})

const { packageFloorProblems } = await import('./glibcFloor.mjs')

describe('an AppImage refused by a noexec temporary folder', () => {
  it('says to set TMPDIR, and names the AppImage that could not be unpacked', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-hint-'))
    try {
      fs.writeFileSync(path.join(dir, 'agent-board-0.0.1-x86_64.AppImage'), 'stand-in')
      const problems = packageFloorProblems(dir, { objdump: () => '' })
      expect(problems).toEqual([
        expect.stringContaining('agent-board-0.0.1-x86_64.AppImage could not be unpacked to check it'),
      ])
      expect(problems[0]).toContain('EACCES')
      expect(problems[0]).toContain('set TMPDIR')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
