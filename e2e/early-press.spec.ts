import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/**
 * The page can be seen and pressed from its first paint, before its scripts are in. What is pressed or typed then is
 * handed on once the app has the page (src/lib/early.ts).
 */

/** Opens the page with its scripts held back; they come once `release` is called. */
async function openHeld(page: Page, path: string) {
  let release = () => {}
  const released = new Promise<void>((r) => (release = r))
  await page.goto('/')
  await page.unrouteAll()
  await page.route(
    (url) => url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'),
    async (route) => {
      await released
      await route.continue()
    },
  )
  // From a page already up: the tests' goto waits for the app to have the page.
  await page.evaluate((to) => (location.href = to), path)
  await page.waitForURL((url) => url.pathname + url.search === path, { waitUntil: 'commit' })
  return release
}

test('a button pressed before the scripts are in is answered once they are, and once', async ({
  page,
  project,
}) => {
  const release = await openHeld(page, `/projects/${project.id}/features?view=list`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  release()
  await expect(page.getByRole('dialog', { name: 'New ticket' })).toBeVisible({ timeout: 15_000 })

  // Pressed twice, out of impatience: what it opens is open, not closed again.
  const again = await openHeld(page, `/projects/${project.id}/features?view=list`)
  const state = page.getByRole('button', { name: 'All states' })
  await state.click()
  await state.click()
  again()
  await expect(page.getByRole('checkbox', { name: 'Lost contact' })).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  await expect(page.getByRole('checkbox', { name: 'Lost contact' })).toBeVisible()
})

test('words typed into a search before the scripts are in are searched for', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({ title: 'Cart keeps its tea' })
  await api.ticket({ title: 'A map of the gardens' })
  for (const list of ['features?view=list', 'roadmap']) {
    const release = await openHeld(page, `/projects/${project.id}/${list}`)
    const search = page.getByRole('searchbox', { name: 'Search tickets' })
    await search.click()
    await page.keyboard.type('cart')
    release()
    await expect(page).toHaveURL(/q=cart/, { timeout: 15_000 })
    await expect(search).toHaveValue('cart')
  }
})
