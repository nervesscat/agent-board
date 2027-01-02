import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'
import { addPosts, feedDrawn, longTicket, openLong, scrollTo } from './scrolling'

const title = (page: Page) => page.getByRole('heading', { level: 1 })
const bar = (page: Page) => page.getByRole('banner')
/** The way back in the top bar to the page a link was followed from. */
const back = (page: Page, to?: string | RegExp) =>
  bar(page)
    .getByRole('link', { name: to === undefined ? /^Back to / : to })
    .filter({ visible: true })
const menu = (page: Page, name: string) =>
  page.getByRole('complementary').getByRole('link', { name, exact: true })

test('links in posts lead back one page at a time, each as it was left, in step with the browser', async ({
  page,
  api,
  human,
  project,
}) => {
  const href = (id: number) => `/projects/${project.id}/features/${id}`
  const second = await api.ticket({ title: 'The second ticket', status: 'in_progress' })
  await ok(
    human.post(`/api/tickets/${second.id}/updates`, {
      data: { body: `See the [PR queue](/projects/${project.id}/prs).` },
    }),
  )
  // At the end of a long feed, in a post whose thread is open.
  const first = await longTicket(api, human, 'The first ticket', 'in_progress', (id) =>
    ok(
      human.post(`/api/tickets/${id}/updates`, {
        data: { body: `It follows [the other one](${href(second.id)}).` },
      }),
    ),
  )
  await openLong(page, href(first.id))
  await expect(back(page)).toHaveCount(0)
  const post = page.getByRole('article').filter({ hasText: 'It follows' })
  const thread = post.getByRole('group', { name: 'Post actions' }).getByRole('button').first()
  await thread.click()
  await expect(thread).toHaveAttribute('aria-expanded', 'true')
  await post.getByRole('link', { name: 'the other one' }).scrollIntoViewIfNeeded()
  const at = await page.evaluate(() => window.scrollY)
  expect(at).toBeGreaterThan(500)

  await post.getByRole('link', { name: 'the other one' }).click()
  await expect(title(page)).toContainText('The second ticket')
  await expect(back(page)).toHaveAccessibleName(`Back to #${first.id} The first ticket`)
  await page.getByRole('article').getByRole('link', { name: 'PR queue' }).click()
  await expect(page).toHaveURL(/\/prs/)
  await expect(back(page)).toHaveAccessibleName(`Back to #${second.id} The second ticket`)

  // From the keyboard (pressed twice at once, it is one step), and the browser has the page left still ahead.
  await back(page).focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(120)
  await page.keyboard.press('Enter')
  await expect(title(page)).toContainText('The second ticket')
  await expect(back(page)).toHaveAccessibleName(`Back to #${first.id} The first ticket`)
  await page.goForward()
  await expect(page).toHaveURL(/\/prs/)
  await page.goBack()
  await expect(title(page)).toContainText('The second ticket')

  await back(page).click()
  await expect(title(page)).toContainText('The first ticket')
  await feedDrawn(page)
  await expect(thread).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(at, -1)
  await expect(back(page)).toHaveCount(0)
})

test('the list a ticket was opened from comes back with its filter', async ({ page, api, project }) => {
  const t = await api.ticket({ title: 'Tagged one', status: 'todo', tags: ['Retired'] })
  await page.goto(`/projects/${project.id}/features?view=list&tag=Retired`)
  await page
    .getByRole('main')
    .getByRole('link', { name: /Tagged one/ })
    .first()
    .click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
  await expect(back(page)).toHaveAccessibleName('Back to Ongoing features')
  await back(page).click()
  await expect(page).toHaveURL(/tag=Retired/)
})

