import type { BoardLook } from '#/db/defaultLook'
import { LOOK_SLUGS, LOOKS, lookOf } from '#/themes'

/**
 * The look of the board: the plain one, or one of the themes in src/themes. What a person picks is kept in
 * this browser under one key and applied on <html>: nothing for the plain look, `data-toy` for the toy one, and
 * `data-theme` with its slug for any other (src/themes/toy/index.css says why the toy look has an attribute of its
 * own). A browser that picked nothing shows the look the board starts in, which the server decides
 * (src/db/defaultLook.ts) and writes on <html> as `data-board-look`, with the look itself: the toy one on a new
 * board, the plain one on a board that was in use before the toy look existed. The colour the person picks for the simple kind of look is
 * kept under its own key and set on <html> as `--user-primary` (and `--user-primary-foreground`, the ink that
 * reads on it). Nothing else is written for a look: switching is these attributes alone.
 */

/** The stored look: a theme's slug, or `plain`; nothing while this browser has picked none. */
export const LOOK_KEY = 'look'
/** The look Settings calls Default: the one a new board starts in. */
export const TOY = 'toy' satisfies BoardLook
/** The look with nothing on <html>: black, white and grey. */
export const PLAIN = 'plain' satisfies BoardLook
/** The stored primary colour: a `#rrggbb`, or nothing for the look's own. */
export const PRIMARY_KEY = 'primary'
/** The scheme key of src/lib/theme.ts, read before first paint too. */
export const SCHEME_KEY = 'theme'

const HEX = /^#[0-9a-f]{6}$/i

/**
 * The ink that reads on a colour: white-ish or near-black, whichever has the higher WCAG contrast. It is
 * self-contained because the boot script below carries its source into the page.
 */
export function inkFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const channel = (shift: number) => {
    const c = ((n >> shift) & 255) / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
  const onWhite = 1.05 / (luminance + 0.05)
  const onBlack = (luminance + 0.05) / 0.05
  return onWhite >= onBlack ? '#fafafa' : '#171717'
}

/** Whether a value names a look: `plain`, or a theme's slug. */
const isLook = (slug: string | null): slug is string =>
  slug !== null && (slug === PLAIN || LOOK_SLUGS.includes(slug))

/** The look the board starts in, as the server wrote it on the page. */
export function pageBoardLook(): BoardLook {
  return document.documentElement.dataset.boardLook === TOY ? TOY : PLAIN
}

/** The look on this page: the one picked in this browser, else (none, or an unknown value) the board's own. */
export function readLook(): string {
  try {
    const saved = localStorage.getItem(LOOK_KEY)
    if (isLook(saved)) return saved
  } catch {}
  return pageBoardLook()
}

/** The primary colour stored in this browser, or null when the look's own is used. */
export function readPrimary(): string | null {
  try {
    const saved = localStorage.getItem(PRIMARY_KEY)
    if (saved !== null && HEX.test(saved)) return saved.toLowerCase()
  } catch {}
  return null
}

/**
 * Changes the scheme or the look of the whole page in one step. Each control fades its colours by itself when they
 * change, for a hover or a press: a page that turns dark would show white buttons and unreadable words meanwhile.
 */
export function atOnce(change: () => void): void {
  const root = document.documentElement
  root.toggleAttribute('data-switching', true)
  change()
  // The new colours are worked out while nothing may fade (motion.css), so nothing is left to fade after it.
  void document.body?.offsetHeight
  root.toggleAttribute('data-switching', false)
}

/** Puts a look on the page now, as the attribute it goes by; the plain look is none. Nothing else changes. */
export function applyLook(slug: string): void {
  const root = document.documentElement
  atOnce(() => {
    root.toggleAttribute('data-toy', slug === TOY)
    if (slug !== TOY && LOOK_SLUGS.includes(slug)) root.dataset.theme = slug
    else delete root.dataset.theme
  })
  syncChrome()
}

/** The attributes a look goes by, for an element of its own (<html> on the server, the picker's pictures). */
export function lookAttributes(slug: string | undefined): { 'data-toy'?: ''; 'data-theme'?: string } {
  if (slug === undefined || slug === PLAIN) return {}
  return slug === TOY ? { 'data-toy': '' } : { 'data-theme': slug }
}

