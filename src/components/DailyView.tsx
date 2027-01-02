import { Tip } from '#/components/ui/tooltip'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Globe } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { DatePicker } from '#/components/DatePicker'
import { PAGE_TITLE } from '#/components/PageTitle'
import { ActivityLog } from '#/components/daily/ActivityLog'
import { PushedTodayBadge, PushedTodayLoading } from '#/components/daily/PushedToday'
import { ReportCalendar } from '#/components/daily/ReportCalendar'
import { ReportCard } from '#/components/daily/ReportCard'
import { ReportSettingsPanel } from '#/components/daily/ReportSettingsPanel'
import { SettingsChangeNotice } from '#/components/daily/SettingsChangeNotice'
import { ShiftClock } from '#/components/daily/ShiftClock'
import { Button } from '#/components/ui/button'
import { get, type DailyPayload } from '#/lib/api'
import { useBoardZone, wallClock } from '#/lib/boardClock'
import { clock, shiftDate } from '#/lib/format'
import { hasGitSide } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import { useHydrated } from '#/lib/useHydrated'
import { useNow } from '#/lib/useNow'

/**
 * One day of a project: its report for the period first (with its calendar, its settings and its
 * shift), then what got done that day, hour by hour. The day is the page's (its URL's `date`, see
 * projects.$id.daily.tsx): `onDate` asks for another one.
 */
export function DailyView({
  projectId,
  date,
  onDate,
  focusSwitch,
  onSwitchFocused,
}: {
  projectId: number
  date: string
  onDate: (date: string) => void
  /** Put keyboard focus on the report's on/off switch once (the URL's `?focus=report`). */
  focusSwitch?: boolean
  onSwitchFocused?: () => void
}) {
  const { t } = useTranslation()
  // Read after mount: the project may answer before React has hydrated this page, whose server had none.
  const { data: known } = useProject(String(projectId))
  const project = useHydrated() ? known : undefined
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: ['daily', date, projectId],
    queryFn: () => get<DailyPayload>(`/api/daily?date=${date}&projectId=${projectId}`),
    // Another day's activity stays (dimmed) until this one's arrives; another project's never does.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === projectId ? keepPreviousData(previous) : undefined,
    refetchInterval: 15_000,
  })

  const today = wallClock(Date.now(), useBoardZone()).day

  return (
    <div className="space-y-6">
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className={PAGE_TITLE}>{t('daily.title')}</h1>
        <DayPicker date={date} onDate={onDate} />
        {/* Under the title and the day, which keep one line on a phone too. */}
        <div className="flex basis-full flex-wrap items-center gap-2 empty:hidden">
          {/* Nothing is ever pushed from a project with no code. What was pushed is counted for today alone: beside
              another day it would read as that day's. */}
          {date !== today ? null : !project ? (
            <PushedTodayLoading />
          ) : (
            hasGitSide(project.kinds) && <PushedTodayBadge projectId={projectId} />
          )}
          <ShiftClock projectId={projectId} />
          <BoardTime />
        </div>
      </div>

      <SettingsChangeNotice projectId={projectId} />
      {/* The report beside its calendar (it has one while it is on); stacked on a phone. */}
      <div className="grid items-start gap-4 lg:[&:has(>:nth-child(2))]:grid-cols-[minmax(0,1fr)_20rem]">
        <ReportCard
          projectId={projectId}
          date={date}
          focusSwitch={focusSwitch}
          onSwitchFocused={onSwitchFocused}
        />
        <ReportCalendar projectId={projectId} date={date} onDate={onDate} />
      </div>
      <ReportSettingsPanel projectId={projectId} />

      <ActivityLog
        activity={data?.activity}
        stale={isPlaceholderData}
        failed={error}
        projectId={projectId}
        date={date}
      />
    </div>
  )
}

/** The board's time, on a device in another time zone: the days and hours of this page are the board's. Else nothing. */
export function BoardTime() {
  const { t } = useTranslation()
  const zone = useBoardZone()
  const now = useNow(30_000)
  if (!zone) return null
  return (
    <Tip content={t('daily.boardTimeTip', { zone: zone.replaceAll('_', ' ') })}>
      <span
        tabIndex={0}
        className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-muted-foreground outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Globe className="size-3.5" aria-hidden />
        {t('daily.boardTime', { time: clock(new Date(now).toISOString(), zone) })}
      </span>
    </Tip>
  )
}

/** The day a Daily page shows, and the ones beside it. */
export function DayPicker({ date, onDate }: { date: string; onDate: (date: string) => void }) {
  const { t } = useTranslation()
  const today = wallClock(Date.now(), useBoardZone()).day
  return (
    <div className="ml-auto flex items-center gap-1">
      <Tip content={t('daily.previousDay')}>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={t('daily.previousDay')}
          onClick={() => onDate(shiftDate(date, -1))}
        >
          <ChevronLeft />
        </Button>
      </Tip>
      <DatePicker value={date} onChange={onDate} today={today} />
      {/* The label is on the wrapper: a disabled button takes no pointer, so shows no tooltip. */}
      <Tip content={t('daily.nextDay')}>
        <span className="inline-flex">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('daily.nextDay')}
            onClick={() => onDate(shiftDate(date, 1))}
            disabled={date >= today}
          >
            <ChevronRight />
          </Button>
        </span>
      </Tip>
    </div>
  )
}
