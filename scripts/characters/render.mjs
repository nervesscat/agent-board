/**
 * Takes the characters' pictures from their models (`src/characters`) into `src/assets/characters`:
 * `node scripts/characters/render.mjs [key…]`, after a change to a model. Needs Playwright's Chromium.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { chromium } from '@playwright/test'
import { build } from 'vite'

const root = join(import.meta.dirname, '../..')
const out = join(root, 'src/assets/characters')
/** Side in pixels, and WebP quality: beside a name, and on the Team page. */
const SIZES = [
  [64, 0.92],
  [256, 0.88],
]

const { output } = await build({
  configFile: false,
  root,
  logLevel: 'warn',
  resolve: { alias: { '#': join(root, 'src') } },
  build: {
    write: false,
    rollupOptions: { input: join(root, 'scripts/characters/shoot.ts'), output: { format: 'iife' } },
  },
})
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => {
    throw e
  })
  await page.addScriptTag({ content: output[0].code })
  const keys = process.argv.slice(2).length ? process.argv.slice(2) : await page.evaluate('CHARACTERS')
  mkdirSync(out, { recursive: true })
  for (const key of keys)
    for (const [side, quality] of SIZES) {
      const url = await page.evaluate(([k, s, q]) => window.shoot(k, s, q), [key, side, quality])
      const bytes = Buffer.from(url.split(',')[1], 'base64')
      writeFileSync(join(out, `${key}-${side}.webp`), bytes)
      console.log(`${key} ${side}: ${bytes.length} bytes`)
    }
} finally {
  await browser.close()
}
