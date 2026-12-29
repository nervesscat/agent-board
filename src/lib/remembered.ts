import { type AnyRouter, useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

// By its file name: a Node server loads this module as it is, with no alias to resolve.
import { useHydrated } from './useHydrated.ts'

/**
 * A choice a page keeps in its URL (so the server renders it, a link shares it and a reload keeps
 * it) and that this browser remembers for the next visit without one. Storage is read only after
 * mount: read while rendering, the browser's first render would disagree with the server's (which has
 * no storage), and React keeps the server's attributes, so a tab would show one choice and the page
 * another. With none in the URL, `restore` gets the remembered one, if any, to put in the URL, once
 * the move to the page has finished (`whenArrived`).
 */
export function useRestoreRemembered<T extends string>(
  key: string,
  current: T | undefined,
  allowed: readonly T[],
  restore: (value: T) => void,
) {
  const router = useRouter()
  useEffect(() => {
    if (current !== undefined) return
    return whenArrived(router, () => {
      const value = recall(key, allowed)
      if (value !== undefined) restore(value)
    })
    // Once per visit without a value in the URL: `allowed` is a constant and `restore` only navigates.
  }, [key, current])
}

/**
 * Runs `restore` once per visit to the page (per `key`), once the move to it has finished, when `needed`
 * holds as the page mounts: a visit whose URL names none of the page's choices takes the remembered ones.
 * Later changes of the URL do not run it again, so a choice the reader clears stays cleared.
 */
export function useRestoreOnArrival(key: string, needed: boolean, restore: () => void) {
  const router = useRouter()
  const latest = useRef({ needed, restore })
  latest.current = { needed, restore }
  useEffect(() => {
    if (!latest.current.needed) return
    return whenArrived(router, () => latest.current.restore())
  }, [key])
}

/** What whenArrived reads of the router. */
type Moving = Pick<AnyRouter, 'latestLocation' | 'stores' | 'subscribe'>

/**
 * Calls `then` once the router has finished the move to the page shown, at once if it has: until
 * then, a page puts nothing in its URL by itself. The page mounts while the move to it is still
 * loading, and as the next move starts the router keeps the window's place for the last page it
 * finished loading, the one the reader left: a replace that early would keep it for that page once
 * more, with the window of the page now shown (scrolled to its top), and Back to it would land there.
 * Once the move has finished, a replace keeps the place for the page it replaces.
 *
 * Without a render of its own: the page re-rendered as the move finishes would draw again what it has
 * just brought into view (src/lib/reveal.ts). Returns a function that stops waiting.
 */
export function whenArrived(router: Moving, then: () => void) {
  if (arrived(router)) {
    then()
    return () => {}
  }
  const stop = router.subscribe('onResolved', () => {
    if (!arrived(router)) return
    stop()
    then()
  })
  return stop
}

function arrived(router: Moving) {
  const at = router.latestLocation
  const loaded = router.stores.resolvedLocation.get()
  return (
    router.stores.status.get() === 'idle' &&
    loaded?.href === at.href &&
    loaded.state.__TSR_key === at.state.__TSR_key
  )
}

/**
 * The choices whose last write to storage failed (storage full or blocked), kept in this page until a
 * write of theirs succeeds, they are forgotten, or another tab changes the key (its storage event), so
 * the page still shows them; they last until reload. Memory is read first: a failed write of this page
 * is the latest choice made here, and storage may still hold an older one. Another tab's write or reset
 * of the key removes that copy (see subscribe), so storage wins once another tab has changed it.
 */
const memory = new Map<string, string>()
const listeners = new Set<() => void>()

/**
 * The tabs of this browser tell each other, on this channel, which key they forgot or wrote
 * successfully: a removal of a key that is already absent fires no storage event, and a write of a value
 * storage already holds fires none either, so the storage event alone would leave a failed-write copy in
 * this page. A tab does not hear its own messages. Without BroadcastChannel only the storage event remains.
 */
export const CHANNEL = 'agent-board:remembered'

const channel = openChannel()

function openChannel(): BroadcastChannel | undefined {
  try {
    if (typeof BroadcastChannel === 'undefined') return undefined
    const open = new BroadcastChannel(CHANNEL)
    // A listener refs the channel: a server that loaded this module would stay alive after SIGTERM, once
    // its HTTP server has closed. Messages still arrive while the process runs.
    ;(open as { unref?: () => void }).unref?.()
    open.addEventListener('message', (event: MessageEvent<unknown>) => {
      const key = (event.data as { key?: unknown } | null)?.key
      if (typeof key === 'string') heard(key)
    })
    return open
  } catch {
    return undefined
  }
}

function tell(key: string) {
  try {
    channel?.postMessage({ key })
  } catch {}
}

/** Another tab forgot or wrote `key`: this page's copy of a failed write of it goes, as on a storage event. */
function heard(key: string) {
  memory.delete(key)
  for (const notify of listeners) notify()
}

function read(key: string): string | null {
  const kept = memory.get(key)
  if (kept !== undefined) return kept
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** The choice this browser remembers, if it is one of `allowed`. Only after mount (see above). */
export function recall<T extends string>(key: string, allowed: readonly T[]): T | undefined {
  const saved = read(key)
  return allowed.find((v) => v === saved)
}

/** The text this browser keeps under `key`, whatever it is ('' for none). Only after mount (see above). */
export const recallText = (key: string): string => read(key) ?? ''

/** The router's key of the history entry the page is on: a Back or a reload comes back to the same one. */
function entryKey(): string {
  const state = window.history.state as { __TSR_key?: unknown } | null
  return typeof state?.__TSR_key === 'string' ? state.__TSR_key : ''
}

/**
 * A page that replaces its own history entry while it stays the same page (a filter change) keeps what it
 * remembers on the new entry: the router gives a replaced entry a new key, and a reload reads the choices
 * under that key. `from` is the key of the entry the page was on before (`historyKey()`).
 */
export function carryEntryChoices(from: string) {
  const to = entryKey()
  if (!from || !to || from === to) return
  const suffix = `#${from}`
  try {
    const found: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k?.endsWith(suffix)) found.push(k)
    }
    for (const k of found) {
      const v = sessionStorage.getItem(k)
      if (v !== null) sessionStorage.setItem(`${k.slice(0, -suffix.length)}#${to}`, v)
    }
  } catch {}
}

