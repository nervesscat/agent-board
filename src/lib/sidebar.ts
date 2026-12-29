import type { TFunction } from 'i18next'
import { useCallback, useEffect, useState } from 'react'

import { shared } from '#/i18n'
import { useHydrated } from '#/lib/useHydrated'

/**
 * How the project sidebar shows on desktop: in full, shrunk to its icons, or hidden (a hover on the left
 * border shows it for a moment). The toggle cycles through them in this order.
 */
export const SIDEBAR_MODES = ['expanded', 'shrunk', 'hidden'] as const
export type SidebarMode = (typeof SIDEBAR_MODES)[number]

/** Per browser, not per project or per account. */
export const SIDEBAR_STORAGE_KEY = 'agent-board.sidebar'

export function nextSidebarMode(mode: SidebarMode): SidebarMode {
  return SIDEBAR_MODES[(SIDEBAR_MODES.indexOf(mode) + 1) % SIDEBAR_MODES.length]
}

/** The toggle's name in the language shown: what its next press does. */
export const sidebarToggleLabel = (mode: SidebarMode, t: TFunction = shared.t): string =>
  t(`projectNav.toggle.${mode}`)

/** The same, as a table, in the language shown when it is read. */
export const SIDEBAR_TOGGLE_LABEL: Record<SidebarMode, string> = {
  get expanded() {
    return sidebarToggleLabel('expanded')
  },
  get shrunk() {
    return sidebarToggleLabel('shrunk')
  },
  get hidden() {
    return sidebarToggleLabel('hidden')
  },
}

/** A stored value that is not a mode (or no value at all) means the sidebar as it always was. */
export function parseSidebarMode(value: unknown): SidebarMode {
  return (SIDEBAR_MODES as readonly unknown[]).includes(value) ? (value as SidebarMode) : 'expanded'
}

function storedMode(): SidebarMode {
  try {
    return parseSidebarMode(localStorage.getItem(SIDEBAR_STORAGE_KEY))
  } catch {
    // Storage can be blocked (private modes, a disabled cookie setting): the sidebar then starts expanded.
    return 'expanded'
  }
}

/**
 * The remembered mode, a setter that remembers the choice, and whether the remembered mode is showing yet. The stored value is read after mount, not in
 * the first render: the server has none, so the first render must match its HTML (a returning visitor who
 * hid the sidebar sees it expanded for a moment, then hidden).
 */
export function useSidebarMode() {
  // Past the page's first load there is no server HTML to match: a sidebar that opens with a page (from Home to a
  // project) shows in its mode at once.
  const hydrated = useHydrated()
  const [mode, setMode] = useState<SidebarMode>(() => (hydrated ? storedMode() : 'expanded'))
  // True from the render that shows the remembered mode (or the default, when there is none to read).
  const [ready, setReady] = useState(hydrated)
  useEffect(() => {
    setMode(storedMode())
    setReady(true)
  }, [])
  const choose = useCallback((next: SidebarMode) => {
    setMode(next)
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, next)
    } catch {
      // The choice still holds for this visit; it is only not remembered.
    }
  }, [])
  return [mode, choose, ready] as const
}
