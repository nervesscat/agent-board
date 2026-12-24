import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/** Every read of `path` is answered with an error. */
const refuse = (page: Page, path: string, error: string) =>
  page.route(path, (route) => route.fulfill({ status: 502, json: { error } }))

// A page that could not read its data says so. "None", "0" and "No tickets yet" are answers, and wrong ones.

test('the PR queue that could not be read shows no counts and why, and fills in once it can', async ({
  page,
  project,
}) => {
  const queue = `**/api/projects/${project.id}/prs*`
  await refuse(page, queue, 'gh is not signed in')
  await page.goto(`/projects/${project.id}/prs`)
  const main = page.getByRole('main')
  await expect(main.getByText('Could not load the PRs: gh is not signed in')).toBeVisible()
  await expect(main.getByText('Nothing pending to review.')).toHaveCount(0)
  await expect(main.getByRole('tab', { name: /^To review/ })).toHaveText(/–$/)
  await page.unroute(queue)
  await main.getByRole('button', { name: 'Refresh' }).click()
  await expect(main.getByText('Nothing pending to review.')).toBeVisible()
  await expect(main.getByRole('tab', { name: /^To review/ })).toHaveText(/0$/)
})

test('a board, a list and an archive that could not be read do not say that there are no tickets', async ({
  page,
  project,
}) => {
  await refuse(page, `**/api/projects/${project.id}/tickets?*`, 'the database is busy')
  await page.goto(`/projects/${project.id}/features`)
  const main = page.getByRole('main')
  const said = main.getByText('Could not load the tickets: the database is busy')
  await expect(said).toBeVisible()
  await expect(main.getByText(/No tickets yet/)).toHaveCount(0)
  await main.getByRole('tab', { name: 'List' }).click()
  await expect(said).toBeVisible()
  await expect(main.getByText(/No tickets yet/)).toHaveCount(0)
  await main.getByRole('tab', { name: 'Archived' }).click()
  await expect(said).toBeVisible()
})

test('a day that could not be read says so on the Daily page', async ({ page, project }) => {
  await refuse(page, '**/api/daily?*', 'the database is busy')
  await page.goto(`/projects/${project.id}/daily`)
  await expect(page.getByText('Could not load this day: the database is busy')).toBeVisible()
})
