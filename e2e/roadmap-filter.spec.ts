import type { Page } from '@playwright/test'

import { e2eEnv } from './env'
import { expect, ok, seedProject, test } from './fixtures'

/** The Roadmap of a project, at the plain address or with a choice in its query. */
const roadmapOf = (projectId: number, query = '') => `/projects/${projectId}/roadmap${query}`

const filterButton = (page: Page) => page.getByRole('button', { name: 'Filter tickets' })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Filters' })
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search tickets' })
/** A ticket's section on the Roadmap, by its number and title (as the section is named). */
const ticket = (page: Page, id: number, title: string) =>
  page.getByRole('region', { name: `#${id} ${title}` })

/** The choice this browser remembers for the project, as stored (null: none). */
const stored = (page: Page, projectId: number) =>
  page.evaluate((key) => localStorage.getItem(key), `roadmap.filters.${projectId}`)

/** Three tickets on the Roadmap: two being worked, one in review. */
async function seed(api: {
  ticket: (i: { title: string; status?: string; tags?: string[] }) => Promise<{ id: number }>
}) {
  const feed = await api.ticket({ title: 'Import the feed', status: 'in_progress', tags: ['UI'] })
  const review = await api.ticket({ title: 'Feed review', status: 'review', tags: ['UI', 'Roadmap'] })
  const billing = await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  return { feed, review, billing }
}

test('a stage, a tag and a search narrow the rows, and the URL carries them', async ({
  page,
  project,
  api,
}) => {
  const { review, billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()

  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await expect(page).toHaveURL(/stage=review/)
  await panel(page).getByRole('checkbox', { name: 'UI', exact: true }).click()
  await expect(page).toHaveURL(/tag=UI/)
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)

  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
  await expect(page.getByTestId('roadmap')).not.toContainText('Import the feed')
  await expect(page.getByTestId('roadmap')).not.toContainText('Billing export')
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  await expect(page.getByText('Stage: In review')).toBeVisible()
})

test('Back from a ticket and a reload keep the filters and the search', async ({ page, project, api }) => {
  const { review } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)

  await page.getByRole('link', { name: /Feed review/ }).click()
  await expect(page).toHaveURL(/\/features\/\d+/)
  await page.goBack()
  await expect(page).toHaveURL(/stage=review/)
  await expect(page).toHaveURL(/q=feed/)
  await expect(search(page)).toHaveValue('feed')
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(/stage=review/)
  await expect(search(page)).toHaveValue('feed')
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
})

test('a bare visit in a new page takes the stored choice, per project', async ({
  page,
  context,
  project,
  api,
  human,
}) => {
  await seed(api)
  const other = await seedProject(human, `${project.name} other`)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/stage=review/)

  const fresh = await context.newPage()
  await fresh.goto(roadmapOf(project.id))
  await expect(fresh).toHaveURL(/stage=review/)
  await expect(fresh.getByTestId('roadmap')).not.toContainText('Billing export')
  await expect(fresh.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  // Another project starts clean.
  await fresh.goto(roadmapOf(other.id))
  await expect(fresh).not.toHaveURL(/stage=/)
  await fresh.close()
})

test('Reset filters clears the URL, the search and the stored choice', async ({ page, project, api }) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)
  expect(await stored(page, project.id)).toContain('review')

  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page).not.toHaveURL(/stage=|q=/)
  expect(new URL(page.url()).search).toBe('')
  await expect(search(page)).toHaveValue('')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  expect(await stored(page, project.id)).toBeNull()
})

