// Which project and period this browser was notified about already. In localStorage, so a reload or
// another page does not notify again; in memory too, for when the storage cannot be used.
const KEY = 'report-due-notified'
const seen = new Set<string>()

/** A reminder's key: its project and period. */
export const reminderKey = (projectId: number, period: string) => `${projectId}:${period}`

function stored(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function save(list: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // Kept in memory, for this page only.
  }
}

export const notified = (key: string) => seen.has(key) || stored().includes(key)

export function remember(key: string) {
  seen.add(key)
  save([...stored().filter((k) => k !== key), key].slice(-100))
}

/**
 * Forgets every reminder not in `live`, so one that goes away (its page hidden, its shift over) is
 * notified as new when it comes back, while one that stays on is not notified again.
 */
export function forgetAbsent(live: ReadonlySet<string>) {
  for (const key of seen) if (!live.has(key)) seen.delete(key)
  const list = stored()
  const kept = list.filter((k) => live.has(k))
  if (kept.length !== list.length) save(kept)
}
