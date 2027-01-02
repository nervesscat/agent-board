import type { Locator, Page } from '@playwright/test'

import type { ProjectSummary, TicketFull } from '#/lib/api'
import type { ChartView } from '#/server/decisionCharts'
import { expect, ok, test } from './fixtures'

const BOXES = [
  'Open a report',
  'Press Export',
  { title: 'Is it right?', no: 'Change it' },
  'The file is there',
]

const windowOf = (page: Page) => page.getByTestId('decision-chart')
/** The chart as a screen reader goes through it: an ordered list. */
const list = (page: Page) => windowOf(page).getByRole('list', { name: 'Decision chart' })
const box = (page: Page, name: string) => list(page).getByRole('button', { name, exact: false })
/** The boxes' titles in order, without the "Start:" and "End:" a screen reader hears before the first and the last. */
const titles = async (page: Page) =>
  (await list(page).locator('[data-box]').allInnerTexts()).map((text) => text.split('\n').at(-1))
const typed = async (page: Page, field: Locator, text: string) => {
  await expect(field).toBeFocused()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

test('a chart is read, changed by hand, approved with its UI draft, and asks again after a change', async ({
  page,
  project,
  human,
  agent,
  baseURL,
}) => {
  const t = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Export a report' } }),
  )
  const url = `/api/tickets/${t.id}`
  const read = async () => (await ok<{ chart: ChartView }>(human.get(`${url}/chart`))).chart
  await ok(agent.put(`${url}/chart`, { data: { boxes: BOXES } }))

  // Needs you leads to the window, open on the ticket.
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('link', { name: 'Read the decision chart. Its UI draft is not ready yet.' }).click()
  await expect(windowOf(page)).toBeVisible()
  await expect(list(page).getByRole('listitem')).toHaveCount(4)
  const approve = windowOf(page).getByRole('button', { name: 'Approve', exact: true })
  await expect(approve).toBeDisabled()
  await expect(windowOf(page).getByText('No UI draft yet')).toBeVisible()

  // By hand, with the keyboard alone: a new name, a box below it, one place up.
  await box(page, 'Press Export').focus()
  await page.keyboard.press('Enter')
  await typed(page, windowOf(page).getByRole('textbox', { name: 'Title of the box' }), 'Click Export')
  await expect(box(page, 'Click Export')).toBeFocused()
  await windowOf(page).getByRole('button', { name: 'Add a box below' }).click()
  await typed(page, windowOf(page).getByRole('textbox', { name: 'Title of the box' }), 'Pick the dates')
  await windowOf(page).getByRole('button', { name: 'Move up' }).click()
  await expect
    .poll(async () => (await read()).boxes.map((b) => b.title))
    .toEqual(['Open a report', 'Pick the dates', 'Click Export', 'Is it right?', 'The file is there'])
  // Undo takes back the move alone.
  await windowOf(page).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect
    .poll(() => titles(page))
    .toEqual([
      'Open a report',
      'Click Export',
      'Pick the dates',
      'Is it right?',
      'Change it',
      'The file is there',
    ])
  // A box is dropped before it has a name: nothing of it is saved.
  await box(page, 'Open a report').click()
  await page.keyboard.press('Escape')
  await box(page, 'Open a report').click()
  await windowOf(page).getByRole('button', { name: 'Add a box below' }).click()
  await page.keyboard.press('Escape')
  await expect(windowOf(page).getByRole('textbox')).toHaveCount(0)
  await expect(windowOf(page)).toBeVisible()
  expect((await read()).boxes).toHaveLength(5)

  // The UI draft: being made, then ready with its link, then both are approved.
  await ok(agent.post(`${url}/ui-draft/start`))
  await expect(windowOf(page).getByText('UI draft is being made')).toBeVisible({ timeout: 15_000 })
  await ok(agent.post(`${url}/workspaces`, { data: { name: 'wt', previewUrl: baseURL } }))
  const { version } = await read()
  await ok(agent.put(`${url}/ui-draft`, { data: { state: 'ready', version, page: '/projects?draft=1' } }))
  await expect(windowOf(page).getByRole('link', { name: 'Open' })).toHaveAttribute(
    'href',
    `${baseURL}/projects?draft=1`,
    { timeout: 15_000 },
  )
  await approve.click()
  // The board starts no agent by itself in this project, and the window does not claim that one builds it.
  await expect(windowOf(page).getByText('Approved. It waits for an agent.')).toBeVisible()
  expect((await read()).approval.state).toBe('approved')
  const needs = await ok<{ projects: ProjectSummary[] }>(human.get(`/api/summary?projectId=${project.id}`))
  expect(needs.projects[0]!.needsYou.charts).toEqual([])

  // Any change asks again.
  await box(page, 'The file is there').click()
  await typed(page, windowOf(page).getByRole('textbox', { name: 'Title of the box' }), 'The PDF is there')
  await expect(windowOf(page).getByText('Changed since you approved it')).toBeVisible()
  await expect(windowOf(page).getByText('Made before the last change of the chart')).toBeVisible()
  await expect(approve).toBeEnabled()

  // The address holds the window: a reload keeps it, closing it leaves the ticket.
  await page.reload()
  await expect(box(page, 'The PDF is there')).toBeVisible()
  await windowOf(page).getByRole('button', { name: 'Close' }).click()
  await expect(windowOf(page)).toBeHidden()
  await expect(page).not.toHaveURL(/decision-chart/)
  await expect(page.getByRole('button', { name: /Decision chart.*waits for your approval/ })).toBeVisible()
})

