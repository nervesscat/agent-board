import type { AnyRouter, RouterHistory } from '@tanstack/react-router'

import { moduleOf } from '#/lib/lastModule'
import { cameBack } from '#/lib/reveal'

/**
 * The pages this tab went through, in the order of the browser's own history, so that a page opened by a link can
 * offer the way back to the one the link was on. Going back is a step through that history, never a new visit: the
 * page comes back as the browser's Back brings it, with its scroll, tab, filters and open threads.
 *
 * Kept in this tab's storage for a reload. An entry is known by the key the router gives it, so a history this trail
 * does not know (another site on the way, an address typed in) offers nothing rather than a wrong page.
 */

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The page was chosen from a menu, not followed from the page before it: it has no way back to offer. */
    newStart?: true
  }
}

/** The history state of a page chosen from a menu: the sidebar, the top bar, the project picker, the path. */
export const NEW_START = { newStart: true } as const

/** One entry of the history. */
export interface Stop {
  key: string
  /** Its page, as the router names it (without the base a preview is served under). */
  pathname: string
  /** Its whole address, for a link to it. */
  href: string
  start: boolean
}

export interface Trail {
  stops: readonly Stop[]
  /** Which of them is shown. */
  at: number
}

/** More pages than anyone goes back through one by one. */
const MOST = 100

/** The same page at two addresses: a ticket is one wherever it is opened from, and a tab, a filter or a #section is no page. */
export function pageOf(pathname: string): string {
  const ticket = ticketOf(pathname)
  return ticket ? `ticket ${ticket}` : pathname.replace(/%2C/gi, ',').replace(/(.)\/+$/, '$1')
}

/** The id of the ticket whose page this is. */
export const ticketOf = (pathname: string): string | undefined =>
  moduleOf(pathname) && /\/features\/(\d+)\/?$/.exec(pathname)?.[1]

/** What a move of the history makes of the trail. `back`: to an entry that was there, not by a link. */
export function moveTrail(trail: Trail, stop: Stop, move: 'replace' | 'push' | 'back'): Trail {
  if (move === 'replace') {
    const was = trail.stops[trail.at]
    // The page puts a filter in its address, or a redirect goes on: it was still chosen from the menu.
    const now = { ...stop, start: stop.start || (was?.start ?? false) }
    return { stops: trail.stops.map((s, i) => (i === trail.at ? now : s)), at: trail.at }
  }
  const known = trail.stops.findIndex((s) => s.key === stop.key)
  if (known >= 0) return { stops: trail.stops, at: known }
  if (move === 'back') return { stops: [stop], at: 0 }
  const stops = [...trail.stops.slice(0, trail.at + 1), stop].slice(-MOST)
  return { stops, at: stops.length - 1 }
}

/** The page the one shown was opened from, and how many steps of the history back it is. */
export function wayBack({ stops, at }: Trail): { stop: Stop; steps: number } | null {
  const here = stops[at] && pageOf(stops[at].pathname)
  for (let i = at; i > 0; i--) {
    if (stops[i]!.start) return null
    const stop = stops[i - 1]!
    if (pageOf(stop.pathname) !== here) return { stop, steps: at - i + 1 }
  }
  return null
}

const isStop = (s: unknown): s is Stop => {
  const { key, pathname, href, start } = (s ?? {}) as Record<string, unknown>
  return [key, pathname, href].every((v) => typeof v === 'string') && typeof start === 'boolean'
}

/** The trail a tab kept, when the entry it shows is on it; otherwise one that starts here. */
export function resumeTrail(saved: string | null, stop: Stop): Trail {
  try {
    const stops: unknown = JSON.parse(saved ?? '[]')
    const at = Array.isArray(stops) && stops.every(isStop) ? stops.findIndex((s) => s.key === stop.key) : -1
    if (at >= 0) return { stops: stops as Stop[], at }
  } catch {}
  return { stops: [stop], at: 0 }
}

let trail: Trail | null = null
const listeners = new Set<() => void>()

export const currentTrail = () => trail
export function subscribeTrail(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Follows the router's history from its start. After followHistory, which tells a return from an arrival. */
export function followTrail(router: Pick<AnyRouter, 'basepath'> & { history: RouterHistory }) {
  if (typeof window === 'undefined') return
  const base = router.basepath.replace(/\/+$/, '')
  // A preview in a window of the board shares the tab's storage, and has a history of its own.
  const kept = `trail${base}`
  const stopAt = ({ pathname, href, state }: RouterHistory['location']): Stop => ({
    key: state.__TSR_key ?? '',
    pathname: (pathname.startsWith(`${base}/`) && pathname.slice(base.length)) || '/',
    href,
    start: state.newStart === true,
  })
  const show = (next: Trail) => {
    trail = next
    try {
      sessionStorage.setItem(kept, JSON.stringify(next.stops))
    } catch {}
    for (const listener of listeners) listener()
  }
  let saved: string | null = null
  try {
    saved = sessionStorage.getItem(kept)
  } catch {}
  show(resumeTrail(saved, stopAt(router.history.location)))
  router.history.subscribe(({ action, location }) => {
    const move = action.type === 'REPLACE' ? 'replace' : cameBack() ? 'back' : 'push'
    show(moveTrail(trail!, stopAt(location), move))
  })
}
