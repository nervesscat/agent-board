import type { APIRequestContext, Locator } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, expectTooltip, ok, section, test } from './fixtures'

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
