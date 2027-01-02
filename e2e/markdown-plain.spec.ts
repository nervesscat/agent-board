import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { inDatabase } from './db'
import { expect, expectTooltip, ok, section, test, tooltip } from './fixtures'
import { writeReport } from './runReports'
import { record } from './workTimeline'

/** Markdown marks that must not reach a rendered surface as raw characters. */
const MARKS = ['**', '](', '`']

/** The text of an element as the page shows it, with no raw markdown mark visible. */
async function expectRendered(el: Locator, text: string) {
  await expect(el).toContainText(text)
  const shown = await el.innerText()
  for (const mark of MARKS) expect(shown, `${mark} in ${JSON.stringify(shown)}`).not.toContain(mark)
}

/** Waits for a toast with `title`, runs `trigger` to raise it, and reads what it showed before it can close. */
async function captureToast(page: Page, title: string, trigger: () => Promise<unknown>) {
  const waiting = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: title })
    .elementHandle({ timeout: 20_000 })
  await trigger()
  const handle = (await waiting)!
  const info = await handle.evaluate((el) => ({
    text: (el as HTMLElement).innerText || el.textContent || '',
    strong: [...el.querySelectorAll('strong')].map((s) => s.textContent ?? ''),
    hrefs: [...el.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? ''),
  }))
  await handle.dispose()
  return info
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

test('a search hit renders its markdown, cut without breaking it, and its tooltip link works', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({
    title: 'Markdown search hit',
    status: 'todo',
    body: 'The **urgent** part is [docs](https://example.com) with `code` and *em*.',
  })
  await api.ticket({
    title: 'Long markdown hit',
    status: 'todo',
    body: `**open** ${'a '.repeat(30)}**urgent item here** ${'z '.repeat(50)}`,
  })

  await page.goto(`/projects/${project.id}/features?view=list`)
  const field = page.getByRole('searchbox', { name: 'Search tickets' })
  await field.fill('urgent')
  await expect(page).toHaveURL(/[?&]q=urgent(&|$)/)
  const hits = page.getByTestId('search-hit')
  await expect(hits).toHaveCount(2)

  const first = hits.filter({ hasText: 'The urgent part' })
  await expect(first.locator('strong')).toHaveText('urgent')
  await expect(first.locator('code')).toHaveText('code')
  await expect(first.locator('em')).toHaveText('em')
  await expectRendered(first, 'The urgent part is docs with code and em.')

  // The hit sits in the row's own link, so its link words stay text there; the tooltip keeps the link.
  await expect(first.locator('a')).toHaveCount(0)
  await first.hover()
  const tip = tooltip(page)
  await expect(tip).toBeVisible()
  await expect(tip.locator('strong')).toHaveText('urgent')
  const link = tip.locator('a')
  await expect(link).toHaveAttribute('href', 'https://example.com')
  await expect(link).toHaveAttribute('target', '_blank')
  await expectRendered(tip, 'The urgent part is docs with code and em.')

  // The cut in the long hit keeps the bold pair whole, never half a marker.
  const long = hits.filter({ hasText: 'urgent item here' })
  await expect(long.locator('strong')).toHaveText('urgent item here')
  await expectRendered(long, 'urgent item here')
})

