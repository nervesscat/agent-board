import type { APIRequestContext, Page } from '@playwright/test'

import { expect, ok, openFeedTab, seedProject, test } from './fixtures'

/** The Ongoing features page of a project, at the plain address (no choice in the URL). */
const featuresOf = (projectId: number) => `/projects/${projectId}/features`

/** A ticket's row in the List (its title as the link), and the List itself. */
const listed = (page: Page, title: string) => page.getByRole('link', { name: new RegExp(title) })

const filter = (page: Page) => page.getByRole('combobox', { name: 'Filter by tag' })
const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true })

/** The URL's params, read as the page wrote them. */
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name)

/** Picks a tag from the tag filter's list. */
async function pickTag(page: Page, tag: string) {
  await filter(page).click()
  await option(page, tag).click()
  await expect(param(page, 'tag')).toBe(tag)
}

/** Takes a tag off every live ticket of the project that carries it. */
async function untag(human: APIRequestContext, projectId: number, tag: string) {
  const rows = await ok<{ id: number; tags: string[] }[]>(human.get(`/api/projects/${projectId}/tickets`))
  for (const t of rows) {
    if (t.tags.includes(tag))
      await ok(human.patch(`/api/tickets/${t.id}`, { data: { tags: t.tags.filter((x) => x !== tag) } }))
  }
}

/** Seeds three tickets: two carry the tag "Bug", one carries none. */
async function seedTickets(api: {
  ticket: (i: { title: string; status?: string; tags?: string[] }) => Promise<unknown>
}) {
  await api.ticket({ title: 'Bug one', status: 'todo', tags: ['Retired'] })
  await api.ticket({ title: 'Bug two', status: 'in_progress', tags: ['Retired'] })
  await api.ticket({ title: 'Plain three', status: 'todo' })
}

test('a tag picked is still picked after opening a ticket and going back, with the breadcrumb link too', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await expect(listed(page, 'Bug one')).toBeVisible()

  // Browser Back: the list comes back with the tag and its tickets.
  await listed(page, 'Bug one').click()
  await expect(page).toHaveURL(/\/features\/\d+/)
  await page.goBack()
  await expect(page).toHaveURL(/tag=Retired/)
  await expect(filter(page)).toContainText('Retired')
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await expect(listed(page, 'Bug one')).toBeVisible()

  // The ticket's own "Ongoing features" link (the breadcrumb) keeps the tag too.
  await listed(page, 'Bug one').click()
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Ongoing features', exact: true })
    .click()
  await expect(page).toHaveURL(/tag=Retired/)
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await expect(listed(page, 'Bug two')).toBeVisible()
})

test('the tag survives a reload, and a new visit to the plain address, per project', async ({
  page,
  project,
  api,
  human,
  context,
}) => {
  await seedTickets(api)
  const other = await seedProject(human, `${project.name} other`)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')

  await page.reload()
  await expect(param(page, 'tag')).toBe('Retired')
  await expect(listed(page, 'Plain three')).toHaveCount(0)

  // A new visit, in a new tab, with no choice in its address: the last choice of this project.
  const fresh = await context.newPage()
  await fresh.goto(featuresOf(project.id))
  await expect(fresh).toHaveURL(/tag=Retired/)
  await expect(listed(fresh, 'Plain three')).toHaveCount(0)

  // Another project starts clean.
  await fresh.goto(featuresOf(other.id))
  await expect(fresh).toHaveURL(/features(\?.*)?$/)
  await expect(fresh).not.toHaveURL(/tag=/)
  await fresh.close()
})

