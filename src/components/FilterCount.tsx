import { File, Ticket } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Tip } from '#/components/ui/tooltip'

/**
 * The count of the rows a list's filters leave, beside the filters: the icon of what is listed
 * and the number, at the filter controls' height. The words ("2 tickets") are its tooltip and what a screen reader reads.
 */
export function FilterCount({ count, of = 'tickets' }: { count: number; of?: 'tickets' | 'files' }) {
  const { t } = useTranslation()
  const words = of === 'files' ? t('gallery.page.files', { count }) : t('ticketList.tickets', { count })
  const Icon = of === 'files' ? File : Ticket
  return (
    <Tip content={words}>
      <span
        role="status"
        aria-label={words}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 text-xs tabular-nums text-muted-foreground"
      >
        <Icon className="size-3.5" aria-hidden="true" />
        <span aria-hidden="true">{count}</span>
        <span className="sr-only">{words}</span>
      </span>
    </Tip>
  )
}
