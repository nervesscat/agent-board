import { expect, test } from './fixtures'

/** The toy look, which a new board starts in: what its own drawing must never cost. */

test('a button keeps its keyboard focus ring beside its painted side', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'toy')
  // A main button and an outline one, each reached with the keyboard.
  for (const button of [
    page.getByRole('button', { name: 'New ticket' }),
    page.getByRole('banner').locator('.group\\/button.border-border').first(),
  ]) {
    await expect(button).toBeVisible()
    const shadow = () => button.evaluate((el) => getComputedStyle(el).boxShadow)
    expect(await shadow()).not.toContain('0px 0px 0px 3px')
    await page.locator('body').click({ position: { x: 1, y: 300 } })
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab')
      if (await button.evaluate((el) => el === document.activeElement)) break
    }
    await expect(button).toBeFocused()
    await expect.poll(shadow).toContain('0px 0px 0px 3px')
  }
})

test('a switched-off button does not answer to the pointer', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const add = page
    .getByRole('dialog')
    .locator('.group\\/button[aria-disabled="true"], .group\\/button:disabled')
    .first()
  await expect(add).toBeVisible()
  const colour = () => add.evaluate((el) => getComputedStyle(el).backgroundColor)
  const rest = await colour()
  await add.hover({ force: true })
  // Longer than the colour's transition: it would have changed by then.
  await page.waitForTimeout(400)
  expect(await colour()).toBe(rest)
})

test('an empty board shows the ball, until it has a ticket', async ({ page, project, api }) => {
  await page.goto(`/projects/${project.id}/features`)
  const ball = () =>
    page.locator('[data-column]').evaluateAll(
      (columns) =>
        columns.filter((el) => {
          const after = getComputedStyle(el, '::after')
          return after.content !== 'none' && after.display !== 'none'
        }).length,
    )
  await expect(page.locator('[data-column]').first()).toBeVisible()
  await expect.poll(ball).toBe(1)
  await api.ticket({ title: 'The first one', status: 'todo' })
  await page.reload()
  await expect(page.locator('[data-card]')).toHaveCount(1)
  expect(await ball()).toBe(0)
})

test('a load rolls the marble inside the bar, and the page is no wider for it', async ({ page, project }) => {
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/api/projects/*/tickets**', async (route) => {
    await held
    await route.continue().catch(() => {})
  })
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.locator('main [role="status"][aria-busy="true"]').first()).toBeVisible()
  const marble = await page
    .locator('header')
    .first()
    .evaluate((el) => {
      const after = getComputedStyle(el, '::after')
      return {
        animation: after.animationName,
        bottom: after.bottom,
        behind: after.zIndex,
        clicks: after.pointerEvents,
      }
    })
  expect(marble).toEqual({ animation: 'toy-roll', bottom: '0px', behind: '-1', clicks: 'none' })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true)
  answer()
  await expect(page.locator('main [role="status"][aria-busy="true"]')).toHaveCount(0)
})
