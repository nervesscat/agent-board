import { afterEach, describe, expect, it, vi } from 'vitest'

import { forgetAbsent, notified, remember, reminderKey } from './reportDueNotified'

/** Storage that keeps its values in a map, as the browser's does across reloads. */
function storage() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  })
  return store
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the notified reminders', () => {
  it('notifies a reminder once per project and period', () => {
    storage()
    const key = reminderKey(901, '2026-12-07')
    expect(notified(key)).toBe(false)
    remember(key)
    expect(notified(key)).toBe(true)
  })

  it('notifies again when a reminder goes away and comes back in the same period', () => {
    const store = storage()
    const key = reminderKey(902, '2026-12-07')
    remember(key)
    // Daily hidden: the server returns no reminder for the project.
    forgetAbsent(new Set([reminderKey(903, '2026-12-07')]))
    expect(notified(key)).toBe(false)
    expect(JSON.parse(store.get('report-due-notified') ?? '[]')).not.toContain(key)
  })

  it('keeps a reminder that stays on as notified', () => {
    storage()
    const key = reminderKey(904, '2026-12-07')
    remember(key)
    forgetAbsent(new Set([key, reminderKey(905, '2026-12-07')]))
    expect(notified(key)).toBe(true)
  })

  it('keeps the notified list in storage, so a reload does not notify again', () => {
    const store = storage()
    const key = reminderKey(906, '2026-12-07')
    remember(key)
    forgetAbsent(new Set([key]))
    expect(JSON.parse(store.get('report-due-notified') ?? '[]')).toContain(key)
  })
})
