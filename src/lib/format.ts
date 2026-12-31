import type { TFunction } from 'i18next'

import { currentLocale, shared } from '#/i18n'

/**
 * Times, dates and numbers in the language the interface shows (src/i18n): the words come from the
 * translation files, the shapes from `Intl` for that language. Called while rendering, they are drawn again
 * when the language changes (the page remounts).
 */
const t = (...args: Parameters<typeof shared.t>) => shared.t(...args)

const formatters = new Map<string, Intl.DateTimeFormat>()

/**
 * A date or time in the shape `options` give, in the language shown. The formatter of each shape is made once
 * and kept: making one costs more than all it formats, and a long page writes hundreds of dates.
 */
export function dateText(at: string | Date, options: Intl.DateTimeFormatOptions = {}): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return String(date)
  const key = `${currentLocale()} ${JSON.stringify(options)}`
  let formatter = formatters.get(key)
  if (!formatter) formatters.set(key, (formatter = new Intl.DateTimeFormat(currentLocale(), options)))
  return formatter.format(date)
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return t('time.never')
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return t('time.justNow')
  const m = s / 60
  if (m < 60) return t('time.minutesAgo', { count: Math.floor(m) })
  const h = m / 60
  if (h < 24) return t('time.hoursAgo', { count: Math.floor(h) })
  const d = h / 24
  if (d < 14) return t('time.daysAgo', { count: Math.floor(d) })
  return shortDay(iso)
}

/** A day with its month by name, "Dec 3", and its year when it is not this one: 12/3 is two different days. */
export function shortDay(iso: string, now: Date | number | string = Date.now()): string {
  const day = new Date(iso)
  const thisYear = day.getFullYear() === new Date(now).getFullYear()
  return dateText(day, { month: 'short', day: 'numeric', year: thisYear ? undefined : 'numeric' })
}

/** `shortDay` of a day kept as "2026-12-03". */
export const dayName = (date: string) => shortDay(`${date}T00:00:00`)

/** `ago` spelled out, for timelines: "56 minutes ago", "5 hours ago", "yesterday". */
export function agoLong(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return t('time.justNow')
  const m = Math.floor(s / 60)
  if (m < 60) return t('time.minutesAgoLong', { count: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('time.hoursAgoLong', { count: h })
  const d = Math.floor(h / 24)
  if (d === 1) return t('time.yesterday')
  if (d < 14) return t('time.daysAgoLong', { count: d })
  if (d < 60) return t('time.weeksAgoLong', { count: Math.floor(d / 7) })
  return dateText(iso, { dateStyle: 'medium' })
}

/** The time of a moment, as `stamp` writes it: 3:06 PM, or 15:06; in this device's zone, or the one named. */
export const clock = (iso: string, timeZone?: string) => dateText(iso, { timeStyle: 'short', timeZone })

/** Whether the language's own times start with a zero (03:06), so a time beside a day does too. */
const hourDigits = () => (clock('2000-01-01T03:06:00').startsWith('0') ? '2-digit' : 'numeric')

/**
 * The hour of a moment, and its day too when that is another one than the day it is read beside (today,
 * or the start of a period for its end), and its year when that is another one too: "3:06 PM",
 * "Dec 19, 3:06 PM", "Dec 19, 2025, 3:06 PM". An hour alone reads as today's.
 */
export function clockOn(iso: string, beside: Date | number | string = Date.now()): string {
  const at = new Date(iso)
  if (at.toDateString() === new Date(beside).toDateString()) return clock(iso)
  const sameYear = at.getFullYear() === new Date(beside).getFullYear()
  return dateText(at, {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
    hour: hourDigits(),
    minute: '2-digit',
  })
}

/** `clockOn` as the words that start a silence or a run: "since 3:06 PM", "since Dec 19, 3:06 PM". */
export const sinceClock = (iso: string, now: Date | number = Date.now(), tr: TFunction = shared.t) =>
  new Date(iso).toDateString() === new Date(now).toDateString()
    ? tr('workStatus.since', { time: clock(iso) })
    : tr('overview.sinceDate', { date: clockOn(iso, now) })

/** A time of the day kept as "18:00", as `stamp` writes times: 6:00 PM, or 18:00. */
export const timeOfDay = (hhmm: string) => dateText(`2000-01-01T${hhmm}:00`, { timeStyle: 'short' })

export const stamp = (iso: string) => dateText(iso, { dateStyle: 'medium', timeStyle: 'short' })

/** A number as the language writes it: 1,234.5 in English, 1.234,5 in Spanish. */
export const formatNumber = (n: number, options?: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(currentLocale(), options).format(n)

export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`)
  d.setDate(d.getDate() + days)
  return localDate(d)
}

/** A file's size: 512 B, 40 KB, 3.2 MB. */
export const fileSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${Math.round(n / 1024)} KB`
      : `${formatNumber(n / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`

export const shortSha = (sha: string) => sha.slice(0, 7)

/** PR queue statuses. Ticket stages carry their own names (`#/lib/stages`). */
export const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  reviewed: 'Reviewed',
  on_hold: 'On hold',
  done: 'Done',
}
