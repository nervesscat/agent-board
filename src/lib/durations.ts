import type { TFunction } from 'i18next'

import { shared } from '#/i18n'

const MIN = 60_000
const DAY = 24 * 60

/** A duration in words for names and tooltips: `38 min`, `2 h 5 min`, `under a minute`. */
export function spokenDuration(ms: number, tr: TFunction = shared.t): string {
  const minutes = Math.round(ms / MIN)
  if (minutes < 1) return tr('workTimeline.spoken.underMinute')
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (!h) return tr('workTimeline.spoken.minutes', { count: m })
  return m ? tr('workTimeline.spoken.hoursMinutes', { h, m }) : tr('workTimeline.spoken.hours', { count: h })
}

/** A duration that can run to days, for a collapsed period: `4 d 23 h 30 min`, `2 d 3 h`; hours and minutes as spokenDuration below a day. */
export function longDuration(ms: number, tr: TFunction = shared.t): string {
  const minutes = Math.round(ms / MIN)
  if (minutes < DAY) return spokenDuration(ms, tr)
  const d = Math.floor(minutes / DAY)
  const h = Math.floor((minutes % DAY) / 60)
  const m = minutes % 60
  return [
    tr('workTimeline.spoken.days', { count: d }),
    h ? tr('workTimeline.spoken.hours', { count: h }) : '',
    m ? tr('workTimeline.spoken.minutes', { count: m }) : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Whole minutes as a person says how long: `20 min`, `3 h 47 min`, and from a day on without the
 * minutes, `2 d 19 h`. Never a count of minutes to divide by 60.
 */
export function minutesInWords(minutes: number, tr: TFunction = shared.t): string {
  if (minutes < 60) return tr('workTimeline.spoken.minutes', { count: minutes })
  return longDuration((minutes < DAY ? minutes : Math.floor(minutes / 60) * 60) * MIN, tr)
}
