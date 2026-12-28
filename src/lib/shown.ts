import { createContext } from 'react'

/** Whether the page around it (a ticket's) is the one shown, or one put away for the next. */
export const Shown = createContext(true)

/**
 * Whether an element is on the screen's page: not in a hidden tab, nor on a page put away (`data-put-away`, in
 * styles.css), whose elements keep their boxes.
 */
export const isShown = (el: Element): boolean =>
  typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0
