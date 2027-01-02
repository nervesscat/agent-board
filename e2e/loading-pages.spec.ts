import { localDate } from '#/lib/format'
import { expect, ok, test } from './fixtures'
import { delayApi, warm, watchLoading } from './loading'

const status = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('status', { name, exact: true })

test('the Team page draws its heading at once, then the agents replace the placeholder', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post(`/api/projects/${project.id}/agents`, {
      data: { name: 'loader', instructions: 'Loads.', delegation: '', reportTemplate: '' },
    }),
  )
  await delayApi(page, new RegExp(`^/api/projects/${project.id}$`))
  await page.goto(`/projects/${project.id}/agents`)

  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New agent' })).toBeVisible()
  await expect(status(page, 'Loading agents…')).toBeVisible()
  await expect(page.getByText('No agents yet')).toHaveCount(0)

  await expect(page.getByRole('button', { name: 'Remove loader' })).toBeVisible()
  await expect(status(page, 'Loading agents…')).toHaveCount(0)
})

test('the Team page shows the tickets reserved for an agent once the tickets are known', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post(`/api/projects/${project.id}/agents`, {
      data: { name: 'loader', instructions: 'Loads.', delegation: '', reportTemplate: '' },
    }),
  )
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Held for it', assignee: 'loader' } }),
  )
  await delayApi(page, new RegExp(`^/api/projects/${project.id}/tickets`))
  await page.goto(`/projects/${project.id}/agents`)

  await expect(page.getByRole('button', { name: 'Remove loader' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Held for it/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Held for it/ })).toBeVisible()
})

test('a fast load of the Team page and of a ticket opened by a link draws no placeholder', async ({
  page,
  project,
  api,
}) => {
  const ticket = await api.ticket({ title: 'Fast ticket' })
  await warm(page, `/projects/${project.id}/agents`, `/projects/${project.id}/features/${ticket.id}`)
  const watch = await watchLoading(page)

  await page.goto(`/projects/${project.id}/agents`)
  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New agent' })).toBeVisible()
  await expect(page.getByText('No agents yet')).toBeVisible()
  expect(await watch.seen()).toEqual([])

  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page.getByRole('heading', { name: /Fast ticket/ })).toBeVisible()
  // The ticket itself answers at once, so its page skeleton never shows. Parts that load on their own
  // (the work timeline, the runs) may legitimately pass 150 ms on a loaded machine and show theirs.
  expect((await watch.seen()).filter((n) => n === 'Loading ticket…')).toEqual([])
})

test('a ticket opened by a link shows a skeleton, then the ticket', async ({ page, project, api }) => {
  const ticket = await api.ticket({ title: 'Cold link ticket' })
  await delayApi(page, new RegExp(`^/api/tickets/${ticket.id}$`))
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)

  await expect(status(page, 'Loading ticket…')).toBeVisible()
  await expect(page.getByText('Cold link ticket')).toHaveCount(0)

  await expect(page.getByRole('heading', { name: /Cold link ticket/ })).toBeVisible()
  await expect(status(page, 'Loading ticket…')).toHaveCount(0)
})

