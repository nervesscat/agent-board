import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/** The bar the stylesheet draws over the page until the app has it: its opacity, or null when there is none. */
const bar = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const drawn = getComputedStyle(main, '::before')
    return drawn.content === 'none' ? null : Number(drawn.opacity)
  })

test('a page whose app is still on its way shows a loading bar, and the bar moves nothing when it goes', async ({
  context,
  project,
}) => {
  // A page of its own: the tests' own one waits for the app in every goto.
  const page = await context.newPage()
  // The page the server drew is there; the scripts that fill it are held back, as on a slow line.
  let release = () => {}
  const held = new Promise<void>((go) => (release = go))
  await page.route(/\.js(\?.*)?$/, async (route) => {
    await held
    await route.continue().catch(() => {})
  })
  await page.goto(`/projects/${project.id}/agents`, { waitUntil: 'commit' })
  const heading = page.getByRole('heading', { level: 1, name: 'Team' })
  await expect(heading).toBeVisible()
  await expect.poll(() => bar(page)).toBeGreaterThan(0.5)
  // Where the heading stands in the page: a banner that comes with the app may push the whole page down.
  const place = () =>
    heading.evaluate((h) => h.getBoundingClientRect().top - h.closest('main')!.getBoundingClientRect().top)
  const before = await place()

  release()
  await expect(page.locator('html')).toHaveAttribute('data-ready', '')
  await expect.poll(() => bar(page)).toBeNull()
  expect(await place()).toBe(before)
})
