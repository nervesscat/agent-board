import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { FeedItem, Project } from '#/lib/api'
import { ALERT_GROUP_LABELS } from '#/lib/alerts'
import { expect, ok, seedProject, test } from './fixtures'

const bellOf = (page: Page) => page.getByRole('button', { name: 'Notifications' })
const panelOf = (page: Page) => page.getByRole('dialog')

interface SeedArgs {
  severity?: 'info' | 'warning' | 'problem'
  title: string
  body?: string
  seen?: boolean
  subject?: string
  download?: boolean
}

/** Writes an alert row through the test-only route, in a project or (null) board-wide. */
const seed = (human: APIRequestContext, project: Pick<Project, 'id'> | null, args: SeedArgs) =>
  ok<{ id: number }>(
    human.post('/api/test/alerts', {
      data: { projectId: project?.id ?? null, subject: args.title, ...args },
    }),
  )

const feedOf = (human: APIRequestContext, project: Pick<Project, 'id'>) =>
  ok<FeedItem[]>(human.get(`/api/projects/${project.id}/notifications`))

const itemOf = (page: Page, title: string) => panelOf(page).getByRole('listitem').filter({ hasText: title })

test('an alert shows with its severity, a New dot, its buttons and a badge, and opening marks it seen', async ({
  page,
  project,
  human,
}) => {
  const alert = await seed(human, project, { title: 'Skills are out of date', body: 'Two skills changed.' })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await bell.click()

  const item = itemOf(page, 'Skills are out of date')
  await expect(item).toContainText('Two skills changed.')
  await expect(item.getByRole('img', { name: 'Warning' })).toBeVisible()
  await expect(item.getByTestId('new-dot')).toBeVisible()
  await expect(item.getByRole('link', { name: 'Open' })).toHaveAttribute('href', `/projects/${project.id}`)
  await expect(item.getByRole('button', { name: 'Copy command' })).toBeVisible()
  await expect(item.getByRole('button', { name: 'Acknowledge' })).toBeVisible()

  // Open for a moment: seen, so the dot and the badge go and the server agrees.
  await expect(item.getByTestId('new-dot')).toHaveCount(0, { timeout: 10_000 })
  await expect(bell).toHaveText('')
  const seen = (await feedOf(human, project)).find((i) => i.id === alert.id)!
  expect(seen.isNew).toBe(false)
})

test('an alert link the alert marks primary is styled as the primary button, as a desktop release Download is', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'CrossBoard 0.3.0 is available', download: true })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await bell.click()
  const item = itemOf(page, 'CrossBoard 0.3.0 is available')
  // The class of the primary variant: its own bg-primary, not the hover one.
  await expect(item.getByRole('link', { name: 'Download' })).toHaveClass(/(^| )bg-primary( |$)/)
  await expect(item.getByRole('link', { name: 'Open' })).not.toHaveClass(/(^| )bg-primary( |$)/)
})

test('an alert link has the corner radius of the button beside it', async ({ page, project, human }) => {
  await seed(human, project, { title: 'CrossBoard 0.3.0 is available', download: true })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await bell.click()
  const item = itemOf(page, 'CrossBoard 0.3.0 is available')
  const radiusOf = (control: Locator) => control.evaluate((el) => getComputedStyle(el).borderRadius)
  const button = await radiusOf(item.getByRole('button', { name: 'Acknowledge' }))
  expect(button).not.toBe('')
  expect(await radiusOf(item.getByRole('link', { name: 'Download' }))).toBe(button)
})

test('a double click on an alert link that opens a file opens it once', async ({ page, project, human }) => {
  await seed(human, project, { title: 'CrossBoard 0.3.0 is available', download: true })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await bell.click()
  const item = itemOf(page, 'CrossBoard 0.3.0 is available')
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  await item.getByRole('link', { name: 'Download' }).dblclick()
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  await page.waitForTimeout(1000)
  expect(opened).toHaveLength(1)
})

test('Enter pressed twice on an alert link that opens a file opens it once', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'CrossBoard 0.3.0 is available', download: true })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await bell.click()
  const item = itemOf(page, 'CrossBoard 0.3.0 is available')
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  // Keyboard Enter is a click with no mouse detail: the alert stays, so the second Enter reaches the link.
  await item.getByRole('link', { name: 'Download' }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  await page.waitForTimeout(1000)
  expect(opened).toHaveLength(1)
})

