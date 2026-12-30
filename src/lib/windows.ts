import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

/**
 * The windows open over the page, the one on top last: a dialog, a panel under its button, the list of a select, a
 * picture. The browser's Back closes the one on top and stays on the page (`BackClosesWindows`): on a phone it is how
 * one leaves what covers the screen.
 */
type Window = { close: () => void }
let open: Window[] = []
const watchers = new Set<() => void>()

const set = (next: Window[]) => {
  open = next
  for (const watcher of watchers) watcher()
}
const watch = (watcher: () => void) => {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

export const anyWindowOpen = () => open.length > 0
export const useAnyWindowOpen = () => useSyncExternalStore(watch, anyWindowOpen, () => false)

/** Closes the window on top as its own Escape does. False when there is none. */
export function closeTopWindow(): boolean {
  const top = open.at(-1)
  top?.close()
  return top !== undefined
}

/** Counts a window as open while it is, with how it closes. */
export function useWindow(isOpen: boolean, close: () => void) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!isOpen) return
    const window: Window = { close: () => latest.current() }
    set([...open, window])
    return () => set(open.filter((w) => w !== window))
  }, [isOpen])
}

/** What a change of a base-ui root's open state comes with, as far as this file reads it. */
type Details = { isCanceled?: boolean }

/**
 * The open state of a base-ui root, whoever holds it, counted as a window: spread what it returns on the root.
 * `inAddress`: the page's address says it is open (a link leads to it), so Back closes it by itself.
 */
export function useRootWindow<D>({
  open: given,
  defaultOpen = false,
  onOpenChange,
  inAddress = false,
}: {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean, details: D) => void
  inAddress?: boolean
}) {
  const [own, setOwn] = useState(defaultOpen)
  const isOpen = given ?? own
  const change = (next: boolean, details: D) => {
    onOpenChange?.(next, details)
    if (!(details as Details).isCanceled) setOwn(next)
  }
  useWindow(isOpen && !inAddress, () => change(false, BACK as D))
  return { open: isOpen, onOpenChange: change }
}

/** The details of a change Back makes, in the shape of base-ui's: nothing pressed it on the page. */
const BACK = {
  reason: 'none',
  event: typeof Event === 'undefined' ? undefined : new Event('back'),
  isCanceled: false,
  isPropagationAllowed: false,
  cancel() {},
  allowPropagation() {},
}
