import { useTranslation } from 'react-i18next'

import { Loading, LoadingBar, SkeletonCard, SkeletonText } from '#/components/Loading'
import { type Layout, type LayoutId, shownIn } from '#/lib/layout'

/** Lines of text the real card of each section roughly has, so the page does not jump when it lands. */
const LINES: Partial<Record<LayoutId, number>> = {
  'ticket.instructions': 6,
  'ticket.tasks': 3,
  'ticket.timeline': 4,
  'ticket.lanes': 3,
  'ticket.activity': 5,
  'ticket.runs': 2,
  'ticket.details': 6,
  'ticket.branch': 2,
  'ticket.workspaces': 3,
}

/**
 * The cards of the ticket page while the ticket loads, under its header (TicketArriving): the ones of the
 * project's layout, as placeholders in the same two columns. With nothing `loading`, the ticket is here and only
 * takes a moment to draw: the same places, and no word of a load.
 */
export function TicketSkeleton({ layout, loading }: { layout: Layout; loading: boolean }) {
  const { t } = useTranslation()
  const main = shownIn(layout, 'ticket.main')
  const side = shownIn(layout, 'ticket.side')
  const cards = (
    <div
      data-slot="ticket-cards"
      // Shown by the stylesheet once the drawing is felt: the page is too busy with it to say when.
      data-drawing={loading ? undefined : ''}
      aria-hidden={!loading || undefined}
      className={
        main.length > 0 && side.length > 0
          ? 'grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]'
          : 'grid grid-cols-1 gap-6'
      }
    >
      {main.length > 0 && (
        <div className="min-w-0 space-y-6">
          {main.map((s) => (
            <SkeletonCard key={s} lines={LINES[s] ?? 3} />
          ))}
        </div>
      )}
      {side.length > 0 && (
        <div className="min-w-0 space-y-4">
          {side.map((s) => (
            <SkeletonCard key={s} className="p-3">
              <SkeletonText lines={LINES[s] ?? 3} />
            </SkeletonCard>
          ))}
        </div>
      )}
    </div>
  )
  if (!loading) return cards
  return (
    <Loading label={t('loading.ticket')} className="flex flex-col gap-6">
      <LoadingBar />
      {cards}
    </Loading>
  )
}
