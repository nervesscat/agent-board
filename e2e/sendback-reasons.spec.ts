import type { TicketFull } from '#/lib/api'
import { AGENT, HUMAN } from './env'
import { expect, ok, test } from './fixtures'

/** The Monday of this week, as the send-back panel buckets it (UTC). */
function thisMonday() {
  const now = new Date()
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return day.toISOString().slice(0, 10)
}

const statusPicker = (page: import('@playwright/test').Page, stage: string) =>
  page.locator('[data-slot="select-trigger"]').filter({ hasText: stage })

test('a move from review back to work asks why, and a relayed send-back keeps the words and the checks', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Why it came back' } }),
  )
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // The status menu asks the reason before it moves the ticket, and Cancel leaves it in review.
  await statusPicker(page, 'In review').click()
  await page.getByRole('option', { name: 'In progress' }).click()
  const dialog = page.getByTestId('send-back-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'Why send this ticket back?' })).toBeVisible()
  for (const name of ['Defect', 'Misread', 'New ask']) await expect(dialog.getByText(name)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).status)
    .toBe('review')

  // One click moves it back with the reason.
  await statusPicker(page, 'In review').click()
  await page.getByRole('option', { name: 'In progress' }).click()
  await page.getByTestId('send-back-defect').click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(async () => {
      const ticket = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
      return [ticket.status, ticket.sendBacks.at(-1)?.reason]
    })
    .toEqual(['in_progress', 'defect'])

  // The stage history shows the reason it was given, picked on the card.
  await page.reload()
  const card = page.getByRole('region', { name: 'Stage history' })
  await card.getByRole('button', { name: 'Show more' }).click()
  await expect(card.getByRole('combobox', { name: 'Send-back reason' })).toHaveText(/Defect/)

  // The orchestrator relays the human's next send-back from the chat: their words, recorded as theirs.
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))
  const words = 'I meant the other panel, not this toggle'
  const relayed = await ok<TicketFull['sendBacks'][number]>(
    agent.post(`/api/tickets/${t.id}/send-backs/relay`, { data: { reason: 'misread', words } }),
  )
  expect(relayed).toMatchObject({
    by: HUMAN,
    reason: 'misread',
    reasonBy: HUMAN,
    relayedBy: AGENT,
    relayedText: words,
    intentCheck: null,
    reviewCheck: null,
  })
  expect((await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).status).toBe('in_progress')

  await ok(
    agent.put(`/api/tickets/${t.id}/send-backs/${relayed.id}/checks`, {
      data: { intent: 'flagged', intentRef: 'review run 2, finding 1', review: 'not-flagged' },
    }),
  )
  await page.reload()
  // Still unfolded.
  await expect(card.getByRole('button', { name: 'Show less' })).toBeVisible()
  const details = page.getByTestId(`send-back-checks-${relayed.id}`)
  await expect(details).toContainText(`Relayed from chat by ${AGENT}: “${words}”`)
  await expect(details).toContainText('Intent check: Flagged · review run 2, finding 1')
  await expect(details).toContainText('Review: Not flagged')

  // The panel on the Agents page: this week's hand-offs, the send-backs by reason and the flagged share.
  await page.goto(`/projects/${project.id}/agents`)
  const panel = page.getByTestId('send-back-stats')
  await expect(panel.getByRole('heading', { name: 'Send-backs by week' })).toBeVisible()
  const row = panel.getByTestId(`send-back-week-${thisMonday()}`)
  // The reasons there were, and none of those there were not.
  await expect(row).toContainText('Defect 1 · Misread 1')
  await expect(row).not.toContainText(/New ask|No reason/)
  await expect(row.getByTestId('send-back-flagged')).toHaveText('1 of 1')
  // The project began this week: no row for the weeks before it.
  await expect(panel.locator('[data-testid^="send-back-week-"]')).toHaveCount(1)

  // At a phone's width the table scrolls inside its card rather than widening the page.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(page.getByTestId('send-back-stats')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  // The "Sent back" breakdown wraps inside its cell instead of running out of it: every reason label
  // reads whole once the card is scrolled to it.
  const sentBackCell = row.locator('td').nth(1)
  await sentBackCell.getByText('Defect 1').scrollIntoViewIfNeeded()
  await expect(sentBackCell.getByText('Defect 1')).toBeVisible()
  await expect(sentBackCell.getByText('Misread 1')).toBeVisible()
  const cellOverflow = await sentBackCell.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(cellOverflow).toBeLessThanOrEqual(1)
})
