import type { APIRequestContext, Locator } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, expectTooltip, ok, section, test } from './fixtures'
import { writeReport } from './runReports'

/** Markdown marks that must not reach a one-line surface: bold, a link, a code span. */
const MARKS = ['**', '](', '`']

/** The text of an element as the page shows it, with no markdown mark anywhere in it. */
async function expectPlain(el: Locator, text: string) {
  await expect(el).toContainText(text)
  const shown = await el.innerText()
  for (const mark of MARKS) expect(shown, `${mark} in ${JSON.stringify(shown)}`).not.toContain(mark)
}

/** One MCP tool call as the agent: the answer's content, or the failure's text. */
async function mcp(agent: APIRequestContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  const answer = await ok<{ result: { isError?: boolean; content: { text: string }[] } }>(
    agent.post('/api/mcp', {
      headers: { accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    }),
  )
  expect(answer.result.isError, answer.result.content[0]!.text).toBeFalsy()
  return JSON.parse(answer.result.content[0]!.text)
}

test('a search hit shows the body as plain text, with no bold or link syntax', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({
    title: 'Markdown search hit',
    status: 'todo',
    body: 'The **urgent** part is [docs](https://example.com) for the release.',
  })

  await page.goto(`/projects/${project.id}/features?view=list`)
  const field = page.getByRole('searchbox', { name: 'Search tickets' })
  await field.fill('urgent')
  await expect(page).toHaveURL(/[?&]q=urgent(&|$)/)
  const hit = page.getByTestId('search-hit')
  await expect(hit).toHaveCount(1)
  await expectPlain(hit, 'The urgent part is docs for the release.')
})

test('a search hit cut from a long body shows no bold mark', async ({ page, api, project }) => {
  // The window starts after the opening ** and takes the closing one: the hit must not show it.
  await api.ticket({
    title: 'Long search hit',
    status: 'todo',
    body: `**open** ${'a '.repeat(30)}**urgent item here** ${'z '.repeat(50)}`,
  })

  await page.goto(`/projects/${project.id}/features?view=list`)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('urgent')
  await expect(page).toHaveURL(/[?&]q=urgent(&|$)/)
  const hit = page.getByTestId('search-hit')
  await expect(hit).toHaveCount(1)
  await expectPlain(hit, 'urgent item here')
})

test('a search hit keeps an escaped marker as the body shows it', async ({ page, api, project }) => {
  // The body's backslashes are its markup: a reader sees the two stars, not the words without them.
  await api.ticket({ title: 'Escaped search hit', status: 'todo', body: 'Use \\*\\*kwargs\\*\\* here' })

  await page.goto(`/projects/${project.id}/features?view=list`)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('kwargs')
  await expect(page).toHaveURL(/[?&]q=kwargs(&|$)/)
  const hit = page.getByTestId('search-hit')
  await expect(hit).toHaveCount(1)
  await expect(hit).toContainText('Use **kwargs** here')
})

