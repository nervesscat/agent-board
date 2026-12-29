import { listActivity } from './activity'
import { listProjects } from './projects'
import { type ReportRow, reportRows } from './reportsOverview'
import type { CombinedHead, Picked } from './scope'

/** The local calendar day of `d` (now by default), as the Daily module names days. */
export const today = (d = new Date()) => {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A day's activity, every write in order, each with its project's name; one project's with `projectId`. */
export function dailyReport(date: string, projectId?: number) {
  const projects = listProjects()
  const rows = listActivity(date, projectId)
  return {
    date,
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    activity: rows.map((a) => ({ ...a, project: projects.find((p) => p.id === a.projectId)?.name ?? null })),
  }
}

/** A day of several projects: their activity together, and where each one's report for that day's period stands. */
export function combinedDaily(date: string, { projects, leftOut }: Picked): CombinedDaily {
  const ids = projects.map((p) => p.id)
  const names = new Map(projects.map((p) => [p.id, p.name]))
  return {
    date,
    activity: listActivity(date, ids).map((a) => ({ ...a, project: names.get(a.projectId!) ?? null })),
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
