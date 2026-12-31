import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatTime, useHour12 } from '#/components/AnalogClock'
import { DelayedLoading } from '#/components/Loading'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { get, type ReportSettingsView } from '#/lib/api'
import { useBoardZone, wallClock } from '#/lib/boardClock'
import { isWorkday } from '#/lib/reports'
import { cn } from '#/lib/utils'

/**
 * Today's shift of the project as a small read-only dial of the whole day (midnight at the top): the
 * shift is the arc from its start to its end, and now is the hand. Only while reports are tracked.
 */
export function ShiftClock({ projectId }: { projectId: number }) {
  const { data: settings, error } = useQuery({
    queryKey: ['report-settings', projectId],
    queryFn: () => get<ReportSettingsView>(`/api/projects/${projectId}/report-settings`),
  })
  const { t } = useTranslation()
  const hour12 = useHour12()
  const now = useMinuteClock()
  const zone = useBoardZone()
  if (!settings)
    return error ? null : (
      <DelayedLoading label={t('loading.shift')}>
        <Skeleton className="h-8 w-28 rounded-full" />
      </DelayedLoading>
    )
  if (!settings.enabled || !now) return null

  const start = minutesOf(settings.shiftStart)
  const end = minutesOf(settings.shiftEnd)
  // The shift is kept by the board's clock.
  const { day, minutes: current } = wallClock(now, zone)
  const working = isWorkday(settings, day)
  const phase = !working ? 'notWorkday' : current < start ? 'before' : current < end ? 'on' : 'after'
  const where = t(`shift.${phase}`)
  const span = `${formatTime(start, hour12)}–${formatTime(end, hour12)}`
  const [nx, ny] = at(current, 15)

  return (
    <Tip content={t('shift.tip', { span, now: formatTime(current, hour12), where })}>
      <div
        role="img"
        aria-label={t('shift.label', { span, now: formatTime(current, hour12), where })}
        className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
      >
        <svg viewBox="0 0 40 40" className="size-7 shrink-0" aria-hidden>
          <circle cx={20} cy={20} r={15} fill="none" strokeWidth={4} className="stroke-muted" />
          <path
            data-part="shift"
            d={arc(start, end, 15)}
            fill="none"
            strokeWidth={4}
            strokeLinecap="round"
            className={working ? 'stroke-emerald-500' : 'stroke-muted-foreground/40'}
          />
          <line
            data-part="now"
            x1={20}
            y1={20}
            x2={nx}
            y2={ny}
            strokeWidth={2}
            strokeLinecap="round"
            className="stroke-foreground"
          />
          <circle cx={20} cy={20} r={2} className="fill-foreground" />
        </svg>
        <span className={cn('tabular-nums', phase === 'on' && 'text-foreground')}>{span}</span>
      </div>
    </Tip>
  )
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** A point on the day's dial, `minutes` after midnight, `r` from the centre. */
function at(minutes: number, r: number): [number, number] {
  const rad = (minutes / (24 * 60)) * 2 * Math.PI
  return [20 + r * Math.sin(rad), 20 - r * Math.cos(rad)]
}

function arc(from: number, to: number, r: number) {
  const [x1, y1] = at(from, r)
  const [x2, y2] = at(to, r)
  const large = to - from > 12 * 60 ? 1 : 0
  return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`
}

/** The time now, from the first render in the browser on (none on the server), again each minute. */
function useMinuteClock() {
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => {
    setNow(new Date())
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])
  return now
}
