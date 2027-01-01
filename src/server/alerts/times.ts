const of = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`

/**
 * How long, in the words a card uses: minutes under an hour, hours under a day, else days, each counted once it is whole.
 * The pages count this way too ("Lost contact 1 h"), so one silence has one length.
 */
export function span(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000))
  if (minutes < 60) return of(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return of(hours, 'hour')
  return of(Math.floor(hours / 24), 'day')
}

// A notification is written once, in English, for whoever reads it: its times have the shapes the pages give them in
// English (lib/format: clock, clockOn, shortDay), on the clock of this machine.
const TIME = new Intl.DateTimeFormat('en-US', { timeStyle: 'short' })
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const DAY_AND_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** The time of a moment: `5:30 PM`. */
export const clock = (at: string | number) => TIME.format(new Date(at))

/** The day of a moment, with its year when it is not this one: `Dec 30`. */
export const dayOf = (at: string | number, now = Date.now()) => {
  const day = new Date(at)
  return (day.getFullYear() === new Date(now).getFullYear() ? DAY : DAY_AND_YEAR).format(day)
}

/** A moment: `Dec 30 at 5:30 PM`. */
export const when = (at: string | number) => `${dayOf(at)} at ${clock(at)}`
