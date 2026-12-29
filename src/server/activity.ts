import { and, asc, eq, gte, lt } from 'drizzle-orm'

import { db, schema } from '#/db'
import { isDay } from '#/lib/reports'

import { HttpError } from './http'
import { idsIn } from './scope'

export interface ActivityInput {
  projectId: number | null
  actor: string
  kind: string
  text: string
  refType?: string
  refId?: number | null
}

/** Every write records one line here; the Daily module is built from these. */
export function logActivity(a: ActivityInput) {
  db.insert(schema.activity)
    .values({
      projectId: a.projectId,
      actor: a.actor,
      kind: a.kind,
      text: a.text,
      refType: a.refType ?? '',
      refId: a.refId ?? null,
    })
    .run()
}

/**
 * A day is a local calendar day; rows are stored in UTC, so the bounds are converted here. It ends at the next day's
 * local midnight, not 24 hours after its start: a day whose midnight the clocks skipped is not 24 hours long.
 */
export function dayBounds(date: string): { from: string; to: string } {
  // Refused by name: a day the calendar lacks would roll over into the next month, and one that is no date would throw.
  if (!isDay(date)) throw new HttpError(400, 'date must be a date, YYYY-MM-DD')
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return {
    from: new Date(`${date}T00:00:00`).toISOString(),
    // The local constructor takes the day past the month's end, and the year 9999's last day too.
    to: new Date(year, month - 1, day + 1).toISOString(),
  }
}

export function listActivity(date: string, projectId?: number | readonly number[]) {
  const { from, to } = dayBounds(date)
  const where = [gte(schema.activity.createdAt, from), lt(schema.activity.createdAt, to)]
  if (typeof projectId === 'object') where.push(idsIn(schema.activity.projectId, projectId))
  else if (projectId) where.push(eq(schema.activity.projectId, projectId))
  return db
    .select()
    .from(schema.activity)
    .where(and(...where))
    .orderBy(asc(schema.activity.createdAt))
    .all()
}
