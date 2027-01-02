import type { APIRequestContext, Page } from '@playwright/test'

import type { Project } from '#/lib/api'
import { inDatabase } from './db'
import { expect, expectTooltip, ok, openFeedTab, seedProject, test } from './fixtures'
import { png } from './files'
import { look, ownRepo } from './repos'
import { writeReport } from './runReports'

/** The Ongoing features page of a project, at the plain address (no choice in the URL). */
const featuresOf = (projectId: number) => `/projects/${projectId}/features`

/** A ticket's row in the List (its title as the link), and the List itself. */
const listed = (page: Page, title: string) => page.getByRole('link', { name: new RegExp(title) })

const box = (page: Page) => page.getByRole('combobox', { name: 'Search the board' })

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

test('Reset filters shows its hint on hover, in light and dark', async ({ page, project, api }, testInfo) => {
  const dir = process.env.SHOTS_DIR ?? testInfo.outputPath()
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired`)
  const reset = page.getByRole('button', { name: 'Reset filters' })
  await expect(reset).toBeVisible()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expectTooltip(reset, 'Clears the tag, state and search, and forgets them for this project')
    await page.screenshot({ path: `${dir}/hint-reset-${colorScheme}.png` })
  }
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

  // Reset filters clears the order and the switch, and the stored choice with them.
  await fresh.getByRole('button', { name: 'Reset filters' }).click()
  await expect(fresh).not.toHaveURL(/sort=|archived=/)
  await fresh.goto(`/projects/${project.id}/gallery`)
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Newest first')
  await expect(fresh.getByRole('switch', { name: 'Include archived' })).not.toBeChecked()

  // Another project starts clean.
  await fresh.goto(`/projects/${other.id}/gallery`)
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Newest first')
  await fresh.close()
})

test('the unfiltered check flags a plain visit whose list draws its tickets, so the palette check can fail', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await watchUnfiltered(page, project.id)
  await page.goto(featuresOf(project.id))
  await expect(listed(page, 'Plain three')).toBeVisible()
  expect(await drewUnfiltered(page)).toBe(true)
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

test('a tab that follows a plain link does not re-apply a tag another tab of the browser reset', async ({
  page,
  project,
  api,
  context,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')

  // The other tab resets the filters: the choice is forgotten in this browser.
  const reset = await context.newPage()
  await reset.goto(`${featuresOf(project.id)}?view=list`)
  await reset.getByRole('button', { name: 'Reset filters' }).click()
  await expect(reset.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)

  // This tab, still open on the tag, follows plain sidebar links (inside the app, so its page keeps the
  // tag it picked): no tag applies on the way back to Ongoing features.
  await page.getByRole('link', { name: 'Roadmap' }).first().click()
  await expect(page).toHaveURL(/roadmap/)
  await page.getByRole('link', { name: 'Ongoing features' }).first().click()
  await expect(page).toHaveURL(/features/)
  await expect(listed(page, 'Plain three')).toBeVisible()
  expect(param(page, 'tag')).toBeNull()
  await reset.close()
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

test('the PR queue remembers its filter for the next visit, in every project', async ({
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
  await expect(page.getByRole('tab', { name: /^Waiting on others/ })).toHaveAttribute('aria-selected', 'true')
})

test('a PR queue stage picked on one project does not show on another project reached in-app', async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, `${project.name} prs stage other`)
  const escaped = other.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await page.goto(`/projects/${project.id}/prs`)
  await page.getByRole('tab', { name: /^Done/ }).click()
  await expect(page.getByRole('tab', { name: /^Done/ })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: new RegExp(`^${escaped}`) }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${other.id}/prs$`))
  await expect(page.getByRole('tab', { name: /^Pending/ })).toHaveAttribute('aria-selected', 'true')
})

const stateTrigger = (page: Page) => page.getByRole('button', { name: /^(All states|Waiting on you)/ })
const stateBoxes = (page: Page) => page.locator('[data-slot="popover-content"]').getByRole('checkbox')

