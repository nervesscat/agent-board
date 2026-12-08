/**
 * Where a tooltip's bubble is anchored: the element it names, or the pointer over a wide element. The
 * decisions live here, apart from the component, so they can be tested without a browser.
 */

/** An element at least this many CSS pixels wide gets its bubble at the pointer, not at its edge. */
export const WIDE_TRIGGER_PX = 200

/** What opened the bubble: the pointer resting on the element, the keyboard focusing it, or anything else. */
export type OpenedBy = 'hover' | 'focus' | 'other'

/**
 * True when a bubble opened by this hover sits at the pointer: the element is wide, the pointer is a
 * mouse or a pen (a touch has no hover to follow), and it was the pointer that opened it, not focus.
 */
export function followsPointer({
  width,
  pointerType,
  openedBy,
}: {
  width: number
  pointerType: string
  openedBy: OpenedBy
}): boolean {
  return (
    width >= WIDE_TRIGGER_PX && (pointerType === 'mouse' || pointerType === 'pen') && openedBy === 'hover'
  )
}

/**
 * The point a pointer-anchored bubble sits against: x where the pointer is, held inside the element's
 * box. y keeps the bubble off the pointer, on the side it is placed on:
 * - above the pointer (`below` false): y is where the hover started while the pointer is below that, so
 *   the bubble does not follow a move down; once the pointer rises above it, y rises with the pointer.
 * - below the pointer (`below` true, after base-ui flipped it for want of room above): the mirror, so the
 *   bubble follows a move down with the pointer; a move up keeps the start, so the bubble stays below.
 * Either way the bubble never covers the pointer.
 */
export function pointerAnchor({
  rect,
  pointer,
  startY,
  below,
}: {
  rect: { left: number; right: number }
  pointer: { x: number; y: number }
  startY: number
  below: boolean
}): { x: number; y: number } {
  const y = below ? Math.max(startY, pointer.y) : Math.min(startY, pointer.y)
  return { x: Math.min(Math.max(pointer.x, rect.left), rect.right), y }
}

/** The side a pointer-anchored bubble is held on. */
export type Side = 'top' | 'bottom'

/** The gap between a bubble and its anchor point (its side offset). */
export const BUBBLE_GAP = 16

/** The space a bubble keeps from the window's edges (base-ui's collision padding). */
export const WINDOW_PAD = 5

/**
 * Whether a bubble of `height` fits on `side` of an anchor at `anchorY` inside a window `viewportHeight` tall.
 * Above: its top must clear the window's top by the padding, at the gap. Below: the window may shift it up, so
 * it fits as long as it can still sit wholly below the anchor, inside the window.
 */
export function fitsSide(side: Side, anchorY: number, height: number, viewportHeight: number): boolean {
  return side === 'top'
    ? anchorY - BUBBLE_GAP - height >= WINDOW_PAD
    : anchorY < viewportHeight - WINDOW_PAD - height
}

/**
 * The side a bubble opens on, at its start: above, if it fits there; below, if only that fits; above when
 * neither does (base-ui then shifts it inside the window).
 */
export function openSide(anchorY: number, height: number, viewportHeight: number): Side {
  if (fitsSide('top', anchorY, height, viewportHeight)) return 'top'
  if (fitsSide('bottom', anchorY, height, viewportHeight)) return 'bottom'
  return 'top'
}

/**
 * The ratchet: the anchor y of a bubble only moves away from the pointer, never back toward it. Above the
 * pointer that is the highest point the pointer has reached (the least y); below it, the lowest (the most).
 */
export function ratchetY(reached: number, pointerY: number, side: Side): number {
  return side === 'bottom' ? Math.max(reached, pointerY) : Math.min(reached, pointerY)
}

/**
 * The side a bubble is held on after a pointer move. The held side is kept while it fits. When it stops
 * fitting and the other side fits at the pointer, the held side switches to the other once, at that move,
 * anchored at the pointer, and never switches back in the same hover. Where neither side fits, it is kept
 * and base-ui shifts the bubble inside the window.
 */
export function holdSide({
  held,
  switched,
  reached,
  pointerY,
  height,
  viewportHeight,
}: {
  held: Side
  switched: boolean
  reached: number
  pointerY: number
  height: number
  viewportHeight: number
}): { held: Side; switched: boolean; reached: number } {
  const stay = ratchetY(reached, pointerY, held)
  if (switched || fitsSide(held, stay, height, viewportHeight)) return { held, switched, reached: stay }
  const other: Side = held === 'top' ? 'bottom' : 'top'
  if (fitsSide(other, pointerY, height, viewportHeight))
    return { held: other, switched: true, reached: pointerY }
  return { held, switched, reached: stay }
}