/** The key of the history entry shown now, which a page's choices are kept under. */
export const historyKey = entryKey

function sessionRecall<T extends string>(key: string, allowed: readonly T[]): T | undefined {
  try {
    const saved = sessionStorage.getItem(key)
    return allowed.find((v) => v === saved)
  } catch {
    return undefined
  }
}

function sessionRemember(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value)
  } catch {}
}

/**
 * A choice a page keeps for one visit to it in this tab (sessionStorage, under `key` and the history
 * entry it is shown on): a Back or a reload shows it again, a new visit starts from `initial`. A page the
 * server sent reads it after mount, as the server has no storage. A page the browser draws has it from the
 * start: on a Back the page then has its height as the place it was left at is put back.
 */
export function useEntryChoice<T extends string>(
  key: string,
  initial: T,
  allowed: readonly T[],
): [T, (next: T) => void] {
  const hydrated = useHydrated()
  const [kept, setKept] = useState<T | undefined>(() =>
    hydrated ? sessionRecall(`${key}#${entryKey()}`, allowed) : undefined,
  )
  useEffect(() => {
    setKept(sessionRecall(`${key}#${entryKey()}`, allowed))
    // Read again only when the page is another one: `allowed` is a constant of the page.
  }, [key])
  const set = (next: T) => {
    sessionRemember(`${key}#${entryKey()}`, next)
    setKept(next)
  }
  return [kept ?? initial, set]
}

const OPEN_CLOSED = ['closed', 'open'] as const

/** Whether a part of a page is open, kept as `useEntryChoice` keeps a choice. */
export function useEntryFlag(key: string): [boolean, (open: boolean) => void] {
  const [value, set] = useEntryChoice<(typeof OPEN_CLOSED)[number]>(key, 'closed', OPEN_CLOSED)
  return [value === 'open', (open) => set(open ? 'open' : 'closed')]
}

/** Forgets a choice in this browser, in storage and in memory. */
export function forget(key: string) {
  memory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {}
  tell(key)
  for (const notify of listeners) notify()
}

/**
 * A choice of several fields, kept as one JSON value. Read like `recall`, and `parse` says whether what
 * is stored is one (undefined: it is not, or holds nothing). A value that does not parse is removed.
 */
export function recallJson<T>(key: string, parse: (raw: unknown) => T | undefined): T | undefined {
  const saved = read(key)
  if (saved === null) return undefined
  let value: T | undefined
  try {
    value = parse(JSON.parse(saved))
  } catch {
    value = undefined
  }
  if (value === undefined) forget(key)
  return value
}

/** Remembers a choice of several fields as one JSON value (see recallJson). */
export function rememberJson(key: string, value: unknown) {
  remember(key, JSON.stringify(value))
}

/** Remembers a choice in this browser; storage can be unavailable, and then it lasts until reload. */
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    memory.delete(key)
    tell(key)
  } catch {
    memory.set(key, value)
  }
  for (const notify of listeners) notify()
}

/** Exported for the unit tests: a subscriber hears another tab's changes through the storage event. */
export function subscribe(notify: () => void) {
  listeners.add(notify)
  // Another tab of this browser changed what it remembers: its write (or reset) of that key is newer
  // than this page's copy of a failed write, so the copy goes (all of them when storage was cleared).
  const onStorage = (event: StorageEvent) => {
    if (event.key === null) memory.clear()
    else memory.delete(event.key)
    notify()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(notify)
    window.removeEventListener('storage', onStorage)
  }
}

/**
 * The choice this browser remembers, as it changes (null: none). The server, and the browser's first
 * render, see none, so the page matches the server's and fills in right after.
 */
export function useRemembered(key: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  )
}
