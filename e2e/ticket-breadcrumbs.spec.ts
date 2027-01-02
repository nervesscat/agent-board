import type { APIRequestContext, Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'
import { addPosts, box, longTicket, openLong, scrollTo } from './scrolling'

/** A lane of `parent`. */
const laneOf = (human: APIRequestContext, parent: TicketFull, title: string) =>
  ok<TicketFull>(
    human.post(`/api/projects/${parent.projectId}/tickets`, {
      data: { title, status: 'in_progress', parentId: parent.id },
    }),
  )

const title = (page: Page) => page.getByRole('heading', { level: 1 })
const bar = (page: Page) => page.getByRole('banner')
/** The path to the page shown, in the top bar: the only one there is. */
const path = (page: Page) => page.getByRole('navigation', { name: 'Breadcrumb' })
const steps = (page: Page) => path(page).getByRole('listitem').filter({ visible: true })

test('the top bar shows the path to a lane, each step above it a link, and stays as the page scrolls', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Charts for decisions', status: 'in_progress' })
  const lane = await laneOf(human, parent, 'Decision chart')
  await addPosts(human, lane.id)
  await openLong(page, `/projects/${project.id}/features/${lane.id}`)

  await expect(steps(page)).toHaveText([
    'Ongoing features',
    `#${parent.id} Charts for decisions`,
    `#${lane.id} Decision chart`,
  ])
  await expect(path(page).locator('[aria-current="page"]')).toContainText('Decision chart')
  await expect(path(page).getByRole('link')).toHaveCount(2)
  // One path on the page, in the top bar, wherever the page is scrolled to.
  await expect(path(page)).toHaveCount(1)
  await expect(bar(page).getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(1)
  await scrollTo(page, 'bottom')
  await expect(path(page)).toHaveCount(1)
  await expect(path(page)).toBeInViewport()

  await path(page).getByRole('link', { name: 'Charts for decisions' }).click()
  await expect(title(page)).toContainText('Charts for decisions')
  await expect(steps(page)).toHaveText(['Ongoing features', `#${parent.id} Charts for decisions`])
  await path(page).getByRole('link', { name: 'Ongoing features' }).press('Enter')
  await expect(page).toHaveURL(/\/features(\?|$)/)
  // A main page is inside no other.
  await expect(path(page)).toHaveCount(0)
})

test('a ticket still on its way has its path in the top bar, and no line over its title', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Read late', status: 'in_progress' })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/tickets/${t.id}`, async (route) => {
    await held
    await route.continue()
  })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.locator('[data-slot="ticket-arriving"]')).toBeVisible()
  await expect(steps(page)).toHaveCount(2)
  await expect(steps(page).last()).toContainText(`#${t.id}`)
  await expect(page.getByRole('main').getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0)
  const at = await box(title(page))
  release()
  await expect(page.getByRole('button', { name: 'Read late' })).toBeVisible()
  await expect(steps(page).last()).toHaveText(`#${t.id} Read late`)
  // The title does not move as the ticket comes.
  expect((await box(title(page))).y).toBe(at.y)
})

