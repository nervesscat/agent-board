import type { Locator, Page } from '@playwright/test'

import { startedAt, yesterdayNoon } from './db'
import { expect, expectTooltip, ok, section, test } from './fixtures'
import { create, quietTicket, record, reviewTicket, stalledTicket } from './workTimeline'

/**
 * On a desktop the Overview's first row is Needs you alone, and the second row is Lost contact, In progress
 * and Done today in that order; every card is as tall as the others whatever it holds, and what does
 * not fit scrolls under the card's header. On a phone the cards keep the layout's order, stacked,
 * and grow with their content instead: the page scrolls, not the card.
 */

const content = (card: Locator) => card.locator('[data-slot="card-content"]')
const header = (card: Locator) => card.locator('[data-slot="card-header"]')

async function overflows(card: Locator) {
  const area = content(card)
  const m = await area.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    overflowY: getComputedStyle(el).overflowY,
  }))
  expect(m.overflowY).toBe('auto')
  expect(m.scrollHeight).toBeGreaterThan(m.clientHeight)
  expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth)
  // Scrolled, the header stays where it is, in view.
  const before = (await header(card).boundingBox())!.y
  await area.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  expect(await area.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await header(card).boundingBox())!.y).toBe(before)
  await expect(header(card)).toBeVisible()
  await area.evaluate((el) => el.scrollTo(0, 0))
}

const height = async (l: Locator) => (await l.boundingBox())!.height

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled', fullPage })

