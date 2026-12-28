import type { Page } from '@playwright/test'

import { expect, seedProject, test } from './fixtures'

/** The project menu: the sidebar's navigation, with the pages of what is picked. */
const sidebar = (page: Page) =>
  page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'PR queue', exact: true }) })

/** The project selector in the top bar. */
const selector = (page: Page) => page.getByRole('button', { name: 'Project', exact: true })

async function pickAll(page: Page) {
  await selector(page).click()
  await page.getByRole('button', { name: 'All projects', exact: true }).click()
  await expect(selector(page)).toContainText('All projects')
}

/** The sidebar is on the page with its items, and is still there once the page has settled. */
async function expectSidebar(page: Page) {
  const menu = sidebar(page)
  await expect(menu).toBeVisible()
  for (const name of ['Overview', 'PR queue', 'Ongoing features', 'Roadmap'])
    await expect(menu.getByRole('link', { name, exact: true })).toBeVisible()
}

test('choosing All projects on Home keeps the sidebar', async ({ page, project, human }) => {
  await seedProject(human, `Several ${project.id}`)
  await page.goto(`/?project=${project.id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await pickAll(page)
  await expectSidebar(page)
  await page.reload()
  await expect(selector(page)).toContainText('All projects')
  await expectSidebar(page)
})

test('choosing All projects on a project page keeps the sidebar', async ({ page, project, human }) => {
  await seedProject(human, `Several ${project.id}`)
  await page.goto(`/projects/${project.id}/roadmap`)
  await expectSidebar(page)
  await pickAll(page)
  await expectSidebar(page)
})
