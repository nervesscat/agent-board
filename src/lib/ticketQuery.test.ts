import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { knownTicket } from './ticketQuery'

/** A summary with one project and nothing in it but `lists`. */
const summary = (id: number, lists: { needsYou?: object; [list: string]: object | undefined } = {}) => ({
  projects: [
    {
      project: { id },
      inProgress: [],
      carryingOver: [],
      lostContact: [],
      approvedToMerge: [],
      doneToday: { tickets: [], prs: [] },
      next: { tickets: [] },
      ...lists,
      needsYou: {
        decisions: [],
        humanWaits: [],
        blockedTasks: [],
        stalled: [],
        waitingLong: [],
        reviews: [],
        prs: [],
        ...lists.needsYou,
      },
    },
  ],
})
const holding = (data: object, of: number | 'all' = 7) => {
  const client = new QueryClient()
  client.setQueryData(['summary', of], data)
  return client
}

describe('what is known of a ticket from a summary', () => {
  it('is its title, and its stage where the row has it', () => {
    const client = holding(
      summary(7, {
        inProgress: [{ id: 1, title: 'Going', status: 'in_progress' }],
        doneToday: { tickets: [{ id: 2, title: 'Shipped', status: 'done' }], prs: [] },
        next: { tickets: [{ id: 3, title: 'To come' }] },
        needsYou: {
          decisions: [{ ticketId: 4, ticketTitle: 'Asked' }],
          stalled: [{ ticketId: 5, title: 'Silent', status: 'in_progress' }],
          // The stage of the lane that waits, not of the ticket listed for it.
          reviews: [{ id: 6, title: 'Has a lane in review', status: 'review' }],
        },
      }),
      'all',
    )
    expect(knownTicket(client, '7', '1')).toEqual({ id: 1, title: 'Going', status: 'in_progress' })
    expect(knownTicket(client, '7', '2')).toEqual({ id: 2, title: 'Shipped', status: 'done' })
    expect(knownTicket(client, '7', '3')).toEqual({ id: 3, title: 'To come' })
    expect(knownTicket(client, '7', '4')).toEqual({ id: 4, title: 'Asked' })
    expect(knownTicket(client, '7', '5')).toEqual({ id: 5, title: 'Silent', status: 'in_progress' })
    expect(knownTicket(client, '7', '6')).toEqual({ id: 6, title: 'Has a lane in review' })
  })
  it('is its row in a list of several projects, or of all', () => {
    const row = { id: 4, projectId: 7, title: 'Among others', status: 'review' }
    for (const of of ['3,7', 'all']) {
      const client = new QueryClient()
      client.setQueryData(['tickets', of, 'root'], { items: [{ id: 1, title: 'First' }, row], leftOut: [] })
      expect(knownTicket(client, '7', '4')).toEqual(row)
      expect(knownTicket(client, '7', '5')).toBeUndefined()
    }
  })
  it('is never the title of a pull request with the same number, nor of another project', () => {
    const pr = { id: 9, title: 'A pull request' }
    const client = holding(summary(7, { doneToday: { tickets: [], prs: [pr] }, needsYou: { prs: [pr] } }))
    expect(knownTicket(client, '7', '9')).toBeUndefined()
    const other = holding(summary(8, { inProgress: [{ id: 1, title: 'Elsewhere', status: 'todo' }] }), 'all')
    expect(knownTicket(other, '7', '1')).toBeUndefined()
  })
})
