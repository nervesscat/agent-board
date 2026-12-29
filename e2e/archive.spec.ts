import type { TicketRow } from '#/lib/api'
import { expect, expectTooltip, ok, test } from './fixtures'

test('archives every ticket in Done, lists them under Archived, restores one', async ({
  page,
  api,
  human,
  project,
}) => {
  const shipped = await api.ticket({ title: 'Shipped one', status: 'done' })
  await api.ticket({ title: 'Shipped two', status: 'done' })
  await api.ticket({ title: 'Still open', status: 'todo' })

  await page.goto(`/projects/${project.id}/features`)
  const done = page.locator('[data-column="done"]')
  await expect(done.getByRole('link')).toHaveCount(2)

  await page.getByRole('button', { name: 'Archive all' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Archive 2 tickets?')
  await confirm.getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByText('Archived 2 tickets')).toBeVisible()
  await expect(done.getByRole('link')).toHaveCount(0)
  await expect(page.locator('[data-column="todo"]').getByRole('link', { name: /Still open/ })).toBeVisible()

  await page.getByRole('tab', { name: /Archived/ }).click()
  await expect(page.getByRole('tab', { name: /Archived/ })).toHaveText('Archived')
  const row = page.getByRole('listitem').filter({ hasText: 'Shipped one' })
  // Who archived it, and the whole moment, are behind how long ago it was.
  await expectTooltip(row.getByText(/^(just now|\d+ min ago)$/), /^By enrique, .+[AP]M$/)
  await expect(page.getByRole('listitem').filter({ hasText: 'Shipped two' })).toBeVisible()

  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByText(`Restored #${shipped.id} to the board`)).toBeVisible()
  await expect(row).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /Archived/ })).toHaveText('Archived')

  await page.getByRole('tab', { name: 'Board' }).click()
  await expect(done.getByRole('link', { name: /Shipped one/ })).toBeVisible()
  await expect(done.getByRole('link')).toHaveCount(1)

  const archived = await ok<TicketRow[]>(human.get(`/api/projects/${project.id}/tickets?archived=only`))
  expect(archived.map((t) => t.title)).toEqual(['Shipped two'])
})

test('archive all under a tag filter archives the tickets the board shows, and the dialog counts those', async ({
  page,
  api,
  project,
}) => {
  test.setTimeout(120_000)
  const shown = await api.ticket({ title: 'Tagged done', status: 'done', tags: ['Bug'] })
  const hidden = await api.ticket({ title: 'Untagged done', status: 'done' })

  await page.goto(`/projects/${project.id}/features?view=board&tag=Bug`)
  const done = page.locator('[data-column="done"]')
  await expect(done.getByRole('link')).toHaveCount(1)

  await page.getByRole('button', { name: 'Archive all' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Archive 1 ticket?')
  await expect(confirm).toContainText('Every ticket shown in Done comes off the board')
  await confirm.getByRole('button', { name: 'Archive' }).click()
  await expect.poll(async () => (await api.getTicket(shown.id)).archivedAt).not.toBeNull()
  expect((await api.getTicket(hidden.id)).archivedAt).toBeNull()
})

test('archiving is the human’s: an agent gets 403', async ({ api, agent, project }) => {
  const t = await api.ticket({ title: 'Done by an agent', status: 'done' })
  expect((await agent.post(`/api/tickets/${t.id}/archive`)).status()).toBe(403)
  expect(
    (await agent.post(`/api/projects/${project.id}/tickets/archive`, { data: { status: 'done' } })).status(),
  ).toBe(403)
})
