import type { QueryClient } from '@tanstack/react-query'

/**
 * After anything that changes a project's reports or their settings: every view of them reads again
 * (the report card and calendar, the settings and their history, the alert, the all-projects
 * overview, and the day's activity, which logs the change). Every project's without `projectId`.
 * Resolves once those on screen have been read.
 */
export function refreshReports(qc: QueryClient, projectId?: number) {
  const of = (key: string) => (projectId === undefined ? [key] : [key, projectId])
  return Promise.all(
    [
      of('report-settings'),
      of('reports'),
      of('report-settings-changes'),
      ['report-due'],
      ['reports-overview'],
      ['daily'],
    ].map((queryKey) => qc.invalidateQueries({ queryKey })),
  )
}
