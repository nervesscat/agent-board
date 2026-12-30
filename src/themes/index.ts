import { theme as aero } from './aero'
import { theme as blueprint } from './blueprint'
import { theme as botanic } from './botanic'
import { theme as brutalist } from './brutalist'
import { theme as chalk } from './chalk'
import { theme as clay } from './clay'
import { theme as deco } from './deco'
import { theme as editorial } from './editorial'
import { theme as midcentury } from './midcentury'
import { theme as pixel } from './pixel'
import { theme as retroOs } from './retro-os'
import { theme as riso } from './riso'
import { theme as synthwave } from './synthwave'
import { theme as terminal } from './terminal'
import { theme as toy } from './toy'
import { theme as zen } from './zen'

/**
 * Every look a person can pick besides the plain one (which has no attribute), in the order the
 * picker shows them. The first is the look a new board starts in, which Settings calls Default. Each look is
 * its folder's CSS, imported by src/styles.css, and its `theme` export.
 */
const ALL = [
  toy,
  terminal,
  editorial,
  blueprint,
  pixel,
  aero,
  brutalist,
  chalk,
  zen,
  synthwave,
  retroOs,
  deco,
  riso,
  clay,
  botanic,
  midcentury,
] as const

export type LookSlug = (typeof ALL)[number]['slug']

/**
 * What the picker needs to know about one look: its slug (the value of `data-theme` on <html>, but for the toy
 * look: src/lib/look.ts), its name and the page colour for `<meta name="theme-color">` in each scheme. Its one line for the picker is in the
 * translation files, `lookText.<slug>`: a look without one does not compile.
 */
export interface Look {
  readonly slug: LookSlug
  readonly label: string
  readonly themeColor: { readonly light: string; readonly dark: string }
}

export const LOOKS: readonly Look[] = ALL

/** The slugs of `LOOKS`: a stored look is kept only when it is one of these. */
export const LOOK_SLUGS: readonly string[] = LOOKS.map((look) => look.slug)

/** The look with this slug, or undefined for the plain one and for any unknown value. */
export function lookOf(slug: string | null | undefined): Look | undefined {
  return LOOKS.find((look) => look.slug === slug)
}