test('what an agent changes is marked, and two new names for one box lose neither', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Export a report' } }),
  )
  const url = `/api/tickets/${t.id}/chart`
  await ok(agent.put(url, { data: { boxes: BOXES, screen: false } }))
  const first = (await ok<{ chart: ChartView }>(human.get(url))).chart
  const boxes = first.boxes.map((b) => ({
    id: b.id,
    title: b.title,
    no: b.no && { id: b.no.id, title: b.no.title },
  }))

  // The person looks at it once, and closes it: what changes from then on is marked.
  await page.goto(`/projects/${project.id}/features/${t.id}#decision-chart`)
  await expect(list(page).getByRole('listitem')).toHaveCount(4)
  await windowOf(page).getByRole('button', { name: 'Close' }).click()
  boxes[1]!.title = 'Press Save'
  await ok(agent.put(url, { data: { version: 1, boxes } }))
  await page.getByRole('button', { name: /^Decision chart/ }).click()
  await expect(box(page, 'Press Save')).toHaveAccessibleName(/Changed\. By .*It was “Press Export”/)
  // A ticket that changes no screen: the chart alone is approved.
  await expect(windowOf(page).getByText('No UI draft', { exact: true })).toBeVisible()
  await expect(windowOf(page).getByRole('button', { name: 'Approve', exact: true })).toBeEnabled()

  // While the person types, the agent names the same box again.
  await box(page, 'Press Save').click()
  const field = windowOf(page).getByRole('textbox', { name: 'Title of the box' })
  await expect(field).toBeFocused()
  await field.fill('Press Download')
  boxes[1]!.title = 'Press Send'
  await ok(agent.put(url, { data: { version: 2, boxes } }))
  await page.keyboard.press('Enter')
  await expect(windowOf(page).getByRole('alert')).toContainText('renamed it to “Press Send” meanwhile')
  await expect(field).toHaveValue('Press Download')
  await field.press('Enter')
  await expect
    .poll(async () => (await ok<{ chart: ChartView }>(human.get(url))).chart.boxes[1]!.title)
    .toBe('Press Download')
  // Closed: what was marked has been looked at.
  await windowOf(page).getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: /^Decision chart/ }).click()
  await expect(list(page).getByText('Changed', { exact: true })).toHaveCount(0)
})

