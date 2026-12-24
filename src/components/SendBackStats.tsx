import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Empty } from '#/components/Empty'
import { InfoTip } from '#/components/InfoTip'
import { DelayedLoading, SkeletonCard } from '#/components/Loading'
import { Button } from '#/components/ui/button'
import { errorMessage, get } from '#/lib/api'
import { formatNumber } from '#/lib/format'
import { currentLocale } from '#/i18n'
import type { SendBackStats } from '#/server/sendBackStats'

/** A week's Monday (YYYY-MM-DD, UTC) as the language writes a date. */
const weekLabel = (week: string) =>
  new Date(`${week}T00:00:00Z`).toLocaleDateString(currentLocale(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })

/**
 * The send-back panel of the Agents page: per week, the tickets handed off to review, the send-backs by
 * reason, the share of the defect and misread send-backs the last intent check or review round had
 * flagged, and the review rounds and working hours per handed-off ticket. The table scrolls on its own
 * at a phone's width rather than widening the page.
 */
export function SendBackStatsPanel({ projectId }: { projectId: string }) {
  const { t } = useTranslation()
  const { data, error, isPending, refetch, isFetching } = useQuery({
    queryKey: ['send-back-stats', projectId],
    queryFn: () => get<SendBackStats>(`/api/projects/${projectId}/send-back-stats?weeks=8`),
    refetchInterval: 60_000,
  })
  // Newest first, back to the first week with anything in it: the ones before the project began say nothing.
  const active = (data?.weeks ?? []).map((week) => week.handedOff > 0 || week.sentBack.total > 0)
  const weeks = data?.weeks.slice(0, active.lastIndexOf(true) + 1) ?? []
  const quiet = data !== undefined && weeks.length === 0
  return (
    <section
      className="rounded-lg border p-4"
      aria-label={t('sendBackStats.title')}
      data-testid="send-back-stats"
    >
      <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1">
        <h2 className="text-sm font-medium">{t('sendBackStats.title')}</h2>
        <InfoTip
          label={t('infoTip.about', { name: t('sendBackStats.title') })}
          text={t('sendBackStats.info')}
        />
      </div>
      {error ? (
        <div className="mt-3 space-y-2">
          <p role="alert" className="text-sm break-words text-destructive">
            {errorMessage(error)}
          </p>
          <Button variant="outline" size="sm" disabled={isFetching} onClick={() => refetch()}>
            {t('sendBackStats.retry')}
          </Button>
        </div>
      ) : isPending ? (
        <DelayedLoading label={t('loading.sendBackStats')} className="mt-3">
          <SkeletonCard lines={4} />
        </DelayedLoading>
      ) : quiet ? (
        <div className="mt-3">
          <Empty>{t('sendBackStats.empty')}</Empty>
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('sendBackStats.week')}
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('sendBackStats.handedOff')}
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('sendBackStats.sentBack')}
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('sendBackStats.flagged')}
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('sendBackStats.rounds')}
                </th>
                <th scope="col" className="py-1 font-medium">
                  {t('sendBackStats.hours')}
                </th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr
                  key={week.week}
                  className="border-t align-top"
                  data-testid={`send-back-week-${week.week}`}
                >
                  <th scope="row" className="py-1.5 pr-3 font-normal whitespace-nowrap">
                    {weekLabel(week.week)}
                  </th>
                  <td className="py-1.5 pr-3 tabular-nums">{formatNumber(week.handedOff)}</td>
                  <td className="py-1.5 pr-3">
                    <span className="tabular-nums">{formatNumber(week.sentBack.total)}</span>
                    {/* The reasons of none are none. */}
                    {week.sentBack.total > 0 && (
                      <span className="block text-xs leading-snug text-muted-foreground">
                        <span className="whitespace-nowrap">
                          {t('sendBackStats.defect')} {formatNumber(week.sentBack.defect)}
                        </span>{' '}
                        ·{' '}
                        <span className="whitespace-nowrap">
                          {t('sendBackStats.misread')} {formatNumber(week.sentBack.misread)}
                        </span>{' '}
                        ·{' '}
                        <span className="whitespace-nowrap">
                          {t('sendBackStats.newAsk')} {formatNumber(week.sentBack['new-ask'])}
                        </span>{' '}
                        ·{' '}
                        <span className="whitespace-nowrap">
                          {t('sendBackStats.none')} {formatNumber(week.sentBack.none)}
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums" data-testid="send-back-flagged">
                    {week.flagged.share === null
                      ? '—'
                      : t('sendBackStats.flaggedShare', {
                          flagged: formatNumber(week.flagged.flagged),
                          recorded: formatNumber(week.flagged.recorded),
                        })}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums">
                    {week.roundsPerTicket === null ? '—' : formatNumber(week.roundsPerTicket)}
                  </td>
                  <td className="py-1.5 tabular-nums">
                    {week.hoursPerTicket === null ? '—' : formatNumber(week.hoursPerTicket)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
