import type { Page } from '@playwright/test'

import type { LeftoverProcess, Leftovers, LeftoverStop } from '#/lib/api'
import { expect, expectTooltip, section, test } from './fixtures'

// The card of what agents left running. The page's requests are answered here, never by the board: a Stop
// that got through would end real processes of the machine the tests run on.

const HOUR = 3_600_000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString()

const item = (pid: number, over: Partial<LeftoverProcess> = {}): LeftoverProcess => ({
  pid,
  start: `s${pid}`,
  command: `node server-${pid}.mjs`,
  reason: 'folder-gone',
  ticket: null,
  folder: `/srv/worktrees/shop-${pid}`,
  // The lowest pid is the oldest, as the board lists them.
  startedAt: ago(200 - pid),
  cpu: 12.4,
  memory: 340 * 1024 ** 2,
  processes: 1,
  ...over,
})

interface Answers {
  items: LeftoverProcess[]
  stopOff?: string | null
  /** What each stop answers for a process; stopped when it says nothing. */
  refuse?: Record<number, LeftoverStop['reason']>
  /** Holds each stop until it is called. */
  hold?: Promise<unknown>
  /** Fails the stop with this status. */
  fail?: number
}

/** Answers the page from `state`, which a stop changes as the board would; returns the pids each stop asked for. */
async function answer(page: Page, state: Answers) {
  const asked: number[][] = []
  await page.route('**/api/leftovers', (route) =>
    route.fulfill({
      json: { supported: true, stopOff: state.stopOff ?? null, items: state.items } satisfies Leftovers,
    }),
  )
  await page.route('**/api/leftovers/stop', async (route) => {
    const { items } = route.request().postDataJSON() as { items: { pid: number; start: string }[] }
    asked.push(items.map((i) => i.pid))
    await state.hold
    if (state.fail) return route.fulfill({ status: state.fail, json: { error: 'the board is busy' } })
    const results = items.map(({ pid, start }): LeftoverStop => {
      const reason = state.refuse?.[pid] ?? null
      return { pid, start, stopped: reason === null, reason }
    })
    const gone = new Set(
      results
        .filter((r) => r.stopped || r.reason === 'ended' || r.reason === 'not-leftover')
        .map((r) => r.pid),
    )
    state.items = state.items.filter((i) => !gone.has(i.pid))
    return route.fulfill({ json: { results } })
  })
  return asked
}

const card = (page: Page) => page.getByRole('region', { name: 'Leftover processes' })
const row = (page: Page, pid: number) =>
  card(page)
    .getByRole('listitem')
    .filter({ hasText: `server-${pid}.mjs` })
const stopOf = (page: Page, pid: number) => page.getByRole('button', { name: `Stop node server-${pid}.mjs` })

test('an agent reads none of it and stops nothing; the human reads the list', async ({ agent, human }) => {
  expect((await agent.get('/api/leftovers')).status()).toBe(403)
  const stop = await agent.post('/api/leftovers/stop', {
    data: { items: [{ pid: 999_999_999, start: 'x' }] },
  })
  expect(stop.status()).toBe(403)
  const list = await human.get('/api/leftovers')
  expect(list.status()).toBe(200)
  // No process is as old as this board asks for (playwright.config.ts).
  expect(await list.json()).toMatchObject({ stopOff: null, items: [] })
})

test('nothing is drawn while nothing is left over', async ({ page, project }) => {
  await answer(page, { items: [] })
  for (const path of ['/?project=all', `/projects/${project.id}`]) {
    const read = page.waitForResponse('**/api/leftovers')
    await page.goto(path)
    await read
    // Read, and drawn: a project with nothing to say has no card on Home, only its name.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('main').getByText('Nothing waiting on you.').first()).toBeVisible()
    await expect(page.getByText('Leftover processes')).toHaveCount(0)
  }
})

