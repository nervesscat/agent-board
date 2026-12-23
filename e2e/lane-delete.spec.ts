import type { TicketFull } from '#/lib/api'
import { expect, expectTooltip, ok, test } from './fixtures'

test('deleting a lane asks once, and the parent it returns to asks nothing more', async ({
  page,
  project,
  human,
  api,
}) => {
  const parent: TicketFull = await api.ticket({ title: 'A parent with a lane', status: 'in_progress' })
  const lane = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'The lane', parentId: parent.id } }),
  )

  await page.goto(`/projects/${project.id}/features/${lane.id}`)
  const trash = page.locator('header').locator('button:has(svg.trash-icon)')
  await trash.click()
  const first = page.getByRole('alertdialog')
  await expect(first.getByText('Delete this ticket?')).toBeVisible()
  await page.evaluate(() => {
    const titles: string[] = []
    Object.assign(window, { titles })
    new MutationObserver(() => titles.push(document.querySelector('main h1')?.textContent ?? '')).observe(
      document.body,
      { childList: true, subtree: true },
    )
  })
  await first.getByRole('button', { name: 'Delete', exact: true }).click()

  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${parent.id}$`))
  await expect(page.getByText('A parent with a lane').first()).toBeVisible()
  // On the way there the page never said that what the person had just deleted does not exist.
  expect(await page.evaluate(() => (window as unknown as { titles: string[] }).titles)).not.toContain(
    'This ticket does not exist',
  )
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
})

test("a ticket's delete button says what it does, and its question that there is no way back", async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Not needed any more', status: 'todo' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const button = page.getByRole('button', { name: 'Delete ticket' })
  await expectTooltip(button, 'Delete ticket')
  await button.click()
  await expect(page.getByRole('alertdialog')).toContainText('This cannot be undone.')
})
