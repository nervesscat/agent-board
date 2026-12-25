import type { Locator } from '@playwright/test'

import { expect, test } from './fixtures'

/** The colours an element is drawn in, and whether they are the ones the system keeps for what is picked. */
const drawn = (of: Locator) =>
  of.evaluate((el) => {
    const system = document.createElement('span')
    system.style.cssText = 'forced-color-adjust: none; background: Highlight; color: HighlightText'
    document.body.append(system)
    const [is, picked] = [el, system].map((e) => getComputedStyle(e))
    const seen = {
      back: is!.backgroundColor,
      filled: is!.backgroundColor === picked!.backgroundColor,
      readable: is!.color === picked!.color,
    }
    system.remove()
    return seen
  })

/** `on` is drawn as what is picked, its own text to be read on it, and `off` is not. */
async function expectApart(on: Locator, off: Locator) {
  await expect.poll(() => drawn(on)).toMatchObject({ filled: true, readable: true })
  await expect.poll(() => drawn(off)).toMatchObject({ filled: false })
}

test.beforeEach(({ page }) => page.emulateMedia({ forcedColors: 'active' }))

test('a contrast theme says which page, tab and row is picked, and where the focus is', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features?view=board`)
  const menu = page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'Roadmap' }) })
  await expectApart(menu.locator('[aria-current="page"]'), menu.getByRole('link', { name: 'Roadmap' }))
  await expectApart(page.getByRole('tab', { name: 'Board' }), page.getByRole('tab', { name: 'List' }))

  await page.getByRole('tab', { name: 'Board' }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator(':focus-visible')).toHaveCSS('outline-style', 'solid')

  await page.keyboard.press('Control+f')
  await page.getByRole('combobox', { name: 'Search the board' }).fill('set')
  const row = (selected: boolean) => page.getByRole('option', { selected }).first()
  await expect(row(true)).toBeVisible()
  await expectApart(row(true), row(false))
})

test('a contrast theme says whether a switch is on, and shows the colours there are to pick', async ({
  page,
  project,
}) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const switches = page.getByRole('region', { name: 'Notifications' }).getByRole('switch')
  await switches.first().click()
  await expect(switches.first()).not.toBeChecked()
  await expect(switches.nth(1)).toBeChecked()
  const knob = (of: Locator) => of.locator('[data-slot="switch-thumb"]')
  await expect.poll(() => drawn(switches.first())).toMatchObject({ filled: false })
  await expect.poll(() => drawn(switches.nth(1))).toMatchObject({ filled: true })
  // The knob shows on either, and with it which end it is at.
  for (const one of [switches.first(), switches.nth(1)])
    expect((await drawn(knob(one))).back).not.toBe((await drawn(one)).back)

  await page.goto('/settings')
  const swatches = page.getByRole('group', { name: 'Primary colour' }).getByRole('button')
  await expect(swatches.first()).toBeVisible()
  const colours = await swatches.evaluateAll((all) => all.map((el) => getComputedStyle(el).backgroundColor))
  expect(new Set(colours).size).toBe(colours.length)
})