test('names each one below the blocks, with its ticket or its deleted folder, age, CPU and memory', async ({
  page,
  project,
  api,
}) => {
  const mine = await api.ticket({ title: 'Ship the cart', status: 'done' })
  await answer(page, {
    items: [
      item(1, {
        reason: 'ticket-closed',
        ticket: { id: mine.id, title: mine.title, projectId: project.id, project: project.name },
        processes: 3,
      }),
      item(2, {
        reason: 'ticket-closed',
        ticket: { id: 7, title: 'Elsewhere', projectId: 999, project: 'Shop' },
      }),
      item(3),
    ],
  })
  await page.goto(`/projects/${project.id}`)
  await expect(card(page).getByRole('listitem')).toHaveCount(3)
  await expect(card(page).locator('[data-slot="card-title"]')).toHaveText(/Leftover processes\s*3/)
  await expect(row(page, 1).getByRole('link')).toHaveText(`#${mine.id} Ship the cart`)
  await expect(row(page, 1)).toContainText('CPU 12%')
  await expect(row(page, 1)).toContainText('340.0 MB')
  await expect(row(page, 1)).toContainText('3 processes')
  await expect(row(page, 1)).toContainText('8 d ago')
  // A ticket of another project says whose it is.
  await expect(row(page, 2).getByRole('link')).toHaveText('Shop #7 Elsewhere')
  await expect(row(page, 2)).not.toContainText('process')
  await expect(row(page, 3)).toContainText('Folder deleted')
  await expectTooltip(row(page, 3).getByText('node server-3.mjs'), '/srv/worktrees/shop-3')
  await expectTooltip(stopOf(page, 3), 'Stop node server-3.mjs')
  await expectTooltip(card(page).getByRole('button', { name: 'Stop all' }), 'Stop all')

  const above = (await section(page, 'Needs you').boundingBox())!
  expect((await card(page).boundingBox())!.y).toBeGreaterThan(above.y + above.height)

  await row(page, 1).getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${mine.id}`))
  // Back shows the card again, on Home too.
  await page.goBack()
  await expect(card(page)).toBeVisible()
  await page.goto('/?project=all')
  await expect(card(page).getByRole('listitem')).toHaveCount(3)
})

test('Stop acts at once: the row waits, then leaves, and the last one takes the card', async ({ page }) => {
  let release = () => {}
  const state: Answers = { items: [item(1), item(2)], hold: new Promise<void>((r) => (release = r)) }
  const asked = await answer(page, state)
  await page.goto('/')
  await stopOf(page, 1).click()
  await expect(stopOf(page, 1)).toBeDisabled()
  await expect(stopOf(page, 2)).toBeEnabled()
  await stopOf(page, 1).click({ force: true })
  release()
  await expect(row(page, 1)).toHaveCount(0)
  await expect(page.getByText('1 process stopped')).toBeVisible()
  // Only one is left: no Stop all.
  await expect(card(page).getByRole('button', { name: 'Stop all' })).toHaveCount(0)
  await stopOf(page, 2).click()
  await expect(card(page)).toHaveCount(0)
  expect(asked).toEqual([[1], [2]])
})

test('a refusal shows on its row, which stays until it is dismissed', async ({ page }) => {
  const state: Answers = { items: [item(1), item(2)], refuse: { 1: 'not-leftover', 2: 'not-allowed' } }
  await answer(page, state)
  await page.goto('/')
  await stopOf(page, 1).click()
  await expect(row(page, 1).getByRole('alert')).toHaveText('Not stopped: it is in use again')
  // The list read again no longer has it: there is nothing to stop, only the reason to put away.
  await expect(stopOf(page, 1)).toHaveCount(0)
  await row(page, 1).getByRole('button', { name: 'Dismiss' }).click()
  await expect(row(page, 1)).toHaveCount(0)
  // One still there can be pressed again.
  await stopOf(page, 2).click()
  await expect(row(page, 2).getByRole('alert')).toHaveText(
    'Not stopped: it belongs to another user of this machine',
  )
  state.refuse = {}
  await stopOf(page, 2).click()
  await expect(card(page)).toHaveCount(0)
})

test('a request that fails says so on the row, and Stop works again', async ({ page }) => {
  const state: Answers = { items: [item(1)], fail: 500 }
  await answer(page, state)
  await page.goto('/')
  await stopOf(page, 1).click()
  await expect(row(page, 1).getByRole('alert')).toHaveText('Not stopped: the board is busy')
  state.fail = undefined
  await stopOf(page, 1).click()
  await expect(card(page)).toHaveCount(0)
})

test('Stop all asks first, naming how many, and stops them in one go', async ({ page }) => {
  const state: Answers = { items: [item(1), item(2), item(3)], refuse: { 2: 'still-running' } }
  const asked = await answer(page, state)
  await page.goto('/')
  const all = card(page).getByRole('button', { name: 'Stop all' })
  await all.click()
  const dialog = page.getByRole('alertdialog', { name: 'Stop 3 leftover processes?' })
  await expect(dialog).toContainText('what they have not saved is lost')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(asked).toEqual([])
  await all.click()
  await dialog.getByRole('button', { name: 'Stop 3 processes' }).click()
  await expect(card(page).getByRole('listitem')).toHaveCount(1)
  await expect(row(page, 2).getByRole('alert')).toHaveText('Not stopped: it did not end when forced to')
  await expect(page.getByText('2 processes stopped')).toBeVisible()
  expect(asked).toEqual([[1, 2, 3]])
})

test('on a preview Stop is off, and the card says why', async ({ page }) => {
  const asked = await answer(page, { items: [item(1), item(2)], stopOff: 'this board is a preview' })
  await page.goto('/')
  await expect(card(page)).toContainText('Stopping is off: this board is a preview on a copy of the data.')
  await expect(stopOf(page, 1)).toBeDisabled()
  await expect(card(page).getByRole('button', { name: 'Stop all' })).toBeDisabled()
  expect(asked).toEqual([])
})

test('works with the keyboard alone, the focus going on to the next one', async ({ page }) => {
  await answer(page, { items: [item(1), item(2), item(3)] })
  await page.goto('/')
  const all = card(page).getByRole('button', { name: 'Stop all' })
  await all.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(all).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(stopOf(page, 1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row(page, 1)).toHaveCount(0)
  await expect(stopOf(page, 2)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(stopOf(page, 3)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(row(page, 3)).toHaveCount(0)
  await expect(stopOf(page, 2)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card(page)).toHaveCount(0)
  await expect(page.locator('main')).toBeFocused()
})

/** Lets the page read its list again: it does by itself every 30 seconds. */
const refresh = async (page: Page) => {
  const read = page.waitForResponse('**/api/leftovers')
  await page.clock.runFor(31_000)
  await read
  // A dialog that closes, or gives the focus back, does so a moment later.
  await page.clock.runFor(1_000)
}

test('the question of Stop all goes with the list it was asked about, and never opens by itself', async ({
  page,
}) => {
  await page.clock.install()
  const state: Answers = { items: [item(1), item(2)] }
  const asked = await answer(page, state)
  await page.goto('/')
  const question = page.getByRole('alertdialog')
  await card(page).getByRole('button', { name: 'Stop all' }).click()
  await expect(question).toBeVisible()
  state.items = []
  await refresh(page)
  await expect(card(page)).toHaveCount(0)
  state.items = [item(3), item(4)]
  await refresh(page)
  await expect(card(page).getByRole('listitem')).toHaveCount(2)
  await expect(question).toHaveCount(0)
  // Others have taken their place at once: it was not asked about these.
  await card(page).getByRole('button', { name: 'Stop all' }).click()
  await expect(question).toBeVisible()
  state.items = [item(5), item(6)]
  await refresh(page)
  await expect(row(page, 5)).toBeVisible()
  await expect(question).toHaveCount(0)
  expect(asked).toEqual([])
})

test('the question closes when only a refused row is left, and the focus goes to that row', async ({
  page,
}) => {
  await page.clock.install()
  const state: Answers = { items: [item(1), item(2), item(3)], refuse: { 1: 'not-leftover' } }
  const asked = await answer(page, state)
  await page.goto('/')
  await stopOf(page, 1).click()
  await expect(row(page, 1).getByRole('alert')).toBeVisible()
  await card(page).getByRole('button', { name: 'Stop all' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toBeVisible()
  state.items = []
  await refresh(page)
  await expect(question).toHaveCount(0)
  await expect(card(page).getByRole('listitem')).toHaveCount(1)
  await expect(row(page, 1).getByRole('button', { name: 'Dismiss' })).toBeFocused()
  expect(asked).toEqual([[1]])
})

test('Stop all stops what its question counted, not what was listed since', async ({ page }) => {
  await page.clock.install()
  const state: Answers = { items: [item(1), item(2)] }
  const asked = await answer(page, state)
  await page.goto('/')
  await card(page).getByRole('button', { name: 'Stop all' }).click()
  const question = page.getByRole('alertdialog', { name: 'Stop 2 leftover processes?' })
  await expect(question).toBeVisible()
  state.items = [item(1), item(2), item(3)]
  await refresh(page)
  // The question hides the page behind it from roles.
  await expect(page.getByText('node server-3.mjs')).toBeAttached()
  await expect(question).toBeVisible()
  await question.getByRole('button', { name: 'Stop 2 processes' }).click()
  await expect(card(page).getByRole('listitem')).toHaveCount(1)
  await expect(row(page, 3)).toBeVisible()
  expect(asked).toEqual([[1, 2]])
})

test('a refresh that takes the focused row hands the focus on, and takes it from nowhere else', async ({
  page,
}) => {
  await page.clock.install()
  const state: Answers = { items: [item(1), item(2), item(3), item(4)] }
  await answer(page, state)
  await page.goto('/')
  await stopOf(page, 2).focus()
  // The one above it leaves too, and a new one comes: the focus goes to the one that was after it.
  state.items = [item(3), item(4), item(5)]
  await refresh(page)
  await expect(row(page, 2)).toHaveCount(0)
  await expect(stopOf(page, 3)).toBeFocused()
  // Of one that is still there it stays.
  await stopOf(page, 4).focus()
  state.items = [item(4), item(5)]
  await refresh(page)
  await expect(row(page, 3)).toHaveCount(0)
  await expect(stopOf(page, 4)).toBeFocused()
  // Stop all goes with the second to last.
  await card(page).getByRole('button', { name: 'Stop all' }).focus()
  state.items = [item(5)]
  await refresh(page)
  await expect(stopOf(page, 5)).toBeFocused()
  // Elsewhere on the page: a link outside the card keeps it, and nothing focused stays so.
  const elsewhere = page.getByRole('navigation').getByRole('link').first()
  await elsewhere.focus()
  state.items = [item(6), item(7)]
  await refresh(page)
  await expect(row(page, 5)).toHaveCount(0)
  await expect(elsewhere).toBeFocused()
  await elsewhere.blur()
  state.items = [item(7)]
  await refresh(page)
  await expect(row(page, 6)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  // The last one takes the card: to the page.
  await stopOf(page, 7).focus()
  state.items = []
  await refresh(page)
  await expect(card(page)).toHaveCount(0)
  await expect(page.locator('main')).toBeFocused()
})

test('Stop all answered while its question is closing leaves the focus on the page', async ({ page }) => {
  await answer(page, { items: [item(1), item(2)] })
  await page.goto('/')
  await card(page).getByRole('button', { name: 'Stop all' }).focus()
  await page.keyboard.press('Enter')
  const go = page.getByRole('alertdialog').getByRole('button', { name: 'Stop 2 processes' })
  await go.focus()
  await page.keyboard.press('Enter')
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.locator('main')).toBeFocused()
})

test("the overload alert's link lands on the card", async ({ page }) => {
  await answer(page, { items: [item(1)] })
  await page.setViewportSize({ width: 1280, height: 400 })
  await page.goto('/#leftovers')
  await expect(card(page)).toBeInViewport()
  await expect(card(page)).toHaveAttribute('data-revealed', '')
})

test('many of them scroll inside the card', async ({ page }) => {
  await answer(page, { items: Array.from({ length: 40 }, (_, i) => item(i + 1)) })
  await page.goto('/')
  await expect(card(page).getByRole('listitem')).toHaveCount(40)
  expect((await card(page).boundingBox())!.height).toBeLessThan(420)
  await stopOf(page, 40).scrollIntoViewIfNeeded()
  await expect(stopOf(page, 40)).toBeInViewport()
})

test.describe('at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('fits 390px with long names, and a finger hits Stop', async ({ page }) => {
    const long = 'averyveryverylongname'.repeat(10)
    await answer(page, {
      items: [
        item(1, { command: `node ${long}-server-1.mjs` }),
        item(2, {
          reason: 'ticket-closed',
          ticket: { id: 7, title: long, projectId: 1, project: long },
          processes: 12,
        }),
      ],
      refuse: { 2: 'not-allowed' },
    })
    await page.goto('/')
    await stopOf(page, 2).tap()
    await expect(row(page, 2).getByRole('alert')).toBeVisible()
    const overflows = () =>
      page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    expect(await overflows()).toBe(false)
    for (const pid of [1, 2]) {
      const box = (await row(page, pid).getByRole('button').boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(390)
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5)
    }
  })
})
