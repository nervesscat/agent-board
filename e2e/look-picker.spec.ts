import { expect, ok, test } from './fixtures'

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
  await page.getByRole('radio', { name: 'Default', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-toy', '')
})

// Every control fades its colours on a hover. Left to fade on a change of the scheme too, the page was dark with white
// buttons and unreadable words for a moment.
test('light to dark comes in one step: no control fades behind the page', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/settings')
  const fading = (change: string) =>
    page.evaluate((change) => {
      const started: string[] = []
      const note = (e: TransitionEvent) => started.push(`${(e.target as Element).tagName} ${e.propertyName}`)
      document.addEventListener('transitionrun', note, true)
      const option = [
        ...document.querySelectorAll<HTMLElement>('main button, main [role="radio"], main label'),
      ].find((el) => el.textContent?.trim() === change)!
      option.click()
      return new Promise<string[]>((done) =>
        setTimeout(() => {
          document.removeEventListener('transitionrun', note, true)
          // What the press itself changes (the picked option, its card) may fade.
          done(started)
        }, 400),
      )
    }, change)
  await expect(page.getByText('Dark', { exact: true })).toBeVisible()
  expect((await fading('Dark')).length).toBeLessThan(20)
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.locator('html')).not.toHaveAttribute('data-switching')
})

// The board of these tests starts with no data: it is a new board.
test('a new board is in the toy look, from its HTML and before any script', async ({
  page,
  human,
  browser,
}) => {
  expect(await (await human.get('/')).text()).toMatch(/<html lang="en" data-board-look="toy" data-toy="">/)
  const context = await browser.newContext({ javaScriptEnabled: false })
  const still = await context.newPage()
  await still.goto(
    new URL('/', page.url() === 'about:blank' ? test.info().project.use.baseURL : page.url()).href,
  )
  await expect(still.locator('header').first()).toHaveCSS('background-color', 'rgb(246, 166, 184)')
  await context.close()

  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-toy', '')
  await expect(page.getByRole('radio', { name: 'Default', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await expect(page.getByRole('radio', { name: 'Plain', exact: true })).toHaveAttribute(
    'aria-checked',
    'false',
  )
})

test('the plain look is one press away on a new board, and stays, with a picked button colour', async ({
  page,
}) => {
  await page.goto('/settings')
  await page.getByRole('radio', { name: 'Plain', exact: true }).click()
  await page.getByRole('button', { name: 'Violet #7c3aed', exact: true }).click()
  await page.reload()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/)
  await expect(page.locator('html')).not.toHaveAttribute('data-toy', /.*/)
  await expect(page.getByRole('radio', { name: 'Plain', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await expect(page.locator('header').first()).toHaveCSS('background-color', 'oklch(1 0 0)')
  const primary = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim())
  expect(await primary()).toBe('#7c3aed')
  // The toy look takes the colour too.
  await page.getByRole('radio', { name: 'Default', exact: true }).click()
  expect(await primary()).toBe('#7c3aed')
})

test('a stored look that is not one of the looks is the one the board starts in', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('look', 'not-a-look'))
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-toy', '')
  await expect(page.getByRole('radio', { name: 'Default', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  )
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

test('the cards are radios with names, one per look', async ({ page }) => {
  await page.goto('/settings')
  const radios = page.getByRole('radio')
  await expect(radios).toHaveCount(17)
  await expect(page.getByRole('radio', { name: 'Phosphor terminal' })).toBeVisible()
})

test('a preset colour is kept even when it is the one the swatch shows', async ({ page }) => {
  await page.goto('/settings')
  // The default swatch shows #6b7280: a preset of that colour is a choice, and it is kept.
  await page.getByRole('button', { name: 'Gray #6b7280', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Gray #6b7280', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.reload()
  const value = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--user-primary').trim(),
  )
  expect(value).toBe('#6b7280')
})

test('typing a colour keeps it while the field is typed', async ({ page }) => {
  await page.goto('/settings')
  const field = page.locator('input[placeholder="#rrggbb"]')
  await field.fill('#2563eb')
  await expect(field).toHaveValue('#2563eb')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Blue #2563eb', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('a toast is set in the typeface of the page', async ({ page, project, human }) => {
  // The toaster's own stylesheet names the system's fonts; only some looks set theirs over it.
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  await page.goto(`/projects/${project.id}/daily`)
  // Turning the report off says so in a toast, with its Undo.
  await page.getByRole('switch', { name: 'Report' }).first().click()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
  await expect(toast).toBeVisible()
  const font = (el: Element) => getComputedStyle(el).fontFamily
  expect(await toast.evaluate(font)).toBe(await page.locator('body').evaluate(font))
})