test('an activity line, a Needs you thread and a lane row keep an escaped marker as written', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const parent = await api.ticket({ title: 'Escaped rows', status: 'in_progress' })
  const lane = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Escaped lane', parentId: parent.id, defaultPhases: false },
    }),
  )
  // A progress post on the lane: its lane row shows the post's gist.
  await ok(
    agent.post(`/api/tickets/${lane.id}/updates`, {
      data: { body: 'Lane says \\*\\*kwargs\\*\\* here', progress: true },
    }),
  )
  // A question and an agent's reply under it: a thread waiting on the human.
  const question = await ok<{ id: number }>(
    human.post(`/api/tickets/${parent.id}/updates`, { data: { body: 'Is it done?', progress: false } }),
  )
  await ok(
    agent.post('/api/comments', {
      data: {
        parentType: 'update',
        parentId: question.id,
        body: 'Reply says \\*\\*kwargs\\*\\* here',
      },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${parent.id}/updates`, {
      data: { body: 'Post with \\*\\*kwargs\\*\\* here', progress: true },
    }),
  )

  await page.goto(`/projects/${project.id}/daily`)
  await page.getByRole('region', { name: 'Activity' }).getByRole('button', { name: 'Open all' }).click()
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('Post with **kwargs** here')

  await page.goto(`/projects/${project.id}`)
  await expect(section(page, 'Needs you')).toContainText('Reply says **kwargs** here')

  await page.goto(`/projects/${project.id}/features/${parent.id}`)
  await expect(page.getByRole('heading', { name: 'Lanes', exact: true })).toBeVisible()
  await expect(page.getByText('Lane says **kwargs** here')).toBeVisible()
})

test('a notice raises a toast whose reason is plain text, with no bold or link syntax', async ({
  page,
  project,
  agent,
}) => {
  await page.goto(`/projects/${project.id}`)
  await mcp(agent, 'post_notice', {
    projectId: project.id,
    title: 'Markdown notice',
    body: 'Plain body.',
    reason: '**Cannot** wait: the [disk](https://example.com) is full',
  })
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Markdown notice' })
  await expectPlain(toast, 'Cannot wait: the disk is full')
})

test('a cannot-wait notice card and a tracked card show their reasons as plain text', async ({
  page,
  project,
  agent,
}) => {
  await page.goto(`/projects/${project.id}`)
  await mcp(agent, 'post_notice', {
    projectId: project.id,
    title: 'Cannot wait notice',
    body: 'Plain body.',
    reason: 'Blocked by **the** [lock](https://example.com)',
  })
  // A tracked card that failed: its toast and its card line give the reason as plain text.
  const card = await ok<{ id: number }>(
    agent.post(`/api/projects/${project.id}/agent-cards`, {
      data: { title: 'Markdown tracked run', request: 'Run the markdown check' },
    }),
  )
  await ok(
    agent.post(`/api/projects/${project.id}/agent-cards/${card.id}/finish`, {
      data: { state: 'failed', reason: '**timeout** on [the API](https://example.com)' },
    }),
  )

  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Markdown tracked run' })
  await expectPlain(toast, 'timeout on the API')

  await page.getByRole('button', { name: 'Notifications' }).click()
  const notice = page.locator('li:not([data-sonner-toast])').filter({ hasText: 'Cannot wait notice' })
  await expectPlain(notice, 'Cannot wait: Blocked by the lock')
  const tracked = page.locator('li:not([data-sonner-toast])').filter({ hasText: 'Markdown tracked run' })
  await expectPlain(tracked, 'Failed · timeout on the API')
})

test('a tracked card that finished shows its result in the toast as plain text, with no bold or link syntax', async ({
  page,
  project,
  agent,
}) => {
  await page.goto(`/projects/${project.id}`)
  const card = await ok<{ id: number }>(
    agent.post(`/api/projects/${project.id}/agent-cards`, {
      data: { title: 'Markdown finished run', request: 'Run the markdown check' },
    }),
  )
  await ok(
    agent.post(`/api/projects/${project.id}/agent-cards/${card.id}/finish`, {
      data: { state: 'succeeded', result: '**Shipped** the [build](https://example.com) cleanly' },
    }),
  )
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Markdown finished run' })
  await expectPlain(toast, 'Shipped the build cleanly')
})

test('Needs you shows a decision, a human wait, a reply and a blocked task as plain text', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const asking = await api.ticket({ title: 'Asks a question', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${asking.id}/decisions`, {
      data: { body: '**Pick** one', options: [{ label: 'One way' }, { label: 'The other' }] },
    }),
  )

  const waiting = await api.ticket({ title: 'Waits on a person', status: 'in_progress' })
  await mcp(agent, 'start_wait', {
    projectId: project.id,
    ticketId: waiting.id,
    reason: 'human',
    note: '**Check** the [runbook](https://example.com) first',
  })

  // The human's question and an agent's reply under it: a thread waiting on the human.
  const replied = await api.ticket({ title: 'Gets a reply', status: 'in_progress' })
  const question = await ok<{ id: number }>(
    human.post(`/api/tickets/${replied.id}/updates`, { data: { body: 'Is it done?', progress: false } }),
  )
  await ok(
    agent.post('/api/comments', {
      data: {
        parentType: 'update',
        parentId: question.id,
        body: '**Done** see [the log](https://example.com)',
      },
    }),
  )

  await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'Blocked on a key',
        status: 'in_progress',
        defaultPhases: false,
        tasks: [
          { text: 'Get the key', blocked: true, blockedReason: '**Paste** the [key](https://example.com)' },
        ],
      },
    }),
  )

  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  await expectPlain(needsYou, 'Pick one')
  await expectPlain(needsYou, 'Check the runbook first')
  await expectPlain(needsYou, 'Done see the log')
  await expectPlain(needsYou, 'Paste the key')
})

