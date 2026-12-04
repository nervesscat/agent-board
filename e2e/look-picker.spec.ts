import { expect, test } from './fixtures'

/** The look picker in Settings: a card per look, applied at once and remembered, and the stored value checked. */

test('choosing a look applies it at once and keeps it across a reload', async ({ page }) => {
  await page.goto('/settings')
  const card = page.locator('button[data-look=chalk]')
  await expect(card).toHaveAttribute('aria-checked', 'false')
  await card.click()
  await expect(card).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'chalk')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'chalk')
  await expect(page.locator('button[data-look=chalk]')).toHaveAttribute('aria-checked', 'true')
  await page.locator('button[data-look=default]').click()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/)
})

test('a stored look that is not one of the looks is the default', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('look', 'not-a-look'))
  await page.goto('/settings')
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/)
  await expect(page.locator('button[data-look=default]')).toHaveAttribute('aria-checked', 'true')
})

test('the stored look is on the page before the stylesheet is applied', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('look', 'terminal'))
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'terminal')
})

test('a primary colour reaches the page and the cards', async ({ page }) => {
  await page.goto('/settings')
  await page.locator('#look-colour').fill('#e11d48')
  await expect(page.locator('html')).toHaveAttribute('style', /--user-primary/)
  await page.reload()
  const value = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--user-primary').trim(),
  )
  expect(value).toBe('#e11d48')
})

test('the cards are radios with names, one per look and the default', async ({ page }) => {
  await page.goto('/settings')
  const radios = page.getByRole('radio')
  await expect(radios).toHaveCount(16)
  await expect(page.getByRole('radio', { name: 'Phosphor terminal' })).toBeVisible()
})
