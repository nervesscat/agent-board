import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, section, test } from './fixtures'

const needsYou = (page: Page) => section(page, 'Needs you')
/** The In-review row of a ticket: its link goes to the ticket's summary. */
const reviewRow = (page: Page, t: { id: number; title: string }) =>
  needsYou(page)
    .getByRole('link', { name: `#${t.id} ${t.title}` })
    .and(page.locator('a[href$="#summary"]'))

/**
 * A parent with its lanes is one hand-off: the Overview lists the family once, in its parent's row,
 * and approving the parent closes its lanes into Done. The pilot gate of the review skill starts only
 * a parent's first two lanes and asks once before the rest; the board itself carries the family's
 * single review row and its approval.
 */
test('a parent’s lanes are one review row, and approving the parent closes them', async ({
  page,
  project,
  human,
  api,
}) => {
  const parent: TicketFull = await api.ticket({ title: 'Family', status: 'review' })
  const lanes: TicketFull[] = []
  for (const title of ['First lane', 'Second lane', 'A third lane'])
    lanes.push(
      await ok<TicketFull>(
        human.post(`/api/projects/${project.id}/tickets`, {
          data: { title, parentId: parent.id, status: 'review' },
        }),
      ),
    )

  // The parent and its lanes are in review: the Overview shows the parent once and no lane rows.
  await page.goto(`/projects/${project.id}`)
  await expect(reviewRow(page, parent)).toBeVisible()
  await expect(needsYou(page).locator('a[href$="#summary"]')).toHaveCount(1)
  for (const lane of lanes) await expect(reviewRow(page, lane)).toHaveCount(0)

  // The human approves the parent: the board closes its open lanes into Done.
  await ok(human.put(`/api/tickets/${parent.id}/approval`, { data: { verdict: 'approved' } }))
  for (const lane of lanes) expect((await api.getTicket(lane.id)).status).toBe('done')
  expect((await api.getTicket(parent.id)).status).toBe('approved')

  await page.reload()
  // Still at most one item for the family: the parent left the review list with its lanes.
  await expect(reviewRow(page, parent)).toHaveCount(0)
  await expect(needsYou(page).locator('a[href$="#summary"]')).toHaveCount(0)
  for (const lane of lanes) await expect(reviewRow(page, lane)).toHaveCount(0)

  // Its Lanes card shows each lane done.
  await page.goto(`/projects/${project.id}/features/${parent.id}`)
  const lanesCard = page
    .getByRole('heading', { name: 'Lanes', exact: true })
    .locator('xpath=ancestor::section[1]')
  await expect(lanesCard).toBeVisible()
  for (const lane of lanes)
    await expect(
      lanesCard.getByRole('link', { name: new RegExp(`#${lane.id} ${lane.title}`) }),
    ).toContainText('Done')
})
