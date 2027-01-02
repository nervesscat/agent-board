import { db, schema } from '#/db'
import { listActivity } from './activity'
import { listProjects } from './projects'
import { type ReportRow, reportRows } from './reportsOverview'
import { type CombinedHead, idsIn, type Picked } from './scope'

/** The local calendar day of `d` (now by default), as the Daily module names days. */
export const today = (d = new Date()) => {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The rows with their project's name, and with the ticket a row is about, where it can be opened: its project and its
 * title as they are now, null for a row about something else and for a ticket deleted since.
 */
function withPlaces(
  rows: ReturnType<typeof listActivity>,
  projects: readonly { id: number; name: string }[],
) {
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const about = [...new Set(rows.flatMap((a) => (a.refType === 'ticket' && a.refId ? [a.refId] : [])))]
  const tickets = new Map(
    db
      .select({ id: schema.tickets.id, projectId: schema.tickets.projectId, title: schema.tickets.title })
      .from(schema.tickets)
      .where(idsIn(schema.tickets.id, about))
      .all()
      .map(({ id, ...t }) => [id, t]),
  )
  return rows.map((a) => ({
    ...a,
    project: names.get(a.projectId!) ?? null,
    ticket: (a.refType === 'ticket' && tickets.get(a.refId!)) || null,
  }))
}

/** A day's activity, every write in order, each with its project's name; one project's with `projectId`. */
export function dailyReport(date: string, projectId?: number) {
  const projects = listProjects()
  return {
    date,
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    activity: withPlaces(listActivity(date, projectId), projects),
  }
}

/** A day of several projects: their activity together, and where each one's report for that day's period stands. */
export function combinedDaily(date: string, { projects, leftOut }: Picked): CombinedDaily {
  const ids = projects.map((p) => p.id)
  return {
    date,
    activity: withPlaces(listActivity(date, ids), projects),
    reports: reportRows(projects, date),
    projects,
    leftOut,
    errors: [],
  }
}

export interface CombinedDaily extends CombinedHead {
  date: string
  activity: ReturnType<typeof dailyReport>['activity']
  /** One row per project of `projects`, in the same order. */
  reports: ReportRow[]
}
