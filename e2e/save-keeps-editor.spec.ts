import { expect, ok, section, test } from './fixtures'

test('when saving ticket instructions fails, the editor stays open with the text, so Save can be pressed again', async ({
  page,
  project,
  api,
}) => {
  test.setTimeout(120_000)
  const ticket = await api.ticket({ title: 'Saving ticket', body: 'Old instructions.' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const card = page.locator('#instructions')
  await expect(card).toContainText('Old instructions.')
  await card.getByText('edit', { exact: true }).click()
  await card.getByRole('textbox', { name: 'Instructions' }).fill('A new brief I wrote for ten minutes.')

  // The save does not reach the board, as while it restarts.
  let down = true
  await page.route(`**/api/tickets/${ticket.id}`, (route) =>
    down && route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  )
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Failed to fetch')).toBeVisible()
  // The editor is still open, with what was typed.
  await expect(card.getByRole('textbox', { name: 'Instructions' })).toContainText(
    'A new brief I wrote for ten minutes.',
  )

  // The board answers again: Save goes through and the editor closes.
  down = false
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(card.getByRole('textbox', { name: 'Instructions' })).toHaveCount(0)
  await expect(card).toContainText('A new brief I wrote for ten minutes.')
})

test('when saving a note fails, its form stays open with the text, so Save can be pressed again', async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(120_000)
  await ok(human.post(`/api/projects/${project.id}/notes`, { data: { label: 'Brief', body: 'old note' } }))
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Edit Brief' }).click()
  await card.getByLabel('Note body').fill('A long new brief I wrote for ten minutes.')

  let down = true
  await page.route(`**/api/projects/${project.id}/notes/*`, (route) =>
    down && route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  )
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByText('Failed to fetch')).toBeVisible()
  await expect(card.getByLabel('Note body')).toHaveValue('A long new brief I wrote for ten minutes.')

  down = false
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(card.getByLabel('Note body')).toHaveCount(0)
  await expect(card.getByRole('listitem').filter({ hasText: 'Brief' })).toContainText(
    'A long new brief I wrote for ten minutes.',
  )
})
