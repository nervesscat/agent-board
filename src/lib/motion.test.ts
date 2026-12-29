import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { LOOKS } from '#/themes'
import {
  type Box,
  FLIP_LAYERS,
  FLIP_MAX,
  MOTION_TOKENS,
  REDUCED_TOKENS,
  STAGGER_MAX,
  flipInverse,
  flipLayers,
  inViewport,
  markerInverse,
  parseTime,
  planFlip,
  staggerStep,
} from './motion'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const css = fs.readFileSync(here('../styles/motion.css'), 'utf8')
/** The sheet without its comments, so a name in a comment is not read as a declaration. */
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The body of the first block whose prelude matches, braces balanced. */
function block(sheet: string, prelude: RegExp): string {
  const at = sheet.search(prelude)
  if (at < 0) return ''
  const open = sheet.indexOf('{', at)
  let depth = 0
  for (let i = open; i < sheet.length; i++) {
    if (sheet[i] === '{') depth++
    else if (sheet[i] === '}' && --depth === 0) return sheet.slice(open + 1, i)
  }
  return ''
}

/** The body of a named function, braces balanced. */
function bodyOf(source: string, name: string): string {
  const at = source.search(new RegExp(`\\bfunction ${name}\\b`))
  if (at < 0) return ''
  const open = source.indexOf('{', at)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i)
  }
  return ''
}

/** The custom properties a block declares, with their values. */
function declared(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}

