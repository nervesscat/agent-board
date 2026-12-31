import { expect, expectTooltip, ok, test } from './fixtures'
import { inDatabase } from './db'
import { HUMAN } from './env'
import {
  age,
  as,
  create,
  errorsOn,
  quietTicket,
  record,
  reviewTicket,
  scrollsSideways,
  workedTicket,
} from './workTimeline'

/**
 * The work timeline on the ticket page: the Timeline card's header (the state, and in its tooltip who, since when
 * and why), what the agent says it is doing, what "Show more" unfolds (the worked and waited time, and the story:
 * oldest first, folded runs, paired waits, no heartbeats), and an event row on a phone.
 */

test('the ticket page has a Timeline card: what is open and the story, with no heartbeats row', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  // The browser clock runs ten minutes behind the server's: the one line still counts on the server's, once.
  await page.clock.setFixedTime(new Date(Date.now() - 10 * 60_000))
  const { t } = await workedTicket(human, agent, project)
  await record(agent, project, t.id, { kind: 'heartbeat', note: 'reading the importer' })
  await record(agent, project, t.id, { kind: 'heartbeat', note: 'writing the parser' })
  await record(agent, project, t.id, { kind: 'heartbeat', note: 'running the tests' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  await expect(card.getByRole('heading', { name: 'Timeline' })).toBeVisible()
  await expect(
    card.getByTestId('work-timeline').locator('[data-kind="span"][data-phase="build"]'),
  ).toBeVisible()

  // The header: the state alone, with whose work is open and its last word in the tooltip. A heartbeat just now: not
  // No word.
  const line = card.getByTestId('work-line')
  await expect(line).toHaveAttribute('data-state', 'working')
  await expect(line).toHaveAccessibleName(/Working now · last word [01] min/)
  const words = /claude · build · \d+ min · last word \d+ min ago/
  await expect(card.getByText(words)).toHaveCount(0)
  await expectTooltip(line, words)
  await page.mouse.move(0, 0)
  // The legend is gone: no key in the card, and no toggle for one.
  await expect(card.getByText('Key', { exact: true })).toHaveCount(0)
  await expect(card.locator('[data-state="no-word"]')).toHaveCount(0)
  // What the agent last said it is doing, in its own words and nothing else.
  await expect(card.getByTestId('last-note')).toHaveText('running the tests')
  // The totals and the story are folded away until they are asked for.
  await expect(card.getByTestId('work-summary')).toHaveCount(0)
  await expect(card.getByRole('list', { name: 'Timeline story' })).toHaveCount(0)
  const more = card.getByRole('button', { name: 'Show more' })
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect(card.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
  await expect(card.getByTestId('work-summary')).toContainText('Waited 20 min')
  // Time on you is not in the summary, neither in its line nor in its bar.
  await expect(card.getByTestId('work-summary')).not.toContainText('On you')

  // The story: a sentence per row, the wait paired into one row with its duration, from the start to the end.
  const events = card.getByRole('list', { name: 'Timeline story' })
  const texts = await events.locator(':scope > li > ul > li').allTextContents()
  const at = (part: string) => texts.findIndex((x) => x.includes(part))
  expect(at('created in In progress')).toBeLessThan(at('waited for the lock'))
  expect(at('waited for the lock')).toBeLessThan(at('handed the work to builder-sub-1'))
  expect(at('handed the work to builder-sub-1')).toBeLessThan(at('started build'))
  await expect(events).toContainText('handed the work to builder-sub-1')
  await expect(events).toContainText('waited for the lock (test lock) · 20 min')
  await expect(events).toContainText('created in In progress')
  await expect(events).not.toContainText('stopped waiting')
  // The heartbeats are not in the card at all: no button, no count, and their notes are not rows.
  await expect(events).not.toContainText('heartbeat')
  await expect(card.getByRole('button', { name: /heartbeats/ })).toHaveCount(0)
  await expect(card.getByText(/\d heartbeats?, last /)).toHaveCount(0)

  // Each actor's run has its actor line once. The board records a ticket's creation, and names who made it.
  const created = events.locator(':scope > li').filter({ hasText: 'created in In progress' })
  await expect(created).toHaveCount(1)
  await expect(created.locator('[data-role="human"]').first()).toContainText(HUMAN)
  await expect(created.locator('[data-role="board"]')).toHaveCount(0)
  // A claimed name is followed by who recorded it, with that caller's badge.
  const handoff = events.locator(':scope > li').filter({ hasText: 'handed the work to builder-sub-1' })
  await expect(handoff.getByTestId('event-by')).toContainText(/^by\s*claude\s*Agent$/)
  await expect(handoff.getByTestId('event-by').locator('[data-role="worker"]')).not.toHaveCount(0)
  // The claimed name is plain text: no badge and no tooltip of its own, since nobody signed in as it.
  const claimed = handoff.getByTestId('claimed-name')
  await expect(claimed).toHaveText('orchestrator')
  await expect(claimed).not.toHaveAttribute('data-slot', 'tooltip-trigger')
  // An event recorded under its caller's own name says nothing more.
  await expect(created.getByTestId('event-by')).toHaveCount(0)
  await card.screenshot({ path: test.info().outputPath('ticket-timeline-card.png') })

  // A ticket nothing was recorded on says so, once.
  const fresh = await create(human, project, { title: 'Nothing yet', status: 'todo' })
  await page.goto(`/projects/${project.id}/features/${fresh.id}`)
  const empty = page.getByRole('region', { name: 'Timeline' })
  await expect(empty).toContainText('No work recorded yet.')
  await expect(empty).not.toContainText('Nobody heard from yet')
  // Its creation is at its title: there is no story to unfold, until something happens.
  await expect(empty.getByRole('button', { name: 'Show more' })).toHaveCount(0)
  await ok(human.patch(`/api/tickets/${fresh.id}`, { data: { status: 'in_progress' } }))
  await empty.getByRole('button', { name: 'Show more' }).click()
  const story = empty.getByRole('list', { name: 'Timeline story' })
  await expect(story).toContainText('created in To do')
  await expect(story).toContainText('moved to In progress')
  // Nobody worked and nobody waited: no totals of zero.
  await expect(empty.getByTestId('work-summary')).toHaveCount(0)
  // The ticket page draws the same one line: a day-long quiet and a review stage's turn.
  const quiet = await quietTicket(human, agent, project)
  await page.goto(`/projects/${project.id}/features/${quiet.t.id}`)
  const quietCard = page.getByRole('region', { name: 'Timeline' })
  await expect(quietCard.getByTestId('work-line')).toHaveAttribute('data-state', 'quiet')
  await expect(quietCard.getByTestId('work-line')).toHaveAccessibleName(/Quiet 1 d/)
  const turn = await reviewTicket(human, project)
  await page.goto(`/projects/${project.id}/features/${turn.t.id}`)
  const turnCard = page.getByRole('region', { name: 'Timeline' })
  await expect(turnCard.getByTestId('work-line')).toHaveAttribute('data-state', 'your-turn')
  await expect(turnCard.getByTestId('work-line')).toHaveAccessibleName(/Your turn · waiting 2 d/)
  expect(errors).toEqual([])
})

test('the story names who moved a ticket, and the board for the move it made itself', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Moved twice', status: 'todo' })
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  // A decision card blocks the ticket: the board's own move.
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: { body: 'Which one?', options: [{ label: 'One' }, { label: 'Two' }] },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  await card.getByRole('button', { name: 'Show more' }).click()
  const run = (text: string) =>
    card
      .getByRole('list', { name: 'Timeline story' })
      .locator(':scope > li')
      .filter({ hasText: text })
      .locator('[data-role]')
      .first()
  await expect(run('created in To do')).toContainText(HUMAN)
  await expect(run('moved to In progress')).toContainText(/^claude/)
  await expect(run('moved to Blocked')).toContainText(/^board\s*Board$/)
  await expectTooltip(run('moved to Blocked'), 'the board, recorded automatically')
})

test('the agent labels keep inner padding and stay inside their cells, on a desktop and on a phone', async ({
  page,
  project,
  human,
  agent,
}) => {
  const { t } = await workedTicket(human, agent, project)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
  await expect(bar.getByTestId('agent-label').first()).toBeVisible()

  // Each label sits in its own cell with at least 8 px of padding on both sides; no label is wider than its cell.
  const labels = () =>
    bar.evaluate((root) =>
      [...root.querySelectorAll('[data-testid="agent-label"]')].map((el) => {
        const cell = el.parentElement!
        const style = getComputedStyle(cell)
        return {
          left: parseFloat(style.paddingLeft),
          right: parseFloat(style.paddingRight),
          wider: el.getBoundingClientRect().width > cell.getBoundingClientRect().width + 1,
          overflows: el.scrollWidth > el.clientWidth + 1,
        }
      }),
    )
  const check = async () => {
    const found = await labels()
    expect(found.length).toBeGreaterThan(0)
    for (const label of found) {
      expect(label.left).toBeGreaterThanOrEqual(8)
      expect(label.right).toBeGreaterThanOrEqual(8)
      expect(label.wider).toBe(false)
      expect(label.overflows).toBe(false)
    }
  }
  await check()
  await page.setViewportSize({ width: 390, height: 844 })
  await check()
  expect(await scrollsSideways(page)).toBe(false)
})

test('consecutive rows of one actor fold under one actor line, and the heartbeats are not rows of it', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Folded runs', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'spec' })
  await record(agent, project, t.id, { kind: 'heartbeat', note: 'drafting the spec' })
  await record(agent, project, t.id, { kind: 'span_end', phase: 'spec', note: 'spec written' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })
  await record(agent, project, t.id, { kind: 'heartbeat', note: 'writing the importer' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  await card.getByRole('button', { name: 'Show more' }).click()
  const events = card.getByRole('list', { name: 'Timeline story' })
  // Two runs, oldest first: the board's creation, then the agent's (its events, one actor line).
  const runs = events.locator(':scope > li')
  await expect(runs).toHaveCount(2)
  const agentRun = runs.last()
  await expect(agentRun.locator(':scope > div')).toHaveCount(1)
  // Heartbeats are never rows; the rows keep their order, start to end.
  await expect(agentRun.locator(':scope > ul > li')).toHaveCount(3)
  await expect(agentRun.locator(':scope > ul > li').nth(0)).toContainText('started spec')
  await expect(agentRun.locator(':scope > ul > li').nth(1)).toContainText('ended spec: spec written')
  await expect(agentRun.locator(':scope > ul > li').nth(2)).toContainText('started build')
  await expect(page.getByRole('button', { name: /heartbeats/ })).toHaveCount(0)
})

test('the story is folded behind Show more, and reads from the start to the end', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'A long run', status: 'in_progress' })
  for (let i = 1; i <= 12; i++) await record(agent, project, t.id, { kind: 'handoff', to: `step-${i}` })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  // Collapsed by default: no rows, only the button with its arrow.
  await expect(card.getByRole('list', { name: 'Timeline story' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Show more' }).click()
  // Thirteen rows (the creation, then twelve hand-offs), oldest first.
  const rows = card.getByRole('list', { name: 'Timeline story' }).locator(':scope > li > ul > li')
  await expect(rows).toHaveCount(13)
  await expect(rows.first()).toContainText('created in In progress')
  await expect(rows.nth(1)).toContainText('handed the work to step-1')
  await expect(rows.last()).toContainText('handed the work to step-12')
  await card.getByRole('button', { name: 'Show less' }).click()
  await expect(card.getByRole('list', { name: 'Timeline story' })).toHaveCount(0)
})

test('a story of several days names each day, one of today only names none', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'A run over the night', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'handoff', to: 'yesterday' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const story = card.getByRole('list', { name: 'Timeline story' })
  await card.getByRole('button', { name: 'Show more' }).click()
  await expect(story).toContainText('handed the work to yesterday')
  await expect(story.getByRole('heading')).toHaveCount(0)

  age(t.id, 24 * 60)
  await record(agent, project, t.id, { kind: 'handoff', to: 'today' })
  await page.reload()
  // Still unfolded.
  await expect(card.getByRole('button', { name: 'Show less' })).toBeVisible()
  await expect(story.getByRole('heading')).toHaveCount(2)
  const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  await expect(story.getByRole('heading').last()).toHaveText(day(new Date()))
  const last = story
    .locator(':scope > li')
    .filter({ has: page.getByRole('heading') })
    .last()
  await expect(last).toContainText('handed the work to today')
  await expect(last).not.toContainText('yesterday')
})

test('a stalled build says why, and a wait pairs into one row with its duration', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Quiet build', status: 'in_progress' })
  const wait = await record(agent, project, t.id, {
    kind: 'wait_start',
    agent: 'orchestrator',
    reason: 'other',
    note: 'spec',
  })
  // The wait ran for 1 min 25 s: its start is put that long before now, as the rest is aged below.
  inDatabase((db) =>
    db
      .prepare('update ticket_events set at = ? where id = ?')
      .run(new Date(Date.now() - 85_000).toISOString(), wait.waitId),
  )
  await record(agent, project, t.id, { kind: 'wait_end', agent: 'orchestrator', note: 'spec approved' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })
  await record(agent, project, t.id, {
    kind: 'span_end',
    phase: 'build',
    note: 'run returned before the builder reported',
  })
  // Forty minutes of silence since the build ended: stalled, and the header says why.
  age(t.id, 40)

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const line = card.getByTestId('work-line')
  await expect(line).toHaveAttribute('data-state', 'no-word')
  await expect(line).toHaveAccessibleName(/No word (39|40) min/)
  await expectTooltip(line, /nothing open since the build ended \(/)
  await card.getByRole('button', { name: 'Show more' }).click()
  const events = card.getByRole('list', { name: 'Timeline story' })
  await expect(events).toContainText('waited for spec · 1 min 25 s: spec approved')
  await expect(events).not.toContainText('waiting for spec')
  await expect(events).toContainText('ended build: run returned before the builder reported')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('an event row with a long claimed name and a long sub-identity fits 390px', async ({
    page,
    project,
    human,
    playwright,
    baseURL,
  }, info) => {
    const orchName = `orch-w${info.workerIndex}`
    const sub = `${orchName}/builder-with-a-long-sub-identity/importer-lane-one`
    const worker = await as(playwright, baseURL, `orchestrator:${orchName}`, { 'X-Agent-Name': sub })
    try {
      const t = await create(human, project, { title: 'Narrow timeline', status: 'in_progress' })
      await record(worker, project, t.id, {
        kind: 'span_start',
        phase: 'verification',
        agent: `${orchName}/verifier-for-the-importer-lane`,
        note: 'checking the importer against the sample files',
      })

      await page.goto(`/projects/${project.id}/features/${t.id}`)
      const card = page.getByRole('region', { name: 'Timeline' })
      await card.getByRole('button', { name: 'Show more' }).click()
      const events = card.getByRole('list', { name: 'Timeline story' })
      const run = events.locator(':scope > li').filter({ hasText: 'started verification' })
      await expect(run.getByTestId('event-by')).toContainText(sub)
      await expect(run.getByTestId('claimed-name')).toHaveText(`${orchName}/verifier-for-the-importer-lane`)
      expect(await scrollsSideways(page)).toBe(false)

      // The actor line sits above its run; the time and the sentence share one line.
      const row = run.locator(':scope > ul > li').first()
      const time = row.locator('time')
      const sentence = row.getByText(/^started verification/)
      const actor = run.getByTestId('claimed-name')
      const [tBox, sBox, aBox] = [
        await time.boundingBox(),
        await sentence.boundingBox(),
        await actor.boundingBox(),
      ]
      expect(Math.abs(tBox!.y - sBox!.y)).toBeLessThan(6)
      expect(aBox!.y + aBox!.height).toBeLessThanOrEqual(tBox!.y + 1)

      // Each part keeps a readable width: none is squeezed to a sliver.
      const recorder = run.getByTestId('event-by').locator('[data-role="worker"]').first()
      for (const part of [sentence, recorder, actor])
        expect((await part.boundingBox())!.width).toBeGreaterThan(150)
      // And none runs past the list's right edge, where a clipping card would hide it.
      const list = (await events.boundingBox())!
      for (const part of [sentence, recorder, actor]) {
        const box = (await part.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(list.x + list.width + 1)
      }
      await run.screenshot({ path: test.info().outputPath('event-run-390.png') })
    } finally {
      await worker.dispose()
    }
  })
})

test('a stall in another active stage names that stage in its why, on the ticket page', async ({
  page,
  project,
  human,
  agent,
}) => {
  // An active stage after the first one (In progress), so the stall names it.
  await ok(human.post(`/api/projects/${project.id}/stages`, { data: { name: 'Bug Found', kind: 'active' } }))
  const stages = await ok<{ key: string; name: string }[]>(human.get(`/api/projects/${project.id}/stages`))
  const t = await create(human, project, {
    title: 'Crash on import',
    status: stages.find((s) => s.name === 'Bug Found')!.key,
  })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })
  await record(agent, project, t.id, { kind: 'span_end', phase: 'build' })
  age(t.id, 40)

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const line = card.getByTestId('work-line')
  await expect(line).toHaveAttribute('data-state', 'no-word')
  await expect(line).toHaveAccessibleName(/No word \d+ min/)
  await expectTooltip(line, /in Bug Found, no agent heard from since/)
})