test('a renamed ticket is renamed in its path', async ({ page, api, project }) => {
  const t = await api.ticket({ title: 'The first name', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('button', { name: 'The first name' }).click()
  const field = page.getByRole('textbox', { name: 'Title' })
  await field.fill('The second name')
  await field.press('Enter')
  await expect(steps(page).last()).toHaveText(`#${t.id} The second name`)
})

test('a section of Settings says where it is, and its first step is the page from its top', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await expect(path(page)).toHaveCount(0)
  await page.goto('/settings#language')
  await expect(steps(page)).toHaveText(['Settings', 'Language'])
  await expect(path(page).locator('[aria-current="page"]')).toHaveText('Language')
  // Read on past it: the path names the section on the screen.
  await scrollTo(page, 'bottom')
  await expect(steps(page).last()).not.toHaveText('Language')
  await path(page).getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(path(page)).toHaveCount(0)
})

test.describe('in German', () => {
  test.use({ locale: 'de-DE' })
  const germanPath = (page: Page) => page.getByRole('navigation', { name: 'Pfad' })

  for (const width of [320, 360, 390, 640, 768, 1024, 1280])
    test(`long names are cut off at ${width} px, and the top bar keeps its one line`, async ({
      page,
      api,
      human,
      project,
    }) => {
      const long = 'Recalculate the price, the delivery date and the tax when the country changes '
      const parent = await api.ticket({ title: `${long}first`, status: 'in_progress' })
      const lane = await laneOf(human, parent, `${long}second`)
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/projects/${project.id}/features`)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const empty = (await box(bar(page))).height
      await page.goto(`/projects/${project.id}/features/${lane.id}`)
      await expect(title(page)).toContainText('second')
      await expect(germanPath(page)).toBeVisible()
      expect((await box(bar(page))).height).toBe(empty)
      const fits = await page.evaluate(() => {
        const row = document.querySelector('header nav')!
        return {
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          row: row.scrollWidth - row.clientWidth,
        }
      })
      expect(fits).toEqual({ page: 0, row: 0 })
      // Whole in the tooltip.
      const step = germanPath(page).getByRole('link', { name: 'first' }).filter({ visible: true })
      await step.focus()
      await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(`#${parent.id} ${long}first`)
    })
})

test('on a phone the path is one step, up to the page above', async ({ page, api, human, project }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const t = await longTicket(api, human, 'Read on a phone')
  await openLong(page, `/projects/${project.id}/features/${t.id}`)
  await scrollTo(page, 'bottom')
  const up = path(page).getByRole('link')
  await expect(up).toHaveCount(1)
  await expect(up).toBeInViewport()
  await expect(up).toHaveAccessibleName('Back to Ongoing features')
  await up.click()
  await expect(page).toHaveURL(/\/features(\?|$)/)
  await expect(bar(page).getByRole('link', { name: /^Back to/ })).toHaveCount(0)
})

test('a deep path keeps to its room, its middle folded into one step', async ({
  page,
  api,
  human,
  project,
}) => {
  const names = [
    'Top of them all',
    'Second of them',
    'Third of them',
    'Fourth of them',
    'The deepest of them',
  ]
  const first = await api.ticket({ title: names[0]!, status: 'in_progress' })
  const tickets = [first]
  for (const name of names.slice(1)) tickets.push(await laneOf(human, tickets.at(-1)!, name))
  const [, second, third, parent, deepest] = tickets
  const from = await api.ticket({
    title: 'Linked from',
    status: 'in_progress',
    body: [third!, deepest!]
      .map((t) => `[to ${t.title}](/projects/${project.id}/features/${t.id})`)
      .join(' and '),
  })
  /** How far the path's last step ends past the room the path has. */
  const past = () =>
    path(page).evaluate((nav) =>
      Math.round(
        nav.querySelector('li:last-child')!.getBoundingClientRect().right - nav.getBoundingClientRect().right,
      ),
    )
  for (const t of [third!, deepest!]) {
    await page.goto(`/projects/${project.id}/features/${from.id}`)
    await page.getByRole('link', { name: `to ${t.title}` }).click()
    for (const width of [1024, 1100, 1280, 1600]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(steps(page).last()).toContainText(t.title)
      await expect(steps(page).first()).toHaveText('Ongoing features')
      expect(await past(), `${t.title} at ${width}`).toBeLessThanOrEqual(0)
    }
  }
  // The one over the page above is a press away.
  await expect(steps(page)).toHaveCount(4)
  await expect(steps(page).nth(2)).toContainText(parent!.title)
  await path(page)
    .getByRole('link', { name: `#${third!.id} ${third!.title}` })
    .click()
  await expect(title(page)).toContainText(third!.title)
  await expect(steps(page)).toContainText(['Ongoing features', '…', second!.title, third!.title])
})