test('the Overview cards are as tall as each other and scroll what does not fit', async ({
  page,
  project,
  api,
  human,
}) => {
  // Many tickets waiting for a look fill Needs you; one is in progress.
  for (let i = 1; i <= 24; i++) await api.ticket({ title: `Ready for a look ${i}`, status: 'review' })
  await api.ticket({ title: 'Being built', status: 'in_progress' })
  // Enough finished today to run past the cap, as Needs you does.
  for (let i = 1; i <= 8; i++) {
    const t = await api.ticket({ title: `Shipped today ${i}`, status: 'todo' })
    await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'done' } }))
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  const inProgress = section(page, 'In progress')
  const doneToday = section(page, 'Done today')
  const lost = section(page, 'Lost contact')
  await expect(needsYou).toContainText('Ready for a look 24')
  await expect(inProgress).toContainText('Being built')
  await expect(doneToday).toContainText('Shipped today 8')
  await expect(lost).toContainText('No lost contact')

  // Every card of the grid is the same fixed height, whatever it holds.
  const desktop = await height(needsYou)
  expect(desktop).toBeGreaterThan(300)
  expect(desktop).toBeLessThan(500)
  for (const card of [inProgress, doneToday, lost]) expect(await height(card)).toBe(desktop)
  // Needs you has the first row to itself, across the grid's width.
  const needsBox = (await needsYou.boundingBox())!
  const lostBox = (await lost.boundingBox())!
  expect(lostBox.y).toBeGreaterThan(needsBox.y + needsBox.height - 1)
  // The second row, left to right: Lost contact, In progress, Done today.
  const inProgressBox = (await inProgress.boundingBox())!
  const doneBox = (await doneToday.boundingBox())!
  expect(inProgressBox.y).toBe(lostBox.y)
  expect(doneBox.y).toBe(lostBox.y)
  expect(lostBox.x).toBeLessThan(inProgressBox.x)
  expect(inProgressBox.x).toBeLessThan(doneBox.x)
  expect(Math.round(lostBox.x)).toBe(Math.round(needsBox.x))
  expect(Math.round(doneBox.x + doneBox.width)).toBe(Math.round(needsBox.x + needsBox.width))
  await overflows(needsYou)
  await overflows(doneToday)
  // In progress and Lost contact fit, and do not scroll; their areas still scroll once they need to.
  for (const card of [inProgress, lost]) {
    expect(await content(card).evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
    expect(await content(card).evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  }
  await shot(page, 'desktop', true)

  await page.setViewportSize({ width: 390, height: 844 })
  // Capped first, all four cards in one shot: three entries each, and the way to see the rest.
  await page.evaluate(() => window.scrollTo(0, 0))
  // A phone keeps the layout's order, stacked, with no row of its own.
  const phoneY = async (card: Locator) => (await card.boundingBox())!.y
  expect(await phoneY(needsYou)).toBeLessThan(await phoneY(inProgress))
  expect(await phoneY(inProgress)).toBeLessThan(await phoneY(doneToday))
  expect(await phoneY(doneToday)).toBeLessThan(await phoneY(lost))
  await shot(page, 'phone-capped', true)
  // On a phone each card shows its first three entries and a way to see the rest; no nested scroll.
  for (const card of [needsYou, doneToday]) {
    const rows = content(card).locator('li')
    await expect(rows.nth(3)).toBeHidden()
    const more = card.getByRole('button', { name: /View all/ })
    await expect(more).toBeVisible()
    await more.click()
    await expect(rows.nth(3)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Show fewer' })).toBeVisible()
  }
  // Every card and its scrolling area stay within the phone's width.
  for (const card of [needsYou, inProgress, doneToday, lost]) {
    const b = (await card.boundingBox())!
    expect(b.x + b.width).toBeLessThanOrEqual(390)
    expect(await content(card).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  expect(await content(needsYou).evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  await doneToday.scrollIntoViewIfNeeded()
  await shot(page, 'phone')
})

test('a stalled ticket says why and since when, in the same words on Needs you, In progress, the board and the list', async ({
  page,
  project,
  human,
  agent,
}) => {
  const { t } = await stalledTicket(human, agent, project)
  const quiet = await quietTicket(human, agent, project)
  const turn = await reviewTicket(human, project)
  const title = new RegExp(`#${t.id} Ship the importer`)
  // Nothing is open: the why is the build that ended 40 minutes ago.

  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  const row = needsYou.getByRole('listitem').filter({
    has: page.getByRole('link', { name: new RegExp(`No word \\d+ min: #${t.id} Ship the importer`) }),
  })
  const rowLine = row.getByTestId('work-line')
  await expect(rowLine).toHaveAttribute('data-state', 'no-word')
  await expect(rowLine).toHaveAccessibleName(/No word \d+ min/)
  await expectTooltip(rowLine, /nothing open since the build ended \((\w+ \d+, )?\d{1,2}:\d{2}\s*[AP]M\)/)
  await expect(row).toContainText('claude')
  await expect(row).not.toContainText('silent')
  // A review ticket's row carries its turn, counted from the stage it entered.
  const turnRow = needsYou
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: new RegExp(`#${turn.t.id} Waiting for a look`) }) })
  await expect(turnRow.getByTestId('work-line')).toHaveAttribute('data-state', 'your-turn')
  await expect(turnRow.getByTestId('work-line')).toHaveAccessibleName(/Your turn · waiting 2 d/)
  // In progress: the same one line, with nothing that says it a second time under it.
  const progress = section(page, 'In progress')
    .getByRole('listitem')
    .filter({ hasText: `#${t.id} Ship the importer` })
  await expect(progress.getByTestId('work-line')).toHaveAttribute('data-state', 'no-word')
  await expect(progress.getByTestId('work-line')).toHaveAccessibleName(/No word \d+ min/)
  await expect(progress).not.toContainText(/last heard|last word/i)
  // A live agent with no progress post in over a day reads Quiet, and a lane's post lifts it out.
  const quietRow = section(page, 'In progress')
    .getByRole('listitem')
    .filter({ hasText: `#${quiet.t.id} Quiet importer` })
  await expect(quietRow.getByTestId('work-line')).toHaveAttribute('data-state', 'quiet')
  await expect(quietRow.getByTestId('work-line')).toHaveAccessibleName(/Quiet 1 d/)
  // It started yesterday but is still being worked, so Carrying over leaves it out. The ticket in review
  // that started yesterday is there, with the same line as the Needs you row.
  startedAt(turn.t.id, yesterdayNoon())
  await page.reload()
  const carrying = section(page, 'Carrying over')
  await expect(carrying.getByRole('listitem').filter({ hasText: 'Quiet importer' })).toHaveCount(0)
  const carried = carrying.getByRole('listitem').filter({ hasText: `#${turn.t.id} Waiting for a look` })
  await expect(carried.getByTestId('work-line')).toHaveAttribute('data-state', 'your-turn')
  await expect(carried.getByTestId('work-line')).toHaveAccessibleName(/Your turn · waiting 2 d/)
  await ok(
    agent.post(`/api/tickets/${quiet.lane.id}/updates`, {
      data: { body: 'lane: tests pass', progress: true },
    }),
  )
  await page.reload()
  const quietAgain = section(page, 'In progress')
    .getByRole('listitem')
    .filter({ hasText: `#${quiet.t.id} Quiet importer` })
  await expect(quietAgain.getByTestId('work-line')).not.toHaveAccessibleName(/Quiet/)

  // The board card and the list row: the same one line, no second badged one.
  await page.goto(`/projects/${project.id}/features?view=board`)
  const card = page.getByRole('link', { name: title })
  await expect(card.getByTestId('work-line')).toHaveAttribute('data-state', 'no-word')
  await expect(card.getByTestId('work-line')).toHaveAccessibleName(/No word \d+ min/)
  await expect(card.getByTestId('work-line')).toHaveCount(1)
  await page.getByRole('tab', { name: 'List' }).click()
  const listRow = page.getByRole('link', { name: title })
  await expect(listRow.getByTestId('work-line')).toHaveAccessibleName(/No word \d+ min/)
  await expect(listRow.getByTestId('work-line')).toHaveCount(1)
})