test('a notice toast and notification card render markdown, and so do a tracked request and its result', async ({
  page,
  project,
  agent,
}) => {
  const notificationsLoaded = page.waitForResponse(
    (res) => res.url().endsWith(`/api/projects/${project.id}/notifications`) && res.ok(),
  )
  await page.goto(`/projects/${project.id}`)
  await notificationsLoaded
  const noticeInfo = await captureToast(page, 'Markdown notice', () =>
    mcp(agent, 'post_notice', {
      projectId: project.id,
      title: 'Markdown notice',
      body: 'Notice **body** with [the doc](https://example.com).',
      reason: 'Blocked by **the** [lock](https://example.com)',
    }),
  )
  expect(noticeInfo.strong).toContain('the')
  expect(noticeInfo.hrefs).toContain('https://example.com')
  expect(noticeInfo.text).toContain('Blocked by the lock')
  for (const mark of MARKS) expect(noticeInfo.text).not.toContain(mark)

  const card = await ok<{ id: number }>(
    agent.post(`/api/projects/${project.id}/agent-cards`, {
      data: { title: 'Markdown tracked run', request: 'Run the **markdown** check' },
    }),
  )
  const failed = await captureToast(page, 'Markdown tracked run', () =>
    ok(
      agent.post(`/api/projects/${project.id}/agent-cards/${card.id}/finish`, {
        data: { state: 'failed', reason: '**timeout** on [the API](https://example.com)' },
      }),
    ),
  )
  expect(failed.strong).toContain('timeout')
  expect(failed.hrefs).toContain('https://example.com')
  expect(failed.text).toContain('timeout on the API')
  for (const mark of MARKS) expect(failed.text).not.toContain(mark)

  const finished = await ok<{ id: number }>(
    agent.post(`/api/projects/${project.id}/agent-cards`, {
      data: { title: 'Markdown finished run', request: 'Run the markdown check' },
    }),
  )
  const success = await captureToast(page, 'Markdown finished run', () =>
    ok(
      agent.post(`/api/projects/${project.id}/agent-cards/${finished.id}/finish`, {
        data: { state: 'succeeded', result: '**Shipped** the [build](https://example.com) cleanly' },
      }),
    ),
  )
  expect(success.strong).toContain('Shipped')
  expect(success.hrefs).toContain('https://example.com')
  expect(success.text).toContain('Shipped the build cleanly')
  for (const mark of MARKS) expect(success.text).not.toContain(mark)

  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.getByRole('dialog')
  const notice = panel.getByRole('listitem').filter({ hasText: 'Markdown notice' })
  await expect(notice.locator('strong').first()).toHaveText('body')
  await expect(notice.locator('a').first()).toHaveAttribute('href', 'https://example.com')
  await expectRendered(notice, 'Notice body with the doc.')
  await expectRendered(notice, 'Blocked by the lock')

  const failedRow = panel.getByRole('listitem').filter({ hasText: 'Markdown tracked run' })
  await expect(failedRow.locator('strong').filter({ hasText: 'markdown' })).toHaveText('markdown')
  await expect(failedRow.locator('strong').filter({ hasText: 'timeout' })).toHaveText('timeout')
  await expect(failedRow.locator('a').first()).toHaveAttribute('href', 'https://example.com')
  await expectRendered(failedRow, 'Run the markdown check')
  await expectRendered(failedRow, 'Failed · timeout on the API')

  const succeededRow = panel.getByRole('listitem').filter({ hasText: 'Markdown finished run' })
  await expect(succeededRow.locator('strong').first()).toHaveText('Shipped')
  await expect(succeededRow.locator('a').first()).toHaveAttribute('href', 'https://example.com')
  await expectRendered(succeededRow, 'Succeeded · Shipped the build cleanly')
})

test('an alert card renders its body and details as markdown', async ({ page, project, human }) => {
  const alert = await ok<{ id: number }>(
    human.post('/api/test/alerts', {
      data: {
        projectId: project.id,
        subject: 'Markdown alert',
        title: 'Markdown alert',
        body: 'Alert **body** with [the doc](https://example.com).',
      },
    }),
  )
  inDatabase((db) =>
    db
      .prepare('update alerts set data = ? where id = ?')
      .run(
        JSON.stringify({ details: ['Detail *line* with `code` and [more](https://example.com)'] }),
        alert.id,
      ),
  )
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Notifications' }).click()
  const item = page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'Markdown alert' })
  await expect(item.locator('strong')).toHaveText('body')
  await expect(item.locator('a').first()).toHaveAttribute('href', 'https://example.com')
  await expect(item.locator('em')).toHaveText('line')
  await expect(item.locator('code')).toHaveText('code')
  await expectRendered(item, 'Alert body with the doc.')
  await expectRendered(item, 'Detail line with code and more')
})

