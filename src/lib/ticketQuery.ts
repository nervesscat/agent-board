import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'

import type { TicketFull, TicketRow } from '#/lib/api'
import { readThrough } from '#/lib/kept'
import { ticketsKey, ticketsQuery } from '#/lib/tickets'

/** Key and fetch of one ticket, for its page, the pages of its lanes, and a link that is about to be followed. */
export const ticketQuery = (ticketId: string | number, lanes = false) => ({
  queryKey: ['ticket', String(ticketId), lanes] as const,
  queryFn: readThrough<TicketFull>(`/api/tickets/${ticketId}${lanes ? '?lanes=1' : ''}`),
})

/** What can be said of a ticket before it is read: its title at least, all of its row where a list has it. */
export type KnownTicket = Pick<TicketRow, 'id' | 'title'> & Partial<TicketRow>

/** What this browser already holds about a ticket: its row in any list of the project, or its place on another ticket's page. */
export function knownTicket(
  client: QueryClient,
  projectId: string,
  ticketId: string,
): KnownTicket | undefined {
  const id = Number(ticketId)
  for (const [, rows] of client.getQueriesData<TicketRow[]>({ queryKey: ticketsKey(projectId) })) {
    const row = Array.isArray(rows) ? rows.find((r) => r.id === id) : undefined
    if (row) return row
  }
  for (const [, t] of client.getQueriesData<TicketFull>({ queryKey: ['ticket'] })) {
    // Other reads under this key (a summary's versions) are no tickets.
    const near = t && 'lanes' in t ? [t, ...t.lanes, ...t.ancestors].find((x) => x.id === id) : undefined
    if (near) return near as KnownTicket
  }
  return undefined
}

/** The same for a component: it follows the board's list, which may come in before the ticket does. */
export function useKnownTicket(projectId: string, ticketId: string): KnownTicket | undefined {
  const client = useQueryClient()
  useQuery({ ...ticketsQuery(projectId, 'root'), enabled: false })
  return knownTicket(client, projectId, ticketId)
}
