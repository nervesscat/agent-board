import { skipToken, useQuery } from '@tanstack/react-query'
import { useParams, useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import type { TicketFull } from '#/lib/api'
import { leadKindOf } from '#/lib/kindWords'
import { moduleOf } from '#/lib/lastModule'
import { layoutLabel } from '#/lib/layout'
import { useProject } from '#/lib/project'

/**
 * How a page's name is drawn at its top. Its line is as tall as the controls beside it on the pages that have some, so
 * the name stands still from one page to the next.
 */
export const PAGE_TITLE = 'text-xl leading-8 font-semibold tracking-tight'

/**
 * What the browser calls the page, in its tab, its history and a bookmark: the ticket or the page first, since a
 * tab shows only the first words, then the project, then CrossBoard.
 */
export function PageTitle() {
  const { t } = useTranslation()
  // The page drawn, not the address, which changes before the new page is there.
  const pathname = useRouterState({ select: (s) => s.matches.at(-1)?.pathname ?? s.location.pathname })
  const at = moduleOf(pathname)
  const { data: project } = useProject(at?.project)
  const { ticketId } = useParams({ strict: false }) as { ticketId?: string }
  // What the ticket's own page read: a title of its own asks the board nothing.
  const { data: ticket } = useQuery<TicketFull>({ queryKey: ['ticket', ticketId, false], queryFn: skipToken })
  const page = ticketId
    ? `#${ticketId} ${ticket?.title ?? ''}`.trimEnd()
    : at
      ? layoutLabel(at.page, t, leadKindOf(project?.kinds, project?.principalKind))
      : pathname === '/settings'
        ? t('shell.settings')
        : pathname === '/agents'
          ? t('shell.connectAgent')
          : undefined
  const title = [page, at && project?.name, 'CrossBoard'].filter(Boolean).join(' · ')
  useEffect(() => {
    document.title = title
  }, [title])
  return null
}