test('In progress says what a ticket waits on and since when, when a person has to act', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Approve the copy', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'spec' })
  await record(agent, project, t.id, { kind: 'wait_start', reason: 'human', note: 'needs the copy approved' })

  await page.goto(`/projects/${project.id}`)
  const row = section(page, 'In progress')
    .getByRole('listitem')
    .filter({ hasText: `#${t.id} Approve the copy` })
  await expect(row.getByTestId('work-line')).toHaveAttribute('data-state', 'waiting')
  // Its name and how long are in sight, since when is behind them.
  await expect(row.getByTestId('work-line')).toHaveText(/^ Waiting on you \d+ min$/)
  await expectTooltip(row.getByTestId('work-line'), /^Waiting on you\nsince \d{1,2}:\d{2}\s*[AP]M$/)
})

test('Needs you lists a ticket whose agent is waiting on the human, and links to it', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Approve the copy', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'spec' })
  await record(agent, project, t.id, {
    kind: 'wait_start',
    reason: 'human',
    note: 'needs the copy approved',
  })

  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  // What the agent waits for is the row; who waits and since when is behind the time.
  const link = needsYou.getByRole('link', { name: 'needs the copy approved' })
  const row = needsYou
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'needs the copy approved' }) })
  await expect(row).toContainText(`#${t.id} Approve the copy`)
  await expectTooltip(row.getByText(/^(just now|\d+ min ago)$/), /^By claude, .+[AP]M$/)
  await expect(link).toHaveAttribute('href', new RegExp(`/projects/${project.id}/features/${t.id}`))
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${t.id}`))
})

test('a ticket handed over while its agent still waits on the human says how long it has been in review', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Approve the copy', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'wait_start', reason: 'human', note: 'needs the copy approved' })
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))

  await page.goto(`/projects/${project.id}`)
  const row = section(page, 'Needs you')
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: `#${t.id} Approve the copy`, exact: true }) })
  await expect(row).toContainText('In review')
  await expect(row.getByTestId('work-line')).toHaveAttribute('data-state', 'your-turn')
  await expect(row.getByTestId('work-line')).toHaveText(/^\s*\d+ min$/)
})

test('Needs you keeps threads only on tickets being worked, not on done or lined-up ones', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  /** The human's question and an agent's answer under it: a thread waiting on the human. */
  const waitingThread = async (ticketId: number, words: string) => {
    const post = await ok<{ id: number }>(
      human.post(`/api/tickets/${ticketId}/updates`, { data: { body: `${words}?`, progress: false } }),
    )
    await ok(
      agent.post('/api/comments', {
        data: { parentType: 'update', parentId: post.id, body: `${words}: done` },
      }),
    )
  }
  const done = await api.ticket({ title: 'Shipped and quiet', status: 'done' })
  const todo = await api.ticket({ title: 'Lined up and quiet', status: 'todo' })
  const working = await api.ticket({ title: 'Being worked', status: 'in_progress' })
  await waitingThread(done.id, 'Closed question')
  await waitingThread(todo.id, 'Lined up question')
  await waitingThread(working.id, 'Open question')

  await page.goto(`/projects/${project.id}`)
  const needsYou = section(page, 'Needs you')
  await expect(needsYou.locator('li').filter({ hasText: 'Open question' })).toBeVisible()
  await expect(needsYou).not.toContainText('Closed question')
  await expect(needsYou).not.toContainText('Lined up question')
  // The header count is the entries shown: the one thread, and nothing else.
  await expect(needsYou.locator('[data-slot="card-title"] span')).toHaveText('1')
  await expect(needsYou.locator('li')).toHaveCount(1)
})

