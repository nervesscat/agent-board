import type { Page } from '@playwright/test'

import { expect, expectTooltip, test, tooltip } from './fixtures'
import { writeReport } from './runReports'
import { age, create, errorsOn, record, scrollsSideways } from './workTimeline'

/**
 * The model, effort and CLI a run has, on the ticket page: the model in the Timeline's header, the rest behind its
 * info icon, and all of it in each step's facts. The tip says when the board has only a launcher's word for them; a
 * step with no facts reads "Unknown", never a guessed model.
 */

const timeline = (page: Page) => page.getByRole('region', { name: 'Timeline' }).getByTestId('work-timeline')
/** The model the ticket last ran on, in the card's header. */
const ranOn = (page: Page) => page.getByRole('region', { name: 'Timeline' }).getByTestId('ran-on')
const step = (page: Page, phase: string) =>
  timeline(page).locator(`[data-kind="span"][data-phase="${phase}"]`)

/**
 * A ticket worked by a builder that its launcher started on Haiku 5.5; the builder hands a step to a verifier on Codex
 * (its own facts, sent with the hand-off), and a hunter names no facts at all.
 */
async function workedTicket(
  human: Parameters<typeof create>[0],
  agent: Parameters<typeof record>[0],
  project: Parameters<typeof create>[1],
) {
  const t = await create(human, project, { title: 'Model the run', status: 'in_progress' })
  // The launcher starts the builder: its beat says what it started it with, and the builder's span takes it.
  await record(agent, project, t.id, {
    kind: 'heartbeat',
    agent: 'builder',
    model: 'claude-haiku-5-5',
    effort: 'high',
    cli: 'claude',
  })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build', agent: 'builder' })
  const brief = await record(agent, project, t.id, {
    kind: 'handoff',
    from: 'builder',
    to: 'verifier',
    model: 'gpt-5-codex',
    effort: 'medium',
    cli: 'codex',
  })
  await record(agent, project, t.id, {
    kind: 'span_start',
    phase: 'verify',
    agent: 'verifier',
    runId: brief.runId,
  })
  age(t.id, 10)
  await record(agent, project, t.id, { kind: 'span_end', agent: 'verifier' })
  await record(agent, project, t.id, { kind: 'span_end', agent: 'builder' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'hunt', agent: 'hunter' })
  age(t.id, 5)
  await record(agent, project, t.id, { kind: 'span_end', agent: 'hunter' })
  return t
}

test('the ticket shows the model its run was started with, marked requested, and the step with none as unknown', async ({
  page,
  project,
  human,
  agent,
}) => {
  const errors = errorsOn(page)
  const t = await workedTicket(human, agent, project)
  await page.goto(`/projects/${project.id}/features/${t.id}`)

  // The card's header: the model of its last run that names one, and only that.
  await expect(ranOn(page).locator('span').first()).toHaveText('Haiku 5.5')
  await expect(timeline(page).getByTestId('run-facts')).toHaveCount(0)
  // The effort, the CLI and where the board has them from are behind its icon, by hover and by keyboard.
  const about = page.getByRole('button', { name: 'About Haiku 5.5', exact: true })
  const facts = /^Ran on Haiku 5\.5\nHigh effort\nClaude Code\nAs the agent or its launcher said\./
  await expectTooltip(about, facts)
  await page.mouse.move(0, 0)
  await about.focus()
  await expect(tooltip(page)).toHaveText(new RegExp(facts.source.replaceAll('\\n', '\\s*')))

  // Each step names its own model: the builder's Haiku, the verifier's Codex (a helper's own), and the hunter's none.
  await step(page, 'build').click()
  await expect(page.getByRole('dialog')).toContainText('Haiku 5.5')
  await page.keyboard.press('Escape')
  await step(page, 'verify').click()
  await expect(page.getByRole('dialog')).toContainText('gpt-5-codex')
  await expect(page.getByRole('dialog')).toContainText('Codex')
  await expect(page.getByRole('dialog')).not.toContainText('Haiku')
  await page.keyboard.press('Escape')
  await step(page, 'hunt').click()
  await expect(page.getByRole('dialog')).toContainText('Unknown')
  await page.keyboard.press('Escape')
  // A reload shows the same words: they come from the board, not from the page's state.
  await page.reload()
  await expect(ranOn(page)).toContainText('Haiku 5.5')
  await page.keyboard.press('Escape')
  await timeline(page).screenshot({ path: test.info().outputPath('run-facts-desktop.png') })
  expect(errors).toEqual([])
})

