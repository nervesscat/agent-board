import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'

import type { SummaryPayload, TicketFull, TicketRow } from '#/lib/api'
import { type Listing, itemsOf } from '#/lib/combined'
import { readThrough } from '#/lib/kept'
import { ticketsQuery } from '#/lib/tickets'

/** Key and fetch of one ticket, for its page, the pages of its lanes, and a link that is about to be followed. */
export const ticketQuery = (ticketId: string | number, lanes = false) => ({
  queryKey: ['ticket', String(ticketId), lanes] as const,
  queryFn: readThrough<TicketFull>(`/api/tickets/${ticketId}${lanes ? '?lanes=1' : ''}`),
})

/** What can be said of a ticket before it is read: its title at least, all of its row where a list has it. */
export type KnownTicket = Pick<TicketRow, 'id' | 'title'> & Partial<TicketRow>

/** The ticket's row in a summary (Home, Overview). Its lists of PRs are left out: their ids are not tickets'. */
function inSummary(data: SummaryPayload, projectId: string, id: number): KnownTicket | undefined {
  const p = data.projects.find((x) => String(x.project.id) === projectId)
  if (!p) return undefined
  const { decisions, humanWaits, blockedTasks, stalled, waitingLong, reviews } = p.needsYou
  const rows: { id: number; title: string; status?: string }[] = [
    ...p.inProgress,
    ...p.carryingOver,
    ...p.doneToday.tickets,
    ...[...stalled, ...p.lostContact].map((r) => ({ ...r, id: r.ticketId })),
    ...[...humanWaits, ...blockedTasks].map((r) => ({ ...r, id: r.ticketId, title: r.ticketTitle })),
    // Without a stage: these name none, or that of the lane they stand for.
    ...p.next.tickets.map(({ id, title }) => ({ id, title })),
    ...reviews.map(({ id, title }) => ({ id, title })),
    ...[...waitingLong, ...p.approvedToMerge].map((r) => ({ id: r.ticketId, title: r.title })),
    ...decisions.map((r) => ({ id: r.ticketId, title: r.ticketTitle })),
  ]
  const row = rows.find((r) => r.id === id)
  return row && { id, title: row.title, ...(row.status ? { status: row.status } : {}) }
}

/**
 * What this browser already holds about a ticket: its row in any list, of its project alone or of several, its place
 * on another ticket's page, or its row in a summary.
 */
export function knownTicket(
  client: QueryClient,
  projectId: string,
  ticketId: string,
): KnownTicket | undefined {
  const id = Number(ticketId)
  for (const [, list] of client.getQueriesData<Listing<TicketRow>>({ queryKey: ['tickets'] })) {
    const row = list && itemsOf(list).find((r) => r.id === id)
    if (row) return row
  }
  for (const [, t] of client.getQueriesData<TicketFull>({ queryKey: ['ticket'] })) {
    // Other reads under this key (a summary's versions) are no tickets.
    const near = t && 'lanes' in t ? [t, ...t.lanes, ...t.ancestors].find((x) => x.id === id) : undefined
    if (near) return near as KnownTicket
  }
  for (const [, data] of client.getQueriesData<SummaryPayload>({ queryKey: ['summary'] })) {
    const row = data && inSummary(data, projectId, id)
    if (row) return row
  }
  return undefined
}

/** The same for a component: it follows the board's list, which may come in before the ticket does. '' for no ticket. */
export function useKnownTicket(projectId: string, ticketId: string): KnownTicket | undefined {
  const client = useQueryClient()
  useQuery({ ...ticketsQuery(projectId, 'root'), enabled: false })
  return ticketId ? knownTicket(client, projectId, ticketId) : undefined
}
