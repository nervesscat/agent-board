/**
 * The CrossBoard logo: a toy board seen from above, with six pegs and one cable that joins two of them. This is
 * the one drawing every copy of the logo comes from. Its shapes are always these; its colours are given to it:
 *
 * - On a page they come from the look (`PAGE`): each look sets the `--mark-*` variables in its own folder under
 *   src/themes, light and dark, and the plain look in src/styles.css. They change with the look at once.
 * - A file has no look to follow, so the icons keep the toy board's colours (`FILE`): the tab's, the phone's and
 *   the desktop app's, which `node scripts/brand-icons.mjs` writes from here.
 *
 * It comes in two sizes on one 64 by 64 grid. The small one is for up to 36 px: at 16 px one pixel is 4 units, and
 * its pegs and its cable sit on whole pixels. The large one is for 48 px and more: the board has its plywood side,
 * and the two plugs of the cable look at each other.
 */
export const MARK_VIEW_BOX = '0 0 64 64'

interface MarkColours {
  board: string
  cable: string
  peg: string
  /** The shadow of a piece on the board. */
  shade: string
  /** The board's side: its two layers. */
  side: string
  sideDark: string
  eye: string
  pupil: string
  /** The board's edge, for a look whose board is close to what is behind it; none in the files. */
  line?: string
}

const FILE: MarkColours = {
  board: '#0c6f50',
  cable: '#ffcb3d',
  peg: '#fff7f0',
  shade: '#06402e',
  side: '#ecc995',
  sideDark: '#c08d52',
  eye: '#fff7f0',
  pupil: '#0b2b22',
}
const PAGE: MarkColours = {
  board: 'var(--mark-board)',
  cable: 'var(--mark-cable)',
  peg: 'var(--mark-peg)',
  shade: 'var(--mark-shade)',
  side: 'var(--mark-side)',
  sideDark: 'var(--mark-side-dark)',
  eye: 'var(--mark-eye)',
  pupil: 'var(--mark-pupil)',
  line: 'var(--mark-line)',
}

const edge = (line: string | undefined) =>
  line
    ? `<rect x="1.5" y="1.5" width="61" height="61" rx="12.5" fill="none" stroke="${line}" stroke-width="3"/>`
    : ''

/** The board, the four pegs without a plug, then the cable: from the top left peg to the bottom right one. */
const small = (c: MarkColours) =>
  `<rect width="64" height="64" rx="14" fill="${c.board}"/>` +
  edge(c.line) +
  [
    [28, 12],
    [44, 12],
    [12, 44],
    [28, 44],
  ]
    .map(([x, y]) => `<rect x="${x}" y="${y}" width="8" height="8" rx="2" fill="${c.peg}"/>`)
    .join('') +
  `<path fill="none" stroke="${c.cable}" stroke-width="12" stroke-linecap="round" d="M16 16C16 38 48 26 48 48"/>`

const CABLE = 'M14 16C14 38 50 20 50 42'
const disc = (x: number, y: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`

/** The pegs, the cable and its two plugs, on nothing: an icon that must fill its square draws its own ground. */
function pieces(c: MarkColours): string {
  /** A piece standing on the board: its shadow, then itself. */
  const standing = (x: number, y: number, r: number, fill: string) =>
    disc(x, y + 2, r, c.shade) + disc(x, y, r, fill)
  /** A plug with two eyes that look at the other plug: `look` is where, from the middle of each eye. */
  const plug = (x: number, y: number, look: number) =>
    standing(x, y, 9, c.cable) +
    [-3.6, 3.6]
      .map((dx) => disc(x + dx, y - 0.5, 3.3, c.eye) + disc(x + dx + look, y - 0.5 + look, 1.8, c.pupil))
      .join('')
  return (
    [
      [32, 16],
      [50, 16],
      [14, 42],
      [32, 42],
    ]
      .map(([x, y]) => standing(x, y, 5, c.peg))
      .join('') +
    `<path d="${CABLE}" transform="translate(0 2)" fill="none" stroke="${c.shade}" stroke-width="9" stroke-linecap="round"/>` +
    `<path d="${CABLE}" fill="none" stroke="${c.cable}" stroke-width="9" stroke-linecap="round"/>` +
    plug(14, 16, 1) +
    plug(50, 42, -1)
  )
}

/** The board on its two layers of plywood, with everything on it. */
const large = (c: MarkColours) =>
  `<rect x="1" y="7" width="62" height="56" rx="14" fill="${c.sideDark}"/>` +
  `<rect x="1" y="4" width="62" height="56" rx="14" fill="${c.side}"/>` +
  `<rect x="1" y="1" width="62" height="56" rx="14" fill="${c.board}"/>` +
  pieces(c)

/** For a page: the colours of the look on it. */
export const PAGE_MARK = small(PAGE)
export const PAGE_MARK_LARGE = large(PAGE)

/** For the icon files: colours of their own. */
export const FILE_MARK = small(FILE)
export const FILE_MARK_LARGE = large(FILE)
export const FILE_PIECES = pieces(FILE)
/** The green of the board, for an icon whose system cuts the shape itself. */
export const FILE_GROUND = FILE.board

/** A whole SVG document of one of the drawings. */
export const markSvg = (drawing: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEW_BOX}">${drawing}</svg>\n`
