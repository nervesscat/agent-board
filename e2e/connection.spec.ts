import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'

const notice = (page: Page) =>
  page.locator('[data-sonner-toast]').filter({ hasText: 'CrossBoard does not answer' })

test('while the board does not answer, a ticket and the post being written on it stay', async ({
  page,
  project,
  human,
  api,
}) => {
  const t = await api.ticket({ title: 'Read while the board starts again', status: 'in_progress' })
  await page.clock.install()
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const post = page.getByRole('textbox', { name: 'New post' })
  await post.click()
  await page.keyboard.type('Half a thought')

  await page.route('**/api/**', (route) => route.abort())
  // The page reads its ticket every ten seconds, and one read that fails says nothing yet.
  await expect(async () => {
    await page.clock.runFor(5_000)
    await expect(notice(page)).toContainText(/This page is from .+\. Trying again/, { timeout: 500 })
  }).toPass()
  await page.clock.runFor(30_000)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Read while the board starts again')
  await expect(post).toHaveText('Half a thought')

  // Renamed meanwhile, from elsewhere: the page catches up as soon as the board answers.
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { title: 'Renamed meanwhile' } }))
  await page.unroute('**/api/**')
  await expect(async () => {
    await page.clock.runFor(5_000)
    await expect(notice(page)).toHaveCount(0, { timeout: 500 })
  }).toPass()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Renamed meanwhile')
  await expect(post).toHaveText('Half a thought')
})

test('a post sent while the board does not answer is refused in plain words, and stays to be sent again', async ({
  page,
  project,
  api,
}) => {
  const t = await api.ticket({ title: 'Answered on the way home', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const post = page.getByRole('textbox', { name: 'New post' })
  await post.click()
  await page.keyboard.type('Ship it')
  await page.route('**/api/**', (route) => route.abort())
  const send = page.getByRole('button', { name: 'Post', exact: true })
  await send.click()
  await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveText(
    'CrossBoard does not answer',
  )
  await expect(page.locator('[data-sonner-toast][data-type="loading"]')).toContainText('Trying again')
  await expect(post).toHaveText('Ship it')
  await page.unroute('**/api/**')
  await expect(page.locator('[data-sonner-toast][data-type="loading"]')).toHaveCount(0)
  await send.click()
  await expect(post).toHaveText('')
})

test('a page opened while the board does not answer fills in when it does', async ({
  page,
  project,
  api,
}) => {
  await api.ticket({ title: 'Waiting for the board', status: 'in_progress' })
  await page.goto(`/projects/${project.id}`)
  await expect(page.getByRole('link', { name: 'Ongoing features' }).first()).toBeVisible()
  await page.route('**/api/**', (route) => route.abort())
  await page.getByRole('link', { name: 'Ongoing features' }).first().click()
  await expect(notice(page)).toBeVisible()
  await page.unroute('**/api/**')
  await expect(page.getByText('Waiting for the board').first()).toBeVisible()
  await expect(notice(page)).toHaveCount(0)
})

test('with no network, the pages of a board on this machine still show what it has', async ({
  page,
  project,
  api,
}) => {
  await api.ticket({ title: 'Read on a train', status: 'in_progress' })
  await page.goto(`/projects/${project.id}`)
  await expect(page.getByRole('link', { name: 'Ongoing features' }).first()).toBeVisible()
  // What the browser tells a page when the Wi-Fi goes; this machine still answers.
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('link', { name: 'Ongoing features' }).first().click()
  await expect(page.getByText('Read on a train').first()).toBeVisible()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
})
