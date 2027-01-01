import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { LOOKS } from './index'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const styles = fs.readFileSync(here('../styles.css'), 'utf8')

/** Every CSS file of a look folder, and the folder's own stylesheets, read as text. */
function cssOf(slug: string): string {
  const folder = here(`./${slug}`)
  return fs
    .readdirSync(folder, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.css'))
    .map((name) => fs.readFileSync(`${folder}/${name}`, 'utf8'))
    .join('\n')
}

describe('the looks as the stylesheet ships them', () => {
  it('imports every look folder from src/styles.css', () => {
    for (const look of LOOKS) expect(styles).toContain(`@import './themes/${look.slug}/`)
  })

  it('has a folder whose index exports the look, with its own slug', () => {
    for (const look of LOOKS) {
      const index = fs.readFileSync(here(`./${look.slug}/index.ts`), 'utf8')
      expect(index).toContain('export const theme')
      expect(index).toContain(`slug: '${look.slug}'`)
    }
  })

  it('gives each font family one name, owned by one look', () => {
    const owners = new Map<string, Set<string>>()
    for (const look of LOOKS) {
      for (const face of cssOf(look.slug).match(/@font-face\s*{[^}]*}/g) ?? []) {
        for (const [, family] of face.matchAll(/font-family:\s*'([^']+)'/g)) {
          const set = owners.get(family) ?? new Set<string>()
          set.add(look.slug)
          owners.set(family, set)
        }
      }
    }
    expect(owners.size).toBeGreaterThan(0)
    for (const [family, slugs] of owners) expect(slugs.size, family).toBe(1)
  })

  it('gives the logo colours of its own, in light and in dark', () => {
    for (const look of LOOKS.filter((one) => one.slug !== 'toy'))
      for (const name of ['--mark-board', '--mark-cable', '--mark-peg', '--mark-line'])
        expect(cssOf(look.slug).split(`${name}:`).length - 1, `${look.slug} ${name}`).toBe(2)
  })

  it('takes the user colour only from --user-primary', () => {
    for (const look of LOOKS) expect(cssOf(look.slug), look.slug).not.toContain('--theme-primary')
    expect(cssOf('retro-os')).toContain('--user-primary')
    expect(cssOf('zen')).toContain('--user-primary')
  })
})

describe('the toy look, which every new board starts in', () => {
  const css = cssOf('toy').replace(/\/\*[\s\S]*?\*\//g, '')

  it('costs what the plain look does: no data-theme on the page, and no :has() that watches it', () => {
    // With a data-theme the browser weighs every rule of every look for each element.
    expect(css).not.toContain('data-theme')
    expect(css.split('\n').filter((line) => line.includes(':has('))).toEqual([
      "[data-toy] h1:not(.prose *, :has([role='button'])) {",
    ])
  })
})

describe('the plain look tokens the picker puts on its Plain card', () => {
  it('are the values src/styles.css sets for the plain look, light and dark', async () => {
    const { PLAIN_LOOK_DARK, PLAIN_LOOK_LIGHT } = await import('../components/lookTokens')
    // Pixel forms of the stylesheet's rem values, at its 16 px root: the card is drawn at any root size.
    const pixel = new Set(['--spacing', '--radius'])
    for (const [name, value] of Object.entries(PLAIN_LOOK_LIGHT)) {
      if (!pixel.has(name)) expect(styles, name).toContain(`${name}: ${value};`)
    }
    for (const [name, value] of Object.entries(PLAIN_LOOK_DARK)) {
      if (!pixel.has(name)) expect(styles, name).toContain(`${name}: ${value};`)
    }
    expect(styles).toContain('--radius: 0.625rem;')
    expect(PLAIN_LOOK_LIGHT['--radius']).toBe('10px')
    expect(PLAIN_LOOK_DARK['--spacing']).toBe('4px')
  })

  it('has grey text that reads on its grey chips and on the page, and a focus mark that shows, light and dark', async () => {
    const { PLAIN_LOOK_DARK, PLAIN_LOOK_LIGHT } = await import('../components/lookTokens')
    // A grey is oklch(L 0 0), and the luminance of a grey is L cubed.
    const luminance = (grey: string | undefined) => {
      const lightness = /^oklch\(([\d.]+) 0 0\)$/.exec(grey ?? '')
      expect(lightness, `${grey} is a grey`).not.toBeNull()
      return Number(lightness![1]) ** 3
    }
    for (const look of [PLAIN_LOOK_LIGHT, PLAIN_LOOK_DARK] as Record<string, string>[])
      for (const ground of ['--muted', '--background']) {
        const [a, b] = [luminance(look['--muted-foreground']), luminance(look[ground])].sort((x, y) => y - x)
        expect((a! + 0.05) / (b! + 0.05), ground).toBeGreaterThanOrEqual(4.5)
      }
    // The mark of where the keyboard is: a line, which needs 3:1.
    for (const look of [PLAIN_LOOK_LIGHT, PLAIN_LOOK_DARK] as Record<string, string>[])
      for (const ground of ['--card', '--background']) {
        const [a, b] = [luminance(look['--ring']), luminance(look[ground])].sort((x, y) => y - x)
        expect((a! + 0.05) / (b! + 0.05), `ring on ${ground}`).toBeGreaterThanOrEqual(3)
      }
  })
})

describe('a row of filters that look like tabs (ChipToggles)', () => {
  it('takes the colour of the look’s own tabs: they are buttons, so a rule for tabs alone leaves them paler', () => {
    const found: string[] = []
    for (const look of LOOKS) {
      // The looks that set the text of a tab that is not chosen.
      const rules = cssOf(look.slug)
        .split('}')
        .filter(
          (rule) =>
            rule.includes("[role='tab']") && /:not\(\[data-active\]|\[aria-selected='false'\]/.test(rule),
        )
        .filter((rule) => /\{[^{]*\bcolor:/.test(rule))
      for (const rule of rules) {
        found.push(look.slug)
        expect(rule, look.slug).toContain('[aria-pressed')
      }
    }
    expect(found).toEqual(expect.arrayContaining(['aero', 'clay', 'midcentury', 'synthwave']))
  })
})
