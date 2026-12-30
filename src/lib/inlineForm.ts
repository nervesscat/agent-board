import { type KeyboardEvent, useEffect, useState } from 'react'

import { composing } from '#/lib/composing'

const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''

/**
 * A form that opens in the page, in the place of a row or under a list, closes as a window does: Escape is its Cancel
 * (`cancel`, which asks first when something was typed), and the focus goes back to the button that opened it. A row
 * drawn again has a new button: the one of the same name takes it. The answer goes on the form's `onKeyDown`.
 */
export function useInlineForm(cancel: () => void) {
  // Read as the form is first drawn, before its first field takes the focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement))
  useEffect(() => {
    if (!(opener instanceof HTMLButtonElement)) return
    const name = nameOf(opener)
    return () => {
      requestAnimationFrame(() => {
        // Something else has it by now: a button of its own the page chose, or where the person went on.
        if (document.activeElement && document.activeElement !== document.body) return
        const back = opener.isConnected
          ? opener
          : [...document.querySelectorAll('button')].find((b) => nameOf(b) === name)
        back?.focus()
      })
    }
  }, [opener])
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || composing(event)) return
    // A list the form has open is outside it in the page: Escape closes that one alone.
    if (!event.currentTarget.contains(event.target as Node)) return
    // In a window Escape is the window's.
    if (event.currentTarget.closest('[role=dialog]')) return
    event.stopPropagation()
    cancel()
  }
}