test('Needs you renders a decision, a wait, a reply and a blocked reason as markdown', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const asking = await api.ticket({ title: 'Asks a question', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${asking.id}/decisions`, {
      data: {
        body: '**Pick** one [way](https://example.com)',
        options: [{ label: 'One way' }, { label: 'The other' }],
      },
    }),
  )

  const waiting = await api.ticket({ title: 'Waits on a person', status: 'in_progress' })
  await mcp(agent, 'start_wait', {
    projectId: project.id,
    ticketId: waiting.id,
    reason: 'human',
    note: '**Check** the [runbook](https://example.com) first',
  })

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

  const blocked = await ok<TicketFull>(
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

  const decision = needsYou.getByRole('listitem').filter({ hasText: 'Pick one way' })
  await expect(decision.getByRole('link', { name: /Pick one way/ })).toBeVisible()
  await expect(decision.locator('strong')).toHaveText('Pick')
  await expectRendered(decision, 'Pick one way')

  const wait = needsYou.getByRole('listitem').filter({ hasText: 'Check the runbook first' })
  await expect(wait.locator('strong')).toHaveText('Check')
  await expectRendered(wait, 'Check the runbook first')

  const thread = needsYou.getByRole('listitem').filter({ hasText: 'Gets a reply' })
  await expect(thread.locator('strong')).toHaveText('Done')
  await expect(thread.getByRole('link', { name: 'the log', exact: true })).toHaveAttribute(
    'href',
    'https://example.com',
  )
  await expectRendered(thread, 'Done see the log')
  // The whole row opens its ticket, but not where the words have a link of their own.
  await thread.getByRole('link', { name: 'the log', exact: true }).click({ trial: true })

  const task = needsYou.getByRole('listitem').filter({ hasText: `#${blocked.id} Blocked on a key` })
  await expect(task.locator('strong')).toHaveText('Paste')
  await expect(task.getByRole('link', { name: 'key', exact: true })).toHaveAttribute(
    'href',
    'https://example.com',
  )
  await expectRendered(task, 'Paste the key')
  await task.getByRole('link', { name: 'key', exact: true }).click({ trial: true })
})

test('a roadmap step renders its blocked reason as markdown, in the step and its tooltip', async ({
  page,
  project,
  human,
}) => {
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
  await expect(step.locator('strong')).toHaveText('Pick')
  await expect(step.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com')
  await expectRendered(step, 'Pick the docs host')

  await expectTooltip(step, 'Write: Pick the docs host')
  const tip = tooltip(page)
  await expect(tip.locator('strong')).toHaveText('Pick')
  const link = tip.getByRole('link', { name: 'docs' })
  await expect(link).toHaveAttribute('href', 'https://example.com')
  // The link inside the tooltip can be reached with the pointer without the tooltip closing.
  const linkBox = (await link.boundingBox())!
  await page.mouse.move(linkBox.x + linkBox.width / 2, linkBox.y + linkBox.height / 2, { steps: 10 })
  await expect(tip).toBeVisible()
})

test('decision option labels and details render markdown, and links inside an option work', async ({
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
          { label: 'Maybe', detail: 'Ask later' },
        ],
      },
    }),
  )

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('group', { name: 'Decision' })
  const yes = card.getByRole('radio', { name: /Yes/ })
  await expect(yes).toContainText('see the plan')
  await expect(yes.locator('strong')).toHaveText('Yes')
  const plan = yes.getByRole('link', { name: 'the plan' })
  await expect(plan).toHaveAttribute('href', 'https://example.com')
  await expect(yes).toHaveAttribute('aria-checked', 'false')

  // Following the link inside the option opens it without picking the option.
  const [popup] = await Promise.all([page.waitForEvent('popup'), plan.click()])
  await popup.close()
  await expect(yes).toHaveAttribute('aria-checked', 'false')
  await expect(yes).toBeVisible()

  // The options are one radio group: arrows move focus and pick, wrapping at the ends, and Enter picks.
  const no = card.getByRole('radio', { name: /No/ })
  const maybe = card.getByRole('radio', { name: /Maybe/ })
  await expect(yes).toHaveAttribute('tabindex', '0')
  await expect(no).toHaveAttribute('tabindex', '-1')
  await yes.focus()
  await page.keyboard.press('Enter')
  await expect(yes).toHaveAttribute('aria-checked', 'true')
  await expect(no).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('ArrowRight')
  await expect(no).toBeFocused()
  await expect(no).toHaveAttribute('aria-checked', 'true')
  await expect(yes).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('ArrowDown')
  await expect(maybe).toBeFocused()
  await expect(maybe).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(yes).toBeFocused()
  await expect(yes).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(maybe).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(no).toBeFocused()
  await expect(no).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Home')
  await expect(yes).toBeFocused()
  await page.keyboard.press('End')
  await expect(maybe).toBeFocused()
  await page.keyboard.press(' ')
  await expect(maybe).toHaveAttribute('aria-checked', 'true')
  await expect(maybe).toHaveAttribute('tabindex', '0')
  await expect(yes).toHaveAttribute('tabindex', '-1')
  // Arrow keys on a link inside an option leave the link and the choice alone.
  await plan.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(plan).toBeFocused()
  await expect(maybe).toHaveAttribute('aria-checked', 'true')

  const tasks = page.getByRole('region', { name: 'Tasks' })
  const blocked = tasks.locator('li', { hasText: 'Get the key' })
  await expect(blocked.locator('strong')).toHaveText('Paste')
  await expect(blocked.getByRole('link', { name: 'key' })).toHaveAttribute('href', 'https://example.com')
  await expectRendered(blocked, 'Paste the key')
})

