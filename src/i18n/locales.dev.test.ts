import fs from 'node:fs'
import path from 'node:path'

import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LANGUAGES } from './languages'

/**
 * A board started from a checkout is served by `vite dev`, which answers a JSON import with a script. A browser
 * refuses that script when the import says `with { type: 'json' }`, and a page whose language does not load runs
 * none of its code: drawn, and dead. The end-to-end tests run the built board, where the attribute is gone.
 */
const root = path.join(import.meta.dirname, '../..')

describe('the language files, as the dev server hands them to a browser', () => {
  let server: ViteDevServer
  let code = ''
  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      root,
      appType: 'custom',
      logLevel: 'error',
      optimizeDeps: { noDiscovery: true },
      server: { middlewareMode: true, ws: false, watch: null },
    })
    code = (await server.transformRequest('/src/i18n/locales.ts'))?.code ?? ''
  })
  afterAll(() => server.close())

  it.each(LANGUAGES.filter((language) => language !== 'en'))(
    '%s is imported with no word on its type',
    (language) => {
      expect(code).toMatch(new RegExp(`import\\("/src/i18n/locales/${language}\\.json(\\?\\w+)?"\\)`))
    },
  )

  it('no other module tells the browser the type of what it imports on demand', () => {
    const typed = fs
      .readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) =>
        /\bimport\([^()]*\bwith:\s*\{/.test(fs.readFileSync(path.join(root, 'src', file), 'utf8')),
      )
      .map((file) => file.replaceAll('\\', '/'))
    expect(typed).toEqual(['i18n/locales.ts'])
  })
})
