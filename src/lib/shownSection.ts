import { useEffect, useSyncExternalStore } from 'react'

/**
 * The section of a long page (Settings) the reader went to, by its title: the page knows it, and the path in the
 * top bar names it. None while the page is read from its top.
 */
let shown: string | undefined
const listeners = new Set<() => void>()

const show = (title: string | undefined) => {
  shown = title
  for (const listener of listeners) listener()
}

/** Said by the page, for as long as it is there. */
export function useShowSection(title: string | undefined) {
  useEffect(() => {
    show(title)
    return () => show(undefined)
  }, [title])
}

export const useShownSection = (): string | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => shown,
    () => undefined,
  )