test('Reset within the search debounce leaves no search behind', async ({ page, project, api }) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In progress' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/stage=in_progress/)
  // Typed and reset in one turn of the page: a user's own clicks take longer than the search's 200 ms pause, so
  // this is the only way to have the reset land inside that pause. The text goes in as a typed input event.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search tickets"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, 'feed')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const reset = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Reset filters',
    )
    reset!.click()
  })
  // Past the pause: a send from before the reset would show now.
  await page.waitForTimeout(600)
  await expect(search(page)).toHaveValue('')
  expect(new URL(page.url()).search).toBe('')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('a search that matches nothing says so, and Reset brings the tickets back', async ({
  page,
  project,
  api,
}) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  // A search alone hides them: it is named, and cleared, as on the List.
  await search(page).fill('no such ticket')
  await expect(page.getByText('No tickets match “no such ticket”.')).toBeVisible()

  await page.locator('[data-slot="empty"]').getByRole('button', { name: 'Clear search' }).click()
  await expect(search(page)).toHaveValue('')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('the keyboard alone opens the panel, ticks a box, and Escape closes it with focus back on the button', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id))
  const button = filterButton(page)
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(panel(page)).toBeVisible()

  const inReview = panel(page).getByRole('checkbox', { name: 'In review' })
  await inReview.focus()
  await page.keyboard.press('Space')
  await expect(inReview).toBeChecked()
  await expect(page).toHaveURL(/stage=review/)

  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(button).toBeFocused()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('several chips wrap, and the page does not scroll sideways', async ({ page, project, api }) => {
    await seed(api)
    await page.goto(
      roadmapOf(
        project.id,
        '?stage=review,in_progress&tag=UI,Billing,Roadmap&who=-,enrique&complexity=mid,high&updated=7d&q=feed',
      ),
    )
    await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toBeVisible()
    await expect(page.getByText('Updated: Last 7 days')).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

/** The page errors and console errors a page logs while it is open. */
function watchProblems(page: Page): string[] {
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  return problems
}

test('a Roadmap address with a choice in its query draws without a hydration error', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  const problems = watchProblems(page)
  // Every field of the choice in the address: the stage, tag, assignee, complexity, date and preset chips.
  const queries = [
    '?stage=review',
    '?stage=in_progress',
    '?stage=review&tag=UI',
    '?stage=review,in_progress&tag=UI,Roadmap&who=-&complexity=mid&updated=7d&q=feed',
    '?updated=custom&from=2020-01-01&to=2099-12-31',
    '?show=blocked&tag=UI',
  ]
  for (const query of queries) {
    problems.length = 0
    await page.goto(roadmapOf(project.id, query))
    await expect(page.getByTestId('roadmap').or(page.locator('[data-slot="empty"]'))).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(problems, query).toEqual([])
  }
})

test('a repository in the address names it, and draws without a hydration error', async ({
  page,
  project,
  api,
  human,
}) => {
  await seed(api)
  const { repoPath } = e2eEnv()
  const second = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: project.id, repoPath, name: 'second repo' } }),
  )
  const problems = watchProblems(page)
  await page.goto(roadmapOf(project.id, `?repo=${second.id}`))
  await expect(page.getByText('Repository: second repo')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(problems).toEqual([])
})

test('a tag with a comma keeps its tickets through the address and a reload', async ({
  page,
  project,
  api,
}) => {
  // A tag holding a comma comes only from the API or MCP (the form splits what is typed on commas).
  const pair = await api.ticket({ title: 'Login pair', status: 'in_progress', tags: ['Auth,Board'] })
  await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'Auth,Board' }).click()
  await page.keyboard.press('Escape')
  await expect(ticket(page, pair.id, 'Login pair')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await page.reload()
  await expect(ticket(page, pair.id, 'Login pair')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  await expect(page.getByText('Tag: Auth,Board')).toBeVisible()
})