test('an unknown ticket opened by a link shows its error, not a skeleton for good', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features/99999999`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This ticket does not exist')
  await expect(status(page, 'Loading ticket…')).toHaveCount(0)
})

test('the Instructions page draws its heading at once, and its history says nothing until it is read', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.put(`/api/projects/${project.id}/instructions`, { data: { instructions: 'Run the checks.' } }),
  )
  await delayApi(page, new RegExp(`^/api/projects/${project.id}(/instructions/changes)?$`))
  await page.goto(`/projects/${project.id}/instructions`)

  await expect(page.getByRole('heading', { name: 'Instructions', exact: true })).toBeVisible()
  await expect(status(page, 'Loading instructions…')).toBeVisible()
  await expect(page.getByText('No instructions yet')).toHaveCount(0)
  // The history stands under the text and comes with it: first on an empty page, it was pushed down by the text.
  await expect(page.getByRole('heading', { name: /^Instructions history/ })).toHaveCount(0)

  await expect(page.getByText('Run the checks.')).toBeVisible()
  await expect(status(page, 'Loading instructions…')).toHaveCount(0)
  await expect(page.getByRole('listitem', { name: /^Change by/ })).toBeVisible()
  await expect(status(page, 'Loading instructions history…')).toHaveCount(0)

  // Slower than the text, it says under it that it is on its way.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await delayApi(page, new RegExp(`^/api/projects/${project.id}/instructions/changes$`))
  await page.reload()
  await expect(page.getByText('Run the checks.')).toBeVisible()
  await expect(status(page, 'Loading instructions history…')).toBeVisible()
  await expect(page.getByRole('listitem', { name: /^Change by/ })).toBeVisible()
})

test('the Daily page draws its heading at once, and each card its own placeholder', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await ok(
    human.post(`/api/projects/${project.id}/reports`, { data: { period: localDate(), body: 'Shipped it.' } }),
  )
  await delayApi(page, /^\/api\/(daily|projects\/\d+\/(report-settings|reports|pushed-today))/)
  await page.goto(`/projects/${project.id}/daily`)

  await expect(page.getByRole('heading', { name: 'Daily', exact: true })).toBeVisible()
  await expect(status(page, 'Loading report…').first()).toBeVisible()
  await expect(status(page, 'Loading activity…')).toBeVisible()
  await expect(status(page, 'Loading calendar…')).toBeVisible()
  await expect(page.getByText(/^Nothing happened on/)).toHaveCount(0)
  await expect(page.getByText('Nothing pushed today')).toHaveCount(0)
  await expect(page.getByText(/No report is asked for|No report for/)).toHaveCount(0)

  const card = page.getByRole('region', { name: 'Report', exact: true })
  await expect(card).toContainText('Shipped it.')
  await expect(status(page, 'Loading report…')).toHaveCount(0)
  await expect(status(page, 'Loading activity…')).toHaveCount(0)
})

test('going to another day keeps the day on show, dimmed, until the new one arrives', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await ok(
    human.post(`/api/projects/${project.id}/reports`, { data: { period: localDate(), body: 'Shipped it.' } }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  const card = page.getByRole('region', { name: 'Report', exact: true })
  await expect(card).toContainText('Shipped it.')

  await delayApi(page, /^\/api\/(daily|projects\/\d+\/reports\?)/)
  await page.getByRole('button', { name: 'Previous day' }).click()

  await expect(card).toHaveAttribute('aria-busy', 'true')
  await expect(card).toContainText('Shipped it.')
  await expect(status(page, 'Loading report…')).toHaveCount(0)

  await expect(card).not.toHaveAttribute('aria-busy', 'true')
  await expect(card).not.toContainText('Shipped it.')
})

test('going to another day from an empty one does not say the new day is empty while it loads', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByText(/^Nothing happened on/)).toBeVisible()
  await expect(page.getByText(/^No report is asked for on/)).toBeVisible()

  await delayApi(page, /^\/api\/(daily|projects\/\d+\/reports\?)/)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(status(page, 'Loading activity…')).toBeVisible()
  await expect(status(page, 'Loading report…')).toBeVisible()
  await expect(page.getByText(/^Nothing happened on/)).toHaveCount(0)
  await expect(page.getByText(/^No report is asked for on/)).toHaveCount(0)
  await expect(page.getByText(/^Nothing happened on/)).toBeVisible()
  await expect(page.getByText(/^No report is asked for on/)).toBeVisible()
})

/** Answers every matching request with a 500 after a short wait, so the placeholder is seen before the failure. */
async function failApi(page: import('@playwright/test').Page, match: RegExp) {
  await page.route(
    (url) => url.pathname.startsWith('/api/') && match.test(url.pathname + url.search),
    async (route) => {
      await new Promise((r) => setTimeout(r, 400))
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
    },
  )
}

test('a Daily read that fails leaves no loading status behind', async ({ page, project, human }) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await failApi(page, /^\/api\/(daily|projects\/\d+\/(report-settings|reports|pushed-today))/)
  await page.goto(`/projects/${project.id}/daily`)
  await expect(page.getByRole('heading', { name: 'Daily', exact: true })).toBeVisible()
  await expect(status(page, 'Loading activity…')).toBeVisible()
  await expect(page.locator('[role=status][aria-busy]')).toHaveCount(0, { timeout: 10_000 })
})

test('a Team and an Instructions read that fail leave no loading status behind', async ({
  page,
  project,
}) => {
  await failApi(page, new RegExp(`^/api/projects/${project.id}$`))
  for (const [path, label] of [
    ['agents', 'Loading agents…'],
    ['instructions', 'Loading instructions…'],
  ]) {
    await page.goto(`/projects/${project.id}/${path}`)
    await expect(status(page, label!)).toBeVisible()
    await expect(page.locator('[role=status][aria-busy]')).toHaveCount(0, { timeout: 10_000 })
  }
})

for (const { name, at, slow } of [
  { name: 'Workflow', at: 'workflow', slow: /\/workflow/ },
  { name: 'PR queue', at: 'prs', slow: /prs/ },
])
  test(`the ${name} page has its name at once, and says that the rest is on its way`, async ({
    page,
    project,
  }) => {
    await delayApi(page, slow)
    await page.goto(`/projects/${project.id}/${at}`)
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page, 'Loading…')).toBeVisible()
    await expect(status(page, 'Loading…')).toHaveCount(0)
  })

test("a project's settings say that they are on their way, and that they cannot be read", async ({
  page,
  project,
}) => {
  const read = new RegExp(`^/api/projects/${project.id}$`)
  await delayApi(page, read)
  await page.goto(`/settings?tab=project&project=${project.id}`)
  await expect(status(page, 'Loading…')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Default phases' })).toBeVisible()

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.route(
    (url) => read.test(url.pathname),
    (route) => route.fulfill({ status: 500, json: { error: 'database is locked' } }),
  )
  await page.reload()
  await expect(page.getByRole('main').getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 30_000 })
})