test('a ticket without a chart offers one, on a phone too', async ({ page, project, human, agent }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const t = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Fix a typo' } }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('button', { name: 'Decision chart' }).click()
  await windowOf(page).getByRole('button', { name: 'Have it drawn' }).click()
  await expect(windowOf(page).getByText('It waits for an agent to draw it.')).toBeVisible()
  await expect(windowOf(page).getByRole('link', { name: 'turn on Resume' })).toHaveAttribute('href', /resume/)
  // The agent answers with it, and the window follows by itself, inside the phone's width.
  await ok(agent.put(`/api/tickets/${t.id}/chart`, { data: { boxes: BOXES } }))
  await expect(list(page).getByRole('listitem')).toHaveCount(4, { timeout: 15_000 })
  const wide = await windowOf(page).evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(wide).toBeLessThanOrEqual(0)

  // Or by hand.
  const own = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Fix another' } }),
  )
  await page.goto(`/projects/${project.id}/features/${own.id}#decision-chart`)
  await windowOf(page).getByRole('button', { name: 'Draw it yourself' }).click()
  await expect(list(page).getByRole('listitem')).toHaveCount(2)
  expect((await ok<{ chart: ChartView }>(human.get(`/api/tickets/${own.id}/chart`))).chart.version).toBe(1)
})

test('the window never puts back a name someone changed, nor drops one that could not be saved', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Export a report' } }),
  )
  const url = `/api/tickets/${t.id}/chart`
  await ok(agent.put(url, { data: { boxes: BOXES, screen: false } }))
  const read = async () => (await ok<{ chart: ChartView }>(human.get(url))).chart
  const boxes = (await read()).boxes.map((b) => ({
    id: b.id,
    title: b.title,
    no: b.no && { id: b.no.id, title: b.no.title },
  }))
  await page.goto(`/projects/${project.id}/features/${t.id}#decision-chart`)
  const field = windowOf(page).getByRole('textbox', { name: 'Title of the box' })

  // The box is only open, and nothing is typed, when the agent names it again and the page reads that.
  await box(page, 'Press Export').click()
  await expect(field).toBeFocused()
  boxes[1]!.title = 'Press Save'
  const reread = page.waitForResponse(
    async (r) => r.url().includes(`/api/tickets/${t.id}`) && (await r.text()).includes('Press Save'),
  )
  await ok(agent.put(url, { data: { version: 1, boxes } }))
  await reread
  await windowOf(page).getByRole('heading', { name: 'Decision chart' }).click()
  await expect(box(page, 'Press Save')).toBeVisible()
  expect((await read()).boxes[1]!.title).toBe('Press Save')

  // A new box whose save fails keeps its name in its field, and Enter saves it.
  await page.route(`**${url}`, (route) => route.fulfill({ status: 500, json: { error: 'no' } }))
  await box(page, 'Open a report').click()
  await windowOf(page).getByRole('button', { name: 'Add a box below' }).click()
  await typed(page, field, 'Pick the dates')
  await expect(windowOf(page).getByRole('alert')).toContainText('Not saved')
  await expect(field).toHaveValue('Pick the dates')
  await page.unroute(`**${url}`)
  await field.press('Enter')
  await expect.poll(async () => (await read()).boxes[1]!.title).toBe('Pick the dates')

  // Taking a box out leaves the keyboard on the one after it.
  await expect(box(page, 'Pick the dates')).toBeFocused()
  await windowOf(page).getByRole('button', { name: 'Remove', exact: true }).press('Enter')
  await expect(box(page, 'Press Save')).toBeFocused()
  await expect.poll(async () => (await read()).boxes.length).toBe(4)
})

test('a build that could not start after Approve is started again with nobody on the ticket', async ({
  page,
  project,
  human,
  agent,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}`, {
      data: { repoPath: process.cwd(), resumeCommand: `"${process.execPath}" -e "process.exit(3)"` },
    }),
  )
  const t = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Export a report' } }),
  )
  const url = `/api/tickets/${t.id}`
  await ok(agent.put(`${url}/chart`, { data: { boxes: BOXES, screen: false } }))
  await ok(human.put(`${url}/chart/approval`, { data: { approved: true, version: 1, draftAt: null } }))
  const runs = async () =>
    await ok<{ current: { id: number; state: string } | null }>(human.get(`${url}/resume`))
  await expect.poll(async () => (await runs()).current?.state).toBe('failed')
  const first = (await runs()).current!.id

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('region', { name: 'Resume' }).getByRole('button', { name: 'Retry' }).click()
  await expect.poll(async () => (await runs()).current!.id).toBeGreaterThan(first)
})
