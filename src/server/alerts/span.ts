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
