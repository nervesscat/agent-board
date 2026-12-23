import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

test("Default phases shows the list in effect after the project's kinds are saved", async ({
  page,
  project,
}) => {
  test.setTimeout(90_000)
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const kinds = page.locator('#kinds')
  const phases = page.locator('#default-phases')
  await expect(phases).toBeVisible()
  await expect(phases).toContainText('PR')

  // The project becomes an art project: no software kind, so its tickets start with two phases.
  await kinds.getByRole('checkbox', { name: 'Art', exact: true }).check()
  await kinds.getByRole('checkbox', { name: 'Software', exact: true }).uncheck()
  await kinds.getByRole('button', { name: 'Save', exact: true }).click()

  // Nobody touched Default phases: it shows the phases now in effect, with nothing to save.
  await expectPhases(page, ['Implementation', 'Summary'])
  await expect(phases).toContainText('No changes.')
  await expect(phases).not.toContainText('Unsaved changes.')
  await expect(phases.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
})

/** The phases the section lists, in order. */
async function expectPhases(page: Page, names: string[]) {
  const items = page.locator('#default-phases li')
  await expect(items).toHaveText(names)
}