test('a ticket a person moves into work is not shown as worked until an agent takes it', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Moved by hand', status: 'todo' })
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))

  await page.goto(`/projects/${project.id}/features?view=board`)
  const line = page.getByRole('link', { name: new RegExp(`#${t.id} Moved by hand`) }).getByTestId('work-line')
  await expect(line).toHaveAccessibleName('Nothing open')
  await expect(line).toHaveAttribute('data-state', 'nothing')

  await ok(agent.post(`/api/tickets/${t.id}/claim`, { data: { branch: 'feat/by-hand' } }))
  await page.reload()
  await expect(line).toHaveAttribute('data-state', 'working')
  await expect(line).toHaveAccessibleName('Working now · no word yet')
})

test('a busy card with no other badge shows what it is doing now, as icon and time', async ({
  page,
  project,
  human,
  agent,
}) => {
  const t = await create(human, project, { title: 'Building right now', status: 'in_progress' })
  await record(agent, project, t.id, { kind: 'span_start', phase: 'build' })

  await page.goto(`/projects/${project.id}/features?view=board`)
  const card = page.getByRole('link', { name: new RegExp(`#${t.id} Building right now`) })
  const line = card.getByTestId('work-line')
  await expect(line).toHaveAttribute('data-state', 'working')
  await expect(line).toHaveAccessibleName(/Working now · last word \d+ min/)
  await expect(card.getByTestId('work-line')).toHaveCount(1)
})

test('Carrying over is a full row of its own and caps the same way, at desktop and on a phone', async ({
  page,
  project,
  api,
}) => {
  // Twenty blocked tickets started yesterday: enough to run past the phone cap, and the desktop height.
  for (let i = 1; i <= 20; i++) {
    const t = await api.ticket({ title: `Carried over ${i}`, status: 'blocked' })
    startedAt(t.id, yesterdayNoon())
  }
  // One that started yesterday and is still being worked is not carried over.
  const working = await api.ticket({ title: 'Still being worked', status: 'in_progress' })
  startedAt(working.id, yesterdayNoon())

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/projects/${project.id}`)
  const carrying = section(page, 'Carrying over')
  const needsYou = section(page, 'Needs you')
  const inProgress = section(page, 'In progress')
  const doneToday = section(page, 'Done today')
  const lost = section(page, 'Lost contact')
  await expect(carrying).toContainText('Carried over 20')
  await expect(carrying).not.toContainText('Still being worked')
  // One line per carried-over ticket, the same one every row draws.
  await expect(carrying.getByTestId('work-line')).toHaveCount(20)

  // Its own row, below every other card.
  const box = (await carrying.boundingBox())!
  for (const card of [needsYou, inProgress, doneToday, lost]) {
    const b = (await card.boundingBox())!
    expect(box.y).toBeGreaterThan(b.y + b.height - 1)
  }
  // Full row: from the grid's left edge to its right edge.
  const above = await Promise.all(
    [needsYou, inProgress, doneToday, lost].map(async (card) => (await card.boundingBox())!),
  )
  expect(Math.round(box.x)).toBe(Math.round(Math.min(...above.map((b) => b.x))))
  expect(Math.round(box.x + box.width)).toBe(Math.round(Math.max(...above.map((b) => b.x + b.width))))
  // The same fixed height as the other scroll cards, its content scrolling under the header.
  expect(await height(carrying)).toBe(await height(needsYou))
  await overflows(carrying)
  await shot(page, 'carrying-desktop', true)

  await page.setViewportSize({ width: 390, height: 844 })
  // The first three rows and a way to see the rest, like Needs you; no nested scroll while capped.
  const rows = content(carrying).locator('li')
  await expect(rows.nth(3)).toBeHidden()
  const more = carrying.getByRole('button', { name: /View all/ })
  await expect(more).toBeVisible()
  expect(await content(carrying).evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  await shot(page, 'carrying-phone', true)
  await more.click()
  await expect(rows.nth(3)).toBeVisible()
  await expect(carrying.getByRole('button', { name: 'Show fewer' })).toBeVisible()
  const phone = (await carrying.boundingBox())!
  expect(phone.x + phone.width).toBeLessThanOrEqual(390)
  expect(await content(carrying).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
