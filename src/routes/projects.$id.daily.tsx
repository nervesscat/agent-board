import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { DailyView } from '#/components/DailyView'
import { localDate } from '#/lib/format'

// ?date=YYYY-MM-DD is the day shown; absent (or not a day), today. Today is left out of the URL.
const isDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value)
}

export const Route = createFileRoute('/projects/$id/daily')({
  component: ProjectDaily,
  validateSearch: z.object({
    date: z.string().refine(isDay).optional().catch(undefined),
  }),
})

function ProjectDaily() {
  const { id } = Route.useParams()
  const { date } = Route.useSearch()
  const navigate = Route.useNavigate()
  const today = localDate()
  return (
    <DailyView
      projectId={Number(id)}
      date={date ?? today}
      onDate={(next) =>
        navigate({ search: (s) => ({ ...s, date: next === today ? undefined : next }), replace: true })
      }
    />
  )
}
