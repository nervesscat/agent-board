import { and, eq, inArray } from 'drizzle-orm'

import { db, schema } from '#/db'
import {
  dueAt,
  isDay,
  periodLabel,
  periodOf,
  reportStatus,
  withoutLegacyOff,
  type ReportStatus,
} from '#/lib/reports'
import { HttpError } from './http'
import { defaultReportSettings, reportVersions, type ReportView } from './reports'
import { byProject, idsIn, type ProjectName } from './scope'

/** Every project's report for the period holding a day, for the all-projects Daily page (read-only). */

export interface ReportsOverview {
  date: string
  projects: {
    id: number
    name: string
    cadence: 'daily' | 'weekly'
    period: string
    label: string
    status: ReportStatus
    due: string
    report: ReportView | null
    versions: number
  }[]
}

/**
 * For each project whose report is on, by name: the period holding `date`
 * (the day, or its week), when it is due, its status, and its latest report with how many versions it
 * has. A period from before the project began tracking is off unless it has a report: it was never
 * asked for.
 */
export function reportsOverview(date: string, now = new Date()): ReportsOverview {
  if (!isDay(date)) throw new HttpError(400, 'date must be a date, YYYY-MM-DD')
  const rows = db
    .select({ settings: schema.reportSettings, name: schema.projects.name })
    .from(schema.reportSettings)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.reportSettings.projectId))
    .where(eq(schema.reportSettings.enabled, true))
    .all()
    .map((r) => ({ ...r, settings: withoutLegacyOff(r.settings) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.settings.projectId - b.settings.projectId)

  return {
    date,
    projects: rows.flatMap(({ settings, name }) => {
      if (!settings.enabled) return []
      const cadence = settings.cadence
      const period = periodOf(cadence, date)
      const versions = reportVersions(settings.projectId, period)
      const report = versions[0] ?? null
      const status: ReportStatus =
        !report && settings.since && period < settings.since
          ? 'off'
          : reportStatus(settings, period, Boolean(report), now)
      return [
        {
          id: settings.projectId,
          name,
          cadence,
          period,
          label: periodLabel(cadence, period, now),
          status,
          due: dueAt(settings, period).toISOString(),
          report,
          versions: versions.length,
        },
      ]
    }),
  }
}

/** Where a project's report stands on a day, without the report itself. */
export interface ReportRow {
  projectId: number
  project: string
  /** Whether the project makes reports; one that no longer does is listed for the report it made. */
  enabled: boolean
  cadence: 'daily' | 'weekly'
  /** The period holding the day: the day, or the Monday of its week. */
  period: string
  label: string
  status: ReportStatus
  due: string
  /** When the period's latest report was posted, and how many versions it has. */
  postedAt: string | null
  versions: number
}

/**
 * A row for each of these projects, in their order, that is asked for a report for the period holding `date`, or has
 * one; by the rules of `reportsOverview`. The others have nothing to say on that day.
 */
export function reportRows(projects: readonly ProjectName[], date: string, now = new Date()): ReportRow[] {
  if (!isDay(date)) throw new HttpError(400, 'date must be a date, YYYY-MM-DD')
  const ids = projects.map((p) => p.id)
  const saved = new Map(
    db
      .select()
      .from(schema.reportSettings)
      .where(idsIn(schema.reportSettings.projectId, ids))
      .all()
      .map((row) => [row.projectId, withoutLegacyOff(row)]),
  )
  const periods = [periodOf('daily', date), periodOf('weekly', date)]
  const posted = byProject(
    db
      .select({
        projectId: schema.reports.projectId,
        cadence: schema.reports.cadence,
        period: schema.reports.period,
        createdAt: schema.reports.createdAt,
      })
      .from(schema.reports)
      .where(and(idsIn(schema.reports.projectId, ids), inArray(schema.reports.period, periods)))
      .all(),
  )
  return projects.flatMap(({ id, name }) => {
    const settings = saved.get(id) ?? defaultReportSettings(id)
    const { cadence, enabled } = settings
    const period = periodOf(cadence, date)
    const versions = posted(id).filter((r) => r.cadence === cadence && r.period === period)
    const status = reportStatus(settings, period, versions.length > 0, now)
    const asked = enabled && status !== 'off' && !(settings.since && period < settings.since)
    if (!asked && !versions.length) return []
    return {
      projectId: id,
      project: name,
      enabled,
      cadence,
      period,
      label: periodLabel(cadence, period, now),
      status,
      due: dueAt(settings, period).toISOString(),
      postedAt: versions.reduce<string | null>((a, r) => (a && a > r.createdAt ? a : r.createdAt), null),
      versions: versions.length,
    }
  })
}
