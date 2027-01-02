import type { APIRequestContext, Locator, Page } from '@playwright/test'

import { expect, expectTooltip, test, tooltip } from './fixtures'

/*
 * The info icon: a helper text that sits behind one "i" beside a field's label instead of under it. The
 * field is the Stalled tickets threshold on Project settings. Hovering the icon, Tab to it and a tap on it
 * each show the text in the app's tooltip; the icon is named for what it explains, and the text is what a
 * screen reader reads with it. Run with --workers=1.
 */

const NAME = 'About Stalled after (minutes)'
const TEXT = /A ticket reads as stalled when no agent has said anything/

test('hovering the info icon shows its text in a tooltip', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  await expectTooltip(page.getByRole('button', { name: NAME, exact: true }), TEXT)
})

// A text with emphasis in the middle lays out as a paragraph, not as a column of words: the stall text has
// two bold words, and the bubble used to split each piece into a flex item of its own.
test('a tooltip text with emphasis lays out as a paragraph', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const icon = page.getByRole('button', { name: NAME, exact: true })
  await icon.scrollIntoViewIfNeeded()
  await icon.hover()
  const bubble = tooltip(page)
  await expect(bubble).toContainText(TEXT)
  const box = await bubble.boundingBox()
  expect(box).not.toBeNull()
  // The text is one block that spans the bubble: its words wrap across the full width.
  const block = await bubble.locator('span.block').first().boundingBox()
  expect(block, 'the text is one block').not.toBeNull()
  expect(block!.width, 'the block spans the bubble').toBeGreaterThan(box!.width * 0.9)
})

