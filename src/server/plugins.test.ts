import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// Nitro runs only the plugins vite.config.ts names: it scans no folder here, so a plugin left off that list is code
// that never runs, with nothing said, while the tests that call it directly pass.

const root = path.resolve(import.meta.dirname, '../..')
const config = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8')

/** Not on the list on purpose: GET /api/agent-setup makes the same check when it is asked. */
const NOT_LISTED = ['opencodeConfig.ts']

describe('the server plugins', () => {
  it('are all named in vite.config.ts, so each of them runs', () => {
    const files = fs.readdirSync(path.join(root, 'src/server/plugins')).filter((f) => f.endsWith('.ts'))
    const missing = files.filter((f) => !config.includes(`'./src/server/plugins/${f}'`))
    expect(missing).toEqual(NOT_LISTED)
  })
})
