import { useQuery } from '@tanstack/react-query'

import { get, type Me } from './api'
import { localDate } from './format'
import { useHydrated } from './useHydrated'

const formatters = new Map<string, Intl.DateTimeFormat>()

/** What the clock on the wall says at a moment, on this device or in a time zone: its day and its minute of the day. */
export function wallClock(at: Date | number | string, zone?: string): { day: string; minutes: number } {
  const date = new Date(at)
  if (!zone) return { day: localDate(date), minutes: date.getHours() * 60 + date.getMinutes() }
  let formatter = formatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    formatters.set(zone, formatter)
  }
  const said = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]))
  return {
    day: `${said.year}-${said.month}-${said.day}`,
    minutes: Number(said.hour) * 60 + Number(said.minute),
  }
}

/** `zone` when its clocks say something else than this device's at `now`; undefined when they agree. */
export function otherZone(zone: string | undefined, now: number = Date.now()): string | undefined {
  if (!zone) return undefined
  const [there, here] = [wallClock(now, zone), wallClock(now)]
  return there.day === here.day && there.minutes === here.minutes ? undefined : zone
}

/**
 * The board's time zone, when this device is in another one (a board on a server, a phone on a journey). A day of
 * Daily is the board's day: the report's hours and what was done are kept by its clock.
 */
export function useBoardZone(): string | undefined {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/me'), staleTime: Infinity })
  // The server's page cannot know this device's zone: the first render says what it said.
  const hydrated = useHydrated()
  return hydrated ? otherZone(me?.timeZone) : undefined
}
