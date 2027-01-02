import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'
import { age, create, errorsOn, record, stalledTicket } from './workTimeline'

/**
 * The Roadmap has no agent-work UI: no work-state line with per-agent detail, no work timeline chart,
 * no worked/waited/on-you summary and no project work summary, stats or time-axis chooser. What remains
 * is the ticket and lane list with stage, assignee, tasks, progress and filters, whose tabs count what they show.
 */

/** The lines that count what the tabs count already: not a ticket's own row, which says how many lanes it has. */
const counts = (page: Page) =>
  page
    .getByText(/^\d+ (tickets?|lanes?|blocked|in review)$/)
    .and(page.locator(':not([data-testid="roadmap"] *)'))

test('a Roadmap row shows no work-state line, work timeline or summary, and the page requests no project work', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  const t = await create(human, project, {
    title: 'Ship the importer',
    status: 'in_progress',
    tasks: [{ text: 'Implementation', subtasks: ['Parse', 'Store'] }, 'Pushed'],
  })
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { assignee: 'builder' } }))
  await create(human, project, {
    title: 'Importer docs',
    status: 'blocked',
    parentId: t.id,
    tasks: ['Write'],
  })
  // Events that would have drawn a bar, a worked/waited summary, a no-word line and its per-agent detail.
  await record(agent, project, t.id, { kind: 'wait_start', reason: 'lock', note: 'test lock' })
  await record(agent, project, t.id, { kind: 'wait_end' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })
  await record(agent, project, t.id, { kind: 'span_end' })
  age(t.id, 40)
  // One of its four tasks and subtasks done: 1/4, as its card and its page count them.
  const own = await ok<{ tasks: { id: number; text: string }[] }>(human.get(`/api/tickets/${t.id}`))
  await ok(
    agent.patch(`/api/tasks/${own.tasks.find((x) => x.text === 'Parse')!.id}`, { data: { done: true } }),
  )

  const workRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes(`/api/projects/${project.id}/work`)) workRequests.push(request.url())
  })
  await page.goto(`/projects/${project.id}/roadmap`)
  const roadmap = page.getByTestId('roadmap')
  const ticket = roadmap.getByRole('region', { name: `#${t.id} Ship the importer` })
  await expect(ticket).toBeVisible()

  // What remains on the row: title, assignee, stage badge, tasks track, progress and the lane.
  await expect(ticket).toContainText('Ship the importer')
  await expect(ticket).toContainText('builder')
  await expect(ticket).toContainText('In progress')
  await expect(ticket.locator('li[data-state="done"]', { hasText: 'Parse' })).toBeVisible()
  await expect(ticket.locator('li[data-state="now"]', { hasText: 'Store' })).toBeVisible()
  await expect(ticket.locator('li[data-state="next"]', { hasText: 'Pushed' })).toBeVisible()
  await expect(ticket.getByText('1/4')).toBeVisible()
  await expect(ticket).toContainText('Importer docs')
  await expect(ticket).toContainText('Blocked')

  // The filters remain, each with its count, and nothing counts the same again.
  await expect(page.getByRole('tab', { name: /^All\s*1$/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Blocked\s*1$/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Needs review\s*0$/ })).toBeVisible()
  await expect(counts(page)).toHaveCount(0)

  // No agent-work UI anywhere on the page.
  await expect(roadmap.getByTestId('work-line')).toHaveCount(0)
  await expect(roadmap.getByTestId('work-timeline')).toHaveCount(0)
  await expect(roadmap.getByTestId('work-summary')).toHaveCount(0)
  await expect(roadmap.getByRole('group', { name: 'Work timeline' })).toHaveCount(0)
  await expect(page.getByText('Project work, every ticket and lane:')).toHaveCount(0)
  await expect(page.getByText('Time axis, every row:')).toHaveCount(0)
  await expect(page.getByText(/Worked .* · Waited .* · On you/)).toHaveCount(0)
  for (const name of ['Today', '24 h', '7 d', 'Fit all rows'])
    await expect(page.getByRole('tab', { name })).toHaveCount(0)
  await expect(page.getByText(/to now$/)).toHaveCount(0)
  expect(workRequests).toEqual([])
  expect(errors).toEqual([])
})

test('a stalled ticket keeps its Roadmap row without the work-state line or the no-word stat', async ({
  page,
  project,
  human,
  agent,
}) => {
  const { t } = await stalledTicket(human, agent, project)
  await page.goto(`/projects/${project.id}/roadmap`)
  const roadmap = page.getByTestId('roadmap')
  const ticket = roadmap.getByRole('region', { name: `#${t.id} Ship the importer` })
  await expect(ticket).toBeVisible()
  await expect(ticket).toContainText('In progress')
  await expect(ticket).not.toContainText('No tasks yet.')
  await expect(ticket).toContainText('Importer docs')
  // It would have read No word on its work-state line, and the page would have counted it.
  await expect(ticket.getByTestId('work-line')).toHaveCount(0)
  await expect(roadmap.getByTestId('work-timeline')).toHaveCount(0)
  await expect(roadmap.getByTestId('work-summary')).toHaveCount(0)
  await expect(page.getByText(/^1 no word$/)).toHaveCount(0)
  await expect(page.getByText(/^\d+ working now$/)).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /^All\s*1$/ })).toBeVisible()
  await expect(counts(page)).toHaveCount(0)
})
