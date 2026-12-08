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