describe('the motion tokens', () => {
  const root = declared(block(bare, /^:root\s*\{/m))

  it('defines every token on :root, with the values of the language', () => {
    for (const token of MOTION_TOKENS) expect(root.has(token), token).toBe(true)
    expect(Object.fromEntries(root)).toMatchObject({
      '--motion-instant': '80ms',
      '--motion-fast': '140ms',
      '--motion-base': '200ms',
      '--motion-slow': '320ms',
      '--motion-stagger': '24ms',
      '--motion-ease-enter': 'cubic-bezier(0.16, 1, 0.3, 1)',
      '--motion-ease-exit': 'cubic-bezier(0.4, 0, 1, 1)',
      '--motion-ease-move': 'cubic-bezier(0.65, 0, 0.35, 1)',
      '--motion-ease-standard': 'cubic-bezier(0.2, 0, 0, 1)',
      '--motion-shift': '8px',
      '--motion-scale-from': '0.96',
      '--motion-press': '0.97',
    })
  })

  it('has a real linear() spring, one overshoot of about 6 %, behind a cubic-bezier for browsers without it', () => {
    expect(root.get('--motion-ease-spring')).toMatch(/^cubic-bezier\(/)
    const supported = block(bare, /@supports \(animation-timing-function: linear\(0, 1\)\)/)
    const spring = declared(supported).get('--motion-ease-spring') ?? ''
    expect(spring).toMatch(/^linear\(/)
    const points = spring
      .slice('linear('.length, -1)
      .split(',')
      .map((point) => Number(point.trim()))
    expect(points.length).toBeGreaterThan(10)
    expect(points[0]).toBe(0)
    expect(points.at(-1)).toBe(1)
    const peak = Math.max(...points)
    expect(peak).toBeGreaterThan(1.04)
    expect(peak).toBeLessThan(1.08)
    // One overshoot: it rises to the peak, and never goes back under 0.99 after it.
    const after = points.slice(points.indexOf(peak))
    expect(Math.min(...after)).toBeGreaterThan(0.99)
  })

  it('maps the curves and durations to utilities and feeds the default transition', () => {
    const inline = declared(block(bare, /@theme inline/))
    for (const curve of ['enter', 'exit', 'move', 'standard', 'spring'])
      expect(inline.get(`--ease-${curve}`)).toBe(`var(--motion-ease-${curve})`)
    for (const time of ['instant', 'fast', 'base', 'slow'])
      expect(inline.get(`--transition-duration-${time}`)).toBe(`var(--motion-${time})`)
    const theme = declared(block(bare, /@theme\s*\{/))
    expect(theme.get('--default-transition-duration')).toBe('var(--motion-fast)')
    expect(theme.get('--default-transition-timing-function')).toBe('var(--motion-ease-standard)')
  })

  it('is imported before the looks, so a look sets the tokens after them', () => {
    const styles = fs.readFileSync(here('../styles.css'), 'utf8')
    const at = styles.indexOf("@import './styles/motion.css'")
    expect(at).toBeGreaterThan(-1)
    for (const look of LOOKS) expect(styles.indexOf(`@import './themes/${look.slug}/`)).toBeGreaterThan(at)
  })
})

describe('reduced motion', () => {
  const reduced = block(bare, /@media \(prefers-reduced-motion: reduce\)/)
  const tokens = declared(block(reduced, /:root\s*\{/))

  it('changes the tokens of the reduced variant, and only those', () => {
    expect([...tokens.keys()].sort()).toEqual([...REDUCED_TOKENS].sort())
    expect(Object.fromEntries(tokens)).toEqual({
      '--motion-base': '120ms !important',
      '--motion-slow': '120ms !important',
      '--motion-stagger': '0ms !important',
      '--motion-ease-enter': 'ease-out !important',
      '--motion-ease-spring': 'ease-out !important',
      '--motion-shift': '0px !important',
      '--motion-scale-from': '1 !important',
      '--motion-press': '1 !important',
    })
  })

  it('sits in the motion layer, where its !important wins over what a look switches off', () => {
    expect(reduced.trimStart().startsWith('@layer motion')).toBe(true)
    // Every declaration of the block is !important: a normal one would lose to a look's unlayered rule.
    const plain = [...reduced.matchAll(/[\w-]+\s*:\s*([^;{}]+);/g)].filter(
      (m) => !m[1].includes('!important'),
    )
    expect(plain.map((m) => m[0])).toEqual([])
  })

  it('lets a transition change colours, shadows and opacity only, so no state change moves anything', () => {
    const everything = block(reduced, /\*,\s*::before,\s*::after\s*\{/)
    const properties = /transition-property:\s*([^;]+?)\s*!important;/.exec(everything)?.[1] ?? ''
    const list = properties.split(',').map((property) => property.trim())
    expect(list).toContain('color')
    expect(list).toContain('background-color')
    expect(list).toContain('box-shadow')
    expect(list).toContain('opacity')
    for (const moving of [
      'all',
      'transform',
      'translate',
      'scale',
      'rotate',
      'width',
      'height',
      'top',
      'left',
    ])
      expect(list, moving).not.toContain(moving)
  })

  it('cross-fades what arrives with opacity alone', () => {
    const fades = [...reduced.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1])
    expect(new Set(fades)).toEqual(new Set(['motion-fade-in', 'motion-fade-out', 'none']))
    for (const name of ['motion-fade-in', 'motion-fade-out']) {
      const frames = block(bare, new RegExp(`@keyframes ${name}\\b`))
      expect(frames).toContain('opacity')
      expect(frames).not.toMatch(/transform|translate|scale/)
    }
  })
})

describe('a list arriving', () => {
  it('delays each item one step more, up to the eighth', () => {
    expect([0, 1, 2, 6, 7].map(staggerStep)).toEqual([0, 1, 2, 6, 7])
    expect([8, 9, 40, 1000].map(staggerStep)).toEqual([7, 7, 7, 7])
    expect(staggerStep(-1)).toBe(0)
    expect(STAGGER_MAX).toBe(8)
  })

  it('has the same cap in the stylesheet: the items after the eighth share its delay', () => {
    const delays = [
      ...bare.matchAll(
        /\[data-motion-stagger\] > :nth-child\(([^)]+)\) \{\s*animation-delay: calc\(var\(--motion-stagger\) \* (\d+)\);/g,
      ),
    ].map((m) => [m[1], Number(m[2])])
    expect(delays).toEqual([
      ['2', 1],
      ['3', 2],
      ['4', 3],
      ['5', 4],
      ['6', 5],
      ['7', 6],
      [`n + ${STAGGER_MAX}`, staggerStep(STAGGER_MAX)],
    ])
  })

  it('ends the stagger by taking the attribute off the list itself, with no state update that re-renders it', () => {
    const source = fs.readFileSync(here('./motion.ts'), 'utf8')
    const stagger = bodyOf(source, 'useStagger')
    expect(stagger).toContain("el.removeAttribute('data-motion-stagger')")
    expect(stagger).toContain("motionMs('--motion-base')")
    expect(stagger).toContain("motionMs('--motion-stagger')")
    // No React state: the list is not rendered again when its stagger ends.
    expect(stagger).not.toMatch(/useState|useReducer|\bset(?!Timeout\b)[A-Z]\w*\(/)
  })
})

describe('parseTime', () => {
  it('reads milliseconds and seconds', () => {
    expect(parseTime('200ms')).toBe(200)
    expect(parseTime('0.2s')).toBe(200)
    expect(parseTime('.32s')).toBe(320)
    expect(parseTime(' 80ms ')).toBe(80)
    expect(parseTime('0ms')).toBe(0)
  })

  it('reads anything else as no time', () => {
    expect(parseTime('')).toBe(0)
    expect(parseTime('fast')).toBe(0)
    expect(parseTime('calc(1s * 2)')).toBe(0)
  })
})

const box = (left: number, top: number, width = 100, height = 40): Box => ({ left, top, width, height })
const WINDOW = { width: 1280, height: 800 }

describe('flipInverse', () => {
  it('is the way back from the new place to the old one', () => {
    expect(flipInverse(box(10, 20), box(310, 20))).toEqual({ x: -300, y: 0 })
    expect(flipInverse(box(310, 220), box(10, 20))).toEqual({ x: 300, y: 200 })
  })

  it('is nothing when the element did not move by half a pixel', () => {
    expect(flipInverse(box(10, 20), box(10, 20))).toBeNull()
    expect(flipInverse(box(10, 20), box(10.4, 19.6))).toBeNull()
    expect(flipInverse(box(10, 20), box(10.5, 20))).toEqual({ x: -0.5, y: 0 })
  })

  it('starts an interrupted travel from where the element is, not from where it was heading', () => {
    // Laid out at 310 and still drawn 120px short of it (at 190) when it moves on to 610.
    expect(flipInverse(box(310, 20), box(610, 20), { x: -120, y: 0 })).toEqual({ x: -420, y: 0 })
    // Sent back to where it is drawn right now: nothing to play.
    expect(flipInverse(box(310, 20), box(190, 20), { x: -120, y: 0 })).toBeNull()
  })
})

describe('inViewport', () => {
  it('is true for a box with any part in the window', () => {
    expect(inViewport(box(0, 0), WINDOW)).toBe(true)
    expect(inViewport(box(-99, 10), WINDOW)).toBe(true)
    expect(inViewport(box(1279, 799), WINDOW)).toBe(true)
  })

  it('is false for a box past any edge', () => {
    expect(inViewport(box(-100, 10), WINDOW)).toBe(false)
    expect(inViewport(box(1280, 10), WINDOW)).toBe(false)
    expect(inViewport(box(10, 800), WINDOW)).toBe(false)
    expect(inViewport(box(10, -40), WINDOW)).toBe(false)
  })
})

describe('planFlip', () => {
  it('moves what changed place and leaves the rest', () => {
    const prev = new Map([
      ['a', box(0, 0)],
      ['b', box(0, 50)],
      ['c', box(300, 0)],
    ])
    const next = new Map([
      ['a', box(300, 50)],
      ['b', box(0, 0)],
      ['c', box(300, 0)],
    ])
    expect(planFlip(prev, next, WINDOW)).toEqual(
      new Map([
        ['a', { x: -300, y: -50 }],
        ['b', { x: 0, y: 50 }],
      ]),
    )
  })

  it('skips what is new, what was hidden, what is hidden now and what lands outside the window', () => {
    const prev = new Map([
      ['was-hidden', box(0, 0, 0, 0)],
      ['hidden-now', box(0, 50)],
      ['below-the-fold', box(0, 100)],
      ['from-outside', box(0, 2000)],
    ])
    const next = new Map([
      ['new', box(0, 0)],
      ['was-hidden', box(0, 50)],
      ['hidden-now', box(0, 0, 0, 0)],
      ['below-the-fold', box(0, 900)],
      ['from-outside', box(0, 100)],
    ])
    // Only the one whose new place is in the window travels, even from outside it.
    expect(planFlip(prev, next, WINDOW)).toEqual(new Map([['from-outside', { x: 0, y: 1900 }]]))
  })

  it('moves nothing when more than the limit would move at once', () => {
    const many = (n: number, shift: number) =>
      new Map(Array.from({ length: n }, (_, i) => [i, box(shift, i * 10, 100, 8)] as const))
    expect(planFlip(many(FLIP_MAX, 0), many(FLIP_MAX, 50), WINDOW).size).toBe(FLIP_MAX)
    expect(planFlip(many(FLIP_MAX + 1, 0), many(FLIP_MAX + 1, 50), WINDOW).size).toBe(0)
    expect(planFlip(many(5, 0), many(5, 50), WINDOW, new Map(), 4).size).toBe(0)
  })

  it('takes the travel an element is in the middle of into account', () => {
    const prev = new Map([['a', box(300, 0)]])
    const next = new Map([['a', box(600, 0)]])
    expect(planFlip(prev, next, WINDOW, new Map([['a', { x: -100, y: 0 }]]))).toEqual(
      new Map([['a', { x: -400, y: 0 }]]),
    )
  })
})

describe('flipLayers', () => {
  const layersOf = (plan: Record<string, [number, number]>, dropped?: string) =>
    Object.fromEntries(
      flipLayers(new Map(Object.entries(plan).map(([key, [x, y]]) => [key, { x, y }])), dropped),
    )

  it('draws the card that changed column over the ones that make room, wherever each stands in the page', () => {
    // The moved card comes from one column to the left; the ones under its new place go down by its height.
    const layers = layersOf({ under: [0, -110], moved: [-300, 40], below: [0, -110], left: [0, 110] })
    expect(layers.moved).toBe(FLIP_LAYERS)
    expect(layers.under).toBe(FLIP_LAYERS - 1)
    expect(layers.below).toBe(layers.under)
    expect(layers.left).toBe(layers.under)
  })

  it('draws a row that jumps several places over the rows that move up by one', () => {
    const layers = layersOf({ a: [0, 40], b: [0, 40], c: [0, 40], jumped: [0, -120] })
    expect(layers.jumped).toBeGreaterThan(layers.a!)
    expect([layers.a, layers.b, layers.c]).toEqual([layers.a, layers.a, layers.a])
  })

  it('orders two cards moved at once by how far each goes, both over the ones that make room', () => {
    const layers = layersOf({ near: [-300, 0], room: [0, 100], far: [-600, 0], more: [0, -100] })
    expect(layers.far).toBeGreaterThan(layers.near!)
    expect(layers.near).toBeGreaterThan(layers.room!)
    expect(layers.more).toBe(layers.room)
  })

  it('draws what the person dropped on top, however short its way', () => {
    const layers = layersOf({ dropped: [4, -6], room: [0, 110], other: [0, 220] }, 'dropped')
    expect(layers.dropped).toBe(FLIP_LAYERS)
    expect(layers.other).toBe(FLIP_LAYERS - 1)
    expect(layers.room).toBe(FLIP_LAYERS - 2)
    // Dropped where nothing else moves: still its own layer, and a dropped id that does not travel changes nothing.
    expect(layersOf({ dropped: [4, -6] }, 'dropped')).toEqual({ dropped: FLIP_LAYERS })
    expect(layersOf({ a: [0, 10] }, 'gone')).toEqual({ a: FLIP_LAYERS })
  })

  it('stays between 1 and the top layer, under what a page keeps over its content: the nearest share the lowest', () => {
    const plan: Record<string, [number, number]> = {}
    for (let i = 1; i <= FLIP_MAX; i++) plan[`k${i}`] = [0, i * 10]
    const layers = layersOf(plan)
    expect(FLIP_LAYERS).toBeLessThan(10)
    expect(Math.min(...Object.values(layers))).toBe(1)
    expect(Math.max(...Object.values(layers))).toBe(FLIP_LAYERS)
    expect(layers[`k${FLIP_MAX}`]).toBe(FLIP_LAYERS)
    expect(layers[`k${FLIP_MAX - 1}`]).toBe(FLIP_LAYERS - 1)
    expect(layers.k1).toBe(1)
    expect(layers.k2).toBe(1)
    expect(flipLayers(new Map()).size).toBe(0)
  })
})

/** Every source file under a folder, tests left out. */
function sources(folder: string): string[] {
  return fs
    .readdirSync(folder, { recursive: true })
    .map(String)
    .filter((name) => /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => `${folder}/${name}`)
}

/**
 * What a component must not write: a duration or a curve of its own. Tailwind's numbered and arbitrary
 * `duration-*`, its `ease-in`/`ease-out`/`ease-in-out`/`ease-linear` keywords and arbitrary `ease-[...]`,
 * a `delay-<n>`, and a time literal in a `transition` or `animation` style (a zero is no time). The token utilities
 * (`duration-base`, `ease-enter`, …) and `var(--motion-*)` are what it writes instead.
 */
const OWN_NUMBERS: [RegExp, string][] = [
  [/(?<![\w-])duration-(?:\d|\[)/, 'a duration of its own (use duration-instant, -fast, -base or -slow)'],
  [
    /(?<![\w-])ease-(?:\[|in\b|out\b|in-out\b|linear\b)/,
    'a curve of its own (use ease-enter, -exit, -move, -standard or -spring)',
  ],
  [/(?<![\w-])delay-(?:\d|\[)/, 'a delay of its own'],
  [
    /(?:transition|animation)[A-Za-z]*\s*:\s*[^,;}\n]*?(?<![\w.(-])(?!0+m?s\b)\d*\.?\d+m?s\b/,
    'a time written in a transition or animation style (use a --motion-* token)',
  ],
  [
    /\[(?:transition|animation)[\w-]*:[^\]]*?(?<![\w.(-])(?!0+m?s\b)\d*\.?\d+m?s\b/,
    'a time written in an arbitrary class',
  ],
  [/cubic-bezier\(|(?<![\w-])steps\(/, 'a curve written out (use a --motion-ease-* token)'],
]

describe('the tab marker', () => {
  const layer = block(bare, /@layer motion\b/)
  const rule = (selector: string) =>
    block(layer, new RegExp(`(?:^|[}\\s])${selector.replace(/[.()[\]]/g, '\\$&')}\\s*\\{`))

  it('is placed with translate from the active tab the primitive measured, and has no transition of its own', () => {
    const placed = rule('.motion-tab-marker')
    expect(placed).toContain('translate: var(--active-tab-left) var(--active-tab-top)')
    expect(placed).toContain('width: var(--active-tab-width)')
    expect(placed).toContain('height: var(--active-tab-height)')
    // A scale from the travel starts at the old top left corner.
    expect(placed).toContain('transform-origin: top left')
    // Without the travel attribute nothing slides: the first paint, a resize.
    expect(placed).not.toContain('transition')
    // Where the browser can round, it sits on whole pixels like the tab under it, still placed by translate.
    const snapped = block(block(layer, /@supports \(translate: round\(/), /\.motion-tab-marker\s*\{/)
    expect(snapped).toContain('--motion-marker-x: round(var(--active-tab-left), 1px)')
    expect(snapped).toContain('translate: var(--motion-marker-x) var(--motion-marker-y)')
    expect(snapped).not.toContain('transition')
  })

  it('slides by transform alone while it carries the travel attribute: never a layout property such as its size', () => {
    // No CSS transition on the marker at all: width or height in a transition would lay the page out every frame.
    expect(rule('.motion-tab-marker[data-motion-travel]')).toBe('')
    const source = fs.readFileSync(here('./motion.ts'), 'utf8')
    const slide = bodyOf(source, 'useMarkerTravel')
    // The slide is a transform-only animation of the old place and size, over the base time on the move curve.
    expect(slide).toContain('markerInverse(was, boxOf(el))')
    expect(slide).toContain('{ transform: start }')
    expect(slide).toContain("{ transform: 'none' }")
    expect(slide).toContain("motionMs('--motion-base')")
    expect(slide).toContain("readMotionToken('--motion-ease-move')")
    // No keyframe or option of a layout property: no width, height, top, left, margin or inset.
    expect(slide).not.toMatch(/\b(?:width|height|top|left|margin|inset)\s*:/)
  })

  it('draws the marker at its old place and size with translate and scale from the top left corner', () => {
    const from = markerInverse(box(0, 0, 100, 40), box(200, 10, 50, 80))
    expect(from).toMatch(/^translate\(-200px, -10px\) scale\(2, 0\.5\)$/)
    // A move alone, or a change of size alone, still goes through transform.
    expect(markerInverse(box(10, 20, 100, 40), box(60, 20, 100, 40))).toBe(
      'translate(-50px, 0px) scale(1, 1)',
    )
    expect(markerInverse(box(10, 20, 80, 40), box(10, 20, 160, 40))).toBe('translate(0px, 0px) scale(0.5, 1)')
  })

  it('plays no travel when the marker did not move or resize by half a pixel, or has no size to scale from', () => {
    expect(markerInverse(box(10, 20, 100, 40), box(10, 20, 100, 40))).toBeNull()
    expect(markerInverse(box(10, 20, 100, 40), box(10.4, 19.6, 100.4, 40))).toBeNull()
    expect(markerInverse(box(10, 20, 0, 40), box(10, 20, 100, 40))).toBeNull()
    expect(markerInverse(box(10, 20, 100, 40), box(10, 20, 0, 0))).toBeNull()
  })

  it('is not drawn in a look, whatever the look says of the list’s children', () => {
    expect(rule("[data-theme]:not([data-theme='toy']) .motion-tab-marker")).toMatch(
      /display:\s*none !important/,
    )
    // The active tab gives up its own plate in the plain look and the toy one only, and only beside a marker.
    const plates = [...layer.matchAll(/([^{}]+)\{[^{}]*background-color:\s*transparent/g)].map((m) => m[1]!)
    expect(plates.length).toBe(1)
    expect(plates[0]).toContain(":root:is(:not([data-theme]), [data-theme='toy'])")
    // And only once the marker is drawn: before it is placed (the server's HTML) the tab keeps its own plate.
    expect(plates[0]).toContain(':has(> .motion-tab-marker:not([hidden]))')
  })

  it('takes nothing from a tab before the marker is drawn: every rule on a tab waits for a marker that is not hidden', () => {
    const onTabs = [...layer.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!).filter((sel) => sel.includes(':has('))
    expect(onTabs.length).toBe(5)
    for (const selector of onTabs) expect(selector).toContain(':has(> .motion-tab-marker:not([hidden]))')
  })

  it('hands the plate over at once: a tab eases its border and shadow only while the focus is in its list', () => {
    const shown =
      ":root:is(:not([data-theme]), [data-theme='toy']) [data-slot='tabs-list']:has(> .motion-tab-marker:not([hidden]))"
    const rules = new Map(
      [...layer.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.replace(/\s+/g, ' ').trim(), m[2]!]),
    )
    expect(rules.get(`${shown} > [role='tab']`)).toMatch(/transition-property:\s*color, outline-color;/)
    expect(rules.get(`${shown}:focus-within > [role='tab']`)).toMatch(
      /transition-property:\s*color, border-color, outline-color, box-shadow;/,
    )
    // Nowhere else does a tab under the marker get a transition back.
    const eased = [...rules].filter(
      ([selector, body]) => selector.includes(':has(') && body.includes('transition'),
    )
    expect(eased.length).toBe(2)
  })

  it('tells a tab by its role: a tab inside a tooltip carries the tooltip’s data-slot, not the tab’s', () => {
    const onTabs = [...layer.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!).filter((sel) => sel.includes(':has('))
    for (const selector of onTabs) expect(selector).toMatch(/> \[role='tab'\]/)
    expect(layer).not.toContain("[data-slot='tabs-trigger']")
    // The only parts told by their slot are the ones nothing renders through: the list and the panel.
    expect([...new Set(bare.match(/\[data-slot='[\w-]+'\]/g))].sort()).toEqual([
      "[data-slot='tabs-content']",
      "[data-slot='tabs-list']",
    ])
  })
})

describe('a press', () => {
  const layer = block(bare, /@layer motion\b/)

  it('covers the strip the pressed control shrank away from, under its content, so a click at its edge still lands', () => {
    const pressed = ".motion-press:active:not(:disabled, [aria-disabled='true'])"
    expect(block(layer, /\.motion-press:active:not\(:disabled, \[aria-disabled='true'\]\)\s*\{/)).toContain(
      'scale: var(--motion-press)',
    )
    const cover = block(layer, /\.motion-press:active:not\(:disabled, \[aria-disabled='true'\]\)::after\s*\{/)
    expect(layer).toContain(`${pressed}::after`)
    expect(cover).toContain("content: ''")
    expect(cover).toContain('position: absolute')
    expect(cover).toContain('z-index: -1')
    // Half of what the control lost on each side, measured in the shrunken control's own size, and 3px more:
    // a look may push its pressed button into its shadow, by 2px at most.
    expect(cover).toContain('inset: calc((1 - 1 / var(--motion-press)) * 50% - 3px)')
    for (const press of [0.97, 0.96, 0.9]) {
      const covered = press * (1 + 2 * (1 / press - 1) * 0.5)
      expect(covered).toBeCloseTo(1, 10)
    }
  })

  /**
   * The opening tags of `name` in a source, each with its props. A prop's value is a string in double quotes
   * or an expression in braces (an arrow, a comparison, a comment), and neither ends the tag.
   */
  function openingTags(source: string, name: string): string[] {
    const tags: string[] = []
    for (const found of source.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
      let depth = 0
      let quoted = false
      for (let i = found.index; i < source.length; i++) {
        const c = source[i]!
        if (depth === 0 && c === '"') quoted = !quoted
        else if (quoted) continue
        else if (c === '{') depth++
        else if (c === '}') depth--
        else if (c === '>' && depth === 0) {
          tags.push(source.slice(found.index, i + 1))
          break
        }
      }
    }
    return tags
  }
  /** What would clip the cover of a pressed control, or take its ::after for something else. */
  const CLIPS =
    /(?<![\w-])(?:overflow-(?:hidden|clip|auto|scroll|[xy]-(?:hidden|clip|auto|scroll))|truncate|line-clamp-[\w[\]]+|after:[^\s'"`]+)/

  it('no pressed control clips its content or draws an ::after of its own: either would leave the strip uncovered', () => {
    const files = [here('../components'), here('../routes')]
      .flatMap(sources)
      .filter((f) => f.endsWith('.tsx'))
    const found: string[] = []
    let buttons = 0
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8')
      const worn = [
        ...openingTags(source, 'Button'),
        ...source.split('\n').filter((line) => /buttonVariants\(|motion-press/.test(line)),
      ]
      buttons += worn.length
      for (const tag of worn) {
        const clip = CLIPS.exec(tag)
        if (clip) found.push(`${file.slice(file.indexOf('src/'))}: ${clip[0]} on ${tag.slice(0, 60)}`)
      }
    }
    expect(buttons).toBeGreaterThan(100)
    expect(found).toEqual([])
    // The scan reads a whole opening tag, and stops at its end: a child that truncates is its own business.
    const open = `<Button onClick={() => go(a > b) /* it's */} className="w-full truncate [&>svg]:size-3">`
    const tag = openingTags(`${open}\n<span className="overflow-hidden" />`, 'Button')
    expect(tag).toEqual([open])
    expect(CLIPS.test(tag[0]!)).toBe(true)
    expect(CLIPS.test('<Button className="after:absolute after:-inset-2">')).toBe(true)
    expect(CLIPS.test('<Button className="max-w-full min-w-0 gap-1">')).toBe(false)
  })
})

describe('a view and a tab’s panel arriving', () => {
  const layer = block(bare, /@layer motion\b/)

  it('fades a panel drawn for a picked tab like a page: opacity alone, the fast time, enter curve', () => {
    const fade = block(layer, /(?<!,\s*)\[data-slot='tabs-content'\]\[data-motion-arrive\]\s*\{/)
    expect(fade).toContain('animation: motion-fade-in var(--motion-fast) var(--motion-ease-enter) backwards')
    // The fade of other content keeps the base time.
    expect(block(layer, /\.motion-fade\s*\{/)).toContain(
      'animation: motion-fade-in var(--motion-base) var(--motion-ease-enter) backwards',
    )
    // Only a panel that carries the attribute: one drawn with its page has none.
    expect(layer).not.toMatch(/\[data-slot='tabs-content'\](?!\[data-motion-arrive\])/)
  })

  it('keeps the panel’s fade under reduced motion, over the reduced base time: the shorter of the two there', () => {
    const reducedLayer = block(block(bare, /@media \(prefers-reduced-motion: reduce\)/), /@layer motion\b/)
    expect(reducedLayer).toMatch(
      /\[data-slot='tabs-content'\]\[data-motion-arrive\],[^{]*\{\s*animation: motion-fade-in var\(--motion-base\) ease-out backwards !important/,
    )
  })
})

describe('components write no duration or curve of their own', () => {
  const folders = [here('../components'), here('../routes')]
  const files = folders.flatMap(sources)

  it('scans the components and the routes', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.some((file) => file.endsWith('components/ui/dialog.tsx'))).toBe(true)
    expect(files.some((file) => file.endsWith('routes/__root.tsx'))).toBe(true)
  })

  it('finds none', () => {
    const found: string[] = []
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        for (const [pattern, what] of OWN_NUMBERS)
          if (pattern.test(line)) found.push(`${file.slice(file.indexOf('src/'))}:${i + 1}: ${what}`)
      })
    }
    expect(found).toEqual([])
  })

  it('catches each kind when one is written', () => {
    const caught = (line: string) => OWN_NUMBERS.some(([pattern]) => pattern.test(line))
    for (const line of [
      'className="transition-opacity duration-150"',
      "'md:motion-safe:duration-200 md:motion-safe:ease-out'",
      'className="duration-[250ms]"',
      'className="transition ease-[cubic-bezier(0.2,0,0,1)]"',
      'className="ease-in-out"',
      'className="animate-in delay-150"',
      "style={{ transition: 'opacity 200ms' }}",
      "style={{ transitionDuration: '0.3s' }}",
      "style={{ animation: 'spin 1s linear infinite' }}",
      'className="md:[transition-delay:0s,0s,200ms]"',
      "easing: 'cubic-bezier(0.4, 0, 0.2, 1)'",
    ])
      expect(caught(line), line).toBe(true)
    for (const line of [
      'className="transition-opacity duration-base ease-enter"',
      "'md:motion-safe:duration-slow md:motion-safe:ease-move'",
      'className="md:[transition-delay:0s,0s,var(--motion-slow)]"',
      "style={{ transition: 'opacity var(--motion-fast) var(--motion-ease-standard)' }}",
      'className="animate-spin"',
      'const PEEK_CLOSE_MS = 250',
      'className="pt-2 ease-spring"',
    ])
      expect(caught(line), line).toBe(false)
  })
})
