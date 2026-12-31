import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { BoardTime, DayPicker } from '#/components/DailyView'
import { LoadFailed } from '#/components/LoadProblem'
import { PAGE_TITLE } from '#/components/PageTitle'
import { LeftOut, ScopeErrors } from '#/components/Scope'
import { ActivityLog } from '#/components/daily/ActivityLog'
import { REPORT_STATUS, statusLabel } from '#/components/daily/status'
import { get, type CombinedDaily } from '#/lib/api'
import { periodLabel } from '#/lib/reports'
import { cn } from '#/lib/utils'

/** One day of several projects: where each one's report stands, then what got done, hour by hour. */
export function CombinedDailyView({
  scope,
  date,
  search,
  onDate,
}: {
  scope: string
  date: string
  /** The day as the address has it: a project's own Daily opens on the same one. */
  search: { date?: string }
  onDate: (date: string) => void
}) {
  const { t } = useTranslation()
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: ['daily', date, scope],
    queryFn: () => get<CombinedDaily>(`/api/daily?date=${date}&projectId=${scope}`),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === scope ? keepPreviousData(previous) : undefined,
    refetchInterval: 15_000,
  })
  return (
    <div className="space-y-6">
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <h1 className={PAGE_TITLE}>{t('daily.title')}</h1>
          <LeftOut head={data} />
        </div>
        <DayPicker date={date} onDate={onDate} />
        <div className="flex basis-full flex-wrap items-center gap-2 empty:hidden">
          <BoardTime />
        </div>
      </div>
      <ScopeErrors head={data} />
      {error && !data && <LoadFailed error={error} />}
      {!!data?.reports.length && (
        <section aria-label={t('scope.reports')} className="space-y-1.5">
          <h2 className="text-sm font-medium">{t('scope.reports')}</h2>
          <ul className="divide-y rounded-lg border">
            {data.reports.map((r) => {
              const { dot, text } = REPORT_STATUS[r.status]
              return (
                <li key={r.projectId}>
                  <Link
                    to="/projects/$id/daily"
                    params={{ id: String(r.projectId) }}
                    search={search}
                    className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">{r.project}</span>
                    {/* A day's report is the day's shown above; a week's says which week. */}
                    {r.cadence === 'weekly' && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {periodLabel(r.cadence, r.period, undefined, t)}
                      </span>
                    )}
                    <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs', text)}>
                      <span aria-hidden className={cn('size-2 rounded-full', dot)} />
                      {statusLabel(r.status, t)}
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <ActivityLog
        activity={data?.activity}
        stale={isPlaceholderData}
        failed={Boolean(error)}
        scope={scope}
        date={date}
      />
    </div>
  )
}
