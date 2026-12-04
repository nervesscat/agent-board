import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { terminalTheme } from './index'

const css = fs.readFileSync(fileURLToPath(new URL('./theme.css', import.meta.url)), 'utf8')

/** The sheet without its comments, so a brace or a name in a comment is not read as a rule. */
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every block at the top level of a sheet, as its prelude and its body. */
function blocks(sheet: string) {
  const found: { prelude: string; body: string }[] = []
  let depth = 0
  let start = 0
  let open = 0
  for (let i = 0; i < sheet.length; i++) {
    if (sheet[i] === '{') {
      if (depth === 0) open = i
      depth++
    } else if (sheet[i] === '}') {
      depth--
      if (depth === 0) {
        found.push({ prelude: sheet.slice(start, open).trim(), body: sheet.slice(open + 1, i) })
        start = i + 1
      }
    }
  }
  return found
}

/** The style rules of the sheet, those inside `@media` and `@supports` included. */
function rules(sheet: string): string[] {
  return blocks(sheet).flatMap(({ prelude, body }) => {
    if (prelude.startsWith('@media') || prelude.startsWith('@supports')) return rules(body)
    return prelude.startsWith('@') ? [] : [prelude]
  })
}

describe('the terminal theme', () => {
  it('does nothing without its attribute: every rule starts at its scope', () => {
    const selectors = rules(bare).flatMap((prelude) => prelude.split(/,(?![^(]*\))/).map((s) => s.trim()))
    expect(selectors.length).toBeGreaterThan(10)
    for (const selector of selectors) expect(selector).toMatch(/^(:root)?\[data-theme='terminal'\]/)
  })

  it('names what is global with its own prefix, so no other theme can take it', () => {
    const families = [...bare.matchAll(/@font-face\s*\{[^}]*font-family:\s*'([^']+)'/g)].map((m) => m[1])
    expect(families.length).toBeGreaterThan(0)
    for (const family of families) expect(family).toMatch(/^Terminal /)
    const keyframes = [...bare.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1])
    expect(keyframes.length).toBeGreaterThan(0)
    for (const name of keyframes) expect(name).toMatch(/^tty-/)
    // The app's own animations it points at its own keyframes.
    for (const value of bare.matchAll(/--animate-[\w-]+:\s*([\w-]+)/g)) expect(value[1]).toMatch(/^tty-/)
  })

  it('sets both colours of selected text, so neither stays from the theme before', () => {
    const selection = /::selection\s*\{([^}]*)\}/.exec(bare)?.[1] ?? ''
    expect(selection).toMatch(/background-color:/)
    expect(selection).toMatch(/(^|[\s;])color:/)
  })

  it('takes the user colour from --user-primary alone, and locks the fill with its label', () => {
    expect(bare).toMatch(/--tty-pick:\s*var\(--user-primary,/)
    expect(bare).toMatch(/--primary:\s*var\(--tty-bright\)\s*!important/)
    expect(bare).toMatch(/--primary-foreground:\s*var\(--tty-on-bright\)\s*!important/)
  })

  it('leaves the timeline rail its edge fade under reduced motion', () => {
    const reduced = blocks(bare).find((b) => b.prelude.includes('prefers-reduced-motion: reduce'))?.body ?? ''
    expect(reduced).toMatch(/\*:not\(\.scroll-rail\)[^{]*\{\s*animation:\s*none\s*!important/)
  })

  it('says its name and a page colour per scheme for the picker', () => {
    expect(terminalTheme.name).toBe('terminal')
    expect(bare).toContain(`[data-theme='${terminalTheme.name}']`)
    expect(terminalTheme.themeColor.light).toMatch(/^#[0-9a-f]{6}$/)
    expect(terminalTheme.themeColor.dark).toMatch(/^#[0-9a-f]{6}$/)
  })
})
