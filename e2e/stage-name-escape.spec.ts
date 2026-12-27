import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'

const region = (page: Page, name: string) => page.getByRole('region', { name })

test('Escape in a stage name goes back to the saved name and saves nothing', async ({
  page,
  human,
  project,
}) => {
  type Stage = { key: string; name: string }
  const stagesOf = () => ok<Stage[]>(human.get(`/api/projects/${project.id}/stages`))
  const before = await stagesOf()
  const index = before.findIndex((s) => s.key === 'todo')
  const saved = before[index]!.name

  await page.goto(`/settings?tab=project&project=${project.id}`)
  const stages = region(page, 'Stages')
  await expect(stages).toBeVisible()
  const field = stages.getByRole('textbox', { name: 'Stage name', exact: true }).nth(index)
  await expect(field).toHaveValue(saved)

  await field.click()
  await field.fill('Oops, typed and given up')
  await field.press('Escape')

  // The field goes back to the saved name, and the board keeps that name.
  await expect(field).toHaveValue(saved)
  expect((await stagesOf())[index]!.name).toBe(saved)
})