test('the badge is coloured by the worst severity', async ({ page, project, human }) => {
  await seed(human, project, { title: 'Just so you know', severity: 'info' })
  await page.goto(`/projects/${project.id}`)
  const bell = bellOf(page)
  await expect(bell).toHaveText('1', { timeout: 15_000 })
  await expect(bell.locator('[data-severity]')).toHaveAttribute('data-severity', 'info')

  await seed(human, project, { title: 'Something is wrong', severity: 'problem' })
  await expect(bell).toHaveText('2', { timeout: 15_000 })
  await expect(bell.locator('[data-severity]')).toHaveAttribute('data-severity', 'problem')
  await bell.click()
  await expect(itemOf(page, 'Something is wrong').getByRole('img', { name: 'Problem' })).toBeVisible()
  await expect(itemOf(page, 'Just so you know').getByRole('img', { name: 'Info' })).toBeVisible()
})

test('a new alert raises one toast on an open page', async ({ page, project, human }) => {
  await page.goto(`/projects/${project.id}`)
  await page.waitForResponse(
    (res) => res.url().endsWith(`/api/projects/${project.id}/notifications`) && res.ok(),
  )
  await seed(human, project, { title: 'A fresh alert' })
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'A fresh alert' })
  await expect(toast).toHaveCount(1, { timeout: 15_000 })
  await page.waitForTimeout(2500)
  await expect(toast).toHaveCount(1)
})

test('an action button runs on the server and the alert goes', async ({ page, project, human }) => {
  await seed(human, project, { title: 'Needs acknowledging' })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  const item = itemOf(page, 'Needs acknowledging')
  await item.getByRole('button', { name: 'Acknowledge' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Acknowledged' })).toBeVisible()
  await expect(item).toHaveCount(0)
  expect((await feedOf(human, project)).some((i) => i.title === 'Needs acknowledging')).toBe(false)
})

test('an action that did not work shows a red toast and leaves the alert', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'Will not work' })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  const item = itemOf(page, 'Will not work')
  await item.getByRole('button', { name: 'Try and fail' }).click()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'It did not work' })
  await expect(toast).toHaveAttribute('data-type', 'error')
  await expect(item).toBeVisible()
})

test('dismiss and snooze hide an alert, and a snooze offers hours and days', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'Dismiss me' })
  await seed(human, project, { title: 'Snooze me' })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()

  await itemOf(page, 'Dismiss me').getByRole('button', { name: 'Dismiss Dismiss me' }).click()
  await expect(itemOf(page, 'Dismiss me')).toHaveCount(0)

  const snooze = itemOf(page, 'Snooze me')
  await snooze.getByRole('button', { name: 'Snooze', exact: true }).click()
  const menu = snooze.getByRole('group', { name: 'Snooze for' })
  await expect(menu.getByRole('button')).toHaveText(['1 hour', '1 day', '7 days'])
  await menu.getByRole('button', { name: '1 day' }).click()
  await expect(itemOf(page, 'Snooze me')).toHaveCount(0)
  await expect(panelOf(page)).toContainText('No notifications')
  const titles = (await feedOf(human, project)).map((i) => i.title)
  expect(titles).not.toContain('Dismiss me')
  expect(titles).not.toContain('Snooze me')
})

// A board-wide alert would show in every test's project at once, so that scope is tested on the server.
test('a project alert shows in its own project only', async ({ page, project, human }) => {
  const other = await seedProject(human, 'Elsewhere')
  await seed(human, project, { title: 'Only here' })

  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  await expect(itemOf(page, 'Only here')).toBeVisible({ timeout: 15_000 })

  await page.goto(`/projects/${other.id}`)
  await expect(bellOf(page)).toBeVisible()
  await bellOf(page).click()
  await expect(panelOf(page)).toContainText('No notifications')
})