/**
 * Picks a look for this browser and applies it at once. The plain look and the toy one are kept by name like any
 * other, so the choice holds whatever look the board starts in. An unknown slug forgets the choice.
 */
export function setLook(slug: string): void {
  const known = isLook(slug)
  try {
    if (known) localStorage.setItem(LOOK_KEY, slug)
    else localStorage.removeItem(LOOK_KEY)
  } catch {}
  applyLook(known ? slug : pageBoardLook())
}

/** Puts the picked primary colour on the page now (or the look's own, for null). */
export function applyPrimary(hex: string | null): void {
  const root = document.documentElement
  if (hex !== null && HEX.test(hex)) {
    root.style.setProperty('--user-primary', hex)
    root.style.setProperty('--user-primary-foreground', inkFor(hex))
  } else {
    root.style.removeProperty('--user-primary')
    root.style.removeProperty('--user-primary-foreground')
  }
}

/** Picks the primary colour for this browser and applies it at once. */
export function setPrimary(hex: string | null): void {
  try {
    if (hex !== null && HEX.test(hex)) localStorage.setItem(PRIMARY_KEY, hex.toLowerCase())
    else localStorage.removeItem(PRIMARY_KEY)
  } catch {}
  applyPrimary(hex !== null && HEX.test(hex) ? hex.toLowerCase() : null)
}

/**
 * The phone's status bar and overscroll colour: the look's page colour in the scheme on the page, or the
 * plain look's. Called whenever the look or the scheme changes, so the `theme-color` tag always matches.
 */
export function syncChrome(): void {
  const root = document.documentElement
  const dark = root.classList.contains('dark')
  const look = lookOf(root.dataset.toy === undefined ? root.dataset.theme : TOY)
  const colour = look ? look.themeColor[dark ? 'dark' : 'light'] : dark ? '#0a0a0a' : '#ffffff'
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
  }
  meta.content = colour
}

/**
 * Runs in the head, before the stylesheet, so the first paint already has the stored scheme, look and
 * colour (no flash of another look). <html> comes with the board's own look on it: only what this browser
 * picked changes it. It must stay self-contained: its source is written into the page.
 */
function bootLook(
  data: {
    looks: Record<string, { light: string; dark: string }>
    look: string
    plain: string
    toy: string
    scheme: string
    primary: string
  },
  ink: (hex: string) => string,
) {
  var root = document.documentElement
  try {
    var saved = localStorage.getItem(data.scheme)
    var dark =
      saved === 'dark' || (saved !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    if (dark) root.classList.add('dark')
    var look = localStorage.getItem(data.look)
    if (look !== null && (look === data.plain || Object.prototype.hasOwnProperty.call(data.looks, look))) {
      root.removeAttribute('data-toy')
      if (look === data.toy) root.setAttribute('data-toy', '')
      else if (look !== data.plain) root.setAttribute('data-theme', look)
    }
    var colour = localStorage.getItem(data.primary)
    if (colour !== null && /^#[0-9a-f]{6}$/i.test(colour)) {
      root.style.setProperty('--user-primary', colour.toLowerCase())
      root.style.setProperty('--user-primary-foreground', ink(colour))
    }
    var meta = document.querySelector('meta[name="theme-color"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.setAttribute('name', 'theme-color')
      document.head.appendChild(meta)
    }
    var current = root.getAttribute('data-toy') === null ? root.getAttribute('data-theme') : data.toy
    var page =
      current !== null && data.looks[current]
        ? data.looks[current][dark ? 'dark' : 'light']
        : dark
          ? '#0a0a0a'
          : '#ffffff'
    meta.setAttribute('content', page)
  } catch {}
}

/** The boot script's source, with the looks' page colours and the storage keys in it. */
export const LOOK_BOOT = `(${bootLook.toString()})(${JSON.stringify({
  looks: Object.fromEntries(LOOKS.map((look) => [look.slug, look.themeColor])),
  look: LOOK_KEY,
  plain: PLAIN,
  toy: TOY,
  scheme: SCHEME_KEY,
  primary: PRIMARY_KEY,
})}, ${inkFor.toString()});`
