import { expect, test } from './fixtures'
import { age, create, errorsOn, record, scrollsSideways } from './workTimeline'

/**
 * The chart's insides: a row per agent, the details popover, the live now line, and the phone layout.
 */

test('the chart has a row per agent, its work and waits on its own row', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  const t = await create(human, project, { title: 'Rows of work', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder-sub-1' })
  await record(agent, project, t.id, { kind: 'wait_start', reason: 'lock', agent: 'orchestrator' })
  age(t.id, 30)
  await record(agent, project, t.id, { kind: 'heartbeat', agent: 'builder-sub-1' })
  // The orchestrator's wait closes at its own last signal, so it keeps a live heartbeat of its own.
  await record(agent, project, t.id, { kind: 'heartbeat', agent: 'orchestrator' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const bar = card.getByTestId('work-timeline')
  // One row per agent with a span or a wait, named by the agent.
  await expect(bar.getByText('builder-sub-1', { exact: true })).toBeVisible()
  await expect(bar.getByText('orchestrator', { exact: true })).toBeVisible()
  const build = bar.locator('[data-kind="span"][data-phase="build"]')
  const lock = bar.locator('[data-kind="wait"][data-reason="lock"]')
  await expect(build).toHaveText('build')
  await expect(lock).toHaveText('lock')
  // The span and the wait are on different rows: they are not siblings in one track.
  expect(
    await build.evaluate((el, other) => el.parentElement === other.parentElement, await lock.elementHandle()),
  ).toBe(false)
  await card.screenshot({ path: test.info().outputPath('work-timeline-rows.png') })
  expect(errors).toEqual([])
})

test('a sub-identity reads as the name it works as, its parent before it and the whole name on hover', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  const t = await create(human, project, { title: 'Names that fit', status: 'in_progress' })
  // Two agents working under `opencode`: a short name, and one too long for the label's column.
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'opencode/builder-832' })
  await record(agent, project, t.id, {
    kind: 'span_start',
    phase: 'review',
    agent: 'opencode/orchestrator-with-a-long-name',
  })
  // The orchestrator handed the work to both: they sit under its row in the chart.
  await record(agent, project, t.id, { kind: 'handoff', from: 'opencode', to: 'opencode/builder-832' })
  await record(agent, project, t.id, {
    kind: 'handoff',
    from: 'opencode',
    to: 'opencode/orchestrator-with-a-long-name',
  })
  age(t.id, 40)
  const long = 'opencode/orchestrator-with-a-long-name'

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
  const label = (full: string) => bar.locator(`[data-testid="agent-label"][aria-label^="${full}"]`)

  // The leaf is the name it works as; the parent it works under sits before it, quiet, with a slash.
  const short = label('opencode/builder-832')
  await expect(short).toContainText('builder-832')
  await expect(short).toContainText('opencode/')
  await expect(short.locator('span').first()).toHaveClass(/text-muted-foreground/)

  // A name longer than its column is cut at a word boundary, never mid-word.
  await expect(label(long)).toContainText('orchestrator…')

  // The whole name and the agent it works under are the label's own name and its tooltip.
  await expect(short).toHaveAttribute('aria-label', 'opencode/builder-832, sub-agent of opencode')
  await expect(label(long)).toHaveAttribute('aria-label', `${long}, sub-agent of opencode`)

  // Nothing is clipped by its column: the leaf fits the label's line at both widths.
  const clips = async () =>
    bar.evaluate((root) =>
      [...root.querySelectorAll('[data-testid="agent-label"]')]
        .filter((el) => (el.getAttribute('aria-label') ?? '').includes('/'))
        .map((el) => {
          const leaf = el.querySelector('span:last-child')!
          return { text: leaf.textContent, over: leaf.scrollWidth > leaf.clientWidth + 1 }
        }),
    )
  expect(await clips()).toEqual([
    { text: 'builder-832', over: false },
    { text: 'orchestrator…', over: false },
  ])
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await clips()).toEqual([
    { text: 'builder-832', over: false },
    { text: 'orchestrator…', over: false },
  ])
  // On a phone each label sits above its own row, and the page itself does not scroll sideways.
  const above = await bar.evaluate((root) =>
    [...root.querySelectorAll('[data-testid="agent-label"]')].every((el) => {
      const track = el.closest('div.flex')!.children[1] as HTMLElement
      return el.getBoundingClientRect().bottom <= track.getBoundingClientRect().top + 1
    }),
  )
  expect(above).toBe(true)
  expect(await scrollsSideways(page)).toBe(false)
  await bar.screenshot({ path: test.info().outputPath('agent-labels-390.png') })
  expect(errors).toEqual([])
})