test('a roadmap step tooltip and its blocked reason are plain text', async ({ page, project, human }) => {
  const worked = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'Ship the importer',
        status: 'in_progress',
        defaultPhases: false,
        tasks: [{ text: 'Implementation', subtasks: ['Parse', 'Store'] }, 'Pushed'],
      },
    }),
  )
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'Importer docs',
        parentId: worked.id,
        defaultPhases: false,
        tasks: [
          { text: 'Write', blocked: true, blockedReason: '**Pick** the [docs](https://example.com) host' },
          'Proofread',
        ],
      },
    }),
  )

  await page.goto(`/projects/${project.id}/roadmap`)
  const ticket = page.getByTestId('roadmap').getByRole('region', { name: `#${worked.id} Ship the importer` })
  const step = ticket.locator('li[data-state="blocked"]', { hasText: 'Write' })
  await expectPlain(step, 'Pick the docs host')
  await expectTooltip(step, 'Write: Pick the docs host')
})

test('a decision option is plain text, and a task blocked reason on the ticket page too', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'Choose and wait',
        status: 'in_progress',
        defaultPhases: false,
        tasks: [
          { text: 'Get the key', blocked: true, blockedReason: '**Paste** the [key](https://example.com)' },
        ],
      },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: {
        body: 'Which way?',
        options: [
          { label: '**Yes**', detail: 'see [the plan](https://example.com)' },
          { label: 'No', detail: 'Stop here' },
        ],
      },
    }),
  )

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('group', { name: 'Decision' })
  const yes = card.getByRole('radio', { name: /Yes/ })
  await expectPlain(yes, 'Yes')
  await expectPlain(yes, 'see the plan')
  await expect(yes.locator('strong')).toHaveCount(0)
  await expect(yes.locator('a')).toHaveCount(0)

  const tasks = page.getByRole('region', { name: 'Tasks' })
  await expectPlain(tasks, 'Paste the key')
})

test('a run report step note shows its marks as plain text', async ({ page, api, project, agent }) => {
  const t = await api.ticket({ title: 'Checks a log' })
  await writeReport(agent, project.id, t.id, {
    agent: 'hunt',
    round: 1,
    steps: [{ name: 'read the log', done: true, note: '**checked** [the log](https://example.com)' }],
  })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('region', { name: 'Timeline' }).getByRole('button', { name: 'Reports (1)' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /hunt/ }).click()
  await expectPlain(dialog.locator('li', { hasText: 'read the log' }), 'checked the log')
})

test('a post in the daily activity shows its marks as plain text, a link cut by the line length too', async ({
  page,
  project,
  human,
  api,
}) => {
  const t = await api.ticket({ title: 'Daily post line' })
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, { data: { body: '**Bold** and more', progress: false } }),
  )
  // The first line is longer than the activity line keeps: a cut must not leave half a link.
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: {
        body: `${'word '.repeat(20)}[the log](https://example.com/${'p'.repeat(40)}) done`,
        progress: false,
      },
    }),
  )

  await page.goto(`/projects/${project.id}/daily`)
  const activity = page.getByRole('region', { name: 'Activity' })
  await activity.getByRole('button', { name: 'Open all' }).click()
  await expectPlain(activity, 'Bold and more')
  await expectPlain(activity, 'the log')
})

test('a wait’s end note in the timeline story shows its marks as plain text', async ({
  page,
  project,
  agent,
  api,
}) => {
  const t = await api.ticket({ title: 'Waits for a log', status: 'in_progress' })
  await mcp(agent, 'start_wait', { projectId: project.id, ticketId: t.id, reason: 'human', note: 'the key' })
  await mcp(agent, 'end_wait', {
    projectId: project.id,
    ticketId: t.id,
    note: '**Got** the [log](https://example.com)',
  })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  await card.getByRole('button', { name: 'Show more' }).click()
  await expectPlain(page.getByRole('list', { name: 'Timeline story' }), 'Got the log')
})