test('a switch of a kind turns before the board has answered, and goes back when it refuses', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/settings`)
  const switches = page.getByRole('region', { name: 'Notifications' }).getByRole('switch')
  await expect(switches.first()).toBeChecked()
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/alert-mutes/**', async (route) => {
    await held
    await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"not now"}' })
  })
  await switches.first().click()
  await expect(switches.first()).not.toBeChecked()
  // The others can be pressed meanwhile.
  await switches.nth(1).click()
  await expect(switches.nth(1)).not.toBeChecked()
  answer()
  await expect(page.getByText('not now').first()).toBeVisible()
  await expect(switches.first()).toBeChecked()
  await expect(switches.nth(1)).toBeChecked()
})

test('muting a kind from the panel hides it here, and the project settings switch brings it back', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'Noisy alert' })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  const muteButton = itemOf(page, 'Noisy alert').getByRole('button', {
    name: 'Mute this kind in this project',
  })
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().includes('/alert-mutes/')) sent.push(r.url())
  })
  // A double click mutes once: its second click may land on the next card, which came up under the pointer.
  await muteButton.dblclick()
  await expect(itemOf(page, 'Noisy alert')).toHaveCount(0)
  // A press too many is taken back from the toast, which also says where the kind is turned on again later.
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Muted "Test alert" in this project' })
  await expect(toast).toContainText(
    "You can turn it on again in this project's settings, under Notifications.",
  )
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(toast).toHaveCount(0)
  if (!(await itemOf(page, 'Noisy alert').isVisible())) await bellOf(page).click()
  await expect(itemOf(page, 'Noisy alert')).toBeVisible()
  expect(sent).toHaveLength(1)
  // Pressed until it is taken: one within a second of the last mute is held to be the end of a double click.
  await expect(async () => {
    if (await muteButton.isVisible()) await muteButton.click()
    await expect(itemOf(page, 'Noisy alert')).toHaveCount(0, { timeout: 1_000 })
  }).toPass()
  await page.keyboard.press('Escape')

  await page.goto(`/settings?tab=project&project=${project.id}`)
  const section = page.locator('#notifications')
  await expect(section.getByRole('heading', { name: 'Notifications' })).toBeVisible()
  const types = section.getByRole('group', { name: 'Work' })
  const toggle = types.getByRole('switch', { name: 'Show Test alert' })
  await expect(toggle).not.toBeChecked()
  // Every group lists a switch for each alert kind this board can raise; one with none is not there.
  const kinds = await ok<{ type: string; label: string; group: string; applies: boolean }[]>(
    human.get(`/api/projects/${project.id}/alert-types`),
  )
  for (const [group, name] of Object.entries(ALERT_GROUP_LABELS)) {
    const here = kinds.filter((k) => k.group === group && k.applies)
    const box = section.getByRole('group', { name, exact: true })
    if (here.length === 0) await expect(box).toHaveCount(0)
    else await expect(box.getByRole('switch')).toHaveCount(here.length)
  }

  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect
    .poll(async () => (await feedOf(human, project)).some((i) => i.title === 'Noisy alert'))
    .toBe(true)
})

test('the project settings switch mutes a kind', async ({ page, project, human }) => {
  await seed(human, project, { title: 'Muted from settings' })
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const toggle = page.locator('#notifications').getByRole('switch', { name: 'Show Test alert' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect
    .poll(async () => (await feedOf(human, project)).some((i) => i.title === 'Muted from settings'))
    .toBe(false)
})

test('at 390 px the panel with several alerts stays inside the viewport and scrolls', async ({
  page,
  project,
  human,
}) => {
  for (let i = 0; i < 8; i++)
    await seed(human, project, { title: `Alert number ${i}`, body: 'x '.repeat(60) })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  const panel = panelOf(page)
  await expect(itemOf(page, 'Alert number 0')).toBeVisible({ timeout: 15_000 })
  const box = (await panel.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(box.y + box.height).toBeLessThanOrEqual(844 + 1)
  // More than a handful: grouped under a heading.
  await expect(panel).toContainText('Work')
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
  ).toBe(false)
  const list = panel.locator('ul')
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
})

test('with many alerts, the most serious one opens the list, whatever came after it', async ({
  page,
  project,
  human,
}) => {
  await seed(human, project, { title: 'The agent is gone', severity: 'problem' })
  for (let i = 0; i < 3; i++) await seed(human, project, { title: `Routine ${i}`, severity: 'info' })
  await seed(human, project, { title: 'A decision waits', severity: 'warning' })
  for (let i = 3; i < 6; i++) await seed(human, project, { title: `Routine ${i}`, severity: 'info' })
  await page.goto(`/projects/${project.id}`)
  await bellOf(page).click()
  await expect(itemOf(page, 'Routine 5')).toBeVisible({ timeout: 15_000 })
  const titles = await panelOf(page).getByRole('listitem').allInnerTexts()
  const at = (title: string) => titles.findIndex((text) => text.includes(title))
  expect(at('The agent is gone')).toBeLessThan(at('A decision waits'))
  expect(at('A decision waits')).toBeLessThan(at('Routine 5'))
  // Newest first among equals.
  expect(at('Routine 5')).toBeLessThan(at('Routine 0'))
})

test('Undo after muting a kind for several projects leaves the mute one of them already had', async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, 'Muted before')
  try {
    const alert = await seed(human, null, { title: 'About the board itself' })
    const { type } = (await feedOf(human, project)).find((item) => item.id === alert.id)!
    await ok(human.put(`/api/projects/${other.id}/alert-mutes/${type}`))
    const muted = async () =>
      Promise.all(
        [project, other].map(async (p) => {
          const types = await ok<{ type: string; muted: boolean }[]>(
            human.get(`/api/projects/${p.id}/alert-types`),
          )
          return types.find((t) => t.type === type)!.muted
        }),
      )
    await page.goto(`/projects/${project.id},${other.id}/features`)
    await bellOf(page).click()
    await itemOf(page, 'About the board itself')
      .getByRole('button', { name: 'Mute this kind in this project' })
      .click()
    await expect.poll(muted).toEqual([true, true])
    await page.locator('[data-sonner-toast]').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(muted).toEqual([false, true])
  } finally {
    await human.delete(`/api/projects/${other.id}`)
  }
})