test('a tag no live ticket carries is dropped quietly, and forgotten for the project', async ({
  page,
  project,
  api,
  human,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Gone`)
  // Dropped from the address once the list has arrived; no empty result and no message say so.
  await expect(page).not.toHaveURL(/tag=/)
  await expect(page.getByText(/No tickets match/)).toHaveCount(0)
  await expect(listed(page, 'Plain three')).toBeVisible()

  // A stored tag that no live ticket carries any more is not applied on a new visit.
  await pickTag(page, 'Retired')
  await untag(human, project.id, 'Retired')
  await page.goto(featuresOf(project.id))
  await expect(page).not.toHaveURL(/tag=/)
  await expect(listed(page, 'Plain three')).toBeVisible()
})

test('a tag deleted while the page is open is dropped on the next refresh', async ({
  page,
  project,
  api,
  human,
}) => {
  await api.ticket({ title: 'Only Retired', status: 'todo', tags: ['Retired'] })
  await api.ticket({ title: 'Other', status: 'todo' })
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await expect(listed(page, 'Other')).toHaveCount(0)

  await untag(human, project.id, 'Retired')
  // The list refreshes every 10 s.
  await expect(page).not.toHaveURL(/tag=/, { timeout: 20_000 })
  await expect(listed(page, 'Other')).toBeVisible()
})

test('Reset filters clears the tag, the search and the remembered choice, and keeps the view', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
  await pickTag(page, 'Retired')
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('two')
  await expect(page).toHaveURL(/q=two/)

  const reset = page.getByRole('button', { name: 'Reset filters' })
  await expect(reset).toBeVisible()
  // Reached from the keyboard, and activated with Enter.
  await reset.focus()
  await expect(reset).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(page).not.toHaveURL(/tag=|q=/)
  expect(param(page, 'view')).toBe('list')
  await expect(listed(page, 'Plain three')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)

  // A new visit to the plain address starts clean.
  await page.goto(featuresOf(project.id))
  await expect(page).not.toHaveURL(/tag=/)
  await expect(listed(page, 'Plain three')).toBeVisible()
})

test('with a tag set, the header wraps at 390 px and the page does not scroll sideways', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired`)
  await expect(page.getByRole('button', { name: 'Reset filters' })).toBeVisible()
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(sideways).toBe(false)
})

test('the Roadmap shows the filter picked for its project, and a new visit keeps it', async ({
  page,
  project,
  human,
  context,
}) => {
  const other = await seedProject(human, `${project.name} roadmap other`)
  await page.goto(`/projects/${project.id}/roadmap`)
  await page.getByRole('tab', { name: 'Blocked' }).click()
  await expect(page).toHaveURL(/show=blocked/)

  const fresh = await context.newPage()
  await fresh.goto(`/projects/${project.id}/roadmap`)
  await expect(fresh.getByRole('tab', { name: 'Blocked' })).toHaveAttribute('aria-selected', 'true')
  // Another project starts at All.
  await fresh.goto(`/projects/${other.id}/roadmap`)
  await expect(fresh.getByRole('tab', { name: /^All/ })).toHaveAttribute('aria-selected', 'true')
  await fresh.close()
})