test('the chart scrolls under the ticket’s sticky header: its labels never paint over it', async ({
  page,
  project,
  human,
  agent,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  const t = await create(human, project, {
    title: 'A title long enough to fill the ticket header and wrap under it',
    status: 'in_progress',
  })
  await record(agent, project, t.id, { kind: 'handoff', from: 'opencode', to: 'opencode/builder-832' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'opencode/builder-832' })
  await record(agent, project, t.id, { kind: 'wait_start', reason: 'lock', agent: 'opencode' })
  age(t.id, 30)

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
  await expect(bar).toBeVisible()
  // The page draws its cards in turn: until the feed, its last one, is there, it is too short to scroll this far.
  await expect(page.getByText('No posts yet.')).toBeVisible()
  // Scroll the chart up so its first rows sit inside the ticket header's own box.
  const top = await bar.evaluate((el) => el.getBoundingClientRect().top + window.scrollY - 60)
  await page.evaluate((y) => window.scrollTo(0, y), top)
  await page.waitForTimeout(200)

  // The ticket header is the one with the line of who opened the ticket and when; it is sticky and opaque.
  const hit = await page.evaluate(() => {
    const header = [...document.querySelectorAll('header')].find((h) => h.querySelector('[data-fact]'))!
    const hr = header.getBoundingClientRect()
    const under = [...document.querySelectorAll('[data-testid="agent-label"]')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.top < hr.bottom - 2 && r.bottom > hr.top + 2
      })
      .map((el) => {
        const r = el.getBoundingClientRect()
        const at = document.elementFromPoint(Math.max(2, r.left + 6), r.top + 4)
        return { label: el.getAttribute('aria-label'), inHeader: !!at?.closest('header') }
      })
    return { headerTop: Math.round(hr.top), under }
  })
  // The labels do overlap the header's box (the chart is scrolled under it)…
  expect(hit.under.length).toBeGreaterThan(0)
  expect(hit.headerTop).toBeGreaterThan(0)
  // …and the header paints above every one of them.
  expect(hit.under).toEqual(hit.under.map((u) => ({ ...u, inHeader: true })))
  await page.screenshot({ path: test.info().outputPath('labels-under-ticket-header.png') })
})

