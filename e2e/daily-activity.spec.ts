import type { Page } from '@playwright/test'

import { localDate } from '#/lib/format'
import { inDatabase } from './db'
import { expect, expectTooltip, ok, test } from './fixtures'

const scrollsSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

/**
 * The project's day, made known: only these three lines, two in the 10 o'clock hour and one in the
 * 11 o'clock hour (local time, as the Daily page groups them), by the human and an agent.
 */
function seedDay(projectId: number) {
  const today = localDate()
  const at = (time: string) => new Date(`${today}T${time}:00`).toISOString()
  inDatabase((db) => {
    db.prepare('delete from activity where project_id = ?').run(projectId)
    const add = db.prepare(
      'insert into activity (project_id, actor, kind, text, "createdAt") values (?, ?, ?, ?, ?)',
    )
    add.run(projectId, 'enrique', 'ticket', 'created ticket #1 Parser', at('10:05'))
    add.run(projectId, 'enrique', 'ticket', 'moved ticket #1 Parser to In progress', at('10:40'))
    add.run(projectId, 'claude', 'comment', 'commented on ticket #1 Parser', at('11:15'))
  })
}

const activityOf = (page: Page) => page.getByRole('region', { name: 'Activity' })
const hour = (page: Page, h: string) => activityOf(page).getByRole('button', { name: new RegExp(`^${h}`) })

test('every hour starts closed under the day’s counts; each opens on its own, by click and by key', async ({
  page,
  project,
}) => {
  seedDay(project.id)
  await page.goto(`/projects/${project.id}/daily`)
  const activity = activityOf(page)

  // The counts stay on top: how many (of each kind on hover), by whom.
  await expectTooltip(activity.getByText('3 actions', { exact: true }), '2 tickets\n1 comment')
  await expect(activity.getByText('by 2 contributors', { exact: true })).toBeVisible()

  // Closed on the first visit: the hours show, their lines do not.
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'false')
  await expect(hour(page, '11:00')).toHaveAttribute('aria-expanded', 'false')
  await expect(hour(page, '10:00')).toHaveAccessibleName(/^10:00\sAM 2 actions enrique$/)
  await expect(hour(page, '11:00')).toHaveAccessibleName(/^11:00\sAM 1 action claude$/)
  await expect(activity.getByText('created ticket #1 Parser')).toBeHidden()
  await expect(activity.getByText('commented on ticket #1 Parser')).toBeHidden()

  // A click opens one hour and leaves the other closed.
  await hour(page, '10:00').click()
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'true')
  await expect(activity.getByText('created ticket #1 Parser')).toBeVisible()
  await expect(activity.getByText('moved ticket #1 Parser to In progress')).toBeVisible()
  await expect(hour(page, '11:00')).toHaveAttribute('aria-expanded', 'false')
  await expect(activity.getByText('commented on ticket #1 Parser')).toBeHidden()

  // The keyboard: Enter closes the focused hour, Space opens another.
  await hour(page, '10:00').focus()
  await page.keyboard.press('Enter')
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'false')
  await expect(activity.getByText('created ticket #1 Parser')).toBeHidden()
  await hour(page, '11:00').focus()
  await page.keyboard.press('Space')
  await expect(hour(page, '11:00')).toHaveAttribute('aria-expanded', 'true')
  await expect(activity.getByText('commented on ticket #1 Parser')).toBeVisible()
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(hour(page, '11:00')).toHaveAttribute('aria-expanded', 'false')

  // Open all, then close all: one button, by what is left to do.
  const triggers = activity.getByRole('button', { name: /^\d{1,2}:00/ })
  await expect(triggers).toHaveCount(2)
  await activity.getByRole('button', { name: 'Open all' }).click()
  for (const t of await triggers.all()) await expect(t).toHaveAttribute('aria-expanded', 'true')
  await expect(activity.getByText('commented on ticket #1 Parser')).toBeVisible()
  await expect(activity.getByRole('button', { name: 'Open all' })).toHaveCount(0)
  await activity.getByRole('button', { name: 'Close all' }).click()
  for (const t of await triggers.all()) await expect(t).toHaveAttribute('aria-expanded', 'false')
  await expect(activity.getByText('created ticket #1 Parser')).toBeHidden()
  await expect(activity.getByRole('button', { name: 'Close all' })).toHaveCount(0)
  await expect(activity.getByRole('button', { name: 'Open all' })).toBeVisible()
})

test('a line about a ticket opens it, and Back returns to the hour left open', async ({
  page,
  project,
  human,
}) => {
  const res = await human.post(`/api/projects/${project.id}/tickets`, {
    data: { title: 'Say what happened' },
  })
  expect(res.ok()).toBe(true)
  const { id } = (await res.json()) as { id: number }
  await ok(human.patch(`/api/tickets/${id}`, { data: { status: 'in_progress' } }))
  await page.goto(`/projects/${project.id}/daily`)
  await activityOf(page).getByRole('button', { name: 'Open all' }).click()
  // What follows the ticket's name stands beside the link, with its space.
  const moved = activityOf(page)
    .getByRole('listitem')
    .filter({ hasText: `#${id} Say what happened (status` })
  await expect(moved.last()).toBeVisible()
  await activityOf(page)
    .getByRole('link', { name: `created ticket #${id} Say what happened` })
    .click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${id}`))
  await page.goBack()
  await expect(
    activityOf(page).getByRole('link', { name: `created ticket #${id} Say what happened` }),
  ).toBeVisible()
})