/** Opens the State filter and ticks its first state (waiting), then closes it. */
async function pickFirstState(page: Page) {
  await stateTrigger(page).click()
  await stateBoxes(page).first().click()
  await expect(param(page, 'state')).toBe('waiting')
  await page.keyboard.press('Escape')
}

/**
 * Records, in the page, whether the features list itself drew a ticket row with no tag in the address. A row counts
 * only while the features page is mounted (its tag filter is in the DOM): during a navigation to the plain features
 * address, the page being left still has its own ticket links drawn for an instant, and those are not the list.
 */
async function watchUnfiltered(page: Page, projectId: number) {
  await page.addInitScript((id) => {
    const w = window as unknown as { __drewUnfiltered?: boolean }
    w.__drewUnfiltered = false
    const check = () => {
      if (location.pathname !== `/projects/${id}/features` || location.search.includes('tag=')) return
      if (!document.querySelector('[aria-label="Filter by tag"]')) return
      if (document.querySelector(`a[href^="/projects/${id}/features/"]`)) w.__drewUnfiltered = true
    }
    new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true })
  }, projectId)
}
const drewUnfiltered = (page: Page) =>
  page.evaluate(() => (window as unknown as { __drewUnfiltered?: boolean }).__drewUnfiltered === true)

test('the command palette opens Ongoing features with the stored tag, and no unfiltered list is drawn first', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await watchUnfiltered(page, project.id)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')

  await page.goto(`/projects/${project.id}`)
  // The flag counts only what the palette's visit draws: the first visit above had no tag, and drew every ticket.
  await page.evaluate(() => ((window as unknown as { __drewUnfiltered?: boolean }).__drewUnfiltered = false))
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeFocused()
  await box(page).fill('Ongoing features')
  await page.getByRole('option', { name: 'Ongoing features', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features(\\?.*)?$`))
  await expect(page).toHaveURL(/tag=Retired/)
  await expect(filter(page)).toContainText('Retired')
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await expect(listed(page, 'Bug one')).toBeVisible()
  expect(await drewUnfiltered(page)).toBe(false)
})

test('reload keeps the tag, the state, the search and the List view together, and a new plain visit keeps tag and state', async ({
  page,
  project,
  api,
  context,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await pickFirstState(page)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('one')
  await expect(page).toHaveURL(/q=one/)
  const before = new URL(page.url()).searchParams
  await page.reload()
  const after = new URL(page.url()).searchParams
  expect(after.get('tag')).toBe('Retired')
  expect(after.get('state')).toBe('waiting')
  expect(after.get('q')).toBe('one')
  expect(after.get('view')).toBe('list')
  expect(after.toString()).toBe(before.toString())
  await expect(page.getByRole('searchbox', { name: 'Search tickets' })).toHaveValue('one')
  await expect(stateTrigger(page)).toHaveAccessibleName('Waiting on you')

  // A new visit to the plain address (a new tab): the tag and the state come back; the search is transient.
  const fresh = await context.newPage()
  await fresh.goto(featuresOf(project.id))
  await expect(fresh).toHaveURL(/tag=Retired/)
  await expect(fresh).toHaveURL(/state=waiting/)
  await expect(fresh).not.toHaveURL(/q=/)
  await expect(filter(fresh)).toContainText('Retired')
  await fresh.close()
})

test('Reset filters with a tag, a state and a search set clears all three, forgets them, and keeps the view', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await pickFirstState(page)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('one')
  await expect(page).toHaveURL(/q=one/)
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page).not.toHaveURL(/tag=|state=|q=/)
  expect(param(page, 'view')).toBe('list')
  await expect(listed(page, 'Plain three')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)

  await page.goto(featuresOf(project.id))
  await expect(page).not.toHaveURL(/tag=|state=|q=/)
  await expect(filter(page)).not.toContainText('Retired')
  await expect(listed(page, 'Plain three')).toBeVisible()
})

test('keyboard only: Tab from the tag filter reaches Reset filters, and Enter activates it', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired`)
  const reset = page.getByRole('button', { name: 'Reset filters' })
  await expect(reset).toBeVisible()
  await filter(page).focus()
  // Tab past the tag filter's own clear button, at most a few stops, until Reset filters has the focus.
  for (let stop = 0; stop < 4 && !(await reset.evaluate((el) => el === document.activeElement)); stop++)
    await page.keyboard.press('Tab')
  await expect(reset).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).not.toHaveURL(/tag=/)
  await expect(listed(page, 'Plain three')).toBeVisible()
})