test('a delegated build: the builder on its own row, the orchestrator’s wait drawn as a connector, no second bar', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  const t = await create(human, project, { title: 'Delegated build', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'handoff', from: 'orchestrator', to: 'builder-sub-1' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder-sub-1' })
  // The delegation needs the server to keep a wait's `on`. Until it does, this test skips.
  const waited = await agent.post(`/api/projects/${project.id}/tickets/${t.id}/events`, {
    data: { kind: 'wait_start', reason: 'builder', agent: 'orchestrator', on: 'builder-sub-1' },
  })
  const read = (await (await human.get(`/api/tickets/${t.id}/events`)).json()) as {
    timeline: { waits: { on?: string }[] }
  }
  test.skip(
    !waited.ok() || read.timeline.waits[0]?.on !== 'builder-sub-1',
    'needs the server to keep a wait’s `on`',
  )
  age(t.id, 30)
  await record(agent, project, t.id, { kind: 'heartbeat', agent: 'builder-sub-1' })
  // The orchestrator's wait closes at its own last signal, so it keeps a live heartbeat of its own.
  await record(agent, project, t.id, { kind: 'heartbeat', agent: 'orchestrator' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const bar = card.getByTestId('work-timeline')
  // The builder's first signal came 30 minutes after its start, past the lease: none of that silence counts, only
  // the seconds since that signal, which read as under a minute. The totals are folded with the story.
  await expect(card.getByTestId('work-summary')).toHaveCount(0)
  await card.getByRole('button', { name: 'Show more' }).click()
  await expect(card.getByTestId('work-summary')).toContainText('Worked under a minute')
  await expect(card.getByTestId('work-summary')).toContainText('Waited 0')
  await expect(card.getByTestId('work-summary')).not.toContainText('On you')
  const span = bar.locator('[data-kind="span"][data-phase="build"]')
  await expect(span).toHaveText('build')
  // The delegation is a connector on the orchestrator’s row, not a second bar over the builder’s.
  const delegation = bar.locator('[data-kind="delegation"][data-on="builder-sub-1"]')
  await expect(delegation).toHaveCount(1)
  await expect(delegation).toContainText('delegated to builder-sub-1')
  await expect(bar.locator('[data-kind="wait"]')).toHaveCount(0)
  expect(
    await span.evaluate(
      (el, other) => el.parentElement === other.parentElement,
      await delegation.elementHandle(),
    ),
  ).toBe(false)
  await expect(bar.locator('[data-kind="human-overlay"]')).toHaveCount(0)
  await card.screenshot({ path: test.info().outputPath('delegated-build-timeline.png') })
  expect(errors).toEqual([])
})

test('a human wait is amber and filled on the waiting agent’s row, not hatched over the work', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Waiting on a person', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder-sub-1' })
  const { waitId } = await record(agent, project, t.id, {
    kind: 'wait_start',
    reason: 'human',
    agent: 'orchestrator',
  })
  age(t.id, 10)
  await record(agent, project, t.id, { kind: 'wait_end', waitId, agent: 'orchestrator' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Timeline' })
  const bar = card.getByTestId('work-timeline')
  await card.getByRole('button', { name: 'Show more' }).click()
  await expect(card.getByTestId('work-summary')).toBeVisible()
  await expect(card.getByTestId('work-summary')).not.toContainText('On you')
  const humanWait = bar.locator('[data-kind="wait"][data-reason="human"]')
  await expect(humanWait).toHaveText('human')
  await expect(humanWait).toHaveClass(/bg-amber-500/)
  expect(await humanWait.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none')
  await expect(bar.locator('[data-kind="human-overlay"]')).toHaveCount(0)
})

test('a span without a report opens its facts and says so, by click and by Enter from the keyboard', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Details on demand', status: 'in_progress' })
  await record(agent, project, t.id, {
    kind: 'span_start',
    phase: 'review',
    round: 2,
    agent: 'reviewer-sub-1',
  })
  age(t.id, 20)
  await record(agent, project, t.id, { kind: 'span_end', agent: 'reviewer-sub-1' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
  const span = bar.locator('[data-kind="span"][data-phase="review"]')
  await expect(span).toHaveText('review r2')
  await span.click()
  const details = page.getByRole('dialog')
  await expect(details).toBeVisible()
  await expect(details).toContainText('reviewer-sub-1')
  await expect(details).toContainText('via')
  await expect(details).toContainText('review round 2')
  await expect(details).toContainText('Duration')
  await expect(details).toContainText('No report for this run.')
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)

  // From the keyboard: the segment takes focus, and Enter opens the same details.
  await span.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toContainText('Duration')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a live ticket draws its open segment growing to a now line at the right edge', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Still going', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder-sub-1' })
  age(t.id, 15)
  await record(agent, project, t.id, { kind: 'heartbeat', agent: 'builder-sub-1' })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
  await expect(bar).toHaveAttribute('data-live', 'true')
  const span = bar.locator('[data-kind="span"][data-phase="build"]')
  await expect(span).toHaveAttribute('data-open', 'true')
  const now = bar.locator('[data-kind="now"]').first()
  await expect(now).toBeAttached()
  // The open span runs to the now line, the line at the track’s right edge.
  const spanBox = (await span.boundingBox())!
  const nowBox = (await now.boundingBox())!
  expect(Math.abs(spanBox.x + spanBox.width - nowBox.x)).toBeLessThan(4)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the labels sit above their rows, the chart fits the phone and now is at its right edge', async ({
    page,
    project,
    human,
    agent,
  }) => {
    const t = await create(human, project, { title: 'A long ticket', status: 'in_progress' })
    await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder-sub-1' })
    age(t.id, 200)

    await page.goto(`/projects/${project.id}/features/${t.id}`)
    const bar = page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
    await expect(bar.locator('[data-kind="span"]')).toBeVisible()
    expect(await scrollsSideways(page)).toBe(false)
    // All the geometry is read in one go, so the page cannot scroll between the boxes.
    const geometry = await bar.evaluate((root) => {
      const box = (el: Element | null) => {
        const r = el!.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
      }
      const label = [...root.querySelectorAll('span.truncate')].find(
        (el) => el.textContent === 'builder-sub-1',
      )
      return {
        chart: { ...box(root), scrollable: root.scrollWidth > root.clientWidth },
        now: box(root.querySelector('[data-kind="now"]')),
        label: box(label ?? null),
        span: box(root.querySelector('[data-kind="span"]')),
      }
    })
    // A 200 minute track no longer scrolls: it is drawn to the phone's width, ending at now.
    expect(geometry.chart.scrollable).toBe(false)
    expect(geometry.chart.right).toBeLessThanOrEqual(390)
    expect(geometry.now.x).toBeGreaterThanOrEqual(geometry.chart.x - 1)
    expect(geometry.now.right).toBeLessThanOrEqual(geometry.chart.right + 1)
    // The row's label sits above its track, and the segment is inside the chart, with height.
    expect(geometry.label.bottom).toBeLessThanOrEqual(geometry.span.y + 1)
    expect(geometry.span.y).toBeGreaterThanOrEqual(geometry.chart.y)
    expect(geometry.span.bottom).toBeLessThanOrEqual(geometry.chart.bottom + 1)
    await bar.screenshot({ path: test.info().outputPath('work-timeline-390.png') })
  })
})