test('a hand-typed tag in brackets is one tag: its ticket is shown, and the chip says it', async ({
  page,
  project,
  api,
}) => {
  const bracket = await api.ticket({ title: 'Bracket tag', status: 'in_progress', tags: ['[1,2]'] })
  await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  await page.goto(roadmapOf(project.id, '?tag=[1,2]'))
  await expect(ticket(page, bracket.id, 'Bracket tag')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  await expect(page.getByText('Tag: [1,2]')).toBeVisible()
})

test('a repo the project lost stops filtering the Roadmap', async ({ page, project, api, human }) => {
  const { billing } = await seed(api)
  const { repoPath } = e2eEnv()
  const second = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: project.id, repoPath, name: 'second repo' } }),
  )
  await page.goto(roadmapOf(project.id, `?repo=${second.id}`))
  await expect(page.getByText('Repository: second repo')).toBeVisible()
  await expect(page.getByText('No tickets match these filters.')).toBeVisible()

  // The repo is deleted: its tickets fall to the first repo, and the address still names it.
  await ok(human.delete(`/api/repos/${second.id}`))
  await page.reload()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(page.getByText('No tickets match these filters.')).toBeHidden()
  await expect(page.getByText('Repository:')).toBeHidden()
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toBeHidden()
})

test('a number in the address (a tag, the search, a repo id) keeps its filter on a reload', async ({
  page,
  project,
  api,
  human,
}) => {
  const release = await api.ticket({ title: 'Release 2024', status: 'in_progress', tags: ['2024'] })
  await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  const { repoPath } = e2eEnv()
  const second = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: project.id, repoPath, name: 'second repo' } }),
  )
  await page.goto(roadmapOf(project.id, '?tag=2024'))
  await expect(ticket(page, release.id, 'Release 2024')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await page.goto(roadmapOf(project.id, '?q=2024'))
  await expect(search(page)).toHaveValue('2024')
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await page.goto(roadmapOf(project.id, `?repo=${second.id}`))
  await expect(page.getByText('Repository: second repo')).toBeVisible()
})

/** The project request fails: the page has no stages or repos of the project to name a choice by. */
const projectDown = (page: Page, projectId: number) =>
  page.route(`**/api/projects/${projectId}`, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' }),
  )

test('with the project request failing, a repo the address names is a chip that can be removed', async ({
  page,
  project,
  api,
}) => {
  const { billing } = await seed(api)
  await projectDown(page, project.id)
  await page.goto(roadmapOf(project.id, '?repo=987654'))
  await expect(page.getByText('Repository: #987654')).toBeVisible()
  await expect(page.getByText('No tickets match these filters.')).toBeVisible()

  await page.getByRole('button', { name: 'Remove filter: Repository #987654' }).click()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(page.getByText('Repository:')).toBeHidden()
  await expect(page).not.toHaveURL(/repo=/)
})

test('with the project request failing, a stored repo the project lost is a chip too', async ({
  page,
  project,
  api,
}) => {
  const { billing } = await seed(api)
  await projectDown(page, project.id)
  await page.goto(roadmapOf(project.id))
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await page.evaluate(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          show: 'all',
          stage: [],
          tag: [],
          who: [],
          complexity: [],
          repo: [987654],
          updated: 'any',
          from: '',
          to: '',
        }),
      ),
    `roadmap.filters.${project.id}`,
  )
  await page.goto(roadmapOf(project.id))
  await expect(page.getByText('Repository: #987654')).toBeVisible()
  await expect(page.getByText('No tickets match these filters.')).toBeVisible()
})

test('with the project request failing, a Needs review ticket still counts under Needs review and is listed', async ({
  page,
  project,
  api,
}) => {
  const { review } = await seed(api)
  await projectDown(page, project.id)
  await page.goto(roadmapOf(project.id))
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
  await expect(page.getByRole('tab', { name: /Needs review/ })).toContainText('1')
  await page.getByRole('tab', { name: /Needs review/ }).click()
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
  await expect(page.getByText('No ticket is waiting for review.')).toHaveCount(0)
})

test('a ticket assigned "-" is not kept by Unassigned, and both survive a reload', async ({
  page,
  project,
  api,
  human,
}) => {
  const dash = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Dash owner', status: 'in_progress', assignee: '-' },
    }),
  )
  const nobody = await api.ticket({ title: 'Nobody yet', status: 'in_progress' })
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: '-', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(ticket(page, dash.id, 'Dash owner')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: '-', exact: true }).click()
  await panel(page).getByRole('checkbox', { name: 'Unassigned' }).click()
  await page.keyboard.press('Escape')
  await expect(ticket(page, nobody.id, 'Nobody yet')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await page.reload()
  await expect(ticket(page, nobody.id, 'Nobody yet')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
})