test('a run report step note renders markdown', async ({ page, api, project, agent }) => {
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
  const step = dialog.locator('li', { hasText: 'read the log' })
  await expect(step.locator('strong')).toHaveText('checked')
  await expect(step.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(step, 'checked the log')
})

test('a daily activity line renders its markdown and keeps a cut link whole', async ({
  page,
  project,
  human,
  api,
}) => {
  const t = await api.ticket({ title: 'Daily post line' })
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: { body: '**Bold** and [the log](https://example.com) with `code`', progress: false },
    }),
  )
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
  const bold = activity.locator('li').filter({ hasText: 'Bold and the log with code' })
  await expect(bold.locator('strong')).toHaveText('Bold')
  await expect(bold.locator('code')).toHaveText('code')
  await expect(bold.getByRole('link', { name: 'the log' })).toHaveAttribute('href', 'https://example.com')
  await expectRendered(bold, 'Bold and the log with code')
  const long = activity.locator('li').filter({ hasText: 'the log' }).filter({ hasText: 'done' })
  await expectRendered(long, 'the log')
})

test('a timeline wait note renders markdown in its tooltip and its story row', async ({
  page,
  project,
  agent,
  api,
}) => {
  const t = await api.ticket({ title: 'Waits for a log', status: 'in_progress' })
  await mcp(agent, 'start_wait', {
    projectId: project.id,
    ticketId: t.id,
    reason: 'human',
    note: '**Checking** the [plan](https://example.com)',
  })
  await mcp(agent, 'end_wait', {
    projectId: project.id,
    ticketId: t.id,
    note: '**Got** the [log](https://example.com)',
  })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const wait = card.locator('[data-kind="wait"]').first()
  await expect(wait).toHaveAttribute('aria-label', /Checking the plan/)
  await wait.hover()
  const tip = tooltip(page)
  await expect(tip.locator('strong')).toHaveText('Checking')
  await expect(tip.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(tip, 'Checking the plan')

  await card.getByRole('button', { name: 'Show more' }).click()
  const story = page.getByRole('list', { name: 'Timeline story' })
  const row = story.locator('li ul > li').filter({ hasText: 'Got the log' })
  await expect(row.locator('strong')).toHaveText('Got')
  await expect(row.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(row, 'Got the log')
})

test('a note row renders markdown while its edit form stays the markdown source', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post(`/api/projects/${project.id}/notes`, {
      data: { label: 'Markdown note', body: 'Use **bold**, [docs](https://example.com) and `code`' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  const row = page.locator('li[data-note]').filter({ hasText: 'Markdown note' })
  await expect(row.locator('strong')).toHaveText('bold')
  await expect(row.locator('code')).toHaveText('code')
  await expect(row.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(row, 'Use bold, docs and code')

  await row.getByRole('button', { name: 'Edit Markdown note' }).click()
  const source = page.getByRole('textbox', { name: 'Note body' })
  await expect(source).toHaveValue('Use **bold**, [docs](https://example.com) and `code`')
  await page.getByRole('button', { name: 'Cancel' }).click()
  const shown = page.locator('li[data-note]').filter({ hasText: 'Markdown note' })
  await expect(shown.locator('strong')).toHaveText('bold')
})

test('the Overview renders the last post, last heard and a pet’s wait note as markdown', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const t = await api.ticket({ title: 'Last post ticket', status: 'in_progress' })
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: { body: '**Last** [post](https://example.com) update', progress: true },
    }),
  )
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })

  const petTicket = await api.ticket({ title: 'Pet waits', status: 'in_progress' })
  await record(agent, project, petTicket.id, {
    kind: 'wait_start',
    reason: 'human',
    note: '**Check** the [runbook](https://example.com)',
  })

  await page.goto(`/projects/${project.id}`)
  const inProgress = section(page, 'In progress')
  const row = inProgress.getByRole('listitem').filter({ hasText: 'Last post ticket' })
  // One text per row, the newest thing said on the ticket: the post, then the agent's note once it comes after it.
  const said = row.getByTestId('last-said')
  await expect(said.locator('strong')).toHaveText('Last')
  await expect(said.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(said, 'Last post update')
  await record(agent, project, t.id, {
    kind: 'heartbeat',
    note: '**Last** [heard](https://example.com) note',
  })
  await page.reload()
  await expect(said).toHaveCount(1)
  await expect(said.locator('strong')).toHaveText('Last')
  await expect(said.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(said, 'Last heard note')

  const pet = section(page, 'Agents at work')
    .getByTestId('agent-pet')
    .filter({ hasText: `#${petTicket.id}` })
  await expect(pet.locator('strong')).toHaveText('Check')
  await expectRendered(pet, 'Waiting: Check the runbook')
  await expect(pet).toHaveAccessibleName(/Waiting: Check the runbook/)
  await pet.hover()
  const petTip = tooltip(page)
  await expect(petTip.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expectRendered(petTip, 'Waiting: Check the runbook')
})

test('a lane row renders its last update as markdown, and escaped markers stay literal in rows', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const parent = await api.ticket({ title: 'Escaped rows', status: 'in_progress' })
  const lane = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Markdown lane', parentId: parent.id, defaultPhases: false },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${lane.id}/updates`, {
      data: { body: 'Lane says **bold** and [link](https://example.com) with `code`', progress: true },
    }),
  )
  const escapedLane = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Escaped lane', parentId: parent.id, defaultPhases: false },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${escapedLane.id}/updates`, {
      data: { body: 'Lane says \\*\\*kwargs\\*\\* here', progress: true },
    }),
  )
  const question = await ok<{ id: number }>(
    human.post(`/api/tickets/${parent.id}/updates`, { data: { body: 'Is it done?', progress: false } }),
  )
  await ok(
    agent.post('/api/comments', {
      data: { parentType: 'update', parentId: question.id, body: 'Reply says \\*\\*kwargs\\*\\* here' },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${parent.id}/updates`, {
      data: { body: 'Post with \\*\\*kwargs\\*\\* here', progress: true },
    }),
  )

  await page.goto(`/projects/${project.id}/daily`)
  const activity = page.getByRole('region', { name: 'Activity' })
  await activity.getByRole('button', { name: 'Open all' }).click()
  const escapedPost = activity.locator('li').filter({ hasText: 'Post with **kwargs** here' })
  await expect(escapedPost).toContainText('Post with **kwargs** here')
  await expect(escapedPost.locator('strong')).toHaveCount(0)

  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  const reply = needsYou.getByRole('listitem').filter({ hasText: 'Reply says **kwargs** here' })
  await expect(reply).toContainText('Reply says **kwargs** here')
  await expect(reply.locator('strong')).toHaveCount(0)

  await page.goto(`/projects/${project.id}/features/${parent.id}`)
  await expect(page.getByRole('heading', { name: 'Lanes', exact: true })).toBeVisible()
  const laneRow = page
    .locator('a')
    .filter({ hasText: `#${lane.id}` })
    .filter({ hasText: 'Markdown lane' })
  await expect(laneRow.locator('strong')).toHaveText('bold')
  await expect(laneRow.locator('code')).toHaveText('code')
  await expect(laneRow).toContainText('Lane says bold and link with code')
  const escapedRow = page
    .locator('a')
    .filter({ hasText: `#${escapedLane.id}` })
    .filter({ hasText: 'Escaped lane' })
  await expect(escapedRow).toContainText('Lane says **kwargs** here')
  await expect(escapedRow.locator('strong')).toHaveCount(0)
})
