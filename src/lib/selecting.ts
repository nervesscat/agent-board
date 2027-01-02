import { type PointerEvent, useRef } from 'react'

/** Whether words of this element are selected. */
function selectedIn(el: Element): boolean {
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && selection.containsNode(el, true)
}

/**
 * For a text that does something on a click: whether the click only selected words in it, to copy them, or took such a
 * selection away. Then it is no click on the text. `onPointerDownCapture` goes on the element with the click.
 */
export function useSelecting() {
  const before = useRef(false)
  return {
    onPointerDownCapture: (event: PointerEvent<Element>) => {
      before.current = selectedIn(event.currentTarget)
    },
    selecting: (el: Element) => before.current || selectedIn(el),
  }
}