test('an assignee with a space at either end, a comma, a percent sign or a dash keeps its tickets through a reload', async ({
  page,
  project,
  api,
  human,
}) => {
  // Two names that differ only at their ends are not told apart by the panel's labels (both read "Ana"), so
  // each name here is distinct once its spaces are trimmed.
  const names = [' Ana', 'Bo ', 'a, b', '100%', '-']
  const owners = await Promise.all(
    names.map((assignee, i) =>
      ok<{ id: number }>(
        human.post(`/api/projects/${project.id}/tickets`, {
          data: { title: `Owner ${i + 1}`, status: 'in_progress', assignee },
        }),
      ),
    ),
  )
  const nobody = await api.ticket({ title: 'Nobody yet', status: 'in_progress' })
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  for (const label of ['Ana', 'Bo', 'a, b', '100%', '-']) {
    await panel(page).getByRole('checkbox', { name: label, exact: true }).click()
  }
  await page.keyboard.press('Escape')
  for (const [i] of names.entries()) {
    await expect(ticket(page, owners[i]!.id, `Owner ${i + 1}`)).toBeVisible()
  }
  await expect(page.getByRole('status', { name: '5 tickets', exact: true })).toBeVisible()
  await expect(ticket(page, nobody.id, 'Nobody yet')).toBeHidden()

  await page.reload()
  await expect(page.getByRole('status', { name: '5 tickets', exact: true })).toBeVisible()
  for (const [i] of names.entries()) {
    await expect(ticket(page, owners[i]!.id, `Owner ${i + 1}`)).toBeVisible()
  }
})

