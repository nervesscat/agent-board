/** How far an arrow key scrolls, as the browsers do it. */
const LINE = 40

/**
 * Scrolls `box` as the browser would if the focus stood in it: arrows, Page Up and Down, Space, Home and End.
 * For a window that holds one long text beside its buttons. True when the key was one of these and there was
 * something to scroll; with the focus inside the box the browser does it itself.
 */
export function scrollByKey(box: HTMLElement | null, e: { key: string; shiftKey: boolean; target: unknown }) {
  const target = e.target as HTMLElement
  if (!box || box.contains(target) || box.scrollHeight <= box.clientHeight) return false
  // Space presses the button it stands on.
  if (e.key === ' ' && target.closest('button, summary')) return false
  const page = box.clientHeight * 0.9
  const by: Record<string, number> = {
    ArrowDown: LINE,
    ArrowUp: -LINE,
    PageDown: page,
    PageUp: -page,
    ' ': e.shiftKey ? -page : page,
    Home: -box.scrollHeight,
    End: box.scrollHeight,
  }
  const top = by[e.key]
  if (top === undefined) return false
  box.scrollBy({ top })
  return true
}