test('Tab to the info icon focuses it, and its text shows', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const icon = page.getByRole('button', { name: NAME, exact: true })
  // Tab from the top of the page, as a keyboard user does, until the icon has the focus.
  for (let i = 0; i < 300 && !(await icon.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(icon).toBeFocused()
  await expect(tooltip(page)).toContainText(TEXT)
})

test('the icon is a button named for what it explains, and its text is what the field reads', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/settings`)
  const icon = page.getByRole('region', { name: 'Stalled tickets' }).getByRole('button', { name: /About/ })
  await expect(icon).toHaveCount(1)
  await expect(icon).toHaveAccessibleName(NAME)
  await expect(icon).toHaveAccessibleDescription(TEXT)
})

/** Moves the mouse from one place to another in small steps, as a hand does, through the gap between them. */
async function glide(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!
  const b = (await to.boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 })
}

// A plain text has nothing to press: its tooltip lets go of the pointer, which goes on to what it covered.
test('the pointer goes from one icon to the next above it in a list', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const icons = page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: /^About/ })
  const [above, below] = [icons.nth(3), icons.nth(4)]
  const text = await above.evaluate(
    (el) => document.getElementById(el.getAttribute('aria-describedby')!)!.textContent!,
  )
  await below.scrollIntoViewIfNeeded()
  await below.hover()
  await expect(tooltip(page)).toBeVisible()
  await glide(page, below, above)
  await expect(tooltip(page)).toContainText(text)
})

test.describe('a link in a tooltip', () => {
  // A notice whose reason, in the text behind its "i", links to another page.
  const notice = async (page: Page, project: { id: number }, agent: APIRequestContext) => {
    const sent = await agent.post(`/api/projects/${project.id}/agent-cards/notices`, {
      data: {
        title: 'The payment sandbox is down',
        body: 'Three tickets wait for it.',
        reason: `Test payments fail, see [the steps](/projects/${project.id}/instructions)`,
      },
    })
    expect(sent.ok()).toBe(true)
    await page.goto(`/projects/${project.id}`)
    await page.getByRole('button', { name: 'Notifications' }).click()
    return page.getByRole('button', { name: 'About The payment sandbox is down' })
  }

  test('the mouse goes from the icon to the link and presses it', async ({ page, project, agent }) => {
    const icon = await notice(page, project, agent)
    await icon.hover()
    const link = tooltip(page).getByRole('link', { name: 'the steps' })
    await expect(link).toBeVisible()
    await glide(page, icon, link)
    await expect(link).toBeVisible()
    const opened = page.waitForEvent('popup')
    await page.mouse.down()
    await page.mouse.up()
    await expect(await opened).toHaveURL(new RegExp(`/projects/${project.id}/instructions`))
  })

  test('it closes once the mouse has left the icon and the tooltip', async ({ page, project, agent }) => {
    const icon = await notice(page, project, agent)
    await icon.hover()
    const link = tooltip(page).getByRole('link', { name: 'the steps' })
    await glide(page, icon, link)
    await expect(link).toBeVisible()
    await glide(page, link, page.getByRole('button', { name: 'Notifications' }))
    await expect(link).toBeHidden()
  })

  test('the keyboard goes into the tooltip, back out of it, and Escape closes it', async ({
    page,
    project,
    agent,
  }) => {
    const icon = await notice(page, project, agent)
    await icon.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(icon).toBeFocused()
    const link = tooltip(page).getByRole('link', { name: 'the steps' })
    await page.keyboard.press('Tab')
    // The link a person sees has the focus, not a hidden copy of it.
    await expect(link).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(icon).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(link).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(link).toBeHidden()
    await expect(icon).toBeFocused()
    await expect(page.getByRole('dialog')).toBeVisible()
  })
})

// An info icon beside a switch's label must not rename the switch: its name is the switch's own.
test('a notification switch is named without the info icon of its row', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const switches = page.getByRole('switch')
  await expect(switches.first()).toBeVisible()
  for (let i = 0; i < (await switches.count()); i++)
    await expect(switches.nth(i)).not.toHaveAccessibleName(/About/)
})

// The whole row of a notification is one target: a click on its blank space toggles the switch, as it did.
test('a click on the blank space of a notification row toggles its switch', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  // A notification's switch is the one named "Show <label>"; the Layout switches above it are not these.
  const sw = page.locator('[role="switch"][aria-label^="Show "]').first()
  const row = sw.locator('xpath=ancestor::div[contains(@class,"px-3")][1]')
  const box = await row.boundingBox()
  expect(box).not.toBeNull()
  const before = await sw.getAttribute('aria-checked')
  // The left padding of the row, beside the title: a blank place. The switch's hit area stops short of it,
  // so a click here lands on the row, as a mouse click on the blank space does.
  await row.click({ position: { x: 4, y: box!.height / 2 } })
  await expect(sw).not.toHaveAttribute('aria-checked', before!)
  // The switch is disabled while its save is pending, and the row ignores a click then: wait for the save to end.
  await expect(sw).toBeEnabled()
  await row.click({ position: { x: 4, y: box!.height / 2 } })
  await expect(sw).toHaveAttribute('aria-checked', before!)
})

// A group (a fieldset with a legend) that holds an info icon is named by its label alone: the icon's own name and
// the hint stay out of it. The Workdays group of the report schedule is the case.
test('a group with an info icon in its legend is named by its label alone', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/daily`)
  const settings = page.getByRole('region', { name: 'Report settings' })
  await settings.getByRole('button', { name: /^Report settings/ }).click()
  await expect(settings.getByRole('group', { name: 'Workdays', exact: true })).toBeVisible()
  const groups = settings.getByRole('group')
  for (let i = 0; i < (await groups.count()); i++)
    await expect(groups.nth(i)).not.toHaveAccessibleName(/About/)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  // An icon beside a full-width button must not push the row past the screen: every page that holds one
  // is checked at 390 px, with no sideways scroll.
  test('the pages with an info icon draw no sideways scroll at 390 px', async ({ page, project }) => {
    const sideways = () =>
      page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    for (const url of [
      `/projects/${project.id}/settings`,
      '/settings',
      `/projects/${project.id}/agents`,
      '/agents',
      `/projects/${project.id}/cleanup`,
      `/projects/${project.id}/workflow`,
      `/projects/${project.id}/features`,
    ]) {
      await page.goto(url)
      await page.waitForLoadState('networkidle')
      expect(await sideways(), url).toBe(false)
    }
    await page.goto(`/projects/${project.id}/features`)
    await page.getByRole('button', { name: 'New ticket' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    expect(await sideways(), 'the New ticket dialog').toBe(false)
  })

  // A tap, a tap elsewhere, then a mouse over the same icon and away: the tip the mouse opened closes.
  test('a mouse that comes after a tap still closes the tip when it leaves the icon', async ({
    page,
    project,
  }) => {
    await page.goto(`/projects/${project.id}/settings`)
    const icon = page.getByRole('button', { name: NAME, exact: true })
    await icon.tap()
    await expect(tooltip(page)).toContainText(TEXT)
    await page.mouse.click(0, 0)
    await expect(tooltip(page)).toHaveCount(0)
    await icon.hover()
    await expect(tooltip(page)).toContainText(TEXT)
    await page.mouse.move(0, 0)
    await expect(tooltip(page)).toHaveCount(0)
  })

  test('a tap on the info icon shows its text, and the text stays open after the tap', async ({
    page,
    project,
  }) => {
    await page.goto(`/projects/${project.id}/settings`)
    const icon = page.getByRole('button', { name: NAME, exact: true })
    await icon.tap()
    await expect(tooltip(page)).toContainText(TEXT)
    // The browser's hover that follows a tap must not close the text the tap opened.
    await page.waitForTimeout(1000)
    await expect(tooltip(page)).toContainText(TEXT)
  })
})
