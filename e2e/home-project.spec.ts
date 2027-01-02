import type { APIRequestContext, Page } from '@playwright/test'

import { expect, ok, seedProject, test } from './fixtures'

/** A ticket's link on Home, as the summary draws it: its number and title. */
const ticketLink = (page: Page, t: { id: number; title: string }) =>
  page.getByRole('link', { name: `#${t.id} ${t.title}` })

/** Home's project selector: its button, and the rows of its list. */
const selector = (page: Page) => page.getByRole('button', { name: 'Project', exact: true })
const pick = async (page: Page, name: string) => {
  await selector(page).click()
  await page.getByRole('button', { name }).click()
}

/**
 * Opens a project's Overview and waits until it has drawn: the visit is remembered once the page has
 * hydrated, so a test that leaves the page at once would not have remembered it yet.
 */
async function openProject(page: Page, id: number) {
  await page.goto(`/projects/${id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
}

/** Seeds one in-progress ticket in another project, with the same shape as the test's own project. */
async function inProgress(human: APIRequestContext, projectId: number, title: string) {
  return ok<{ id: number; title: string }>(
    human.post(`/api/projects/${projectId}/tickets`, { data: { title, status: 'in_progress' } }),
  )
}

test('Home opens on the project last visited, and keeps it on reload and in a new window', async ({
  page,
  project,
  api,
  human,
}) => {
  const alpha = await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const other = await seedProject(human, `Home other ${project.id}`)
  const beta = await inProgress(human, other.id, 'Beta work')

  await openProject(page, other.id)
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${other.id}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await expect(ticketLink(page, beta)).toBeVisible()
  await expect(ticketLink(page, alpha)).toHaveCount(0)
  await expect(selector(page)).toContainText(other.name)

  await page.reload()
  await expect(page).toHaveURL(new RegExp(`/\\?project=${other.id}$`))
  await expect(ticketLink(page, beta)).toBeVisible()
  await expect(ticketLink(page, alpha)).toHaveCount(0)

  // A new window of the same browser: a new page in the same context.
  const second = await page.context().newPage()
  await second.goto('/')
  await expect(second).toHaveURL(new RegExp(`/\\?project=${other.id}$`))
  await expect(ticketLink(second, beta)).toBeVisible()
  await expect(ticketLink(second, alpha)).toHaveCount(0)
  await second.close()
})

test('picking a project on Home stays on Home and is remembered', async ({ page, project, api, human }) => {
  const alpha = await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const other = await seedProject(human, `Home picked ${project.id}`)
  const beta = await inProgress(human, other.id, 'Beta work')

  await openProject(page, other.id)
  await page.goto('/')
  await pick(page, project.name)
  await expect(page).toHaveURL(new RegExp(`/\\?project=${project.id}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toHaveCount(0)

  await page.reload()
  await expect(page).toHaveURL(new RegExp(`/\\?project=${project.id}$`))
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toHaveCount(0)
})

test('All projects on Home shows every project, in the selector and after a reload', async ({
  page,
  project,
  api,
  human,
}) => {
  const alpha = await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const other = await seedProject(human, `Home all ${project.id}`)
  const beta = await inProgress(human, other.id, 'Beta work')

  await openProject(page, other.id)
  await page.goto('/')
  await selector(page).click()
  await page.getByRole('button', { name: 'All projects', exact: true }).click()
  await expect(page).toHaveURL(/\?project=all$/)
  await expect(selector(page)).toContainText('All projects')
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(/\?project=all$/)
  await expect(selector(page)).toContainText('All projects')
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toBeVisible()
})

test('a remembered project that no longer exists shows every project', async ({
  page,
  project,
  api,
  human,
}) => {
  const alpha = await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const gone = await seedProject(human, `Home gone ${project.id}`)
  const beta = await inProgress(human, gone.id, 'Beta work')

  await openProject(page, gone.id)
  await ok(human.delete(`/api/projects/${gone.id}`))
  await page.goto('/')
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toHaveCount(0)
  // Every project, as the page shows them: the stale choice is not one, in the address and the menu neither.
  await expect(selector(page)).toContainText('All projects')
  await expect(page).toHaveURL(/\?project=all$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.getByRole('link', { name: 'Roadmap' }).click()
  await expect(page).toHaveURL(/\/projects\/all\/roadmap/)
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible()
})

test('with several projects, Home stands once it is drawn: no card comes later and moves the ones below it', async ({
  page,
  project,
  api,
  human,
}) => {
  const ticket = await api.ticket({ title: `Alpha work ${project.id}`, status: 'in_progress' })
  const other = await seedProject(human, `Home beside ${project.id}`)
  await inProgress(human, other.id, 'Beta work')
  const asked: string[] = []
  await page.route(/\/api\/projects\/[^/]*\/(live-work|notes)/, async (route) => {
    asked.push(route.request().url())
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto(`/?project=${project.id},${other.id}`)
  await expect(ticketLink(page, ticket).first()).toBeVisible()
  const top = () =>
    page
      .getByRole('heading', { level: 2 })
      .evaluateAll((all) => all.map((h) => h.getBoundingClientRect().top))
  const first = await top()
  expect(asked.length).toBeGreaterThan(1)
  await page.waitForTimeout(2000)
  expect(await top()).toEqual(first)
})

test('a link to a section of Home keeps the section when the remembered project is put in the address', async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, `Home hash ${project.id}`)
  await openProject(page, other.id)
  await page.goto('/#getting-started')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${other.id}#getting-started$`))
})

test('the logo on a project page goes to Home with that project', async ({ page, project, api, human }) => {
  const alpha = await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const other = await seedProject(human, `Home logo ${project.id}`)
  const beta = await inProgress(human, other.id, 'Beta work')

  await openProject(page, project.id)
  await page.getByRole('banner').getByRole('link', { name: 'CrossBoard', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/\\?project=${project.id}$`))
  await expect(ticketLink(page, alpha)).toBeVisible()
  await expect(ticketLink(page, beta)).toHaveCount(0)
})

test('a cold load of Home with a remembered project never asks for every project', async ({
  page,
  project,
  api,
  human,
}) => {
  await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  const other = await seedProject(human, `Home cold ${project.id}`)
  await openProject(page, other.id)

  // The server's own page (no script runs) does not name the work of the project the test's ticket is in.
  const html = await (await page.request.get('/')).text()
  expect(html).not.toContain('Alpha work')
  // And the page as it draws, from its first frame on, never shows that work.
  await page.addInitScript(() => {
    const seen = { alpha: false }
    ;(window as unknown as { __seen: typeof seen }).__seen = seen
    new MutationObserver(() => {
      if (document.body?.textContent?.includes('Alpha work')) seen.alpha = true
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
  const summaries: string[] = []
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/summary') summaries.push(req.url())
  })
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${other.id}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  expect(summaries.length).toBeGreaterThan(0)
  for (const url of summaries) expect(new URL(url).searchParams.get('projectId')).toBe(String(other.id))
  expect(await page.evaluate(() => (window as unknown as { __seen: { alpha: boolean } }).__seen.alpha)).toBe(
    false,
  )
})

test('at 390 px the selector and Home fit the screen, with the remembered project', async ({
  page,
  project,
  api,
}) => {
  await api.ticket({ title: 'Alpha work', status: 'in_progress' })
  await openProject(page, project.id)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${project.id}$`))
  await expect(selector(page)).toBeVisible()
  const box = await selector(page).boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(sideways).toBeLessThanOrEqual(1)
})