test('a run report carries the facts of its run, not the model its body names', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Report the facts', status: 'in_progress' })
  const span = await record(agent, project, t.id, {
    kind: 'span_start',
    phase: 'build',
    agent: 'builder',
    model: 'gpt-5-codex',
    effort: 'medium',
    cli: 'codex',
  })
  age(t.id, 20)
  await record(agent, project, t.id, { kind: 'span_end', agent: 'builder' })
  await writeReport(agent, project.id, t.id, {
    agent: 'builder',
    runId: span.spanId,
    model: 'haiku',
    sections: { brief: 'The brief was enough to start.' },
  })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await step(page, 'build').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('gpt-5-codex')
  await expect(dialog).toContainText('Codex')
  await expect(dialog).toContainText('Medium effort')
  await expect(dialog).not.toContainText('haiku')
  await page.keyboard.press('Escape')
})

test.describe('on a phone, in light and in dark', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the line and a step fit a 390 px screen with no sideways scroll', async ({
    page,
    project,
    human,
    agent,
  }, testInfo) => {
    const t = await workedTicket(human, agent, project)
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(ranOn(page)).toBeVisible()
    expect(await scrollsSideways(page)).toBe(false)
    // The model sits inside the 390 px screen, not past its edge, and a tap on its icon opens the rest.
    const box = await ranOn(page).boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    await page.getByRole('button', { name: 'About Haiku 5.5', exact: true }).tap()
    await expect(tooltip(page)).toContainText('High effort')
    await page.keyboard.press('Escape')
    await timeline(page).screenshot({ path: testInfo.outputPath('run-facts-phone.png') })
    await step(page, 'build').click()
    await expect(page.getByRole('dialog')).toContainText('Haiku 5.5')
    expect(await scrollsSideways(page)).toBe(false)
    await page.getByRole('dialog').screenshot({ path: testInfo.outputPath('run-facts-phone-step.png') })
  })
})

test.describe('a long model id on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a 100-character model id stays inside the screen, with no sideways scroll', async ({
    page,
    project,
    human,
    agent,
  }) => {
    const long = 'a'.repeat(100)
    const t = await create(human, project, { title: 'A long model id', status: 'in_progress' })
    await record(agent, project, t.id, {
      kind: 'span_start',
      phase: 'build',
      agent: 'builder',
      model: long,
      cli: 'opencode',
    })
    age(t.id, 5)
    await record(agent, project, t.id, { kind: 'span_end', agent: 'builder' })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(ranOn(page)).toContainText(long)
    expect(await scrollsSideways(page)).toBe(false)
    const box = await ranOn(page).boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  })
})

test.describe('a long model id on a phone, in dark', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' })

  test('a 100-character model id fits the screen in dark too', async ({
    page,
    project,
    human,
    agent,
  }, testInfo) => {
    const long = 'b'.repeat(100)
    const t = await create(human, project, { title: 'A long model id in dark', status: 'in_progress' })
    await record(agent, project, t.id, {
      kind: 'span_start',
      phase: 'build',
      agent: 'builder',
      model: long,
      cli: 'opencode',
    })
    age(t.id, 5)
    await record(agent, project, t.id, { kind: 'span_end', agent: 'builder' })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(ranOn(page)).toContainText(long)
    expect(await scrollsSideways(page)).toBe(false)
    const box = await ranOn(page).boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    await timeline(page).screenshot({ path: testInfo.outputPath('run-facts-dark-phone-long-id.png') })
  })
})

test.describe('dark', () => {
  test.use({ colorScheme: 'dark' })

  test('the line and the step read in dark too', async ({ page, project, human, agent }, testInfo) => {
    const t = await workedTicket(human, agent, project)
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(ranOn(page)).toContainText('Haiku 5.5')
    await timeline(page).screenshot({ path: testInfo.outputPath('run-facts-dark.png') })
    await step(page, 'build').click()
    await expect(page.getByRole('dialog')).toContainText('Haiku 5.5')
    await page.getByRole('dialog').screenshot({ path: testInfo.outputPath('run-facts-dark-step.png') })
  })
})

test('a ticket with no runs shows no model, only its empty timeline', async ({ page, project, human }) => {
  const t = await create(human, project, { title: 'Not started yet', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByRole('heading', { name: 'Not started yet' })).toBeVisible()
  // The timeline has answered (with its empty state) before the model is looked for.
  await expect(timeline(page)).toBeVisible()
  await expect(ranOn(page)).toHaveCount(0)
})
