import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CHANNEL, forget, recall, remember, subscribe, whenArrived } from './remembered'

describe('whenArrived', () => {
  /** A router moving from the Overview to the PR queue: what whenArrived reads of it. */
  function moving() {
    const overview = { href: '/projects/p', state: { __TSR_key: 'k1' } }
    const queue = { href: '/projects/p/prs', state: { __TSR_key: 'k2' } }
    let status = 'pending'
    let resolved: typeof overview | undefined = overview
    const listeners = new Set<() => void>()
    const router = {
      latestLocation: queue,
      stores: { status: { get: () => status }, resolvedLocation: { get: () => resolved } },
      subscribe: (event: string, fn: () => void) => {
        expect(event).toBe('onResolved')
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    }
    const resolve = (to: typeof overview) => {
      status = 'idle'
      resolved = to
      for (const fn of listeners) fn()
    }
    return { router: router as never, queue, resolve, listeners }
  }

  it('waits for the move to the page shown to finish', () => {
    const { router, queue, resolve, listeners } = moving()
    const then = vi.fn()
    whenArrived(router, then)
    expect(then).not.toHaveBeenCalled()
    resolve(queue)
    expect(then).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(0)
  })

  it('calls at once when the move has finished', () => {
    const { router, queue, resolve } = moving()
    resolve(queue)
    const then = vi.fn()
    whenArrived(router, then)
    expect(then).toHaveBeenCalledTimes(1)
  })

  it('keeps waiting while the page loaded is another entry than the one shown', () => {
    const { router, queue, resolve } = moving()
    const then = vi.fn()
    whenArrived(router, then)
    // The same URL under another entry of the history: not the move to this one.
    resolve({ ...queue, state: { __TSR_key: 'k0' } })
    expect(then).not.toHaveBeenCalled()
    resolve(queue)
    expect(then).toHaveBeenCalledTimes(1)
  })

  it('stops waiting when told to', () => {
    const { router, queue, resolve, listeners } = moving()
    const then = vi.fn()
    const stop = whenArrived(router, then)
    stop()
    expect(listeners.size).toBe(0)
    resolve(queue)
    expect(then).not.toHaveBeenCalled()
  })
})

describe('remember and recall with storage that fails to write', () => {
  /** A localStorage whose reads answer null and whose writes can be made to throw (quota full). */
  function stubStorage(writes: 'works' | 'throws') {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: (key: string, value: string) => {
        if (writes === 'throws') throw new DOMException('quota', 'QuotaExceededError')
        store.set(key, value)
      },
      removeItem: (key: string) => store.delete(key),
    })
    return store
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('serves the choice made on the page when the write fails', () => {
    stubStorage('throws')
    const key = 'test-f4-write-fails'
    remember(key, 'Retired')
    expect(recall(key, ['Retired', 'Other'])).toBe('Retired')
    forget(key)
  })

  it('serves the choice whose write failed over an older value in storage', () => {
    const store = new Map<string, string>([['test-f4-older-value', 'Other']])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError')
      },
      removeItem: (key: string) => store.delete(key),
    })
    const key = 'test-f4-older-value'
    remember(key, 'Retired')
    expect(recall(key, ['Retired', 'Other'])).toBe('Retired')
    forget(key)
  })

  it('serves nothing for a choice another tab removed when the last write worked', () => {
    stubStorage('works')
    const key = 'test-f4-write-works'
    remember(key, 'Retired')
    // Storage now reads null (another tab reset the choice), and no write of this page failed.
    expect(recall(key, ['Retired', 'Other'])).toBeUndefined()
    forget(key)
  })
})

describe('a choice this page failed to write, after another tab changed it', () => {
  const store = new Map<string, string>()
  let unsubscribe = () => {}

  beforeEach(() => {
    store.clear()
    // This page's writes throw (quota full); another tab writes the store directly below.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError')
      },
      removeItem: (key: string) => store.delete(key),
    })
    // The window's storage event, as a subscriber of the page hears it.
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal(
      'StorageEvent',
      class extends Event {
        key: string | null
        constructor(type: string, init: { key: string | null }) {
          super(type)
          this.key = init.key
        }
      },
    )
    unsubscribe = subscribe(() => {})
  })

  afterEach(() => {
    unsubscribe()
    vi.unstubAllGlobals()
  })

  it('shows what another tab wrote to the key, not the choice this page failed to write', () => {
    const key = 'test-c1-other-written'
    remember(key, 'Retired')
    expect(recall(key, ['Retired', 'Other'])).toBe('Retired')
    store.set(key, 'Other')
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(recall(key, ['Retired', 'Other'])).toBe('Other')
    forget(key)
  })

  it('shows nothing once another tab reset the key', () => {
    const key = 'test-c1-other-reset'
    remember(key, 'Retired')
    store.delete(key)
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(recall(key, ['Retired', 'Other'])).toBeUndefined()
    forget(key)
  })

  it('drops every copy this page holds when another tab cleared the storage', () => {
    const key = 'test-c1-other-cleared'
    remember(key, 'Retired')
    store.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(recall(key, ['Retired', 'Other'])).toBeUndefined()
  })
})

describe('a choice this page failed to write, after another tab forgot or wrote the key', () => {
  const allowed = ['Retired', 'Other'] as const
  const store = new Map<string, string>()
  let notify = vi.fn()
  let unsubscribe = () => {}
  // Another tab of this browser: its messages reach this page's channel, which does not hear its own.
  let otherTab: BroadcastChannel

  beforeEach(() => {
    store.clear()
    // This page's writes throw (quota full); the other tab's writes go to the store and its channel.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError')
      },
      removeItem: (key: string) => store.delete(key),
    })
    // The window's storage listener, as subscribe attaches it (no storage event comes through it here).
    vi.stubGlobal('window', new EventTarget())
    notify = vi.fn()
    unsubscribe = subscribe(notify)
    otherTab = new BroadcastChannel(CHANNEL)
  })

  afterEach(() => {
    otherTab.close()
    unsubscribe()
    vi.unstubAllGlobals()
  })

  it('shows nothing once another tab forgot the key, though storage holds no value for it', async () => {
    const key = 'test-c2-other-forgot-absent'
    remember(key, 'Retired')
    expect(recall(key, allowed)).toBe('Retired')
    notify.mockClear()
    // The other tab's forget removes an absent key: no storage event reaches this page.
    otherTab.postMessage({ key })
    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    expect(recall(key, allowed)).toBeUndefined()
    forget(key)
  })

  it('shows the stored value once another tab wrote the value this page failed to write', async () => {
    const key = 'test-c2-other-same-value'
    remember(key, 'Retired')
    notify.mockClear()
    // The other tab writes the same value: storage changes nothing, so no storage event reaches this page.
    store.set(key, 'Retired')
    otherTab.postMessage({ key })
    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    expect(recall(key, allowed)).toBe('Retired')
    // The copy of the failed write is gone: a later change of storage shows through, not the copy.
    store.set(key, 'Other')
    expect(recall(key, allowed)).toBe('Other')
    forget(key)
  })
})
