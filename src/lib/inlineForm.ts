import { type KeyboardEvent, useEffect, useState } from 'react'

import { composing } from '#/lib/composing'

const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''

/**
 * What opens in the place of something on the page gives the focus back when it closes: to the button that opened it,
 * or, drawn again, to the one of the same name, first of all in the same part of the page (every post has an Edit).
 */
export function useFocusBack() {
  // Read as the form is first drawn, before its first field takes the focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement))
  useEffect(() => {
    if (!(opener instanceof HTMLElement) || opener === document.body) return
    const name = nameOf(opener)
    const part = opener.closest('article, section, li')
    // The text itself opens its editor too, and reads differently once it is saved: its part's first button then.
    const text = !(opener instanceof HTMLButtonElement)
    return () => {
      requestAnimationFrame(() => {
        // Something else has it by now: a button of its own the page chose, or where the person went on.
        if (document.activeElement && document.activeElement !== document.body) return
        const named = (within: ParentNode | null) =>
          within && [...within.querySelectorAll('button')].find((b) => text || nameOf(b) === name)
        const back = opener.isConnected
          ? opener
          : (named(part?.isConnected ? part : null) ?? (text ? null : named(document)))
        // The page stays where the person was reading.
        back?.focus({ preventScroll: true })
      })
    }
  }, [opener])
}

/** `useFocusBack` for an editor drawn in one branch of a component: it lives as long as that branch does. */
export function FocusBack() {
  useFocusBack()
  return null
}

/**
 * A form that opens in the page, in the place of a row or under a list, closes as a window does: Escape is its Cancel
 * (`cancel`, which asks first when something was typed), and the focus goes back to the button that opened it. The
 * answer goes on the form's `onKeyDown`.
 */
export function useInlineForm(cancel: () => void) {
  useFocusBack()
  // Opened at the bottom of the screen or of a window's list, its Save is in sight too. One longer than that stays.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const form = document.activeElement?.closest('form')
      if (form && form.offsetHeight < window.innerHeight / 2) form.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])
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
