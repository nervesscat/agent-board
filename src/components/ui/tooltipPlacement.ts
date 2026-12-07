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
 * box, and y where the hover started, so the bubble does not move up and down with the pointer.
 */
export function pointerAnchor({
  rect,
  pointer,
  startY,
}: {
  rect: { left: number; right: number }
  pointer: { x: number; y: number }
  startY: number
}): { x: number; y: number } {
  return { x: Math.min(Math.max(pointer.x, rect.left), rect.right), y: startY }
}