test('a tag and a state picked leave the page name on its line and the board where it was', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  await page.goto(featuresOf(project.id))
  const title = page.getByRole('heading', { level: 1, name: 'Ongoing features' })
  const board = page.locator('[data-column]').first()
  await expect(board).toBeVisible()
  const place = async () => ({
    title: (await title.boundingBox())!.height,
    board: (await board.boundingBox())!.y,
  })
  const before = await place()
  await pickTag(page, 'Retired')
  await pickFirstState(page)
  await expect(page.getByRole('button', { name: 'Reset filters' })).toBeVisible()
  await expect(page).toHaveURL(/tag=Retired.*state=|state=.*tag=Retired/)
  expect(await place()).toEqual(before)
})

test('at 390 px the tag, the state and Reset filters do not overlap, and the page does not scroll sideways', async ({
  page,
  project,
  api,
}, testInfo) => {
  await seedTickets(api)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired&state=waiting`)
  // The bar's own; the box that says nothing matches has one too.
  const reset = page.getByRole('button', { name: 'Reset filters' }).first()
  await expect(reset).toBeVisible()
  const controls = {
    state: stateTrigger(page),
    tag: filter(page),
    reset,
    board: page.getByRole('tab', { name: 'Board', exact: true }),
    list: page.getByRole('tab', { name: 'List', exact: true }),
    archived: page.getByRole('tab', { name: 'Archived', exact: true }),
    newTicket: page.getByRole('button', { name: 'New ticket' }),
  }
  const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {}
  for (const [name, loc] of Object.entries(controls)) {
    const b = await loc.boundingBox()
    expect(b, `${name} has a box`).not.toBeNull()
    boxes[name] = b!
  }
  const names = Object.keys(boxes)
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const a = boxes[names[i]!]!
      const b = boxes[names[j]!]!
      const overlap =
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      expect(overlap, `${names[i]} and ${names[j]} overlap`).toBe(false)
    }
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(sideways).toBe(false)
  await testInfo.attach('tickets-390px', { body: await page.screenshot(), contentType: 'image/png' })
})

test('a List scrolled down comes back at the same place after a ticket and Back', async ({
  page,
  project,
  api,
}) => {
  for (let i = 0; i < 40; i++)
    await api.ticket({ title: `Row ${String(i).padStart(2, '0')}`, status: 'todo' })
  await page.goto(`${featuresOf(project.id)}?view=list`)
  const row = listed(page, 'Row 25')
  await expect(row).toBeVisible()
  await row.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  expect(y).toBeGreaterThan(200)
  await row.click()
  await expect(page).toHaveURL(/\/features\/\d+$/)
  await page.goBack()
  await expect(listed(page, 'Row 25')).toBeVisible()
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - y))
    .toBeLessThanOrEqual(2)
})

test('a ticket keeps its summary history and a post thread open through Back and a reload, and a new visit starts closed', async ({
  page,
  project,
  api,
  human,
  agent,
  context,
}) => {
  const linked = await api.ticket({ title: 'Linked other', status: 'todo' })
  const t = await api.ticket({ title: 'Expanded one', status: 'todo' })
  await ok(agent.put(`/api/tickets/${t.id}/summary`, { data: { body: 'First summary.' } }))
  await ok(
    agent.put(`/api/tickets/${t.id}/summary`, {
      data: { body: 'Second summary.', change: 'Second version.' },
    }),
  )
  const post = await ok<{ id: number }>(
    human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'A post with a reply.' } }),
  )
  await ok(
    human.post('/api/comments', { data: { parentType: 'update', parentId: post.id, body: 'The reply.' } }),
  )

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const history = page.getByRole('button', { name: /^History \(/ })
  const thread = page.getByRole('group', { name: 'Post actions' }).first().getByRole('button').first()
  await expect(history).toHaveAttribute('aria-expanded', 'false')
  await expect(thread).toHaveAttribute('aria-expanded', 'false')
  await history.click()
  await thread.click()
  await expect(history).toHaveAttribute('aria-expanded', 'true')
  await expect(thread).toHaveAttribute('aria-expanded', 'true')

  // Open a linked ticket from the list, then Back twice: to the list, then to this ticket.
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Ongoing features', exact: true })
    .first()
    .click()
  await page
    .getByRole('link', { name: /Linked other/ })
    .first()
    .click()
  await expect(page).toHaveURL(new RegExp(`/features/${linked.id}$`))
  await page.goBack()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
  await expect(history).toHaveAttribute('aria-expanded', 'true')
  await expect(thread).toHaveAttribute('aria-expanded', 'true')

  await page.reload()
  await expect(history).toHaveAttribute('aria-expanded', 'true')
  await expect(thread).toHaveAttribute('aria-expanded', 'true')

  const fresh = await context.newPage()
  await fresh.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(fresh.getByRole('button', { name: /^History \(/ })).toHaveAttribute('aria-expanded', 'false')
  await fresh.close()
})

let reviewedPrNumbers = 7000

/** An open PR row in the queue, reviewed on GitHub (or pending), as a refresh would leave it (see pr-tickets.spec.ts). */
function seedReviewedPr(project: Project, title: string, stage: 'pending' | 'reviewed' = 'reviewed') {
  const number = ++reviewedPrNumbers
  const now = new Date().toISOString()
  return inDatabase(
    (db) =>
      (
        db
          .prepare(
            `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
               waiting_on, review_stage, updated_at, fetched_at, open, merged_at)
             values (?, ?, ?, ?, ?, ?, ?, 'main', 'abcdef1234567', 'me', ?, ?, ?, 1, null) returning id`,
          )
          .get(
            project.id,
            project.repos[0]!.id,
            number,
            title,
            `https://github.com/example/repo/pull/${number}`,
            'someone',
            `branch-${number}`,
            stage,
            now,
            now,
          ) as { id: number }
      ).id,
  )
}