test('Back from a ticket lands where the reader was among the open hours, not further up', async ({
  page,
  project,
  api,
}) => {
  const { id } = await api.ticket({ title: 'Say what happened' })
  inDatabase((db) => {
    const add = db.prepare(
      'insert into activity (project_id, actor, kind, text, "createdAt") values (?, ?, ?, ?, ?)',
    )
    const first = new Date(`${localDate()}T00:00:00`).toISOString()
    for (let i = 0; i < 80; i++) add.run(project.id, 'claude', 'comment', `wrote line ${i}`, first)
  })
  await page.goto(`/projects/${project.id}/daily`)
  await activityOf(page).getByRole('button', { name: 'Open all' }).click()
  const line = activityOf(page).getByRole('link', { name: `created ticket #${id} Say what happened` })
  await line.scrollIntoViewIfNeeded()
  await expect(activityOf(page).getByRole('button', { name: 'Close all' })).toBeVisible()
  // The hours have unfolded: the page stays as tall as it is.
  let tall = 0
  await expect
    .poll(async () => {
      const before = tall
      tall = await page.evaluate(() => document.documentElement.scrollHeight)
      return tall === before
    })
    .toBe(true)
  await line.scrollIntoViewIfNeeded()
  const at = await page.evaluate(() => Math.round(scrollY))
  expect(at).toBeGreaterThan(500)
  await line.click()
  await expect(page).toHaveURL(new RegExp(`/features/${id}`))
  await page.goBack()
  await expect(line).toBeVisible()
  await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(at)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('an hour keeps its time on one line, however many did something in it', async ({ page, project }) => {
    seedDay(project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const button = hour(page, '10:00')
    await button.getByText('enrique', { exact: true }).evaluate((el) => {
      el.textContent = `${el.textContent}, ${'opencode/builder, '.repeat(4)}board`
    })
    const time = (await button.getByText(/^10:00/).boundingBox())!
    expect(time.height).toBeLessThan(24)
  })
})

test('a long line wraps in its own column, beside who did it, not under them', async ({ page, project }) => {
  seedDay(project.id)
  await page.goto(`/projects/${project.id}/daily`)
  await hour(page, '10:00').click()
  const line = activityOf(page).getByRole('listitem').filter({ hasText: 'created ticket #1 Parser' })
  const text = line.getByText('created ticket #1 Parser')
  // The same line, made long: what matters is where it is drawn, not what it says.
  await text.evaluate((el) => {
    el.textContent = `${el.textContent}: ${'the sandbox works, the live account is still to come, '.repeat(6)}`
  })
  const long = line.getByText('the sandbox works')
  const told = (await long.boundingBox())!
  const who = (await line.getByText('enrique').first().boundingBox())!
  expect(told.x).toBeGreaterThan(who.x + who.width)
  expect(told.height).toBeGreaterThan(30)
})

test('this browser remembers the open hours of the day across a reload', async ({ page, project }) => {
  seedDay(project.id)
  await page.goto(`/projects/${project.id}/daily`)
  await hour(page, '10:00').click()
  await expect(activityOf(page).getByText('created ticket #1 Parser')).toBeVisible()

  await page.reload()
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'true')
  await expect(activityOf(page).getByText('created ticket #1 Parser')).toBeVisible()
  await expect(hour(page, '11:00')).toHaveAttribute('aria-expanded', 'false')
})

test('the page and the hours work when the browser refuses storage', async ({ page, project }) => {
  seedDay(project.id)
  // Every use of localStorage throws, as in a browser that blocks the site's data.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
  })
  const errors: Error[] = []
  page.on('pageerror', (e) => errors.push(e))
  await page.goto(`/projects/${project.id}/daily`)
  expect(
    await page.evaluate(() => {
      try {
        return Boolean(window.localStorage)
      } catch {
        return 'throws'
      }
    }),
  ).toBe('throws')

  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'false')
  await hour(page, '10:00').click()
  await expect(activityOf(page).getByText('created ticket #1 Parser')).toBeVisible()
  await activityOf(page).getByRole('button', { name: 'Open all' }).click()
  await expect(activityOf(page).getByText('commented on ticket #1 Parser')).toBeVisible()
  await activityOf(page).getByRole('button', { name: 'Close all' }).click()
  await expect(activityOf(page).getByText('created ticket #1 Parser')).toBeHidden()

  // Nothing kept, nothing broken: after a reload the hours are closed again.
  await page.reload()
  await expect(hour(page, '10:00')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('region', { name: 'Report', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test.describe('at 390px with touch, light and dark', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the hours open by a tap, fit the screen and read in both themes', async ({ page, project }) => {
    seedDay(project.id)
    const url = `/projects/${project.id}/daily`
    await page.goto(url)
    const activity = activityOf(page)
    await hour(page, '10:00').tap()
    await expect(activity.getByText('created ticket #1 Parser').first()).toBeVisible()
    await hour(page, '11:00').tap()
    await expect(activity.getByText('commented on ticket #1 Parser').first()).toBeVisible()

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
      expect(await scrollsSideways(page), `${url} ${colorScheme}`).toBe(false)
      // The hour, its count and a line stand out from what they sit on.
      for (const el of [
        hour(page, '10:00').locator('span').first(),
        hour(page, '10:00').locator('span').nth(1),
        activity.getByText('created ticket #1 Parser').first(),
      ]) {
        const [color, back] = await el.evaluate((e) => {
          let bg = 'rgba(0, 0, 0, 0)'
          for (let n: Element | null = e; n && /rgba\(0, 0, 0, 0\)|transparent/.test(bg); n = n.parentElement)
            bg = getComputedStyle(n).backgroundColor
          return [getComputedStyle(e).color, bg]
        })
        expect(color, `${url} ${colorScheme}`).not.toBe(back)
      }
      await activity.screenshot({
        path: test.info().outputPath(`activity-project-${colorScheme}.png`),
      })
    }
    await page.emulateMedia({ colorScheme: 'light' })
  })
})
