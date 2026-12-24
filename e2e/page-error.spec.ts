import { expect, test } from './fixtures'

/*
 * A page that breaks while it is drawn (an answer it does not expect, as in a tab left open over an update) is that
 * page alone: the top bar and the menu keep working.
 */

test('a page that breaks says so in its place, leads on, and comes back once it is loaded again', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  const tickets = new RegExp(`/api/projects/${project.id}/tickets(\\?|$)`)
  await page.route(tickets, (route) => route.fulfill({ json: { not: 'a list' } }))
  const menu = page.locator('aside nav')
  const title = (name: string) => page.getByRole('heading', { level: 1, name })
  const broken = page.getByRole('alert').filter({ has: title('This page stopped working') })
  await menu.getByRole('link', { name: 'Ongoing features' }).click()
  await expect(broken).toBeVisible()
  await broken.getByText('Details', { exact: true }).click()
  await expect(broken.locator('pre')).toContainText(`/projects/${project.id}/features`)
  await expect(broken.locator('pre')).toContainText('TypeError')

  await menu.getByRole('link', { name: 'Instructions' }).click()
  await expect(title('Instructions')).toBeVisible()
  await expect(broken).toHaveCount(0)

  await menu.getByRole('link', { name: 'Ongoing features' }).click()
  await expect(broken).toBeVisible()
  await page.unroute(tickets)
  await broken.getByRole('button', { name: 'Load again' }).click()
  await expect(title('Ongoing features')).toBeVisible()
  await expect(broken).toHaveCount(0)
})
