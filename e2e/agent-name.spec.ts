import type { ProjectAgent } from '#/lib/api'
import { expect, ok, test } from './fixtures'

test('an agent’s name may be typed with a space: the form says what it will be called', async ({
  page,
  project,
  human,
}) => {
  const agents = async () =>
    (await ok<{ agents: ProjectAgent[] }>(human.get(`/api/projects/${project.id}`))).agents.map((a) => a.name)
  await page.goto(`/projects/${project.id}/agents`)
  await page.getByRole('button', { name: 'New agent' }).click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await name.fill('Mix')
  await expect(name).toHaveAccessibleDescription('')
  await name.fill('Mix engineer ')
  await expect(name).toHaveAccessibleDescription('Will be called @Mix-engineer')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Mix-engineer', exact: true })).toBeVisible()
  await expect(name).toBeHidden()
  expect(await agents()).toEqual(['Mix-engineer'])

  // Letters it cannot have are said beside the field, and Add leads back to it.
  await page.getByRole('button', { name: 'New agent' }).click()
  await name.fill('Звукорежиссёр')
  await expect(name).toHaveAccessibleDescription(/^Letters a–z, digits/)
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(name).toBeFocused()
  await expect(name).toBeInViewport()
  expect(await agents()).toEqual(['Mix-engineer'])
})

test('the name of a connected agent may be typed with a space too', async ({ page }) => {
  await page.goto('/agents')
  const name = page.getByRole('textbox', { name: 'Agent name' })
  await name.fill('Kai laptop')
  await expect(page.getByText('Will be called Kai-laptop')).toBeVisible()
  await expect(name).toHaveAttribute('aria-invalid', 'false')
  await name.fill('Ноутбук')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
})