test('the PR queue stage is the page own: a pick stays out of the address, and a reload shows Pending', async ({
  page,
  project,
  human,
}) => {
  seedReviewedPr(project, 'Reviewed on the queue')
  await ok(human.get(`/api/projects/${project.id}/prs?refresh=1`))
  await page.goto(`/projects/${project.id}/prs`)
  await page.getByRole('tab', { name: /^Reviewed/ }).click()
  await expect(page.getByRole('tab', { name: /^Reviewed/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page).not.toHaveURL(/tab=/)
  await page.reload()
  await expect(page.getByRole('tab', { name: /^Pending/ })).toHaveAttribute('aria-selected', 'true')
})

test('Roadmap lane folds stay folded through a ticket visit, Back and a reload', async ({
  page,
  project,
  human,
}) => {
  const create = (data: Record<string, unknown>) =>
    ok<{ id: number }>(
      human.post(`/api/projects/${project.id}/tickets`, { data: { defaultPhases: false, ...data } }),
    )
  const worked = await create({
    title: 'Fold worked',
    status: 'in_progress',
    tasks: [{ text: 'Implementation', subtasks: ['Parse'] }, 'Pushed'],
  })
  await create({ title: 'Fold lane', parentId: worked.id, tasks: ['Write'] })

  await page.goto(`/projects/${project.id}/roadmap`)
  const ticket = page
    .getByTestId('roadmap')
    .getByRole('region', { name: new RegExp(`#${worked.id} Fold worked`) })
  await expect(ticket).toContainText('Fold lane')
  await ticket.getByRole('button', { name: '1 lane' }).click()
  await expect(ticket).not.toContainText('Fold lane')

  await ticket.getByRole('link', { name: /Fold worked/ }).click()
  await expect(page).toHaveURL(new RegExp(`/features/${worked.id}$`))
  await page.goBack()
  await expect(ticket).toBeVisible()
  await expect(ticket).not.toContainText('Fold lane')
  await page.reload()
  await expect(ticket).toBeVisible()
  await expect(ticket).not.toContainText('Fold lane')
})

test('Roadmap lane folds made on two tickets both stay folded through a reload', async ({
  page,
  project,
  human,
}) => {
  const create = (data: Record<string, unknown>) =>
    ok<{ id: number }>(
      human.post(`/api/projects/${project.id}/tickets`, { data: { defaultPhases: false, ...data } }),
    )
  const first = await create({ title: 'Fold first', status: 'in_progress', tasks: ['Parse'] })
  await create({ title: 'Fold first lane', parentId: first.id, tasks: ['Write'] })
  const second = await create({ title: 'Fold second', status: 'in_progress', tasks: ['Parse'] })
  await create({ title: 'Fold second lane', parentId: second.id, tasks: ['Write'] })

  await page.goto(`/projects/${project.id}/roadmap`)
  const roadmap = page.getByTestId('roadmap')
  const firstRow = roadmap.getByRole('region', { name: new RegExp(`#${first.id} Fold first`) })
  const secondRow = roadmap.getByRole('region', { name: new RegExp(`#${second.id} Fold second`) })
  await expect(firstRow).toContainText('Fold first lane')
  await expect(secondRow).toContainText('Fold second lane')
  // Folded in order: the first ticket's lanes, then the second's.
  await firstRow.getByRole('button', { name: '1 lane' }).click()
  await secondRow.getByRole('button', { name: '1 lane' }).click()
  await expect(firstRow).not.toContainText('Fold first lane')
  await expect(secondRow).not.toContainText('Fold second lane')

  await page.reload()
  await expect(firstRow).toBeVisible()
  await expect(secondRow).toBeVisible()
  await expect(firstRow).not.toContainText('Fold first lane')
  await expect(secondRow).not.toContainText('Fold second lane')
})

test('the gallery keeps its file type and sort, and not its dates, in a new plain visit', async ({
  page,
  project,
  context,
}) => {
  const day = new Date().toLocaleDateString('en-CA')
  const chip = (p: Page) =>
    p.getByRole('group', { name: 'File type' }).getByRole('button', { name: 'PDFs', exact: true })
  await page.goto(`/projects/${project.id}/gallery`)
  await chip(page).click()
  await expect(page).toHaveURL(/[?&]type=pdf(&|$)/)
  await page.getByRole('combobox', { name: 'Sort' }).click()
  await page.getByRole('option', { name: 'Oldest first' }).click()
  await expect(page).toHaveURL(/sort=oldest/)

  const fresh = await context.newPage()
  await fresh.goto(`/projects/${project.id}/gallery`)
  await expect(fresh).toHaveURL(/type=pdf/)
  await expect(fresh).toHaveURL(/sort=oldest/)
  await expect(chip(fresh)).toHaveAttribute('aria-pressed', 'true')
  await expect(fresh.getByRole('combobox', { name: 'Sort' })).toContainText('Oldest first')

  // A date range picked is not kept: a plain visit after one has none.
  await fresh.goto(`/projects/${project.id}/gallery?from=${day}`)
  await expect(fresh).toHaveURL(new RegExp(`from=${day}`))
  await fresh.goto(`/projects/${project.id}/gallery`)
  await expect(fresh).toHaveURL(/type=pdf/)
  await expect(fresh).not.toHaveURL(/from=/)
  await fresh.close()
})

test('a Daily date that is not a calendar day shows today, with no error page', async ({ page, project }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const response = await page.goto(`/projects/${project.id}/daily?date=2026-13-45`)
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
  await expect(page.getByText('Something went wrong')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the Daily day picked is kept through a reload, and a plain visit shows today', async ({
  page,
  project,
}) => {
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA')
  await page.goto(`/projects/${project.id}/daily`)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page).toHaveURL(new RegExp(`date=${yesterday}`))
  await page.reload()
  await expect(page).toHaveURL(new RegExp(`date=${yesterday}`))
  await expect(page.getByRole('button', { name: 'Next day' })).toBeEnabled()

  await page.goto(`/projects/${project.id}/daily`)
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
  await expect(page).not.toHaveURL(/date=/)
})

test('a run-report window keeps its sort and filter across openings, and a plain visit to another project does not carry them', async ({
  page,
  project,
  api,
  agent,
  human,
}) => {
  const t = await api.ticket({ title: 'Reports one', status: 'todo' })
  const other = await seedProject(human, `${project.name} reports other`)
  const otherTicket = await ok<{ id: number }>(
    human.post(`/api/projects/${other.id}/tickets`, { data: { title: 'Reports elsewhere', status: 'todo' } }),
  )
  for (const [pid, ticketId] of [
    [project.id, t.id],
    [other.id, otherTicket.id],
  ] as const) {
    await writeReport(agent, pid, ticketId, {
      agent: 'hunt',
      round: 2,
      branch: 'feat/ledger',
      headSha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
      briefedBy: 'orch',
      durationMs: 40 * 60_000,
      difficulty: 4,
      unverified: [],
      steps: [],
      counts: { candidates: 2, dropped: 1, kept: 1 },
      sections: { brief: 'Brief.', techniques: 'Technique.', problems: 'None.' },
    })
    await writeReport(agent, pid, ticketId, { agent: 'verify', round: 1, sections: { evidence: 'x' } })
  }

  const open = async (projectId: number, ticketId: number) => {
    await page.goto(`/projects/${projectId}/features/${ticketId}`)
    await page
      .getByRole('region', { name: 'Timeline' })
      .getByRole('button', { name: /^Reports \(/ })
      .click()
    return page.getByRole('dialog')
  }

  const dialog = await open(project.id, t.id)
  await dialog.getByRole('combobox', { name: 'Sort by' }).click()
  await page.getByRole('option', { name: /^Longest/ }).click()
  await expect(dialog.getByRole('combobox', { name: 'Sort by' })).toContainText(/Longest/)
  await dialog.getByRole('combobox', { name: 'Agent' }).click()
  await page.getByRole('option', { name: /hunt/i }).click()
  await expect(dialog.getByRole('combobox', { name: 'Agent' })).toContainText(/hunt/i)
  await page.keyboard.press('Escape')

  // Another ticket, then this one again: the window opens with the same sort and filter.
  await page.goto(`/projects/${project.id}/features/${otherTicket.id}`)
  const again = await open(project.id, t.id)
  await expect(again.getByRole('combobox', { name: 'Sort by' })).toContainText(/Longest/)
  await expect(again.getByRole('combobox', { name: 'Agent' })).toContainText(/hunt/i)
  await page.keyboard.press('Escape')

  // Another project starts with the defaults.
  await page.goto(`/projects/${other.id}/features/${otherTicket.id}`)
  await page
    .getByRole('region', { name: 'Timeline' })
    .getByRole('button', { name: /^Reports \(/ })
    .click()
  const elsewhere = page.getByRole('dialog')
  await expect(elsewhere.getByRole('combobox', { name: 'Sort by' })).not.toContainText(/Longest/)
  await expect(elsewhere.getByRole('combobox', { name: 'Agent' })).toContainText('All agents')
})

test('unknown values in the address are dropped quietly: each page shows its default, with no error', async ({
  page,
  project,
  api,
}) => {
  await seedTickets(api)
  const noError = async () => {
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText(/went wrong|invalid/i)).toHaveCount(0)
  }

  // Ongoing features: a blank tag and a state that is not one show every ticket, with no filter set.
  await page.goto(`${featuresOf(project.id)}?view=list&tag=%20%20`)
  await expect(listed(page, 'Plain three')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
  await noError()
  await page.goto(`${featuresOf(project.id)}?view=list&state=bogus`)
  await expect(listed(page, 'Plain three')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
  await noError()

  // Roadmap: a show that is not a filter shows All, as a plain visit does.
  await page.goto(`/projects/${project.id}/roadmap?show=bogus`)
  await expect(page.getByRole('tab', { name: /^All/ })).toHaveAttribute('aria-selected', 'true')
  await noError()

  // PR queue: a filter that is not one shows the filter a plain visit shows.
  const selectedTabs = () => page.getByRole('tab', { selected: true }).allTextContents()
  await page.goto(`/projects/${project.id}/prs`)
  // The stage tabs and the To review switch are drawn once the queue has loaded: wait for them first.
  await expect(page.getByRole('tab', { name: /^Pending/ })).toHaveAttribute('aria-selected', 'true')
  const plain = await selectedTabs()
  await page.goto(`/projects/${project.id}/prs?filter=nope`)
  await expect.poll(selectedTabs).toEqual(plain)
  await noError()

  // Daily: a date that is not one shows today.
  await page.goto(`/projects/${project.id}/daily?date=someday`)
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
  await noError()
})

test('a PR queue scrolled down comes back at the same place after a PR ticket and Back', async ({
  page,
  project,
  human,
}) => {
  // Pending is the stage a plain visit shows, so the rows are seen without picking one.
  const ids = Array.from({ length: 40 }, (_, i) =>
    seedReviewedPr(project, `Queued ${String(i).padStart(2, '0')}`, 'pending'),
  )
  await ok(human.get(`/api/projects/${project.id}/prs?refresh=1`))
  await page.goto(`/projects/${project.id}/prs`)
  const row = page.locator(`#pr-${ids[20]}`)
  await expect(row).toBeVisible()
  await row.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  expect(y).toBeGreaterThan(200)
  await row.getByRole('link', { name: 'Open ticket' }).click()
  await expect(page).toHaveURL(/\/features\/\d+$/)
  await page.goBack()
  await expect(page.locator(`#pr-${ids[20]}`)).toBeVisible()
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - y))
    .toBeLessThanOrEqual(2)
})

test('a Gallery scrolled down comes back at the same place after a ticket and Back', async ({
  page,
  project,
  api,
  agent,
}) => {
  // An upload attaches once, so each ticket carries its own picture.
  for (let i = 0; i < 40; i++) {
    const image = await ok<{ id: number }>(
      agent.post('/api/uploads', {
        data: { name: `scroll-${i}.png`, base64: png(64, [200, 40, i * 6], i).toString('base64') },
      }),
    )
    const t = await api.ticket({ title: `Scroll shot ${String(i).padStart(2, '0')}`, status: 'in_progress' })
    await ok(
      agent.post(`/api/tickets/${t.id}/updates`, { data: { body: 'Shot.', attachmentIds: [image.id] } }),
    )
  }
  await page.goto(`/projects/${project.id}/gallery`)
  const link = page.getByRole('link', { name: /^#\d+ Scroll shot/ }).nth(20)
  await expect(link).toBeAttached()
  await link.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  expect(y).toBeGreaterThan(200)
  await link.click()
  await expect(page).toHaveURL(/\/features\/\d+$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/gallery$/)
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - y))
    .toBeLessThanOrEqual(2)
})

test('Back pressed before the ticket has loaded still lands where the Gallery was left', async ({
  page,
  project,
  api,
  agent,
}) => {
  for (let i = 0; i < 40; i++) {
    const image = await ok<{ id: number }>(
      agent.post('/api/uploads', {
        data: { name: `quick-${i}.png`, base64: png(64, [40, 200, i * 6], i).toString('base64') },
      }),
    )
    const t = await api.ticket({ title: `Quick shot ${String(i).padStart(2, '0')}`, status: 'in_progress' })
    await ok(
      agent.post(`/api/tickets/${t.id}/updates`, { data: { body: 'Shot.', attachmentIds: [image.id] } }),
    )
  }
  // A slow machine: the ticket's first, short drawing pulls the window up well before the page has loaded.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.goto(`/projects/${project.id}/gallery`)
  const link = page.getByRole('link', { name: /^#\d+ Quick shot/ }).nth(20)
  await expect(link).toBeAttached()
  await link.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  expect(y).toBeGreaterThan(200)
  // Back at that very moment, from the page itself: a step of the test's own comes too late, with the ticket loaded.
  await page.evaluate((left) => {
    const root = document.documentElement
    addEventListener('scroll', function pulled() {
      if (window.scrollY >= left - 100) return
      removeEventListener('scroll', pulled)
      root.dataset.pulledTo = String(window.scrollY)
      history.back()
    })
  }, y)
  await link.click()
  await expect(page.locator('html')).toHaveAttribute('data-pulled-to', /\d+/)
  await expect(page).toHaveURL(/\/gallery$/)
  await expect(page.getByRole('link', { name: /^#\d+ Quick shot/ }).nth(20)).toBeAttached()
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - y))
    .toBeLessThanOrEqual(2)
})

test('the Daily day picked is still picked after a ticket opened from there and Back', async ({
  page,
  human,
}, info) => {
  const repo = await ownRepo(human, `Daily back ${info.workerIndex}.${info.repeatEachIndex}`)
  const { project } = repo
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Daily back work', status: 'in_progress', branch: 'feat/daily-back' },
    }),
  )
  repo.push('feat/daily-back')
  await look(human, project)

  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA')
  await page.goto(`/projects/${project.id}/daily`)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page).toHaveURL(new RegExp(`date=${yesterday}`))
  // What was pushed today is on today's page alone.
  await expect(page.getByRole('button', { name: /^Pushed today/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Search the board' }).click()
  await page.getByRole('combobox').fill('Daily back work')
  await page
    .getByRole('option', { name: /Daily back work/ })
    .first()
    .click()
  await expect(page).toHaveURL(/\/features\/\d+$/)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`date=${yesterday}`))
})

/**
 * Screenshots for review, written to SHOTS_DIR (a folder outside the repo) when it is set: the filter set,
 * the stale tag and Reset in light and dark, the header at 390 px, and the sidebar's restore on arrival.
 */
test('screenshots of the filter set, the stale tag and Reset in light and dark, at 390 px, and the restore on arrival', async ({
  page,
  project,
  api,
}, testInfo) => {
  const dir = process.env.SHOTS_DIR ?? testInfo.outputPath()
  await seedTickets(api)
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await pickFirstState(page)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(page.getByRole('button', { name: 'Reset filters' }).first()).toBeVisible()
    await page.screenshot({ path: `${dir}/ac15-features-${colorScheme}.png` })
  }

  // The stale case: a tag no live ticket carries, dropped quietly once the list has loaded.
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.goto(`${featuresOf(project.id)}?view=list&tag=Gone`)
    await expect(page).not.toHaveURL(/tag=/)
    await expect(listed(page, 'Bug one')).toBeVisible()
    await page.screenshot({ path: `${dir}/ac15-stale-${colorScheme}.png` })
  }

  // The header at 390 px with a tag, a state and Reset.
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${featuresOf(project.id)}?view=list&tag=Retired&state=waiting`)
  // The bar's: with nothing found, the List's own box offers it too.
  await expect(page.getByRole('button', { name: 'Reset filters' }).first()).toBeVisible()
  await page.screenshot({ path: `${dir}/ac14-features-390.png` })

  // The sidebar's link restores the stored tag on arrival.
  // The stale drop above forgot the tag: pick it again, then the sidebar's link restores it.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`${featuresOf(project.id)}?view=list`)
  await pickTag(page, 'Retired')
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('link', { name: 'Ongoing features' }).first().click()
  await expect(page).toHaveURL(/tag=Retired/)
  await expect(listed(page, 'Plain three')).toHaveCount(0)
  await page.screenshot({ path: `${dir}/ac3-sidebar-restore.png` })
})
