import { useEffect, useId, useSyncExternalStore } from 'react'

/** The names of the sections that hold a change until their own Save, by the section that holds it. */
let held: ReadonlyMap<string, string> = new Map()
const NONE: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

function hold(next: ReadonlyMap<string, string>) {
  held = next
  for (const listener of listeners) listener()
}

/**
 * Says that this section of the page, called `name`, holds a change that only its Save keeps, while `dirty`. Leaving
 * the page then asks first, once for all of them (UnsavedGuard, in the shell).
 */
export function useUnsaved(name: string, dirty: boolean) {
  const id = useId()
  useEffect(() => {
    if (!dirty) return
    hold(new Map(held).set(id, name))
    return () => {
      const next = new Map(held)
      next.delete(id)
      hold(next)
    }
  }, [id, name, dirty])
}

/** The names of the sections that hold a change now, in the order they were changed. */
export function useUnsavedSections(): string[] {
  const sections = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => held,
    () => NONE,
  )
  return [...sections.values()]
}
