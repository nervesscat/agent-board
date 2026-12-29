import type { TicketFull } from '#/lib/api'
import { inDatabase } from './db'
import { expect, ok, test } from './fixtures'

/**
 * The ticket page's Stage history: each move with its stages, who made it and how, the human's
 * send-back marked with its reason (picked on the page), and the merge time once the PR was merged.
 */

test('the ticket page lists the moves with who and how, the send-back with its reason, and the merge time', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'History on the page' } }),
  )
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Stage history' })
  await expect(card.getByRole('heading', { name: 'Stage history' })).toBeVisible()
  await expect(card.getByTestId('send-back-count')).toHaveText('Send-backs: 1')
  // Folded by default: the moves are hidden until the card is opened.
  const toggle = card.getByRole('button', { name: 'Show more' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(card.getByRole('list', { name: 'Moves between stages' })).toHaveCount(0)
  await toggle.click()
  await expect(card.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
  const rows = card.getByRole('list', { name: 'Moves between stages' }).getByRole('listitem')
  await expect(rows).toHaveCount(6)
  await expect(rows.nth(0)).toContainText('Created in To do')
  await expect(rows.nth(0)).toContainText(/Created in To do\s*by \S+/)
  await expect(rows.nth(0)).not.toContainText('moved')
  await expect(rows.nth(1)).toContainText('To do → In progress')
  await expect(rows.nth(1)).toContainText(/moved by the agent \S+/)
  await expect(rows.nth(3)).toContainText('In review → In progress')
  await expect(rows.nth(3)).toContainText('Sent back')
  await expect(rows.nth(5)).toContainText('In review → Approved')
  await expect(rows.nth(5)).toContainText(/by the verdict of \S+/)
  await expect(card.getByText('Sent back', { exact: true })).toHaveCount(1)
  await expect(card.getByTestId('merged-at')).toHaveCount(0)

  // The human picks the reason on the card; the ticket keeps it.
  const reason = rows.nth(3).getByRole('combobox', { name: 'Send-back reason' })
  await expect(reason).toHaveText(/No reason/)
  await reason.click()
  await page.getByRole('option', { name: 'Misread' }).click()
  await expect(reason).toHaveText(/Misread/)
  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).sendBacks[0]?.reason)
    .toBe('misread')

  // Merged: the time GitHub gave shows with the history.
  inDatabase((db) =>
    db.prepare('update tickets set merged_at = ? where id = ?').run('2026-10-02T08:30:00.000Z', t.id),
  )
  await page.reload()
  // Still unfolded.
  await expect(card.getByRole('button', { name: 'Show less' })).toBeVisible()
  await expect(card.getByTestId('merged-at')).toContainText(/^Merged .*2026/)
})

test('a ticket that has not moved yet has no Stage history, and gets it with its first move', async ({
  page,
  project,
  human,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'No history' } }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Stage history' })
  await expect(page.getByRole('region', { name: 'Timeline' })).toContainText('No work recorded yet.')
  await expect(card).toHaveCount(0)

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await card.getByRole('button', { name: 'Show more' }).click()
  await expect(card.getByRole('listitem')).toHaveText([/Created in To do/, /To do → In progress/])
  // Never sent back: no count of zero.
  await expect(card.getByTestId('send-back-count')).toHaveCount(0)

  // Merged, its moves from before they were recorded: the time alone, with nothing to unfold.
  inDatabase((db) => {
    db.prepare('delete from ticket_events where ticket_id = ?').run(t.id)
    db.prepare('update tickets set merged_at = ? where id = ?').run('2026-10-02T08:30:00.000Z', t.id)
  })
  await page.reload()
  await expect(card.getByTestId('merged-at')).toContainText(/^Merged .*2026/)
  await expect(card.getByRole('button', { name: 'Show more' })).toHaveCount(0)
})
