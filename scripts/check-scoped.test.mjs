import { describe, expect, it } from 'vitest'

import { lintFiles, prettierCovers, unitTestInputs } from './check-scoped.mjs'

describe('scoped checks', () => {
  it('lints only changed source under src and desktop', () => {
    expect(
      lintFiles([
        'src/server/a.ts',
        'src/components/ui/button.tsx',
        'src/routeTree.gen.ts',
        'desktop/app/main.ts',
        'docs/readme.md',
        'drizzle/x.sql',
      ]),
    ).toEqual(['src/server/a.ts', 'desktop/app/main.ts'])
  })

  it('formats only what prettier covers', () => {
    for (const file of ['src/server/a.ts', 'CONTRIBUTING.md', 'package.json', '.github/workflows/ci.yml'])
      expect(prettierCovers(file), file).toBe(true)
    for (const file of [
      'pnpm-lock.yaml',
      'drizzle/0000_init.sql',
      'drizzle/meta/0000_snapshot.json',
      'scripts/something.sh',
      'src/routeTree.gen.ts',
      'src/server/skill/review/SKILL.md',
      'scripts/release-art/notes/v0.2.12.md',
    ])
      expect(prettierCovers(file), file).toBe(false)
  })

  it('relates only source and test files to unit tests', () => {
    expect(
      unitTestInputs([
        'src/server/a.ts',
        'scripts/check-scoped.mjs',
        'desktop/app/main.ts',
        'services/report-collector/collector.mjs',
        'README.md',
        'drizzle/x.sql',
      ]),
    ).toEqual([
      'src/server/a.ts',
      'scripts/check-scoped.mjs',
      'desktop/app/main.ts',
      'services/report-collector/collector.mjs',
    ])
  })
})
