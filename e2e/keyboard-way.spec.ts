import { expect, test } from './fixtures'

/* The keyboard's way through a page: straight to its content, and no stop that nobody sees. */

test('the first stop of a page skips the top bar and the menu, to the page’s heading', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/instructions`)
  await expect(page.getByText('No instructions yet. Click to write them.')).toBeVisible()
  const heading = page.getByRole('heading', { level: 1, name: 'Instructions' })
  const skip = page.getByRole('button', { name: 'Skip to content' })
  const size = async () => (await skip.boundingBox())!.width
  expect(await size()).toBeLessThan(2)
  await page.keyboard.press('Tab')
  await expect(skip).toBeFocused()
  expect(await size()).toBeGreaterThan(80)
  await page.keyboard.press('Enter')
  await expect(heading).toBeFocused()
  expect(await size()).toBeLessThan(2)
  // On to the page's own first controls, what it is about and Edit, not the menu's. The heading was a stop for this
  // once: a click leaves it be.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'About Instructions', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeFocused()
  await heading.click()
  await expect(heading).not.toBeFocused()
})

test('from a tab, Tab goes to the first control of what it shows', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const first = page.getByRole('button', { name: 'About What the project is for', exact: true })
  await expect(first).toBeVisible()
  await page.getByRole('tab', { name: /^This project/ }).focus()
  await page.keyboard.press('Tab')
  await expect(first).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('checkbox', { name: 'Software' })).toBeFocused()
})