test('a #link on the page is no page: the way back goes over it', async ({ page, api, human, project }) => {
  const second = await api.ticket({ title: 'Linked', status: 'in_progress' })
  const post = await ok<{ id: number }>(
    human.post(`/api/tickets/${second.id}/updates`, { data: { body: 'The post linked to' } }),
  )
  await ok(human.post(`/api/tickets/${second.id}/updates`, { data: { body: `Go [up](#post-${post.id})` } }))
  const first = await api.ticket({
    title: 'Linking',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await page.getByRole('link', { name: 'the other' }).click()
  await page.getByRole('link', { name: 'up', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`#post-${post.id}$`))
  await back(page, `Back to #${first.id} Linking`).click()
  await expect(title(page)).toContainText('Linking')
  await expect(back(page)).toHaveCount(0)
})

test('a page chosen from the menu, the picker or the path starts afresh', async ({ page, api, project }) => {
  const second = await api.ticket({ title: 'Gone to', status: 'in_progress' })
  const first = await api.ticket({
    title: 'Come from',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  const follow = async () => {
    await page.goto(`/projects/${project.id}/features/${first.id}`)
    await page.getByRole('link', { name: 'the other' }).click()
    await expect(back(page, /Come from/)).toBeVisible()
  }
  await follow()
  await menu(page, 'Roadmap').click()
  await expect(page).toHaveURL(/\/roadmap/)
  await expect(back(page)).toHaveCount(0)
  await follow()
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').first().click()
  await expect(page).toHaveURL(/\/features(\?|$)/)
  await expect(back(page)).toHaveCount(0)
  await follow()
  await bar(page).getByRole('link', { name: 'Settings', exact: true }).click()
  // Settings keeps its own way to the page the project was on, over its title.
  await expect(page.getByRole('main').getByRole('link', { name: 'Back to Ongoing features' })).toBeVisible()
  await expect(back(page)).toHaveCount(0)
})

test('it still works after a reload, and a ticket deleted meanwhile is not offered', async ({
  page,
  api,
  human,
  project,
}) => {
  const second = await api.ticket({ title: 'Stays', status: 'in_progress' })
  const first = await api.ticket({
    title: 'Goes',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await page.getByRole('link', { name: 'the other' }).click()
  await expect(back(page, /Goes/)).toBeVisible()
  await page.reload()
  await back(page, /Goes/).click()
  await expect(title(page)).toContainText('Goes')
  await page.getByRole('link', { name: 'the other' }).click()
  await expect(back(page, /Goes/)).toBeVisible()
  await ok(human.delete(`/api/tickets/${first.id}`))
  // What the browser kept of it shows first: the board's own answer is the one that counts.
  const gone = page.waitForResponse((r) => r.url().endsWith(`/api/tickets/${first.id}`) && r.status() === 404)
  await page.reload()
  await gone
  await expect(title(page)).toContainText('Stays')
  await expect(back(page)).toHaveCount(0)
})

test('a ticket deleted on its page leaves no page to go back to', async ({ page, api, project }) => {
  const t = await api.ticket({ title: 'Deleted here', status: 'todo' })
  await page.goto(`/projects/${project.id}/roadmap`)
  await menu(page, 'Ongoing features').click()
  await page
    .getByRole('main')
    .getByRole('link', { name: /Deleted here/ })
    .first()
    .click()
  await expect(title(page)).toContainText('Deleted here')
  await page.getByRole('button', { name: 'Delete ticket' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page).toHaveURL(/\/features(\?|$)/)
  await expect(back(page)).toHaveCount(0)
  await page.goBack()
  await expect(page).not.toHaveURL(new RegExp(`/features/${t.id}`))
})

test('unsaved edits are asked about first, and the way back is still there after staying', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({
    title: 'Before the edit',
    status: 'in_progress',
    body: `To [the instructions](/projects/${project.id}/instructions)`,
  })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('link', { name: 'the instructions' }).click()
  await expect(page).toHaveURL(/\/instructions/)
  await page
    .getByRole('button', { name: /^(Edit|Write)/ })
    .first()
    .click()
  await page.getByRole('main').getByRole('textbox').first().fill('Not saved yet')
  await back(page, /Before the edit/).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click()
  await expect(page).toHaveURL(/\/instructions/)
  await back(page, /Before the edit/).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  await expect(title(page)).toContainText('Before the edit')
})

for (const { name, path, label } of [
  { name: 'Needs you on the Overview', path: '', label: 'Overview' },
  { name: 'the Roadmap', path: 'roadmap', label: 'Roadmap' },
  { name: 'Ongoing features', path: 'features', label: 'Ongoing features' },
  { name: 'Daily', path: 'daily', label: 'Daily' },
])
  test(`a ticket opened from ${name} offers the way back to it`, async ({ page, api, agent, project }) => {
    const t = await api.ticket({ title: 'Opened from a page', status: 'in_progress' })
    await ok(
      agent.post(`/api/tickets/${t.id}/decisions`, {
        data: { body: 'Which one?', options: [{ label: 'This' }, { label: 'That' }] },
      }),
    )
    await page.goto(`/projects/${project.id}/${path}`)
    const link = page.getByRole('main').locator(`a[href*="/features/${t.id}"]`).filter({ visible: true })
    if (path === 'daily') await page.getByRole('button', { name: 'Open all' }).click()
    await link.first().click()
    await expect(title(page)).toContainText('Opened from a page')
    await expect(back(page)).toHaveAccessibleName(`Back to ${label}`)
    await back(page).click()
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/?${path}(\\?|$)`))
  })

test('on a phone the one step is the page come from, by its name', async ({ page, api, human, project }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const second = await api.ticket({ title: 'Read next', status: 'in_progress' })
  await addPosts(human, second.id, 3)
  const first = await api.ticket({
    title: 'Read first',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(back(page)).toHaveAccessibleName('Back to Ongoing features')
  await page.getByRole('link', { name: 'the other' }).click()
  await expect(back(page)).toHaveCount(1)
  await expect(back(page)).toHaveAccessibleName(`Back to #${first.id} Read first`)
  await scrollTo(page, 'bottom')
  await back(page).click()
  await expect(title(page)).toContainText('Read first')
  await expect(back(page)).toHaveAccessibleName('Back to Ongoing features')
})

test('from an address that leads nowhere, the way back is to the page the link was on', async ({
  page,
  api,
  project,
}) => {
  const second = await api.ticket({
    title: 'With a dead link',
    status: 'in_progress',
    body: `To [nowhere](/projects/${project.id}/nope)`,
  })
  const first = await api.ticket({
    title: 'Before it',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await page.getByRole('link', { name: 'the other' }).click()
  await page.getByRole('link', { name: 'nowhere' }).click()
  await expect(page.getByRole('heading', { name: 'This page does not exist' })).toBeVisible()
  await expect(back(page)).toHaveAccessibleName(`Back to #${second.id} With a dead link`)
  await back(page).click()
  await expect(title(page)).toContainText('With a dead link')
  await expect(back(page)).toHaveAccessibleName(`Back to #${first.id} Before it`)
})

test('a ticket deleted a moment ago is said to be gone, and the page stays', async ({
  page,
  api,
  human,
  project,
}) => {
  const second = await api.ticket({ title: 'Still here', status: 'in_progress' })
  const first = await api.ticket({
    title: 'Just deleted',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await page.getByRole('link', { name: 'the other' }).click()
  await expect(back(page, /Just deleted/)).toBeVisible()
  await ok(human.delete(`/api/tickets/${first.id}`))
  await back(page, /Just deleted/).click()
  await expect(page.getByText('This ticket does not exist')).toBeVisible()
  await expect(title(page)).toContainText('Still here')
  await expect(page).toHaveURL(new RegExp(`/features/${second.id}$`))
  await expect(back(page)).toHaveCount(0)
})

test('what was typed in the tasks is still there after a link and back', async ({ page, api, project }) => {
  const second = await api.ticket({ title: 'Read meanwhile', status: 'in_progress' })
  const first = await api.ticket({
    title: 'Being written',
    status: 'in_progress',
    body: `To [the other](/projects/${project.id}/features/${second.id})`,
  })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  const tasks = page.getByRole('region', { name: 'Tasks', exact: true })
  const phase = tasks.getByRole('textbox', { name: 'Add a phase' })
  const subtask = tasks.getByRole('textbox', { name: /^New subtask of/ })
  await phase.fill('Half a phase')
  await tasks
    .getByRole('button', { name: /^Add a subtask to/ })
    .first()
    .click()
  await subtask.fill('Half a subtask')
  await page.getByRole('link', { name: 'the other' }).click()
  await expect(title(page)).toContainText('Read meanwhile')
  await back(page).click()
  await expect(phase).toHaveValue('Half a phase')
  await expect(subtask).toHaveValue('Half a subtask')
  await expect(subtask).not.toBeFocused()
  // Of two sent in a row the one refused comes back, not the one saved.
  let refuse = () => {}
  const refused = new Promise<void>((resolve) => (refuse = resolve))
  await page.route(`**/api/tickets/${first.id}/tasks`, async (route) => {
    if (!route.request().postData()?.includes('Half a phase')) return route.continue()
    await refused
    await route.fulfill({ status: 500, json: { error: 'not now' } })
  })
  await phase.press('Enter')
  await phase.fill('The next phase')
  await phase.press('Enter')
  await expect(phase).toHaveValue('')
  refuse()
  await expect(phase).toHaveValue('Half a phase')
  await page.unroute(`**/api/tickets/${first.id}/tasks`)
  // Closed, it is given up; sent, it is gone.
  await subtask.press('Escape')
  await phase.press('Enter')
  await expect(phase).toHaveValue('')
  await page.reload()
  await expect(phase).toHaveValue('')
  await expect(subtask).toHaveCount(0)
})
