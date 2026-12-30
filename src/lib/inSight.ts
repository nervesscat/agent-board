import { type RefObject, useEffect, useRef } from 'react'

import { prefersReducedMotion } from '#/lib/motion'

/**
 * Keeps the chosen tab of a strip that scrolls sideways in sight as the choice changes. On a phone it can be past the
 * strip's edge, and then nothing on the screen says which one is on. Only the strip moves, never the page, and only
 * when the tab is cut: a strip the reader has moved by hand stays where it is.
 */
export function useChosenInSight(strip: RefObject<HTMLElement | null>, chosen: string | undefined): void {
  const drawn = useRef(false)
  useEffect(() => {
    // The first one is in its place as the strip is drawn; a later one is gone to.
    const behavior = drawn.current && !prefersReducedMotion() ? 'smooth' : 'instant'
    drawn.current = true
    const row = strip.current
    const tab = row?.querySelector('[role=tab][aria-selected=true]')
    if (!row || !tab) return
    const box = row.getBoundingClientRect()
    const own = tab.getBoundingClientRect()
    if (own.left >= box.left && own.right <= box.right) return
    // In the middle, so that the tabs on both sides of it show there are more.
    const left = row.scrollLeft + own.left - box.left - (box.width - own.width) / 2
    row.scrollTo({ left, behavior })
  }, [strip, chosen])
}
