import { useRef } from 'react'

const hasSelection = () => !!window.getSelection()?.toString()

/**
 * For a text that does something on a click: whether the click only selected words in it, to copy them, or took such a
 * selection away. Then it is no click on the text. `onPointerDownCapture` goes on the element with the click.
 */
export function useSelecting() {
  const before = useRef(false)
  return {
    onPointerDownCapture: () => {
      before.current = hasSelection()
    },
    selecting: () => before.current || hasSelection(),
  }
}