test('a stage in the address shows its name, never its key, while the project loads', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/projects/${project.id}`, async (route) => {
    await held
    await route.continue()
  })
  await page.goto(roadmapOf(project.id, '?stage=in_progress'))
  const chip = page.getByText(/^Stage:/)
  await expect(chip).toBeVisible()
  await expect(chip).not.toContainText('in_progress')

  release()
  await expect(page.getByText('Stage: In progress')).toBeVisible()
})

test('a tag or the search typed in the address as a number keeps its spelling (1.0, 007, 1e3)', async ({
  page,
  project,
  api,
}) => {
  const point = await api.ticket({ title: 'Point release', status: 'in_progress', tags: ['1.0'] })
  const padded = await api.ticket({ title: 'Padded build', status: 'in_progress', tags: ['007'] })
  const exp = await api.ticket({ title: 'Exponent case', status: 'in_progress', tags: ['1e3'] })
  await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  for (const [value, target] of [
    ['1.0', point],
    ['007', padded],
    ['1e3', exp],
  ] as const) {
    // Typed by hand, unquoted: the way the router reads a number.
    await page.goto(roadmapOf(project.id, `?tag=${value}`))
    await expect(page.getByText(`Tag: ${value}`)).toBeVisible()
    await expect(ticket(page, target.id, target.title)).toBeVisible()
    await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  }
  await page.goto(roadmapOf(project.id, '?q=1.0'))
  await expect(search(page)).toHaveValue('1.0')
  await expect(ticket(page, point.id, 'Point release')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
})

test('two assignees whose names differ only in case are two options, and each filters alone', async ({
  page,
  project,
  human,
}) => {
  const upper = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Upper owner', status: 'in_progress', assignee: 'Bob' },
    }),
  )
  const lower = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lower owner', status: 'in_progress', assignee: 'bob' },
    }),
  )
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await expect(panel(page).getByRole('checkbox', { name: 'Bob', exact: true })).toBeVisible()
  await expect(panel(page).getByRole('checkbox', { name: 'bob', exact: true })).toBeVisible()
  await panel(page).getByRole('checkbox', { name: 'Bob', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(ticket(page, upper.id, 'Upper owner')).toBeVisible()
  await expect(ticket(page, lower.id, 'Lower owner')).toBeHidden()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  await expect(page.getByText('Assignee: Bob', { exact: true })).toBeVisible()

  await page.reload()
  await expect(ticket(page, upper.id, 'Upper owner')).toBeVisible()
  await expect(ticket(page, lower.id, 'Lower owner')).toBeHidden()
})

test('removing a chip or Reset by the keyboard leaves focus on a chip or the Filter button, never on the page', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id, '?stage=review&tag=UI'))
  await page.getByRole('button', { name: /^Remove filter: Stage/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Stage: In review')).toBeHidden()
  // The chip after the removed one takes the focus.
  await expect(page.getByRole('button', { name: /^Remove filter: Tag/ })).toBeFocused()
  await page.keyboard.press('Enter')
  // No chip is left, so the focus goes to the Filter button.
  await expect(page.getByRole('button', { name: /^Remove filter:/ })).toHaveCount(0)
  await expect(filterButton(page)).toBeFocused()

  // The last chip of the row: the chip before it takes the focus.
  await page.goto(roadmapOf(project.id, '?stage=review&tag=UI'))
  await page.getByRole('button', { name: /^Remove filter: Tag/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: /^Remove filter: Stage/ })).toBeFocused()

  // The search's clear button empties the search box, and the focus stays in the box.
  await page.goto(roadmapOf(project.id, '?q=feed'))
  await page.getByRole('button', { name: 'Clear search' }).focus()
  await page.keyboard.press('Enter')
  await expect(search(page)).toHaveValue('')
  await expect(search(page)).toBeFocused()

  await page.goto(roadmapOf(project.id, '?stage=review'))
  await page.getByRole('button', { name: 'Reset filters' }).focus()
  await page.keyboard.press('Enter')
  await expect(page).not.toHaveURL(/stage=/)
  await expect(filterButton(page)).toBeFocused()

  await page.goto(roadmapOf(project.id, '?stage=review'))
  await filterButton(page).click()
  await panel(page).getByRole('button', { name: 'Reset filters' }).focus()
  await page.keyboard.press('Enter')
  await expect(page).not.toHaveURL(/stage=/)
  await expect(filterButton(page)).toBeFocused()
})

test('while the roadmap request fails, the page shows the error and no count of tickets', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.route(`**/api/projects/${project.id}/roadmap`, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' }),
  )
  await page.goto(roadmapOf(project.id, '?stage=review'))
  await expect(page.getByText('Could not load this page: down')).toBeVisible()
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toHaveCount(0)
  await expect(page.getByText('Stage: In review')).toBeVisible()
  await expect(page.getByTestId('roadmap')).toHaveCount(0)
})

test('when a refetch of the roadmap fails, the page drops its count and shows the error', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  // The first load gets the tickets; the refetch (every 10 s) fails, as a server that went down would.
  let requests = 0
  await page.route(`**/api/projects/${project.id}/roadmap`, (route) => {
    requests += 1
    return requests === 1
      ? route.continue()
      : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
  })
  await page.goto(roadmapOf(project.id, '?stage=review'))
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()
  // The refetch comes 10 s after the first load: the error shows, and no count of the tickets it had stays behind.
  await expect(page.getByText('down', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /All/ })).not.toContainText(/\d/)
  await expect(page.getByText('Stage: In review')).toBeVisible()
})

test('when a refetch of the roadmap fails, the rows stay on screen and the error shows above them until a refetch works', async ({
  page,
  project,
  api,
}) => {
  const { feed, review, billing } = await seed(api)
  // The first load gets the tickets; the refetches (every 10 s, and a retry after a failure) fail while the outage lasts.
  let down = false
  await page.route(`**/api/projects/${project.id}/roadmap`, (route) =>
    down
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
      : route.continue(),
  )
  await page.goto(roadmapOf(project.id))
  await expect(ticket(page, feed.id, 'Import the feed')).toBeVisible()
  down = true
  const alert = page.getByRole('alert').filter({ hasText: 'down' })
  await expect(alert).toBeVisible({ timeout: 20_000 })
  await expect(ticket(page, feed.id, 'Import the feed')).toBeVisible()
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toHaveCount(0)
  // The next refetch works: the error goes, and the rows are still there.
  down = false
  await expect(alert).toBeHidden({ timeout: 20_000 })
  await expect(ticket(page, feed.id, 'Import the feed')).toBeVisible()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('at 390 px, a refresh error with no break in it wraps: the page does not scroll sideways', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.setViewportSize({ width: 390, height: 844 })
  const long = 'x'.repeat(200)
  let down = false
  await page.route(`**/api/projects/${project.id}/roadmap`, (route) =>
    down
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: long }) })
      : route.continue(),
  )
  await page.goto(roadmapOf(project.id))
  await expect(page.getByTestId('roadmap')).toBeVisible()
  down = true
  await expect(page.getByRole('alert').filter({ hasText: long })).toBeVisible({ timeout: 20_000 })
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).resolves.toBe(true)
})

test('with 8 repositories, the Repository block has a search that narrows its list', async ({
  page,
  project,
  human,
}) => {
  const { repoPath } = e2eEnv()
  // The project's own repo plus seven: eight, past the 7 options a field gets a search for.
  const names = ['billing-api', 'billing-web', 'orders', 'payments', 'search', 'shop', 'tools']
  const repos: { id: number; name: string }[] = []
  for (const name of names) {
    repos.push(
      await ok<{ id: number; name: string }>(
        human.post('/api/repos', { data: { projectId: project.id, repoPath, name } }),
      ),
    )
  }
  const billing = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Billing export', status: 'in_progress', repoId: repos[0]!.id },
    }),
  )
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  const repoSearch = panel(page).getByRole('searchbox', { name: 'Search repositories' })
  await expect(repoSearch).toBeVisible()
  await repoSearch.fill('billing')
  await expect(panel(page).getByRole('checkbox', { name: 'billing-api', exact: true })).toBeVisible()
  await expect(panel(page).getByRole('checkbox', { name: 'billing-web', exact: true })).toBeVisible()
  await expect(panel(page).getByRole('checkbox', { name: 'orders', exact: true })).toBeHidden()
  await panel(page).getByRole('checkbox', { name: 'billing-api', exact: true }).click()
  await expect(page.getByText('Repository: billing-api')).toBeVisible()
  // A picked repo stays listed, so it can be taken off whatever the search says.
  await repoSearch.fill('orders')
  await expect(panel(page).getByRole('checkbox', { name: 'billing-api', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('a double click on a chip removes that filter once, and the chip after it stays', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id, '?stage=review&tag=UI'))
  // The first click removes Stage; the chip row reflows, and the second click lands on the Tag chip's remove.
  await page.getByRole('button', { name: /^Remove filter: Stage/ }).dblclick()
  await expect(page).toHaveURL(/\?tag=UI$/)
  await expect(page.getByText('Stage: In review')).toBeHidden()
  await expect(page.getByText('Tag: UI')).toBeVisible()
})

test('a single click and an Enter key press each remove one chip', async ({ page, project, api }) => {
  await seed(api)
  await page.goto(roadmapOf(project.id, '?stage=review&tag=UI'))
  await page.getByRole('button', { name: /^Remove filter: Stage/ }).click()
  await expect(page.getByText('Stage: In review')).toBeHidden()
  await expect(page.getByText('Tag: UI')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Tag: UI')).toBeHidden()
  await expect(page).not.toHaveURL(/tag=/)
})

test('a double click on Reset, the search clear or a chip Reset does its thing once', async ({
  page,
  project,
  api,
}) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id, '?stage=review&tag=UI&q=feed'))
  await page.getByRole('button', { name: 'Clear search' }).dblclick()
  await expect(search(page)).toHaveValue('')
  await expect(page.getByText('Stage: In review')).toBeVisible()
  await expect(page.getByText('Tag: UI')).toBeVisible()

  await page.getByRole('button', { name: 'Reset filters' }).first().dblclick()
  await expect(page).toHaveURL(/roadmap$/)
  await expect(page.getByText('Stage: In review')).toHaveCount(0)
  // The second click lands where the chips were: it does not open the Filter panel either.
  await expect(panel(page)).toBeHidden()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('the Filter panel shows no count while the refetch fails, and its boxes still work', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  // The first load gets the tickets; the refetch (every 10 s) fails, as a server that went down would.
  let requests = 0
  await page.route(`**/api/projects/${project.id}/roadmap`, (route) => {
    requests += 1
    return requests === 1
      ? route.continue()
      : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
  })
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  const stageBlock = panel(page).getByRole('group', { name: 'Stage', exact: true })
  const tagBlock = panel(page).getByRole('group', { name: 'Tag', exact: true })
  await expect(stageBlock).toContainText('2')
  await expect(page.getByText('down', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(stageBlock).not.toContainText(/\d/)
  await expect(tagBlock).not.toContainText(/\d/)
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await expect(page).toHaveURL(/stage=review/)
})

test('a double click on a tag box in the panel ends with that box unticked, and no other tag ticked', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  // Tags are listed by how many tickets carry them (UI, then Billing, then Roadmap). A ticked tag moves to the front,
  // so the second click of a double click on Roadmap must not land on Billing. Two toggles: the box ends as it looks.
  const roadmapBox = panel(page).getByRole('checkbox', { name: 'Roadmap', exact: true })
  await roadmapBox.dblclick()
  await expect(roadmapBox).not.toBeChecked()
  await expect(panel(page).getByRole('checkbox', { name: 'Billing', exact: true })).not.toBeChecked()
  await expect(page).not.toHaveURL(/tag=/)
  // One click ticks that tag alone.
  await roadmapBox.click()
  await expect(page).toHaveURL(/tag=Roadmap$/)
  await expect(page.getByText('Tag: Roadmap')).toBeVisible()
})

test('a tag list keeps its order while the panel is open, so a double click ticks the box it started on', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  const tagBlock = panel(page).getByRole('group', { name: 'Tag', exact: true })
  const billingRow = panel(page).getByRole('checkbox', { name: 'Billing', exact: true }).locator('..')
  // Most used first: UI (2 tickets), then Billing and Roadmap (1 each, by name).
  await expect(tagBlock.getByRole('checkbox').nth(0)).toHaveAccessibleName('UI')
  const uiBox = tagBlock.getByRole('checkbox', { name: 'UI', exact: true })
  const at = await uiBox.boundingBox()
  if (!at) throw new Error('the UI box has no place on the page')
  const x = at.x + at.width / 2
  const y = at.y + at.height / 2

  // The first click of a double click ticks UI.
  await page.mouse.click(x, y)
  await expect(uiBox).toBeChecked()

  // While the panel stays open, another ticket's tag changes: Billing now has more tickets than UI. The next
  // refetch (every 10 s) re-counts the tags, so the Billing box should move up if the order were not kept.
  await api.ticket({ title: 'Invoice retry', status: 'in_progress', tags: ['Billing'] })
  await api.ticket({ title: 'Invoice sync', status: 'in_progress', tags: ['Billing'] })
  await expect(billingRow).toContainText('3', { timeout: 20_000 })
  await expect(tagBlock.getByRole('checkbox').nth(0)).toHaveAccessibleName('UI')
  await expect(tagBlock.getByRole('checkbox').nth(1)).toHaveAccessibleName('Billing')
  await expect(tagBlock.getByRole('checkbox').nth(2)).toHaveAccessibleName('Roadmap')

  // The second click of the double click lands on the same spot: it unticks UI, and no other tag.
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await expect(uiBox).not.toBeChecked()
  await expect(panel(page).getByRole('checkbox', { name: 'Billing', exact: true })).not.toBeChecked()
  await expect(page).not.toHaveURL(/tag=/)
})

test('a search typed as a JSON object or array is no search: the Roadmap stays whole, as the features page reads it', async ({
  page,
  project,
  api,
}) => {
  // The search reads such a value as no value (never as the text "[object Object]" or "1,2"), in the address and in
  // the search box alike.
  const { feed, review, billing } = await seed(api)
  const showsAll = async () => {
    await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
    await expect(ticket(page, feed.id, 'Import the feed')).toBeVisible()
    await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
    await expect(page.getByText('No tickets match these filters.')).toHaveCount(0)
  }
  for (const q of ['%7B%22a%22%3A1%7D', '%5B1%2C2%5D']) {
    await page.goto(roadmapOf(project.id, `?q=${q}`))
    await showsAll()
  }
  await page.goto(roadmapOf(project.id))
  await search(page).fill('{"a":1}')
  await expect(search(page)).toHaveValue('{"a":1}')
  // The search sends the text once the typing pauses (200 ms): wait past that, then the list must still be whole.
  await page.waitForTimeout(600)
  await expect(page).not.toHaveURL(/q=/)
  await showsAll()
})

test('a JSON-shaped search typed over an active search keeps the text in the box and the whole list, and a link to that search sets the box again', async ({
  page,
  project,
  api,
}) => {
  const { feed, review, billing } = await seed(api)
  await page.goto(roadmapOf(project.id, '?q=feed'))
  await expect(search(page)).toHaveValue('feed')
  await expect(ticket(page, billing.id, 'Billing export')).toHaveCount(0)
  await search(page).fill('{"a":1}')
  await expect(search(page)).toHaveValue('{"a":1}')
  // The text is sent once the typing pauses (200 ms): wait past that, then the box must still hold what was typed.
  await page.waitForTimeout(600)
  await expect(search(page)).toHaveValue('{"a":1}')
  await expect(page.getByText('No tickets match these filters.')).toHaveCount(0)
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(ticket(page, feed.id, 'Import the feed')).toBeVisible()
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()

  await page.goto(roadmapOf(project.id, '?q=feed'))
  await expect(search(page)).toHaveValue('feed')
  await expect(ticket(page, billing.id, 'Billing export')).toHaveCount(0)
})

test('a repeated tag is no tag filter on the Roadmap, and a single tag with a space reads as typed', async ({
  page,
  project,
  api,
}) => {
  const newUi = await api.ticket({ title: 'New UI work', status: 'in_progress', tags: ['new ui'] })
  const plain = await api.ticket({ title: 'Plain x work', status: 'in_progress', tags: ['x'] })
  const bracket = await api.ticket({ title: 'Bracket tag', status: 'in_progress', tags: ['[1,2]'] })
  const billing = await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })

  // Repeated, the tag is the router's array, which the page reads as no tag: every ticket shows, and no chip.
  await page.goto(roadmapOf(project.id, '?tag=new%20ui&tag=x'))
  await expect(ticket(page, newUi.id, 'New UI work')).toBeVisible()
  await expect(ticket(page, plain.id, 'Plain x work')).toBeVisible()
  await expect(ticket(page, bracket.id, 'Bracket tag')).toBeVisible()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toHaveCount(0)
  await expect(page.getByText(/^Tag:/)).toHaveCount(0)

  await page.goto(roadmapOf(project.id, '?tag=new%20ui'))
  await expect(ticket(page, newUi.id, 'New UI work')).toBeVisible()
  await expect(page.getByRole('status', { name: '1 ticket', exact: true })).toBeVisible()

  await page.goto(roadmapOf(project.id, '?tag=[1,2]&tag=x'))
  await expect(ticket(page, bracket.id, 'Bracket tag')).toBeVisible()
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  await expect(page.getByRole('status', { name: /^\d+ tickets?$/ })).toHaveCount(0)
})
