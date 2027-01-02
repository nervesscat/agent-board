import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

/*
 * A browser that draws without the graphics card paints a tint (`bg-violet-500/15`) of a colour just outside sRGB in
 * the opposite colour while its row fades in: a violet tag was bright yellow for a moment. So every colour used as a
 * tint is one sRGB has.
 */

const root = path.resolve(import.meta.dirname, '..')
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name)
    return e.isDirectory()
      ? files(file)
      : /\.(tsx|ts|css)$/.test(e.name) && !/\.test\./.test(e.name)
        ? [file]
        : []
  })

/** The largest of a colour's red, green and blue in sRGB: over 1 it is outside. */
function most(lightness: number, chroma: number, hue: number) {
  const h = (hue * Math.PI) / 180
  const a = chroma * Math.cos(h)
  const b = chroma * Math.sin(h)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const line = Math.max(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  )
  return 1.055 * line ** (1 / 2.4) - 0.055
}

describe('the colours used as tints', () => {
  const tints = new Set(
    files(root).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/\bbg-([a-z]+-\d{2,3})\/\d+/g)].map((m) => m[1]!),
    ),
  )

  it('are inside sRGB in the default look, or written as sRGB there', () => {
    const tailwind = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8')
    const own = new Set(
      [...readFileSync(path.join(root, 'styles.css'), 'utf8').matchAll(/--color-([a-z]+-\d+): #/g)].map(
        (m) => m[1]!,
      ),
    )
    expect(tints.size).toBeGreaterThan(20)
    const outside = [
      ...tailwind.matchAll(/--color-([a-z]+-\d+): oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)/g),
    ].flatMap(([, name, l, c, h]) =>
      tints.has(name!) && !own.has(name!) && most(Number(l) / 100, Number(c), Number(h)) > 1 ? [name] : [],
    )
    expect(outside).toEqual([])
  })
})
