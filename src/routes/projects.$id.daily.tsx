import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { z } from 'zod'

import { CombinedDailyView } from '#/components/CombinedDailyView'
import { DailyView } from '#/components/DailyView'
import { useBoardZone, wallClock } from '#/lib/boardClock'
import { isCombined } from '#/lib/combined'
import { useNow } from '#/lib/useNow'

// ?date=YYYY-MM-DD is the day shown; absent (or not a day), today. Today is left out of the URL.
// ?focus=report puts keyboard focus on the report's on/off switch once, then leaves the URL.
const isDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value)
}

export const Route = createFileRoute('/projects/$id/daily')({
  component: ProjectDaily,
  // Another project's Daily page is a new page: no draft, pending change, failure or Undo of the last
  // project's report carries over to it.
  remountDeps: ({ params }) => params.id,
  validateSearch: z.object({
    date: z.string().refine(isDay).optional().catch(undefined),
    focus: z.literal('report').optional().catch(undefined),
  }),
})

function ProjectDaily() {
  const { id } = Route.useParams()
  const { date, focus } = Route.useSearch()
  const navigate = Route.useNavigate()
  // Read again each minute: a page left open past midnight moves on to the new day, as its address has no date.
  // Today is the board's: in another time zone than this device's, its day can be another one.
  const today = wallClock(useNow(60_000), useBoardZone()).day
  // Dropped once used, so Back and a reload do not move focus again.
  const dropFocus = useCallback(
    () => void navigate({ search: (s) => ({ ...s, focus: undefined }), replace: true }),
    [navigate],
  )
  const onDate = (next: string) =>
    void navigate({ search: (s) => ({ ...s, date: next === today ? undefined : next }), replace: true })
  if (isCombined(id))
    return <CombinedDailyView scope={id} date={date ?? today} search={{ date }} onDate={onDate} />
  return (
    <DailyView
      projectId={Number(id)}
      date={date ?? today}
      onDate={onDate}
      focusSwitch={focus === 'report'}
      onSwitchFocused={dropFocus}
    />
  )
}