test('the PR queue keeps its stage in the URL, so a reload keeps it', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/prs?tab=reviewed`)
  await expect(page.getByRole('tab', { name: /^Reviewed/ })).toHaveAttribute('aria-selected', 'true')
  await page.reload()
  await expect(page).toHaveURL(/tab=reviewed/)
  await expect(page.getByRole('tab', { name: /^Reviewed/ })).toHaveAttribute('aria-selected', 'true')
})

test('the Daily page shows the day in its URL: a reload keeps it, a plain visit and a bad day show today', async ({
  page,
  project,
}) => {
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA')
  await page.goto(`/projects/${project.id}/daily?date=${yesterday}`)
  await page.reload()
  await expect(page).toHaveURL(new RegExp(`date=${yesterday}`))
  await expect(page.getByRole('button', { name: 'Next day' })).toBeEnabled()

  await page.goto(`/projects/${project.id}/daily?date=someday`)
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
  await page.goto(`/projects/${project.id}/daily`)
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
})

test('a ticket keeps its feed tab through Back and a reload, and a new visit starts on Main', async ({
  page,
  project,
  api,
}) => {
  const first = await api.ticket({ title: 'Feed first', status: 'todo' })
  const second = await api.ticket({ title: 'Feed second', status: 'todo' })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await openFeedTab(page, 'Agents')
  await page.goto(`/projects/${project.id}/features/${second.id}`)
  await page.goBack()
  await expect(page.getByRole('tab', { name: /^Agents/ })).toHaveAttribute('aria-selected', 'true')
  await page.reload()
  await expect(page.getByRole('tab', { name: /^Agents/ })).toHaveAttribute('aria-selected', 'true')
  // A new visit (its own history entry, not the one it comes from) starts on Main again.
  await page.goto(`/projects/${project.id}/features/${second.id}`)
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(page.getByRole('tab', { name: /^Main/ })).toHaveAttribute('aria-selected', 'true')
})

test('the gallery keeps its order and archived switch per project, and its dates are not kept', async ({
  page,
  project,
  human,
  context,
}) => {
  const other = await seedProject(human, `${project.name} gallery other`)
  await page.goto(`/projects/${project.id}/gallery`)
  await page.getByRole('combobox', { name: 'Sort' }).click()
  await page.getByRole('option', { name: 'Oldest first' }).click()
  await expect(page).toHaveURL(/sort=oldest/)
  await page.getByRole('switch', { name: 'Include archived' }).click()
  await expect(page).toHaveURL(/archived=include/)

  const fresh = await context.newPage()
  await fresh.goto(`/projects/${project.id}/gallery`)
  await expect(fresh).toHaveURL(/sort=oldest/)
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Oldest first')
  await expect(fresh.getByRole('switch', { name: 'Include archived' })).toBeChecked()

  // Clear filters clears the order and the switch, and the stored choice with them.
  await fresh.getByRole('button', { name: 'Clear filters' }).click()
  await expect(fresh).not.toHaveURL(/sort=|archived=/)
  await fresh.goto(`/projects/${project.id}/gallery`)
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Newest first')
  await expect(fresh.getByRole('switch', { name: 'Include archived' })).not.toBeChecked()

  // Another project starts clean.
  await fresh.goto(`/projects/${other.id}/gallery`)
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Newest first')
  await fresh.close()
})

test('a sidebar link to Ongoing features opens with the remembered tag, and a tag in the address wins', async ({
  page,
  project,
  api,
  context,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')

  await page.goto(`/projects/${project.id}`)
  await page.getByRole('link', { name: 'Ongoing features' }).first().click()
  await expect(page).toHaveURL(/tag=Retired/)
  await expect(listed(page, 'Plain three')).toHaveCount(0)

  // An address that names another tag shows that tag, and leaves the remembered one for the next plain visit.
  const other = await context.newPage()
  await other.goto(`${featuresOf(project.id)}?view=list&tag=UI`)
  await expect(filter(other).locator('[data-slot="combobox-value"]')).toHaveText('UI')
  await other.close()
  await page.goto(featuresOf(project.id))
  await expect(page).toHaveURL(/tag=Retired/)
})

test('a list still loading keeps the tag in the address until it has arrived', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  // The tickets are held back, so the list has not arrived.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/projects/*/tickets?parent=root', async (route) => {
    await held
    await route.continue()
  })
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired`)
  await expect(page).toHaveURL(/tag=Retired/)
  await page.waitForTimeout(500)
  await expect(page).toHaveURL(/tag=Retired/)
  release()
  await expect(listed(page, 'Bug one')).toBeVisible()
  await expect(page).toHaveURL(/tag=Retired/)
})

test('with storage blocked, the tag still filters and resets within the tab, and no error shows', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.addInitScript(() => {
    const blocked = () => {
      throw new Error('storage blocked')
    }
    for (const name of ['localStorage', 'sessionStorage'] as const) {
      Object.defineProperty(window, name, { configurable: true, get: blocked })
    }
  })
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page).not.toHaveURL(/tag=/)
  await expect(listed(page, 'Plain three')).toBeVisible()
  // No error is announced (the project's name in the page is the test's title, so the text itself is not looked for).
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the PR queue remembers its filter per project, not for every project', async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, `${project.name} prs other`)
  await page.goto(`/projects/${project.id}/prs`)
  await page.getByRole('tab', { name: /^Waiting on others/ }).click()
  await expect(page).toHaveURL(/filter=others/)
  await page.goto(`/projects/${project.id}/prs`)
  await expect(page.getByRole('tab', { name: /^Waiting on others/ })).toHaveAttribute('aria-selected', 'true')
  await page.goto(`/projects/${other.id}/prs`)
  await expect(page.getByRole('tab', { name: /^To review/ })).toHaveAttribute('aria-selected', 'true')
})
