import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/*
 * The wheel over a number field with the cursor in it scrolls the page, as it does everywhere else. Left to the
 * browser it counts the number down instead, unseen, and the field of a review's rounds even saves it.
 */

const scrolled = (page: Page) => page.evaluate(() => window.scrollY)

test('scrolling on from a number field in Settings leaves its number alone', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const field = page.locator('#stall-minutes')
  await field.fill('45')
  const from = await scrolled(page)
  await field.hover()
  await page.mouse.wheel(0, 120)
  await expect.poll(() => scrolled(page)).toBeGreaterThan(from)
  await expect(field).toHaveValue('45')
})
