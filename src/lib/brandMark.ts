/**
 * The CrossBoard logo: a toy board seen from above, with six pegs and one cable that joins two of them. This is
 * the one drawing every copy of the logo comes from: the top bar and the sign-in pages draw it from here, and
 * `node scripts/brand-icons.mjs` writes the tab's icon, the phone's and the desktop app's from it.
 *
 * It comes in two sizes on one 64 by 64 grid. `MARK` is for up to 32 px: at 16 px one pixel is 4 units, and its
 * pegs and its cable sit on whole pixels. `MARK_LARGE` is for 48 px and more: the board has its plywood side, and
 * the two plugs of the cable look at each other.
 */
export const MARK_VIEW_BOX = '0 0 64 64'

const GREEN = '#0c6f50'
const PIT = '#06402e'
const YELLOW = '#ffcb3d'
const CHALK = '#fff7f0'
const INK = '#0b2b22'

/** The four pegs without a plug, then the cable: from the top left peg to the bottom right one. */
const SMALL_PIECES =
  [
    [28, 12],
    [44, 12],
    [12, 44],
    [28, 44],
  ]
    .map(([x, y]) => `<rect x="${x}" y="${y}" width="8" height="8" rx="2.5" fill="${CHALK}"/>`)
    .join('') +
  `<path fill="none" stroke="${YELLOW}" stroke-width="12" stroke-linecap="round" d="M16 16C16 38 48 26 48 48"/>`

export const MARK = `<rect width="64" height="64" rx="14" fill="${GREEN}"/>${SMALL_PIECES}`

const CABLE = 'M14 16C14 38 50 20 50 42'
const disc = (x: number, y: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`
/** A piece standing on the board: its shadow, then itself. */
const standing = (x: number, y: number, r: number, fill: string) =>
  disc(x, y + 2, r, PIT) + disc(x, y, r, fill)
/** A plug with two eyes that look at the other plug: `look` is where, from the middle of each eye. */
const plug = (x: number, y: number, look: number) =>
  standing(x, y, 9, YELLOW) +
  [-3.6, 3.6]
    .map((dx) => disc(x + dx, y - 0.5, 3.3, CHALK) + disc(x + dx + look, y - 0.5 + look, 1.8, INK))
    .join('')

/** The pegs, the cable and its two plugs, on nothing: an icon that must fill its square draws its own ground. */
export const LARGE_PIECES =
  [
    [32, 16],
    [50, 16],
    [14, 42],
    [32, 42],
  ]
    .map(([x, y]) => standing(x, y, 5, CHALK))
    .join('') +
  `<path d="${CABLE}" transform="translate(0 2)" fill="none" stroke="${PIT}" stroke-width="9" stroke-linecap="round"/>` +
  `<path d="${CABLE}" fill="none" stroke="${YELLOW}" stroke-width="9" stroke-linecap="round"/>` +
  plug(14, 16, 1) +
  plug(50, 42, -1)

/** The board, green on its two layers of plywood, with everything on it. */
export const MARK_LARGE =
  `<rect x="1" y="7" width="62" height="56" rx="14" fill="#c08d52"/>` +
  `<rect x="1" y="4" width="62" height="56" rx="14" fill="#ecc995"/>` +
  `<rect x="1" y="1" width="62" height="56" rx="14" fill="${GREEN}"/>` +
  LARGE_PIECES

/** The green of the board, for an icon whose system cuts the shape itself. */
export const MARK_GROUND = GREEN

/** A whole SVG document of one of the drawings. */
export const markSvg = (drawing: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEW_BOX}">${drawing}</svg>\n`
