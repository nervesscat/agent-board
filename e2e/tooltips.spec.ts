import path from 'node:path'

import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { Attachment, CleanupReport, PrRow, ReviewResult, TicketFull } from '#/lib/api'
import { DEFAULT_AGENT_NAMES } from '#/lib/constants'
import { MAX_TAG_LENGTH } from '#/lib/tags'
import { AGENT, e2eEnv, git, HUMAN } from './env'
import { pdf, png } from './files'
import { expect, expectTooltip, ok, seededProject, test, tooltip } from './fixtures'

// A daily report left missing shows its reminder on every later test's pages once its shift has ended,
// so each test here turns its project's reports off when it is done (as `quiet()` does in dailyPage.ts).
test.afterEach(async ({ human, project }) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'off' } }))
})

/*
 * Every hover tooltip is the app's shared one (`[data-slot="tooltip-content"]`), never a native title:
 * it shows the same text on hover and on keyboard focus, keeps line breaks, leaves the elements as they
 * were, and works on triggers that are also something else's (a dialog's, a select's, a tab).
 */

/** Every tooltip in the page, open or on its way out. */
const anyTooltip = (page: Page) => page.locator('[data-slot="tooltip-content"]')

/** Longer than the tooltips' open delay: a tooltip that has not opened by then is not opening. */
const PAST_THE_DELAY = 1000

/** Rests the pointer on `target` for longer than the open delay, and expects no tooltip at all. */
async function expectNoTooltip(target: Locator) {
  const page = target.page()
  await page.mouse.move(0, 0)
  await target.hover()
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
}

const tagOf = (l: Locator) => l.evaluate((el) => el.tagName.toLowerCase())

/** Elements with a native title, leaving out what users write (`.prose`) and the PDF frame. */
const nativeTitles = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[title]')]
      .filter((el) => !el.closest('.prose') && el.tagName !== 'IFRAME')
      .map((el) => el.outerHTML.slice(0, 160)),
  )

/** Whether the open tooltip is drawn over everything at its middle (a dialog, a backdrop). */
const onTop = (page: Page) =>
  tooltip(page).evaluate((el) => {
    // It lets the pointer through, so hit-testing skips it: let it take hits for this one look.
    const outer = el.parentElement as HTMLElement
    const before = outer.style.pointerEvents
    outer.style.pointerEvents = 'auto'
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    outer.style.pointerEvents = before
    return el.contains(hit)
  })

/** The open tooltip keeps its text inside the bubble, at most the bubble's width, and on screen. */
async function expectWrappedOnScreen(page: Page) {
  const fits = await tooltip(page).evaluate((el) => {
    const r = el.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    return {
      inside: r.left >= 0 && r.right <= clientWidth && r.top >= 0 && r.bottom <= clientHeight,
      width: r.width,
      overflows: el.scrollWidth > el.clientWidth + 1,
    }
  })
  expect(fits.inside).toBe(true)
  expect(fits.overflows).toBe(false)
  // At most the bubble's width (max-w-xs, 20rem).
  expect(fits.width).toBeLessThanOrEqual(320)
}

/**
 * Presses Tab until `target` has the focus, the way a person reaches it from the keyboard. The presses are
 * bounded by the page's own tab order, one full cycle through its controls, not by a fixed count: a list in a
 * dialog grows with the projects in the database (two Tab stops per project row), and a fixed count of 80
 * stops short of a dialog's close button once there are a few dozen of them. A dialog's focus is trapped in
 * its controls, so its cycle is shorter than the page's, and the same bound covers it.
 */
async function tabTo(target: Locator) {
  const page = target.page()
  // The page's tab order is counted once the target is there: a list that is still loading adds its stops later.
  await target.waitFor({ state: 'attached' })
  // One Tab from the stop just before the target, not a walk from the page's start: a walk costs a round trip
  // per stop, and a dialog that lists every project on the shared board (hundreds in the CI run) puts that many
  // stops before its close button, past the test's budget. The walk below stays as the fallback.
  const fromBefore = await target.evaluate((el) => {
    const stops = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]',
      ),
    ].filter(
      (s) =>
        s === el || (s.tabIndex >= 0 && !(s as HTMLButtonElement).disabled && s.getClientRects().length > 0),
    )
    const i = stops.indexOf(el as HTMLElement)
    if (i <= 0) return false
    stops[i - 1].focus()
    return true
  })
  if (fromBefore) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((el) => el === document.activeElement)) return
  }
  const stops = await page.evaluate(
    () =>
      document.querySelectorAll(
        'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]',
      ).length,
  )
  for (let i = 0; i <= stops + 2; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

/** The board, as columns. */
async function board(page: Page, projectId: number) {
  await page.goto(`/projects/${projectId}/features?view=board`)
  return (status: string, title: RegExp) =>
    page.locator(`[data-column="${status}"]`).getByRole('link', { name: title })
}

/** A post on the ticket by the human, not marked as progress, with a picture. */
async function postWithPicture(human: APIRequestContext, ticketId: number, body: string) {
  const file = await ok<Attachment>(
    human.post('/api/uploads', {
      multipart: { file: { name: 'shot.png', mimeType: 'image/png', buffer: png(40) } },
    }),
  )
  await ok(
    human.post(`/api/tickets/${ticketId}/updates`, {
      data: { body, attachmentIds: [file.id], progress: false },
    }),
  )
}

/** A row of the PR queue as the API answers it (e2e has no GitHub). */
function prRow(projectId: number, n: number, extra: Partial<PrRow> = {}): PrRow {
  const at = '2026-01-01T00:00:00.000Z'
  return {
    id: n,
    projectId,
    repoId: null,
    repo: null,
    ticket: null,
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/example/repo/pull/${n}`,
    author: 'someone',
    headRef: `branch-${n}`,
    baseRef: 'main',
    headSha: 'abcdef0123456789',
    isDraft: false,
    reviewDecision: null,
    myReview: 'none',
    requested: false,
    involvesMe: true,
    waitingOn: 'me',
    reviewStage: 'pending',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    checks: [],
    merge: 'clean',
    mergeCheck: { source: 'github', at, base: 'main', outdated: false },
    ci: 'none',
    updatedAt: at,
    fetchedAt: at,
    open: true,
    mergedAt: null,
    closedAt: null,
    hold: false,
    holdNote: '',
    localCiSha: null,
    leftAs: null,
    status: 'pending',
    reviewRounds: [],
    latestReview: null,
    tickets: [],
    mergeAfter: [],
    ...extra,
  }
}

const stubQueue = (page: Page, projectId: number, rows: PrRow[]) =>
  page.route(
    (url) => url.pathname === `/api/projects/${projectId}/prs`,
    (route) => route.fulfill({ json: rows }),
  )

// One test per page: the four pages in one test did not fit its 30 s budget on a loaded machine.
const HOVER = 'hovering shows what the title said, and each element stays what it was, with its name'

test(`${HOVER}: the project's board card`, async ({ page, api, project }) => {
  await api.ticket({ title: 'Hover over me', status: 'in_progress' })

  // A board card: still one link, with no button inside, its title in the tooltip.
  const card = (await board(page, project.id))('in_progress', /Hover over me/)
  await expectTooltip(card, 'Hover over me')
  expect(await tagOf(card)).toBe('a')
  await expect(card.getByRole('button')).toHaveCount(0)
})

test(`${HOVER}: a ticket page`, async ({ page, api, human, project }) => {
  const t = await api.ticket({ title: 'Hover over me', status: 'in_progress' })
  await postWithPicture(human, t.id, 'A post to act on.')
  await ok(human.post(`/api/tickets/${t.id}/tasks`, { data: { tasks: ['One task'] } }))
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'sandbox', branch: 'sb' } }))

  // The ticket page.
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const line = page.locator('[data-fact]').first().locator('..')
  const actor = line.locator('span[data-slot="tooltip-trigger"]').first()
  await expectTooltip(actor, new RegExp(`^Opened by ${HUMAN} \\(Human\\) on .+`))
  expect(await tagOf(actor)).toBe('span')
  await expect(line.locator('[data-fact]').getByRole('button')).toHaveCount(0)
  // The time it last changed: the full date and time, and a screen reader hears it, not just "just now".
  const updated = line.locator('[data-fact]').nth(1)
  await expectTooltip(updated, /^Updated on .+\d/)
  await expect(updated.locator('.sr-only')).toHaveText(/^Updated on .+\d/)

  // The post's actions: the same buttons, by the same names, each with its tooltip.
  const post = page.getByRole('article').filter({ hasText: 'A post to act on.' })
  const actions = post.getByRole('group', { name: 'Post actions' })
  expect(await actions.getByRole('button').evaluateAll((all) => all.map((b) => b.ariaLabel))).toEqual([
    'Reply',
    'Mark progress',
    'Edit',
    'Delete',
  ])
  for (const [name, tip] of [
    ['Reply', 'Reply'],
    ['Mark progress', 'Mark as progress'],
    ['Edit', 'Edit'],
    ['Delete', 'Delete'],
  ])
    await expectTooltip(actions.getByRole('button', { name, exact: true }), tip)

  // The New post editor's toolbar.
  const toolbar = page.getByRole('toolbar', { name: 'Formatting' }).first()
  await expectTooltip(toolbar.getByRole('button', { name: 'Attach files' }), 'Attach files')
  await expectTooltip(toolbar.getByRole('button', { name: 'Bold', exact: true }), 'Bold')

  // Icon buttons whose only name was their title keep it as their name.
  const sectionOf = (heading: string) =>
    page.getByRole('heading', { name: heading, exact: true }).locator('xpath=ancestor::section[1]')
  // A task's remove button is named by its task (the tooltip says what it removes).
  const removeTask = sectionOf('Tasks').getByRole('button', { name: 'Remove One task', exact: true })
  await expect(removeTask).toHaveAccessibleName('Remove One task')
  await expectTooltip(removeTask, 'Remove')
  const removeWorkspace = sectionOf('Workspaces').getByRole('button', { name: 'Remove', exact: true })
  await expect(removeWorkspace).toHaveAccessibleName('Remove')
  await expectTooltip(removeWorkspace, 'Remove')
})

test(`${HOVER}: a ticket opened by an agent`, async ({ page, agent, project }) => {
  const byAgent = await ok<TicketFull>(
    agent.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Opened by an agent' } }),
  )

  // An agent's name.
  await page.goto(`/projects/${project.id}/features/${byAgent.id}`)
  await expectTooltip(
    page.locator('[data-fact]').first().locator('span[data-slot="tooltip-trigger"]'),
    new RegExp(`^Opened by ${AGENT} \\(Agent\\) on .+`),
  )
})

test(`${HOVER}: the project's agents page`, async ({ page, human, project }) => {
  await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))

  // The project's agents: icon buttons named as their tooltips say.
  const name = DEFAULT_AGENT_NAMES[0]
  await page.goto(`/projects/${project.id}/agents`)
  const edit = page.getByRole('button', { name: `Edit ${name}`, exact: true })
  await expect(edit).toHaveAccessibleName(`Edit ${name}`)
  await expectTooltip(edit, 'Edit')
  const remove = page.getByRole('button', { name: `Remove ${name}` })
  await expect(remove).toHaveAccessibleName(`Remove ${name}`)
  await expectTooltip(remove, `Remove ${name}`)
})

test('a page that settles by a few pixels keeps a tooltip open, and a scroll closes it', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Settles', body: 'A line.\n\n'.repeat(80) })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByRole('heading', { name: 'Settles' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.body.scrollHeight - innerHeight)).toBeGreaterThan(200)
  // The first stop is the way past the top bar.
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('banner').getByRole('link').first()).toBeFocused()
  await expect(tooltip(page)).toHaveText('Home')
  // Heard by the page before it is looked at: a scroll event comes with the next frame.
  const scrollBy = (px: number) =>
    page.evaluate(
      (by) =>
        new Promise<void>((done) => {
          addEventListener('scroll', () => requestAnimationFrame(() => done()), { once: true })
          window.scrollBy(0, by)
        }),
      px,
    )
  await scrollBy(3)
  await expect(tooltip(page)).toHaveText('Home')
  await scrollBy(60)
  await expect(tooltip(page)).toHaveCount(0)
})

test('keyboard focus opens the same tooltip as hover, and leaving or Escape closes it', async ({
  page,
  api,
  human,
  project,
}) => {
  // The top bar's Home link, the first stop of the page after Skip to content.
  await page.goto('/')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const home = page.getByRole('banner').getByRole('link').first()
  await expect(home).toBeFocused()
  await expect(tooltip(page)).toHaveText('Home')
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
  await expect(home).toBeFocused()

  // A post's edit, then delete: one tooltip at a time, gone when the focus leaves.
  const t = await api.ticket({ title: 'By keyboard' })
  await postWithPicture(human, t.id, 'Reached by keyboard.')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.keyboard.press('Tab')
  const actions = page.getByRole('group', { name: 'Post actions' })
  const edit = actions.getByRole('button', { name: 'Edit', exact: true })
  await edit.focus()
  await expect(tooltip(page)).toHaveText('Edit')
  await page.keyboard.press('Tab')
  await expect(actions.getByRole('button', { name: 'Delete', exact: true })).toBeFocused()
  await expect(tooltip(page)).toHaveText('Delete')
  await page.keyboard.press('Tab')
  await expect(tooltip(page)).toHaveCount(0)

  // The editor's toolbar, reached with Tab from the text in the New ticket dialog.
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Title')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.type('x')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Attach files' })).toBeFocused()
  await expect(tooltip(page)).toHaveText('Attach files')
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Bold', exact: true })).toBeFocused()
  await expect(tooltip(page)).toHaveText('Bold')
  await page.keyboard.press('Shift+Tab')
  await expect(tooltip(page)).toHaveText('Attach files')
})

test("the top bar's Connect and Settings are icon buttons with a tooltip, a name and an active state", async ({
  page,
}) => {
  await page.goto('/')
  const bar = page.getByRole('banner')
  const connect = bar.getByRole('link', { name: 'Connect an agent', exact: true })
  const settings = bar.getByRole('link', { name: 'Settings', exact: true })
  // Icons, not words: each link holds one svg and no text of its own.
  for (const link of [connect, settings]) {
    await expect(link.locator('svg')).toHaveCount(1)
    await expect(link).toHaveText('')
  }
  await expectTooltip(connect, 'Connect an agent')
  await expectTooltip(settings, 'Settings')
  // The same size as the notification bell beside them.
  const size = async (l: Locator) => {
    const b = (await l.boundingBox())!
    return [Math.round(b.width), Math.round(b.height)]
  }
  expect(await size(connect)).toEqual(await size(bar.getByRole('button', { name: 'Notifications' })))

  // Keyboard focus opens the tooltip too, and the page's own link is the active one.
  await connect.focus()
  await expect(tooltip(page)).toHaveText('Connect an agent')
  await connect.click()
  await expect(page).toHaveURL(/\/agents$/)
  await expect(connect).toHaveAttribute('aria-current', 'page')
  await expect(settings).not.toHaveAttribute('aria-current', 'page')
  await settings.click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(settings).toHaveAttribute('aria-current', 'page')
})

test('a tooltip of several lines keeps them, each on its own row', async ({ page, api, project }) => {
  const base = await api.ticket({ title: 'Foundation', status: 'todo' })
  const t = await api.ticket({ title: 'Built on it', status: 'in_progress' })

  await stubQueue(page, project.id, [
    prRow(project.id, 9, {
      mergeAfter: [
        {
          ticketId: base.id,
          title: 'Foundation',
          repoId: 1,
          number: 7,
          url: 'https://github.com/example/repo/pull/7',
        },
        { ticketId: t.id, title: 'Built on it', repoId: 1, number: 8, url: null },
      ],
    }),
  ])
  await page.goto(`/projects/${project.id}/prs`)
  const mergeAfter = page.locator('span[data-slot="tooltip-trigger"]').filter({ hasText: /merge after/ })
  await expectTooltip(
    mergeAfter,
    `Its ticket needs these merged first:\nPR #7 (from #${base.id} Foundation)\nPR #8 (from #${t.id} Built on it)`,
  )
  // The rows its text is drawn on.
  const lines = await tooltip(page).evaluate((el) => {
    const tops = new Set<number>()
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) if (r.width) tops.add(Math.round(r.top))
    }
    return tops.size
  })
  expect(lines).toBe(3)
})

// A trigger that also opens a dialog, a select or a tab shows its tooltip and still does that. One test per
// trigger: the seven pages in one test did not fit its 30 s budget on a loaded machine.
const ALSO = 'a trigger that also opens a dialog, a select or a tab shows its tooltip and still does that'

test(`${ALSO}: Archive all, on the Done column`, async ({ page, api, project }) => {
  await api.ticket({ title: 'Finished', status: 'done' })
  await board(page, project.id)
  const archiveAll = page.getByRole('button', { name: 'Archive all' })
  await expectTooltip(archiveAll, 'Archive the 1 ticket in Done')
  await archiveAll.click()
  await expect(page.getByRole('alertdialog')).toContainText('Archive 1 ticket?')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
})

test(`${ALSO}: a post's delete, and the gallery's close`, async ({ page, api, human, project }) => {
  const t = await api.ticket({ title: 'Finished', status: 'done' })
  await postWithPicture(human, t.id, 'A post with a picture.')

  // A post's delete.
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const remove = page.getByRole('group', { name: 'Post actions' }).getByRole('button', { name: 'Delete' })
  await expectTooltip(remove, 'Delete')
  await remove.click()
  await expect(page.getByRole('alertdialog')).toContainText('Delete this post?')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()

  // The gallery's close.
  // Clear of the copy button hovering in the thumbnail's top-right corner.
  await page.getByRole('img', { name: 'shot.png' }).click({ position: { x: 2, y: 2 } })
  const gallery = page.getByRole('dialog')
  const close = gallery.getByRole('button', { name: 'Close (Esc)' })
  await expectTooltip(close, 'Close (Esc)')
  await close.click()
  await expect(gallery).toHaveCount(0)
})

test(`${ALSO}: a stage's kind, in the stages editor`, async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const kind = page.getByRole('combobox').filter({ hasText: 'Open' }).first()
  await expectTooltip(kind, 'waiting to be picked up; claiming moves it to the stage work starts in')
  await kind.click()
  await expect(page.getByRole('option', { name: 'Active' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('option')).toHaveCount(0)
})

test(`${ALSO}: an agent's remove`, async ({ page, human, project }) => {
  await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))
  const name = DEFAULT_AGENT_NAMES[0]
  await page.goto(`/projects/${project.id}/agents`)
  const removeAgent = page.getByRole('button', { name: `Remove ${name}` })
  await expectTooltip(removeAgent, `Remove ${name}`)
  await removeAgent.click()
  await expect(page.getByRole('alertdialog')).toContainText(`Remove ${name}?`)
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
})

test(`${ALSO}: a PR filter`, async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/prs`)
  const waiting = page.getByRole('tab', { name: /^Waiting on others/ })
  await expectTooltip(
    waiting,
    "Your PRs (agents' too): pending approvals, approved by every reviewer, or on hold on their comments",
  )
  await waiting.click()
  await expect(waiting).toHaveAttribute('aria-selected', 'true')
})

test(`${ALSO}: a review result in the daily log opens in its dialog`, async ({ page, human, project }) => {
  await ok(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 3, sha: 'abcdef0123456789', verdict: 'SHIP IT', summaryMd: 'Looks right.' },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  // The day's activity opens folded by the hour.
  await page.getByRole('region', { name: 'Activity' }).getByRole('button', { name: 'Open all' }).click()
  const result = page.getByRole('button', { name: /SHIP IT/ })
  await expectTooltip(result, 'Open the review result')
  await result.click()
  await expect(page.getByRole('dialog')).toContainText('Looks right.')
})

test('a tooltip with nothing to say shows no bubble', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByLabel('Tags (optional)')
  const chips = input.locator('..').locator(':scope > span')
  await input.fill('High,')
  await expect(chips).toHaveText(['High'])
  // The chip's name, away from its remove button.
  await expectNoTooltip(chips.first().getByText('High'))

  const long = 'x'.repeat(MAX_TAG_LENGTH + 1)
  await input.fill(`${long},`)
  await expect(chips).toHaveCount(2)
  await expectTooltip(chips.nth(1).getByText(long), `More than ${MAX_TAG_LENGTH} characters`)

  // A PR's draft badge has no tooltip; its merge state has.
  await stubQueue(page, project.id, [prRow(project.id, 4, { isDraft: true })])
  await page.goto(`/projects/${project.id}/prs`)
  await expectNoTooltip(page.locator('[data-slot="tooltip-trigger"]').filter({ hasText: /^draft$/ }))
  await expectTooltip(
    page.getByRole('img', { name: 'mergeable', exact: true }),
    /^No conflicts with the base\. GitHub's word as of .+\.$/,
  )
})

test('a button disabled for a reason says why on hover, and stays disabled', async ({
  page,
  human,
  project,
}) => {
  // Reports that are files: claude writes none.
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', format: 'file', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  const generate = page.getByRole('button', { name: 'Generate with claude' })
  await expect(generate).toBeDisabled()
  await expectTooltip(
    generate.locator('..'),
    "This project's reports are files: claude only writes text reports",
  )
  await expect(generate).toBeDisabled()

  // The gallery's zoom out, before any zoom.
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'A picture' } }),
  )
  await postWithPicture(human, t.id, 'Zoom it.')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // Clear of the copy button hovering in the thumbnail's top-right corner.
  await page.getByRole('img', { name: 'shot.png' }).click({ position: { x: 2, y: 2 } })
  const gallery = page.getByRole('dialog')
  const zoomOut = gallery.getByRole('button', { name: 'Zoom out (-)' })
  await expect(zoomOut).toBeDisabled()
  await expectTooltip(zoomOut.locator('..'), 'Zoom out (-)')
  await expect(zoomOut).toBeDisabled()
  await expect(gallery.getByText('100%')).toBeVisible()
  // On top of the gallery, not under it.
  expect(await onTop(page)).toBe(true)
  const zoomIn = gallery.getByRole('button', { name: 'Zoom in (+)' })
  await expectTooltip(zoomIn.locator('..'), 'Zoom in (+)')
  expect(await onTop(page)).toBe(true)

  // A report that must be a file, before one is attached.
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', format: 'file' },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  const panel = page.getByRole('region', { name: 'Report', exact: true })
  await panel.getByRole('button', { name: 'post the report' }).click()
  const post = panel.getByRole('button', { name: 'Post', exact: true })
  await expect(post).toBeDisabled()
  await expectTooltip(post.locator('..'), 'Attach the report file first')
  await expect(post).toBeDisabled()
  // With the file it can be posted, and there is nothing left to explain.
  await panel
    .locator('input[type="file"]')
    .setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: pdf('Daily report') })
  await expect(post).toBeEnabled()
  await expectNoTooltip(post.locator('..'))
})

test('the folder picker says why Up is off at the top folder, over its dialog', async ({ page }) => {
  await page.goto(`/projects/${seededProject().id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  await page.getByRole('button', { name: 'Browse…' }).click()
  const picker = page.getByRole('dialog', { name: 'Choose the checkout' })
  const up = picker.getByRole('button', { name: 'Up one folder' })
  const folder = picker.getByRole('textbox', { name: 'Folder path' })
  // In the home folder, where there is a folder above.
  await expect(up).toBeEnabled()
  await expectTooltip(up.locator('..'), 'Up one folder')
  expect(await onTop(page)).toBe(true)
  await expectTooltip(picker.getByRole('button', { name: 'Home', exact: true }), 'Home')
  expect(await onTop(page)).toBe(true)

  // The top of the drive (the filesystem's root elsewhere): nothing above it.
  await folder.fill('/')
  await folder.press('Enter')
  await expect(up).toBeDisabled()
  const top = await folder.inputValue()
  await expectTooltip(up.locator('..'), 'Up one folder')
  expect(await onTop(page)).toBe(true)
  await up.click({ force: true })
  await expect(up).toBeDisabled()
  await expect(folder).toHaveValue(top)
})

// A dialog opened from the keyboard puts the focus on its first control, focus-visible: on a tooltip's
// trigger, the tooltip would open with the dialog, and the first Escape would close only the tooltip.

test('the gallery opened from the keyboard shows no tooltip, and one Escape closes it', async ({
  page,
  api,
  human,
  project,
}) => {
  // From a picture on a post: the gallery's first buttons have tooltips.
  const t = await api.ticket({ title: 'Opened by keyboard' })
  await postWithPicture(human, t.id, 'A picture to open.')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const picture = page.getByRole('link', { name: 'shot.png' })
  // Focused directly rather than by a Tab walk from the top of the page (about 80 stops, each a round trip, which
  // takes most of the test's budget under CI load); the Enter that opens the gallery is the keyboard's.
  await expect(picture).toBeVisible()
  await picture.focus()
  await page.keyboard.press('Enter')
  const gallery = page.getByRole('dialog', { name: 'shot.png' })
  await expect(gallery).toBeVisible()
  // The gallery takes the focus as it opens; the quiet period is measured once it has.
  await expect(gallery).toBeFocused()
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(tooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(gallery).toHaveCount(0)
  await expect(picture).toBeFocused()
})

test('the folder picker opened from the keyboard shows no tooltip, and one Escape closes it', async ({
  page,
}) => {
  // From the repository dialog: Up and Home, with their tooltips, come before the path.
  await page.goto(`/projects/${seededProject().id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  const repo = page.getByRole('dialog', { name: 'New repository' })
  const browse = repo.getByRole('button', { name: 'Browse…' })
  await tabTo(browse)
  await page.keyboard.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Choose the checkout' })
  await expect(picker).toBeVisible()
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(tooltip(page)).toHaveCount(0)
  // The picker itself has the focus, not Up or Home, nor the path further on.
  await expect(picker).toBeFocused()
  // And the focus shows on the picker: its outline is drawn, not removed.
  const outline = await picker.evaluate((el) => {
    const style = getComputedStyle(el)
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }
  })
  expect(outline.style).not.toBe('none')
  expect(outline.width).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(repo).toBeVisible()
  await expect(browse).toBeFocused()

  // Tab from there reaches what it is about, then its first control, and that tooltip shows: the person moved the focus.
  await page.keyboard.press('Enter')
  await expect(picker).toBeFocused()
  const up = picker.getByRole('button', { name: 'Up one folder' })
  await expect(up).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(picker.getByRole('button', { name: 'About Choose the checkout' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(up).toBeFocused()
  await expect(tooltip(page)).toHaveText('Up one folder')
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true })

  test('the folder picker opened by a tap focuses itself, not a text field, and shows no tooltip', async ({
    page,
  }) => {
    // Focus on the path's text field would raise a phone's keyboard, unasked.
    await page.goto(`/projects/${seededProject().id}/repositories`)
    await page.getByRole('button', { name: 'New repository' }).tap()
    const repo = page.getByRole('dialog', { name: 'New repository' })
    await repo.getByRole('button', { name: 'Browse…' }).tap()
    const picker = page.getByRole('dialog', { name: 'Choose the checkout' })
    await expect(picker).toBeVisible()
    await page.waitForTimeout(PAST_THE_DELAY)
    await expect(picker).toBeFocused()
    expect(
      await page.evaluate(() => document.activeElement?.matches('input, textarea, [contenteditable]')),
    ).toBe(false)
    await expect(tooltip(page)).toHaveCount(0)
  })

  test('a tap on what is no control shows its tooltip, until the next tap', async ({
    page,
    project,
    human,
    api,
  }) => {
    const t = await api.ticket({ title: 'Put away', status: 'done' })
    await ok(human.post(`/api/tickets/${t.id}/archive`))
    await page.goto(`/projects/${project.id}/features?view=archived`)
    const row = page.getByRole('listitem').filter({ hasText: 'Put away' })
    const time = row.getByText('just now')
    await time.tap()
    await expect(tooltip(page)).toHaveText(/^By enrique, .+[AP]M$/)
    // It stays to be read, and a tap elsewhere closes it, as a second one on it does.
    await page.waitForTimeout(PAST_THE_DELAY)
    await expect(tooltip(page)).toBeVisible()
    await page.getByRole('heading', { level: 1 }).tap()
    await expect(tooltip(page)).toHaveCount(0)
    await time.tap()
    await expect(tooltip(page)).toBeVisible()
    await time.tap()
    await expect(tooltip(page)).toHaveCount(0)
    // A link with one is followed at the first tap.
    await row.getByRole('link', { name: /Put away/ }).tap()
    await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
  })

  test('a tap on a name says who it is, and one beside it what the line it stands in says', async ({
    page,
    project,
    agent,
  }) => {
    // The name has a tooltip of its own, inside the one of its line, which is the date.
    const result = await ok<ReviewResult>(
      agent.post(`/api/projects/${project.id}/reviews/results`, {
        data: { prNumber: 4, sha: 'abcdef0123456789', verdict: 'SHIP IT', summaryMd: 'Read on a phone.' },
      }),
    )
    await page.goto(`/projects/${project.id}/prs?result=${result.id}`)
    const line = page.getByRole('dialog', { name: 'Review result' }).getByText(/· just now$/)
    const name = line.getByText(AGENT)
    const time = async () => {
      const { width, height } = (await line.boundingBox())!
      await line.tap({ position: { x: width - 6, y: height / 2 } })
    }
    await name.tap()
    await expect(tooltip(page)).toHaveText(/^claude \(Agent\)/)
    await time()
    await expect(tooltip(page)).toHaveText(/[AP]M$/)
    await name.tap()
    await expect(tooltip(page)).toHaveText(/^claude \(Agent\)/)
    await name.tap()
    await expect(tooltip(page)).toHaveCount(0)
  })

  test('a finger resting on an icon button shows its name and does not press it', async ({ page, api }) => {
    const t = await api.ticket({ title: 'Held, then tapped' })
    await page.goto(`/projects/${t.projectId}/features/${t.id}`)
    const card = page.getByRole('region', { name: 'Tasks' })
    const add = card.getByRole('button', { name: 'Add a subtask to Implementation' })
    await add.scrollIntoViewIfNeeded()
    const box = (await add.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const touch = await page.context().newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await expect(tooltip(page)).toHaveText('Add a subtask')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    // The finger comes back while it still stands: it goes, and comes again as the finger rests.
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(PAST_THE_DELAY)
    await expect(tooltip(page)).toHaveText('Add a subtask')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    // It stays a moment for the eye, then goes, and nothing was opened.
    await expect(tooltip(page)).toHaveCount(0)
    const field = card.getByRole('textbox', { name: 'New subtask of Implementation' })
    await expect(field).toHaveCount(0)
    // A tap is still a tap: no tooltip, and it does what it says.
    await add.tap()
    await expect(field).toBeVisible()
    await expect(tooltip(page)).toHaveCount(0)
  })
})

test.describe('on a phone, 390 by 664', () => {
  test.use({ viewport: { width: 390, height: 664 } })

  test('the folder picker opened from the keyboard keeps its focus ring on screen', async ({ page }) => {
    // At this width the picker covers the whole viewport: its ring must sit inside the edge, not beyond it.
    await page.goto(`/projects/${seededProject().id}/repositories`)
    await page.getByRole('button', { name: 'New repository' }).click()
    const repo = page.getByRole('dialog', { name: 'New repository' })
    const browse = repo.getByRole('button', { name: 'Browse…' })
    await tabTo(browse)
    await page.keyboard.press('Enter')
    const picker = page.getByRole('dialog', { name: 'Choose the checkout' })
    await expect(picker).toBeVisible()
    await page.waitForTimeout(PAST_THE_DELAY)
    await expect(picker).toBeFocused()
    const outline = await picker.evaluate((el) => {
      const style = getComputedStyle(el)
      return { offset: style.outlineOffset, style: style.outlineStyle }
    })
    expect(outline.offset).toBe('-2px')
    expect(outline.style).not.toBe('none')
  })
})

test('a review result opened from the keyboard shows no tooltip, and one Escape closes it', async ({
  page,
  human,
  project,
}) => {
  // With a reply: once loaded, it opens on the reply's own buttons, which have tooltips.
  const result = await ok<ReviewResult>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 4, sha: 'abcdef0123456789', verdict: 'SHIP IT', summaryMd: 'Opened by keyboard.' },
    }),
  )
  await ok(
    human.post('/api/comments', { data: { parentType: 'review', parentId: result.id, body: 'Agreed.' } }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  // The day's activity opens folded by the hour.
  await page.getByRole('region', { name: 'Activity' }).getByRole('button', { name: 'Open all' }).click()
  const open = page.getByRole('button', { name: /SHIP IT/ })
  await tabTo(open)
  const dialog = page.getByRole('dialog', { name: 'Review result' })
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Enter')
    await expect(dialog.getByText('Agreed.')).toBeVisible()
    await page.waitForTimeout(PAST_THE_DELAY)
    await expect(tooltip(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(open).toBeFocused()
  }
})

test('a long review result with replies opens at its top, every time, by click or by keyboard', async ({
  page,
  human,
  project,
}) => {
  // No link in the summary: the first control is a reply's own button, which has a tooltip, and the
  // reply editor is at the bottom. Cached from the second open on, it is all there as it opens.
  const result = await ok<ReviewResult>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: {
        prNumber: 5,
        sha: 'abcdef0123456789',
        verdict: 'SHIP IT',
        summaryMd: 'Nothing to follow here.',
      },
    }),
  )
  for (let n = 1; n <= 4; n++) {
    const body = Array.from({ length: 6 }, (_, i) => `Reply ${n}, paragraph ${i + 1}.`).join('\n\n')
    await ok(human.post('/api/comments', { data: { parentType: 'review', parentId: result.id, body } }))
  }
  await page.goto(`/projects/${project.id}/daily`)
  // The day's activity opens folded by the hour.
  await page.getByRole('region', { name: 'Activity' }).getByRole('button', { name: 'Open all' }).click()
  const open = page.getByRole('button', { name: /SHIP IT/ })
  const dialog = page.getByRole('dialog', { name: 'Review result' })
  for (const by of ['click', 'keyboard'] as const) {
    for (let i = 0; i < 2; i++) {
      const at = `${by}, open ${i + 1}`
      if (by === 'click') await open.click()
      else {
        await tabTo(open)
        await page.keyboard.press('Enter')
      }
      await expect(dialog.getByText('Reply 4, paragraph 6.')).toBeVisible()
      await page.waitForTimeout(PAST_THE_DELAY)
      const box = await dialog.evaluate((el) => ({
        top: el.scrollTop,
        scrolls: el.scrollHeight > el.clientHeight,
      }))
      expect(box.scrolls, at).toBe(true)
      expect(box.top, at).toBe(0)
      await expect(dialog.getByRole('heading', { name: 'Review result' })).toBeInViewport()
      await expect(dialog.getByText('Nothing to follow here.')).toBeInViewport()
      // Never in the reply editor. The first open focuses before the result is there (on Close);
      // from then on a reply's button comes first, so the dialog itself.
      expect(await page.evaluate(() => !!document.activeElement?.closest('[contenteditable]')), at).toBe(
        false,
      )
      if (i > 0) await expect(dialog, at).toBeFocused()
      await expect(tooltip(page)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
  }
})

test('nested tooltips: the innermost shows, the outer one on its own part, never two at once', async ({
  page,
  api,
  human,
}) => {
  const base = await api.ticket({ title: 'Below', status: 'todo' })
  const t = await api.ticket({ title: 'Above', status: 'in_progress' })
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { needs: [base.id] } }))
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)

  // A need's chip, and its remove button inside it.
  const chip = page
    .getByRole('region', { name: 'Details' })
    .getByRole('listitem')
    .filter({ hasText: 'Below' })
  const removeNeed = chip.getByRole('button', { name: `Remove the need for #${base.id}` })
  await expectTooltip(removeNeed, `Remove the need for #${base.id}`)
  await expect(tooltip(page)).toHaveCount(1)
  await expectTooltip(chip.getByRole('link'), `#${base.id} Below: not done, no branch`)
  await expect(tooltip(page)).toHaveCount(1)
})

test("a board card's title tooltip, with no needs badge on it", async ({ page, api, human, project }) => {
  await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))
  const name = DEFAULT_AGENT_NAMES[0]
  const base = await api.ticket({ title: 'Underneath', status: 'todo' })
  const t = await api.ticket({ title: 'On the card', status: 'in_progress' })
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { needs: [base.id], assignee: name } }))

  const card = (await board(page, project.id))('in_progress', /On the card/)
  await expect(card).not.toContainText('needs #')
  await card.hover({ position: { x: 4, y: 4 } })
  await expect(tooltip(page)).toHaveText('On the card')
  await expect(tooltip(page)).toHaveCount(1)
  // The card leaves who holds the ticket to the ticket page: its assignee is not on it.
  await expect(card.getByText(name)).toHaveCount(0)

  // On the ticket, the reserved chip inside the Assignee label; the label itself says nothing.
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const label = page.getByRole('region', { name: 'Details' }).locator('label[for="assignee"]')
  const reserved = label.locator('span[data-slot="tooltip-trigger"]')
  await expect(reserved).toHaveText('reserved')
  await expectTooltip(
    reserved,
    'Reserved for this project agent: other agents cannot take it, only you can reassign it',
  )
  await expect(tooltip(page)).toHaveCount(1)
  await expectNoTooltip(label.getByText('Assignee'))
})

test('a long unbroken text wraps inside its tooltip, on screen', async ({ page, api, project }) => {
  const title = `Long${'x'.repeat(150)}`
  await api.ticket({ title, status: 'todo' })
  const card = (await board(page, project.id))('todo', new RegExp(title))
  await expectTooltip(card, title)
  await expectWrappedOnScreen(page)
})

test('a truncated path or URL shows in full in its tooltip, wrapped on screen', async ({
  page,
  human,
  project,
}) => {
  const { root } = e2eEnv()
  // A finished ticket whose branch is still checked out, in a folder with a long unbroken name.
  const branch = `e2e-${project.id}-leftover`
  const folder = `wt-${project.id}-${'x'.repeat(100)}`
  git('worktree', 'add', '-q', '-b', branch, path.join(root, folder), 'main')
  const done = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Left a worktree', status: 'done', branch },
    }),
  )
  // The path as git lists it (forward slashes on Windows), which is what the page shows.
  const report = await ok<CleanupReport>(human.get(`/api/projects/${project.id}/cleanup?reach=0`))
  const worktree = report.tickets.find((t) => t.id === done.id)!.branches[0]!.worktrees[0]!.path
  expect(worktree).toContain(folder)

  await page.goto(`/projects/${project.id}/cleanup`)
  const cell = page
    .getByRole('listitem')
    .filter({ hasText: 'Left a worktree' })
    .locator('div[data-slot="tooltip-trigger"]')
    .filter({ hasText: folder })
  // Cut short on the page (at the path's start, in the box around its text), whole in the tooltip.
  const shown = cell.getByText(worktree, { exact: true }).locator('..')
  expect(await shown.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  await expectTooltip(cell, worktree)
  await expectWrappedOnScreen(page)

  // The Runs card's link, on a ticket.
  const url = `http://localhost:9/${'p'.repeat(150)}`
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Has a preview' } }),
  )
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'preview', previewUrl: url } }))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const link = page
    .getByRole('region', { name: 'Runs' })
    .locator('div[data-slot="tooltip-trigger"]')
    .filter({ hasText: url })
  expect(await link.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  await expectTooltip(link, url)
  await expectWrappedOnScreen(page)
})

test("a tooltip in the projects' dialog shows over it", async ({ page, project }) => {
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Project' }).click()
  await page.getByText('Manage projects…').click()
  const dialog = page.getByRole('dialog')
  const remove = dialog.getByRole('button', { name: `Delete ${project.name}` })
  await expect(remove).toHaveAccessibleName(`Delete ${project.name}`)
  await expectTooltip(remove, `Delete ${project.name}`)
  expect(await onTop(page)).toBe(true)
  await remove.click()
  await expect(page.getByRole('alertdialog')).toContainText(`Delete ${project.name}?`)
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
})

test('a card dragged to another column moves, and leaves no tooltip behind', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Drag me', status: 'todo' })
  const card = await board(page, project.id)
  await expectTooltip(card('todo', /Drag me/), 'Drag me')
  await card('todo', /Drag me/).dragTo(page.locator('[data-column="in_progress"]'))
  await expect(card('in_progress', /Drag me/)).toBeVisible()
  await expect.poll(async () => (await api.getTicket(t.id)).status).toBe('in_progress')
  await page.mouse.move(0, 0)
  await expect(anyTooltip(page)).toHaveCount(0)
})

test('a card being dragged raises no tooltip on the way, and has its own again after the drop', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Drag me past the chip', status: 'todo' })
  const card = await board(page, project.id)
  const from = (await card('todo', /Drag me past/).boundingBox())!
  const to = (await page.locator('[data-column="in_progress"]').boundingBox())!
  // Picked up on its title and pulled left: the pointer enters the complexity chip, which has a tooltip of its
  // own, as the drag begins. No pointer event says that it leaves it.
  await page.mouse.move(from.x + 60, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(from.x + 28, from.y + 20)
  await page.mouse.move(to.x + 120, to.y + 60, { steps: 8 })
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.mouse.up()
  await expect.poll(async () => (await api.getTicket(t.id)).status).toBe('in_progress')
  await page.mouse.move(0, 0)
  await expectTooltip(card('in_progress', /Drag me past/), 'Drag me past the chip')
})

test("the Previews page's hints are tooltips: the limit's use, a row's state, link and workspace", async ({
  page,
  api,
  human,
  project,
}) => {
  const t = await api.ticket({ title: 'Hosted elsewhere', status: 'in_progress' })
  const url = 'https://example.com/hosted-preview'
  await ok(
    human.post(`/api/tickets/${t.id}/workspaces`, {
      data: { name: 'hosted', branch: 'feat/hosted', path: 'somewhere', previewUrl: url },
    }),
  )
  await page.goto(`/projects/${project.id}/previews`)
  // The stage filter starts on the review stage, where this ticket (in progress) is not: All stages lists it.
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name: /^All stages \d+$/ }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expectTooltip(page.getByText(/^\d+ of \d+ in use$/), 'Previews the board runs, of every project')
  const row = page.getByRole('listitem').filter({ hasText: 'Hosted elsewhere' })
  // A link off this machine is never checked, and its badge says why.
  await expectTooltip(
    row.getByText('Not checked', { exact: true }),
    'The board checks links on this machine only',
  )
  await expectTooltip(row.getByText(url, { exact: true }), url)
  await expectTooltip(row.getByText('feat/hosted', { exact: true }), 'workspace hosted in somewhere')
  expect(await nativeTitles(page)).toEqual([])
})

// One test per page. Together the pages took the whole 30 s test budget on a loaded runner; each page gets
// its own budget now, and every page is still checked.
const MAIN_PAGES: [string, (projectId: number, ticketId: number) => string][] = [
  ['the home page', () => '/'],
  ['the project page', (p) => `/projects/${p}`],
  ['the board', (p) => `/projects/${p}/features?view=board`],
  ['the list of features', (p) => `/projects/${p}/features?view=list`],
  ['a ticket', (p, t) => `/projects/${p}/features/${t}`],
  ['the PR queue', (p) => `/projects/${p}/prs`],
  ['the previews', (p) => `/projects/${p}/previews`],
  ['the cleanup page', (p) => `/projects/${p}/cleanup`],
  ['the agents page', (p) => `/projects/${p}/agents`],
  ['the settings page', (p) => `/projects/${p}/settings`],
  ['the daily page', (p) => `/projects/${p}/daily`],
]

for (const [name, urlOf] of MAIN_PAGES) {
  test(`no native title is left on ${name}`, async ({ page, api, human, project }) => {
    await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))
    const t = await api.ticket({ title: 'Everything on it', status: 'in_progress' })
    await postWithPicture(human, t.id, 'A post with a picture.')
    await ok(human.post(`/api/tickets/${t.id}/tasks`, { data: { tasks: ['One task'] } }))
    await ok(
      human.post(`/api/tickets/${t.id}/workspaces`, {
        data: { name: 'sandbox', branch: 'sb', previewUrl: 'https://example.com/sandbox' },
      }),
    )
    await stubQueue(page, project.id, [
      prRow(project.id, 5, { isDraft: true, ci: 'failing', merge: 'conflicts' }),
      prRow(project.id, 6, {
        mergeAfter: [{ ticketId: t.id, title: 'Everything on it', repoId: 1, number: 5, url: null }],
      }),
    ])
    const url = urlOf(project.id, t.id)
    await page.goto(url)
    await page.waitForLoadState('networkidle')
    expect(await nativeTitles(page), url).toEqual([])
  })
}

test('scrolling closes an open tooltip, which never lengthens the page, and it opens again after', async ({
  page,
  api,
  project,
}) => {
  for (let i = 1; i <= 14; i++) await api.ticket({ title: `Scrolled card ${i}`, status: 'todo' })
  await page.setViewportSize({ width: 1000, height: 600 })
  await board(page, project.id)
  const column = page.locator('[data-column="todo"]')
  await expect(column.getByRole('link')).toHaveCount(14)
  // The column scrolls on its own: more cards than fit.
  expect(await column.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)

  // The last card in view, near the window's bottom edge.
  const links = column.getByRole('link')
  const last = await links.evaluateAll((els) => {
    const bottom = window.innerHeight
    return els.reduce((n, el, i) => (el.getBoundingClientRect().bottom <= bottom ? i : n), 0)
  })
  const low = links.nth(last)
  await expectTooltip(low, /Scrolled card/)
  // Positioned fixed: the page is no longer and has not scrolled with the tooltip open.
  expect(
    await tooltip(page).evaluate((el) => getComputedStyle(el.parentElement as HTMLElement).position),
  ).toBe('fixed')
  // The page is as long with the tooltip as without it, measured at the same moment: the board may
  // still be settling, so a height taken before the hover is no baseline.
  const [withTip, withoutTip] = await tooltip(page).evaluate((el) => {
    const positioner = el.parentElement as HTMLElement
    const open = document.documentElement.scrollHeight
    positioner.style.display = 'none'
    const hidden = document.documentElement.scrollHeight
    positioner.style.display = ''
    return [open, hidden]
  })
  expect(withTip).toBe(withoutTip)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)

  // The column scrolls under the still pointer: the open tooltip closes at once. The card that comes
  // under the pointer may open its own after the delay, as a native title would, but only next to it.
  const box = (await low.boundingBox())!
  const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const before = (await tooltip(page).textContent()) ?? ''
  await page.mouse.wheel(0, 300)
  await expect.poll(() => openTooltipTexts(page)).not.toContain(before)
  await expect.poll(() => column.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect.poll(() => tipsBesidePointer(page, pointer)).toBe(true)

  // Scrolling back up closes it too.
  await page.mouse.wheel(0, -1000)
  await expect.poll(() => column.evaluate((el) => el.scrollTop)).toBe(0)
  await expectTooltip(links.nth(1), /Scrolled card/)
  const up = (await links.nth(1).boundingBox())!
  const upPointer = { x: up.x + up.width / 2, y: up.y + up.height / 2 }
  const second = (await tooltip(page).textContent()) ?? ''
  await page.mouse.wheel(0, 200)
  await expect.poll(() => openTooltipTexts(page)).not.toContain(second)
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect.poll(() => tipsBesidePointer(page, upPointer)).toBe(true)

  // Once scrolling stops, hover and keyboard focus open it again.
  const again = links.nth(5)
  await again.scrollIntoViewIfNeeded()
  await expectTooltip(again, /Scrolled card/)
  await page.mouse.move(0, 0)
  await expect(tooltip(page)).toHaveCount(0)
  await tabTo(again)
  await expect(tooltip(page)).toBeVisible()
})

/**
 * True when no tooltip is open, or the only one open belongs to the element under `pointer` and sits
 * right beside it: none is left floating where a trigger used to be.
 */
function tipsBesidePointer(page: Page, pointer: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const tips = [...document.querySelectorAll<HTMLElement>('[data-slot="tooltip-content"]')]
    if (tips.length === 0) return true
    if (tips.length > 1) return false
    const trigger = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-tip]')
    if (!trigger) return false
    const t = trigger.getBoundingClientRect()
    const b = tips[0].getBoundingClientRect()
    return b.bottom >= t.top - 24 && b.top <= t.bottom + 24
  }, pointer)
}

/** The text of every tooltip open on the page. */
function openTooltipTexts(page: Page) {
  return anyTooltip(page).evaluateAll((els) => els.map((el) => el.textContent ?? ''))
}

test("the Instructions card's tooltip opens at the pointer, follows it and stays in the window", async ({
  page,
  api,
  project,
}) => {
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'words '.repeat(40)}`).join('\n\n')
  const t = await api.ticket({ title: 'Pointer tooltip', body })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  const cardBox = (await card.boundingBox())!
  const tip = tooltip(page)

  /**
   * Moves the pointer onto the card in one jump, so it enters the card where it rests (the bubble starts
   * at that y), and waits for the tooltip. Then reads its box.
   */
  async function hoverAt(x: number, y: number) {
    await expect(async () => {
      await page.mouse.move(0, 0)
      await page.mouse.move(x, y)
      await expect(tip).toHaveText('Click to edit', { timeout: 2000 })
    }).toPass({ timeout: 10_000 })
    return (await tip.boundingBox())!
  }

  // Wherever the pointer rests on the card, the bubble sits above the pointer, centred on it, never over it.
  expect(cardBox.width).toBeGreaterThanOrEqual(200)
  for (const [fx, fy] of [
    [0.2, 0],
    [0.5, 0.5],
    [0.8, 1],
  ]) {
    const x = cardBox.x + cardBox.width * fx
    const y = cardBox.y + 20 + fy * 200
    const box = await hoverAt(x, y)
    expect(Math.abs(box.x + box.width / 2 - x)).toBeLessThanOrEqual(40)
    expect(box.y + box.height).toBeLessThan(y)
    expect(box.y + box.height).toBeGreaterThanOrEqual(y - 40)
  }

  // It follows the pointer's x as it moves over the card, without closing. Moved up over the bubble, it
  // rises with the pointer, so it sits above the pointer and never covers it.
  const moved = { x: cardBox.x + cardBox.width * 0.3, y: cardBox.y + 100 }
  await page.mouse.move(moved.x, moved.y, { steps: 6 })
  await expect
    .poll(async () => {
      const b = (await tip.boundingBox())!
      return Math.abs(b.x + b.width / 2 - moved.x) <= 40 && Math.abs(b.y + b.height - (moved.y - 16)) <= 2
    })
    .toBe(true)
  const after = (await tip.boundingBox())!
  const underMoved =
    moved.x >= after.x &&
    moved.x <= after.x + after.width &&
    moved.y >= after.y &&
    moved.y <= after.y + after.height
  expect(underMoved).toBe(false)

  // Near the window's right and bottom edges it flips and shifts to stay fully inside, off the pointer.
  await page.setViewportSize({ width: 1100, height: 500 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(card).toBeVisible()
  const edge = (await card.boundingBox())!
  const corner = {
    x: Math.min(edge.x + edge.width - 6, 1100 - 6),
    y: 500 - 8,
  }
  const box = await hoverAt(corner.x, corner.y)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(1100)
  expect(box.y + box.height).toBeLessThanOrEqual(500)
  const covers =
    corner.x >= box.x && corner.x <= box.x + box.width && corner.y >= box.y && corner.y <= box.y + box.height
  expect(covers).toBe(false)

  // From the keyboard there is no pointer: it opens against the card's edge, as every tooltip does, with its arrow.
  await page.mouse.move(0, 0)
  await expect(tip).toHaveCount(0)
  await page.keyboard.press('Tab')
  await card.focus()
  await expect(tip).toHaveText('Click to edit')
  const kb = (await tip.boundingBox())!
  const c = (await card.boundingBox())!
  const gapX = Math.max(c.x - (kb.x + kb.width), kb.x - (c.x + c.width), 0)
  const gapY = Math.max(c.y - (kb.y + kb.height), kb.y - (c.y + c.height), 0)
  expect(Math.max(gapX, gapY)).toBeLessThanOrEqual(12)
})

test("the Instructions card's tooltip comes back after a scroll, above the pointer, while the pointer stays on the card", async ({
  page,
  api,
  project,
}) => {
  const body = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: ${'words '.repeat(40)}`).join('\n\n')
  const t = await api.ticket({ title: 'Scrolled pointer tooltip', body })
  await page.setViewportSize({ width: 1100, height: 600 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  const tip = tooltip(page)
  const scrollTop = () => page.evaluate(() => window.scrollY)
  /** Starts watching: true once no tooltip is open (it comes back within a moment, too fast to poll for). */
  const watchClose = () =>
    page.evaluate(() => {
      const w = window as unknown as { __tipClosed: boolean; __tipWatch?: MutationObserver }
      w.__tipClosed = false
      w.__tipWatch?.disconnect()
      w.__tipWatch = new MutationObserver(() => {
        if (!document.querySelector('[data-slot="tooltip-content"][data-open]')) w.__tipClosed = true
      })
      w.__tipWatch.observe(document.body, { subtree: true, childList: true, attributes: true })
    })
  const closed = () => page.evaluate(() => (window as unknown as { __tipClosed: boolean }).__tipClosed)
  const cardTop = async () => Math.round((await card.boundingBox())!.y)

  /** Moves the pointer onto the card in one jump, so it enters where it rests, and waits for the tooltip. */
  async function hoverAt(x: number, y: number) {
    await expect(async () => {
      await page.mouse.move(0, 0)
      await page.mouse.move(x, y)
      await expect(tip).toHaveText('Click to edit', { timeout: 2000 })
    }).toPass({ timeout: 10_000 })
  }
  /** The bubble sits above the pointer, centred on it, and not over it. */
  async function expectAbovePointer(x: number, y: number) {
    await expect(tip).toHaveText('Click to edit')
    const box = await settledTip(page)
    expect(Math.abs(box.x + box.width / 2 - x)).toBeLessThanOrEqual(40)
    expect(box.y + box.height).toBeLessThan(y)
    expect(box.y + box.height).toBeGreaterThanOrEqual(y - 40)
  }

  const box = (await card.boundingBox())!
  const at = { x: box.x + box.width * 0.4, y: 450 }
  await hoverAt(at.x, at.y)

  // A scroll (wheel) closes it, as before; the pointer has not moved and is still on the card.
  const top = await cardTop()
  await watchClose()
  await page.mouse.wheel(0, 120)
  await expect.poll(cardTop).toBeLessThan(top)
  await expect.poll(closed).toBe(true)

  // Once the scrolling stops, with the pointer still, it is back above the pointer.
  await expectAbovePointer(at.x, at.y)

  // Scrolled again: it is back at the pointer's place once the scrolling stops. A move afterwards carries
  // its x along, and its height stays where it reopened: a reopened tip starts again from the pointer's place.
  await watchClose()
  await page.mouse.wheel(0, 120)
  await expect.poll(closed).toBe(true)
  await expectAbovePointer(at.x, at.y)
  const reopened = await settledTip(page)
  const moved = { x: at.x + 150, y: at.y + 40 }
  await page.mouse.move(moved.x, moved.y)
  await expect
    .poll(async () => {
      const b = (await tip.boundingBox())!
      return Math.abs(b.x + b.width / 2 - moved.x) <= 40
    })
    .toBe(true)
  expect(Math.abs((await tip.boundingBox())!.y - reopened.y)).toBeLessThanOrEqual(1)

  // A scroll that takes the card from under the pointer leaves no tooltip floating.
  const edge = (await card.boundingBox())!
  const low = { x: at.x, y: Math.min(edge.y + edge.height - 6, 560) }
  await hoverAt(low.x, low.y)
  const bottom = (await card.boundingBox())!.y + (await card.boundingBox())!.height
  await page.mouse.wheel(0, bottom - low.y + 60)
  await expect
    .poll(async () => (await card.boundingBox())!.y + (await card.boundingBox())!.height)
    .toBeLessThan(low.y)
  await page.waitForTimeout(PAST_THE_DELAY * 2)
  await expect(tip).toHaveCount(0)
  expect(await scrollTop()).toBeGreaterThan(0)
})

/**
 * The open bubble's box once its own animations have finished: the zoom and the slide it opens with move its
 * box for a moment, so a box read while they run is off by a few pixels.
 */
async function settledTip(page: Page) {
  await tooltip(page).evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )
  return (await tooltip(page).boundingBox())!
}

/**
 * Moves the pointer onto (x, y) in one jump, so it enters the element where it rests (a bubble that
 * follows the pointer starts where the pointer entered), and waits for the open tooltip to say `text`.
 * Returns its box, once it has settled.
 */
async function hoverOn(page: Page, x: number, y: number, text: string) {
  await expect(async () => {
    await page.mouse.move(0, 0)
    await page.mouse.move(x, y)
    await expect(tooltip(page)).toHaveText(text, { timeout: 2000 })
  }).toPass({ timeout: 10_000 })
  return settledTip(page)
}

/**
 * As `hoverOn`, with the point picked from the target's box on each try: the page may still be settling
 * (a banner loading above it moves the target), so the box is read again every time.
 */
async function hoverIn(
  page: Page,
  target: Locator,
  at: (box: { x: number; y: number; width: number; height: number }) => { x: number; y: number },
  text: string | RegExp,
) {
  await expect(async () => {
    const p = at((await target.boundingBox())!)
    await page.mouse.move(0, 0)
    await page.mouse.move(p.x, p.y)
    await expect(tooltip(page)).toHaveText(text, { timeout: 2000 })
  }).toPass({ timeout: 10_000 })
  return settledTip(page)
}

/** Instructions long enough that the ticket page scrolls. */
const LONG_INSTRUCTIONS = Array.from(
  { length: 12 },
  (_, i) => `Paragraph ${i + 1}: ${'words '.repeat(40)}`,
).join('\n\n')

test("a wide element's tooltip sits above the pointer, centred on it, at its left and right ends, in light and dark", async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Wide tooltip', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    const card = page
      .getByRole('region', { name: 'Instructions' })
      .locator('[data-tip]')
      .filter({ hasText: 'Paragraph' })
      .first()
    await expect(card).toBeVisible()
    const c = (await card.boundingBox())!
    expect(c.width).toBeGreaterThanOrEqual(200)
    for (const x of [c.x + 6, c.x + c.width - 6]) {
      const y = c.y + 60
      const bubble = await hoverOn(page, x, y, 'Click to edit')
      expect(
        Math.abs(bubble.x + bubble.width / 2 - x),
        `${colorScheme}, pointer at x ${x}`,
      ).toBeLessThanOrEqual(40)
      expect(bubble.y + bubble.height).toBeLessThan(y)
      expect(bubble.y + bubble.height).toBeGreaterThanOrEqual(y - 40)

      // The pointer rises 40 px over the open bubble: the bubble rises with it, above the pointer, and
      // stays inside the window.
      const up = y - 40
      await page.mouse.move(x, up)
      await expect
        .poll(async () => {
          const b = await tooltip(page).boundingBox()
          return b !== null && Math.abs(b.y + b.height - (up - 16)) <= 2
        })
        .toBe(true)
      const risen = (await tooltip(page).boundingBox())!
      expect(risen.y + risen.height).toBeLessThan(up)
      expect(risen.y + risen.height).toBeGreaterThanOrEqual(up - 40)
      expect(risen.y).toBeGreaterThanOrEqual(0)
      expect(risen.x).toBeGreaterThanOrEqual(0)
      expect(risen.x + risen.width).toBeLessThanOrEqual(1100)
    }
  }
})

test('a wide element at a window edge: its bubble shifts in to stay inside the window, at both ends', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Edge tooltip', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 390, height: 664 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(200)
  // The card's ends are a few pixels from the window's sides, where a centred bubble would run off screen.
  for (const left of [true, false]) {
    const at = (b: { x: number; y: number; width: number }) => ({
      x: left ? b.x + 4 : b.x + b.width - 4,
      y: b.y + 30,
    })
    const bubble = await hoverIn(page, card, at, 'Click to edit')
    expect(bubble.x).toBeGreaterThanOrEqual(0)
    expect(bubble.x + bubble.width).toBeLessThanOrEqual(390)
    expect(bubble.y).toBeGreaterThanOrEqual(0)
    expect(bubble.y + bubble.height).toBeLessThan(at((await card.boundingBox())!).y)
  }
})

test('keyboard focus on a wide element opens its tooltip at the element, not at a pointer', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Focus tooltip', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  // No pointer on the card: it rests in the window's corner.
  await page.mouse.move(0, 0)
  await card.focus()
  await expect(tooltip(page)).toHaveText('Click to edit')
  const bubble = (await tooltip(page).boundingBox())!
  const c = (await card.boundingBox())!
  // Beside or above the element, within 12 px of it: the placement a focus gets, flipped or shifted as needed.
  const gapX = Math.max(c.x - (bubble.x + bubble.width), bubble.x - (c.x + c.width), 0)
  const gapY = Math.max(c.y - (bubble.y + bubble.height), bubble.y - (c.y + c.height), 0)
  expect(Math.max(gapX, gapY)).toBeLessThanOrEqual(12)
})

test('a narrow element keeps its tooltip at the element, centred above it', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Narrow tooltip' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // The ticket itself, not its header while it comes in: that one gives way to it.
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  const actor = page.locator('[data-fact]').first().locator('span[data-slot="tooltip-trigger"]')
  await expect(actor).toBeVisible()
  expect((await actor.boundingBox())!.width).toBeLessThan(200)
  const bubble = await hoverIn(
    page,
    actor,
    (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 }),
    /^Opened by .+ on .+/,
  )
  const s = (await actor.boundingBox())!
  expect(Math.abs(bubble.x + bubble.width / 2 - (s.x + s.width / 2))).toBeLessThanOrEqual(2)
  const gap = s.y - (bubble.y + bubble.height)
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(12)
})

test("on a 390 px wide screen, a wide element's tooltip stays inside the screen", async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Small screen tooltip', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 390, height: 664 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(200)
  await hoverIn(page, card, (b) => ({ x: b.x + b.width / 2, y: b.y + 30 }), 'Click to edit')
  await expectWrappedOnScreen(page)
})

test('a wide element at the top of the window: its bubble flips below the pointer and stays in the window', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Flip at the top', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  // Test setup only: the card is pinned under the top edge, where a bubble above it has no room.
  await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = (el as HTMLElement).style
    style.position = 'fixed'
    style.top = '4px'
    style.left = `${r.left}px`
    style.width = `${r.width}px`
    style.zIndex = '60'
  })
  const c = (await card.boundingBox())!
  expect(c.width).toBeGreaterThanOrEqual(200)
  // The left third of the card, a few pixels into it from the top.
  const x = c.x + c.width / 3
  const y = c.y + 6
  const bubble = await hoverOn(page, x, y, 'Click to edit')
  expect(bubble.y).toBeGreaterThan(y)
  expect(bubble.x).toBeGreaterThanOrEqual(0)
  expect(bubble.y).toBeGreaterThanOrEqual(0)
  expect(bubble.x + bubble.width).toBeLessThanOrEqual(1100)
  expect(bubble.y + bubble.height).toBeLessThanOrEqual(700)
})

test('the Attach button in the Instructions header and a stage move arrow show their names on hover', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Attach tooltip', body: 'Some instructions.' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const attach = page
    .getByRole('region', { name: 'Instructions' })
    .getByRole('button', { name: 'Attach', exact: true })
  await expectTooltip(attach, 'Attach')

  await page.goto(`/projects/${project.id}/settings`)
  const later = page
    .getByRole('region', { name: 'Stages' })
    .getByRole('button', { name: /^Move .+ down$/ })
    .first()
  await expect(later).toBeVisible()
  await expectTooltip(later, (await later.getAttribute('aria-label'))!)
})

test("a dialog's close button: Tab onto it shows no tooltip and one Escape closes the dialog; hovering it says Close", async ({
  page,
  project,
}) => {
  const openProjects = async () => {
    await page.goto(`/projects/${project.id}`)
    await page.getByRole('button', { name: 'Project' }).click()
    await page.getByText('Manage projects…').click()
    await expect(page.getByRole('dialog')).toBeVisible()
  }
  await openProjects()
  const dialog = page.getByRole('dialog')
  const close = dialog.getByRole('button', { name: 'Close', exact: true })
  // The dialog's project list loads after it opens: its rows, two Tab stops each, come before the close button.
  await expect(dialog.getByRole('button', { name: `Delete ${project.name}` })).toBeVisible()
  // The dialog takes the focus as it opens: the Tab presses start once it is inside the dialog.
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')))
    .toBe(true)
  await tabTo(close)
  await expect(close).toBeFocused()
  // Keyboard focus opens no tooltip, so the first Escape goes to the dialog.
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // A pointer still opens it.
  await openProjects()
  await expectTooltip(page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }), 'Close')
})

test('a disabled arrow says what it is on hover and stays disabled; an enabled arrow says what it is too', async ({
  page,
  project,
}) => {
  // Daily: next day is disabled on today, previous day is enabled.
  await page.goto(`/projects/${project.id}/daily`)
  const next = page.getByRole('button', { name: 'Next day', exact: true })
  await expect(next).toBeDisabled()
  await expectTooltip(next.locator('..'), 'Next day')
  await expect(next).toBeDisabled()
  await expectTooltip(page.getByRole('button', { name: 'Previous day', exact: true }), 'Previous day')

  // Board: the first stage's previous arrow is disabled; the next arrow is enabled while stages run past the screen.
  await page.setViewportSize({ width: 1000, height: 700 })
  await board(page, project.id)
  const left = page.getByRole('button', { name: 'Previous stage', exact: true })
  await expect(left).toBeDisabled()
  await expectTooltip(left.locator('..'), 'Previous stage')
  await expect(left).toBeDisabled()
  const right = page.getByRole('button', { name: 'Next stage', exact: true })
  await expect(right).toBeEnabled()
  await expectTooltip(right.locator('..'), 'Next stage')
})

test("the viewer's Next arrow, reached from the keyboard, shows no tooltip and one Escape closes the viewer; a hover shows its label", async ({
  page,
  api,
  human,
  project,
}) => {
  // Two pictures, so the viewer has its arrows.
  const t = await api.ticket({ title: 'Two pictures to page through' })
  await postWithPicture(human, t.id, 'First picture.')
  await postWithPicture(human, t.id, 'Second picture.')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const picture = page.getByRole('link', { name: 'shot.png' }).first()
  await picture.focus()
  await page.keyboard.press('Enter')
  const viewer = page.getByRole('dialog', { name: 'shot.png' })
  await expect(viewer).toBeVisible()
  const next = viewer.getByRole('button', { name: 'Next', exact: true })
  await tabTo(next)
  await expect(next).toBeFocused()
  // Keyboard focus opens no tooltip, so the first Escape goes to the viewer.
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // A pointer still shows the label: reopen the viewer from the same picture, then hover its Next arrow.
  await picture.focus()
  await page.keyboard.press('Enter')
  const again = page.getByRole('dialog', { name: 'shot.png' })
  await expect(again).toBeVisible()
  await expectTooltip(again.getByRole('button', { name: 'Next', exact: true }), 'Next')
})

test("the command palette's close button, reached from the keyboard, shows no tooltip and one Escape closes the palette; a hover says Close search", async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  await page.keyboard.press('Control+f')
  const search = page.getByRole('combobox', { name: 'Search the board' })
  await expect(search).toBeFocused()
  const close = page.getByRole('button', { name: 'Close search', exact: true })
  await tabTo(close)
  await expect(close).toBeFocused()
  // Keyboard focus opens no tooltip, so the first Escape goes to the palette.
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(search).toHaveCount(0)

  await page.keyboard.press('Control+f')
  await expect(search).toBeVisible()
  await expectTooltip(page.getByRole('button', { name: 'Close search', exact: true }), 'Close search')
})

test("a notification's Dismiss button, reached from the keyboard, shows no tooltip and one Escape closes the notifications; a hover shows its label", async ({
  page,
  project,
  human,
}) => {
  // An alert to dismiss, written the way the alerts spec writes one.
  await ok(
    human.post('/api/test/alerts', {
      data: { projectId: project.id, subject: 'Keyboard dismiss', title: 'Keyboard dismiss' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  const bell = page.getByRole('button', { name: /^Notifications( \d+)?$/ })
  const panel = page.getByRole('dialog')
  await bell.focus()
  await page.keyboard.press('Enter')
  await expect(panel).toBeVisible()
  const dismiss = page.getByRole('button', { name: 'Dismiss Keyboard dismiss', exact: true })
  await tabTo(dismiss)
  await expect(dismiss).toBeFocused()
  // Keyboard focus opens no tooltip, so the first Escape goes to the notifications.
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  await bell.focus()
  await page.keyboard.press('Enter')
  await expect(panel).toBeVisible()
  await expectTooltip(
    page.getByRole('button', { name: 'Dismiss Keyboard dismiss', exact: true }),
    'Dismiss Keyboard dismiss',
  )
})

test('a disabled stage move arrow says what it does on hover, and stays disabled', async ({
  page,
  project,
}) => {
  // The first stage has nothing before it, so its up arrow is disabled.
  await page.goto(`/projects/${project.id}/settings`)
  const earlier = page
    .getByRole('region', { name: 'Stages' })
    .getByRole('button', { name: /^Move .+ up$/ })
    .first()
  await expect(earlier).toBeDisabled()
  const label = (await earlier.getAttribute('aria-label'))!
  await expectTooltip(earlier.locator('..'), label)
  await expect(earlier).toBeDisabled()
})

test("the Getting started popover's dismiss button, reached from the keyboard, shows no tooltip and one Escape closes the popover; a hover shows its label", async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  const entry = page.getByRole('button', { name: /^Getting started, \d+ of \d+ done$/ })
  await entry.focus()
  await page.keyboard.press('Enter')
  const popover = page.getByRole('dialog')
  await expect(popover).toBeVisible()
  const dismiss = popover.getByRole('button', { name: 'Dismiss Getting started', exact: true })
  await tabTo(dismiss)
  await expect(dismiss).toBeFocused()
  // Keyboard focus opens no tooltip, so the first Escape goes to the popover.
  await page.waitForTimeout(PAST_THE_DELAY)
  await expect(anyTooltip(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)

  // A pointer still shows the label.
  await entry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await expectTooltip(
    page.getByRole('dialog').getByRole('button', { name: 'Dismiss Getting started', exact: true }),
    'Hide Getting started for good',
  )
})

test("Enter on the notifications bell focuses the first notice's Dismiss, and one Escape closes the popover", async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post('/api/test/alerts', {
      data: { projectId: project.id, subject: 'Focus me', title: 'Focus me' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  const bell = page.getByRole('button', { name: /^Notifications( \d+)?$/ })
  await bell.focus()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('dialog')
  await expect(panel).toBeVisible()
  // The popover's first control is focused, not the popover itself.
  await expect(panel.getByRole('button', { name: 'Dismiss Focus me', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('Enter on the Getting started entry opens the popover onto itself: one Enter does not dismiss, and its dismiss button works from Tab and Enter', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  const entry = page.getByRole('button', { name: /^Getting started, \d+ of \d+ done$/ })
  await entry.focus()
  await page.keyboard.press('Enter')
  const popover = page.getByRole('dialog')
  await expect(popover).toBeVisible()
  // The popover itself has the focus, not its dismiss button.
  await expect(popover).toBeFocused()
  await expect(
    popover.getByRole('button', { name: 'Dismiss Getting started', exact: true }),
  ).not.toBeFocused()
  // One Enter on the popover dismisses nothing: the popover stays open and the entry stays.
  await page.keyboard.press('Enter')
  await expect(popover).toBeVisible()
  await expect(entry).toBeVisible()
  // The dismiss button works when reached by Tab and Enter.
  const dismiss = popover.getByRole('button', { name: 'Dismiss Getting started', exact: true })
  await tabTo(dismiss)
  await expect(dismiss).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(entry).toHaveCount(0)
})

test('a bubble flipped below the pointer near the top follows the pointer down, and never covers it', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Flipped bubble follows down', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  // Test setup only, as in the flip test: the card is pinned under the top edge.
  await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = (el as HTMLElement).style
    style.position = 'fixed'
    style.top = '4px'
    style.left = `${r.left}px`
    style.width = `${r.width}px`
    style.zIndex = '60'
  })
  const c = (await card.boundingBox())!
  expect(c.width).toBeGreaterThanOrEqual(200)
  const x = c.x + c.width / 3
  const start = c.y + 26
  const first = await hoverOn(page, x, start, 'Click to edit')
  // No room above the pointer: the bubble is placed below it.
  expect(first.y).toBeGreaterThan(start)

  // The pointer moves down in steps: at each, the bubble's top is below the pointer, never on it.
  for (const y of [36, 42, 48, 54, 60]) {
    await page.mouse.move(x, y)
    await expect
      .poll(async () => {
        const b = await tooltip(page).boundingBox()
        return b !== null && Math.abs(b.y - (y + 16)) <= 2
      })
      .toBe(true)
    const b = (await tooltip(page).boundingBox())!
    expect(b.y, `pointer at y ${y}`).toBeGreaterThan(y)
    expect(b.y + b.height).toBeLessThanOrEqual(700)
    expect(b.x).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width).toBeLessThanOrEqual(1100)
  }
})

/** A pinned card at the top of the window, for the tests of a bubble near the window's edges. */
async function pinInstructionsCard(page: Page, projectId: number, ticketId: number) {
  await page.goto(`/projects/${projectId}/features/${ticketId}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  // Test setup only, as in the flip test: the card is pinned under the top edge.
  await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = (el as HTMLElement).style
    style.position = 'fixed'
    style.top = '4px'
    style.left = `${r.left}px`
    style.width = `${r.width}px`
    style.zIndex = '60'
  })
  return card
}

test('a bubble held below the pointer near the bottom of the window never jumps more than the pointer moves, and never covers it', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Held bubble near the bottom', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  expect(c.width).toBeGreaterThanOrEqual(200)
  const x = c.x + c.width / 3
  const start = c.y + 26
  const opened = await hoverOn(page, x, start, 'Click to edit')
  // Placed below the pointer, since there is no room above it.
  expect(opened.y).toBeGreaterThan(start)

  // The first move down after the open: the bubble moves with the pointer, not to somewhere else.
  await page.mouse.move(x, start + 10)
  await expect
    .poll(async () => {
      const b = await tooltip(page).boundingBox()
      return b !== null && Math.abs(b.y - (start + 10 + 16)) <= 2
    })
    .toBe(true)
  const first = (await tooltip(page).boundingBox())!
  expect(Math.abs(first.y - opened.y)).toBeLessThanOrEqual(20)

  // Across the bottom band: each move, the bubble moves no more than the pointer did (a jump of 40 px for a
  // 20 px move is a defect). It changes side only when the side it held stopped fitting at the pointer, once.
  const vh = 700
  const steps = [40, 60, 300, 600, 640, 660, 665, 670, 675, 680, 685, 690, 695, 698, 690, 680, 670, 660]
  let prevY = first.y
  let prevPointerY = start + 10
  let prevSide: 'above' | 'below' = 'below'
  let switches = 0
  for (const y of steps) {
    await page.mouse.move(x, y)
    // Let the bubble settle at this pointer, then read it.
    await page.waitForTimeout(150)
    const b = (await tooltip(page).boundingBox())!
    const side: 'above' | 'below' = b.y > y ? 'below' : 'above'
    expect(y >= b.y && y <= b.y + b.height, `covers the pointer at y ${y}`).toBe(false)
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(vh)
    if (side !== prevSide) {
      // A side change: the side it held must have stopped fitting at this pointer.
      switches += 1
      // The held side fits while the bubble, drawn on it at the pointer, stays inside the window's padding (7 px).
      const fitsOld = prevSide === 'below' ? y + 16 + b.height <= vh - 7 : y - 16 - b.height >= 7
      expect(fitsOld, `side changed at y ${y} while the held side still fits`).toBe(false)
    } else {
      // The same side: the bubble moves no further than the pointer did.
      expect(Math.abs(b.y - prevY), `top moved more than the pointer, at y ${y}`).toBeLessThanOrEqual(
        Math.abs(y - prevPointerY) + 2,
      )
    }
    prevY = b.y
    prevPointerY = y
    prevSide = side
  }
  expect(switches).toBeLessThanOrEqual(1)
})

test('a bubble above the pointer stays at the height the pointer rose to when the pointer falls back, and never covers it', async ({
  page,
  api,
  project,
}) => {
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'words '.repeat(40)}`).join('\n\n')
  const t = await api.ticket({ title: 'Rise then fall', body })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  const start = c.y + 60
  await hoverOn(page, x, start, 'Click to edit')
  // Rise 60 px above the start: the bubble rises with the pointer, above it.
  const risen = start - 60
  await page.mouse.move(x, risen)
  await expect
    .poll(async () => {
      const b = await tooltip(page).boundingBox()
      return b !== null && Math.abs(b.y + b.height - (risen - 16)) <= 2
    })
    .toBe(true)
  const top = (await tooltip(page).boundingBox())!
  // Fall back, still above the start: the bubble stays where the pointer rose to, not where it began.
  const fallen = start - 30
  await page.mouse.move(x, fallen)
  await page.waitForTimeout(300)
  const after = (await tooltip(page).boundingBox())!
  expect(Math.abs(after.y - top.y)).toBeLessThanOrEqual(1)
  // The pointer is below the bubble: it never covers the pointer.
  expect(fallen > after.y + after.height).toBe(true)
})

test('the first frame after a bubble opens below the pointer does not cover the pointer', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'First frame', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  const start = c.y + 26
  // Every frame in which the bubble is drawn, from before the hover: does its box ever cover the pointer?
  await page.evaluate((pointerY) => {
    const w = window as unknown as { __drawn: number; __covering: number }
    w.__drawn = 0
    w.__covering = 0
    const frame = () => {
      const el = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')
      if (el && Number(getComputedStyle(el).opacity) >= 0.5) {
        w.__drawn += 1
        const r = el.getBoundingClientRect()
        if (pointerY >= r.top && pointerY <= r.bottom) w.__covering += 1
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, start)
  await hoverOn(page, x, start, 'Click to edit')
  await page.waitForTimeout(300)
  const counts = await page.evaluate(() => {
    const w = window as unknown as { __drawn: number; __covering: number }
    return { drawn: w.__drawn, covering: w.__covering }
  })
  expect(counts.drawn).toBeGreaterThan(0)
  expect(counts.covering).toBe(0)
})

test('a bubble stays inside the window while the pointer goes from the top band to the bottom and back, and never covers the pointer', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Bounce from the top to the bottom', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  await hoverOn(page, x, c.y + 26, 'Click to edit')
  const steps = [10, 20, 40, 60, 200, 400, 600, 660, 690, 698, 690, 600, 400, 200, 60, 20, 10]
  for (const y of steps) {
    await page.mouse.move(x, y)
    await page.waitForTimeout(150)
    const b = (await tooltip(page).boundingBox())!
    expect(b.y, `inside the window at y ${y}`).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height, `inside the window at y ${y}`).toBeLessThanOrEqual(700)
    expect(y >= b.y && y <= b.y + b.height, `covers the pointer at y ${y}`).toBe(false)
  }
})

test('a wide element opened by keyboard focus, then hovered, moves its bubble above the pointer', async ({
  page,
  api,
  project,
}) => {
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'words '.repeat(40)}`).join('\n\n')
  const t = await api.ticket({ title: 'Focus then hover', body })
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page
    .getByRole('region', { name: 'Instructions' })
    .locator('[data-tip]')
    .filter({ hasText: 'Paragraph' })
    .first()
  await expect(card).toBeVisible()
  const c = (await card.boundingBox())!
  // Opened from the keyboard: it sits at the element, not at a pointer.
  await page.mouse.move(0, 0)
  await card.focus()
  await expect(tooltip(page)).toHaveText('Click to edit')
  // The pointer enters the card: the hover takes the bubble over, above the pointer.
  const x = c.x + c.width / 3
  const y = c.y + 60
  await page.mouse.move(x, y)
  await expect
    .poll(async () => {
      const b = await tooltip(page).boundingBox()
      return b !== null && Math.abs(b.y + b.height - (y - 16)) <= 2
    })
    .toBe(true)
  const b = (await tooltip(page).boundingBox())!
  expect(y >= b.y && y <= b.y + b.height).toBe(false)
})

test('a fast flick from below the start to the top band, then resting, leaves the bubble inside the window', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Flick to the top', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  // Enter at 300 and flick to 20 within the open delay, then rest there.
  await page.mouse.move(0, 0)
  await page.mouse.move(x, 300)
  await page.mouse.move(x, 20)
  await expect(tooltip(page)).toHaveText('Click to edit')
  await page.waitForTimeout(300)
  const b = (await tooltip(page).boundingBox())!
  expect(b.y).toBeGreaterThanOrEqual(0)
  expect(b.y + b.height).toBeLessThanOrEqual(700)
  expect(20 >= b.y && 20 <= b.y + b.height).toBe(false)
})
test('a multi-line tooltip, opened in the band where its height decides the side: the pointer is never covered', async ({
  page,
  api,
  project,
}) => {
  // A title of about 190 characters: a board card's tooltip, five lines tall, on a wide card.
  const title = `Multi-line ${'word '.repeat(36)}`.trim()
  await api.ticket({ title, status: 'todo' })
  await page.setViewportSize({ width: 1280, height: 720 })
  const card = (await board(page, project.id))('todo', /Multi-line/)
  await expect(card).toBeVisible()
  // Test setup only, as in the flip test: the card is pinned at 60 px and made tall enough, so the band below the
  // window's top edge lies on it.
  await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = (el as HTMLElement).style
    style.position = 'fixed'
    style.top = '60px'
    style.left = `${r.left}px`
    style.width = `${r.width}px`
    style.height = '120px'
    style.zIndex = '60'
  })
  const c = (await card.boundingBox())!
  expect(c.width).toBeGreaterThanOrEqual(200)
  const x = c.x + c.width / 2
  // The bubble's real height, measured from a settled hover on the card.
  await hoverOn(page, x, 90, title)
  await page.waitForTimeout(400)
  const height = (await tooltip(page).boundingBox())!.height
  expect(height).toBeGreaterThan(80)
  // The band where the side used to be decided wrongly: a hover that starts where the bubble has no room
  // above it. The bubble is then held below the pointer and follows it; it never covers the pointer.
  const band = height + 16 + 7
  await page.mouse.move(0, 0)
  await hoverOn(page, x, band - 3, title)
  const moves = [band + 15, band + 25, band + 30, band + 15, band - 3, band - 10, band + 5, band + 20]
  for (const y of moves) {
    await page.mouse.move(x, y)
    await page.waitForTimeout(200)
    const b = (await tooltip(page).boundingBox())!
    expect(y >= b.y && y <= b.y + b.height, `covers the pointer at y ${y}`).toBe(false)
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(720)
  }
})

test('a bubble whose content grows while the pointer rests stays on the side its height fits, and never covers the pointer', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Grows while resting', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  // One line at first: it fits above the pointer.
  await hoverOn(page, x, 60, 'Click to edit')
  // Its content grows to several lines while the pointer rests: its real height no longer fits above.
  await tooltip(page).evaluate((el) => {
    el.textContent = 'Click to edit '.repeat(12)
  })
  await page.waitForTimeout(400)
  const grown = (await tooltip(page).boundingBox())!
  expect(grown.height).toBeGreaterThan(40)
  // A 30 px move down, in the band where the stale height would have left the bubble over the pointer.
  await page.mouse.move(x, 90)
  await page.waitForTimeout(300)
  const b = (await tooltip(page).boundingBox())!
  expect(90 >= b.y && 90 <= b.y + b.height, 'covers the pointer at y 90').toBe(false)
  expect(b.y).toBeGreaterThanOrEqual(0)
  expect(b.y + b.height).toBeLessThanOrEqual(700)
})

test('a tooltip opened by keyboard focus on a wide card, then entered by the pointer: the pointer is never covered in the band where its height decides the side', async ({
  page,
  api,
  project,
}) => {
  const title = `Multi-line ${'word '.repeat(36)}`.trim()
  await api.ticket({ title, status: 'todo' })
  await page.setViewportSize({ width: 1280, height: 720 })
  const card = (await board(page, project.id))('todo', /Multi-line/)
  await expect(card).toBeVisible()
  // Pinned as the board band test pins it, so the band lies on the card.
  await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const style = (el as HTMLElement).style
    style.position = 'fixed'
    style.top = '60px'
    style.left = `${r.left}px`
    style.width = `${r.width}px`
    style.height = '120px'
    style.zIndex = '60'
  })
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 2
  // Opened from the keyboard: the bubble sits at the card, and its height is known from it.
  await page.mouse.move(0, 0)
  await card.focus()
  await expect(tooltip(page)).toHaveText(title)
  await page.waitForTimeout(400)
  const height = (await tooltip(page).boundingBox())!.height
  expect(height).toBeGreaterThan(80)
  // The pointer enters the card in the band where the height decides the side, and moves within it.
  const band = height + 16 + 7
  await page.mouse.move(x, band - 3)
  await page.waitForTimeout(300)
  const moves = [band - 3, band + 15, band + 25, band + 30, band + 15, band - 10, band + 5]
  for (const y of moves) {
    await page.mouse.move(x, y)
    await page.waitForTimeout(200)
    const b = (await tooltip(page).boundingBox())!
    expect(y >= b.y && y <= b.y + b.height, `covers the pointer at y ${y}`).toBe(false)
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(720)
  }
})

test('a bubble left and re-entered at once, then grown, never covers the pointer on a 30 px move down', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Re-entered while fading', body: LONG_INSTRUCTIONS })
  await page.setViewportSize({ width: 1100, height: 700 })
  const card = await pinInstructionsCard(page, project.id, t.id)
  const c = (await card.boundingBox())!
  const x = c.x + c.width / 3
  await hoverOn(page, x, 60, 'Click to edit')
  // Leave and come straight back: the pointer re-enters while the bubble is still open (in this app it does
  // not fade out visibly), so the hover takes the same bubble over again.
  await page.mouse.move(0, 0)
  await page.mouse.move(x, 60)
  await expect(tooltip(page)).toHaveText('Click to edit')
  // Its content grows while the pointer rests.
  await tooltip(page).evaluate((el) => {
    el.textContent = 'Click to edit '.repeat(12)
  })
  await page.waitForTimeout(400)
  expect((await tooltip(page).boundingBox())!.height).toBeGreaterThan(40)
  // A 30 px move down, into the band where the stale height would leave the bubble over the pointer.
  await page.mouse.move(x, 90)
  await page.waitForTimeout(300)
  const b = (await tooltip(page).boundingBox())!
  expect(90 >= b.y && 90 <= b.y + b.height, 'covers the pointer at y 90').toBe(false)
  expect(b.y).toBeGreaterThanOrEqual(0)
  expect(b.y + b.height).toBeLessThanOrEqual(700)
})

test("one Escape closes the notifications popover while a notice's Dismiss tooltip is open by hover", async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post('/api/test/alerts', {
      data: { projectId: project.id, subject: 'Hover dismiss', title: 'Hover dismiss' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: /^Notifications( \d+)?$/ }).click()
  const panel = page.getByRole('dialog')
  await expect(panel).toBeVisible()
  const dismiss = panel.getByRole('button', { name: 'Dismiss Hover dismiss', exact: true })
  await dismiss.hover()
  await expect(tooltip(page)).toHaveText('Dismiss Hover dismiss')
  // The tooltip is open, and the first Escape closes the popover it sits in.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('a popover in the sticky header stays where its trigger is when the page scrolls, at once', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post('/api/test/alerts', {
      data: { projectId: project.id, subject: 'Scroll under it', title: 'Scroll under it' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  // The popover's own animations are done: its box is then where it rests.
  const restedTop = (box: Locator) =>
    box.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
      return el.getBoundingClientRect().top
    })
  // The page is taller than the window once its cards have loaded: then it can scroll.
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight))
    .toBe(true)
  const triggers = [
    { trigger: page.getByRole('button', { name: /^Notifications( \d+)?$/ }), name: 'notifications' },
    { trigger: page.getByRole('button', { name: 'Project', exact: true }), name: 'project' },
    { trigger: page.getByRole('button', { name: /^Getting started, / }), name: 'getting started' },
  ]
  for (const { trigger, name } of triggers) {
    await trigger.click()
    const panel = page.getByRole('dialog')
    await expect(panel).toBeVisible()
    const before = await restedTop(panel)
    // The page scrolls, and the popover is read in the same task, before any frame can move it: a popover
    // placed in the page would still sit where it was, a row of the page up, and a pointer resting there
    // would land on the trigger it covered.
    const read = await panel.evaluate((el) => {
      window.scrollTo(0, 60)
      return { scrollY: window.scrollY, top: el.getBoundingClientRect().top }
    })
    expect(read.scrollY).toBe(60)
    // A whole pixel of slack for sub-pixel rounding: a popover that the page moved is 60 px off.
    expect(Math.abs(read.top - before)).toBeLessThan(1)
    if (name === 'getting started') {
      // A tooltip inside the popover still shows over it, where its own control is.
      await panel.getByRole('button', { name: 'Dismiss Getting started', exact: true }).hover()
      await expect(tooltip(page)).toHaveText('Hide Getting started for good')
    }
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await page.evaluate(() => window.scrollTo(0, 0))
    // Keyboard: the trigger opens the same popover, and closing it gives the focus back to the trigger.
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(panel).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
  // On a phone the header keeps one menu of the pages instead of the buttons above.
  await page.setViewportSize({ width: 390, height: 664 })
  await page.getByRole('button', { name: 'Pages', exact: true }).click()
  const menu = page.getByRole('dialog')
  await expect(menu).toBeVisible()
  const menuBefore = await restedTop(menu)
  const menuRead = await menu.evaluate((el) => {
    window.scrollTo(0, 60)
    return { scrollY: window.scrollY, top: el.getBoundingClientRect().top }
  })
  expect(menuRead.scrollY).toBe(60)
  expect(Math.abs(menuRead.top - menuBefore)).toBeLessThan(1)
})

test("a notice's Dismiss tooltip, hovered as the page scrolls under the pointer, still opens and stays open", async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post('/api/test/alerts', {
      data: { projectId: project.id, subject: 'Hover dismiss', title: 'Hover dismiss' },
    }),
  )
  await page.goto(`/projects/${project.id}`)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight))
    .toBe(true)
  await page.getByRole('button', { name: /^Notifications( \d+)?$/ }).click()
  const panel = page.getByRole('dialog')
  await expect(panel).toBeVisible()
  const dismiss = panel.getByRole('button', { name: 'Dismiss Hover dismiss', exact: true })
  await expect(dismiss).toBeVisible()
  // The pointer goes to where the notice is read in the same task as a scroll, before the popover has moved
  // back under its bell. Then the popover settles where it belongs, and the pointer is over the Dismiss there.
  const at = await dismiss.evaluate((el) => {
    window.scrollTo(0, 60)
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, scrollY: window.scrollY }
  })
  expect(at.scrollY).toBe(60)
  await page.mouse.move(at.x, at.y)
  // Then the popover settles, and the notice's Dismiss tooltip is still the one open, 300 ms and more later.
  await page.waitForTimeout(300)
  await expect(tooltip(page)).toHaveText('Dismiss Hover dismiss', { timeout: 1000 })
  // The original test's end: the first Escape closes the popover the tooltip sits in.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})
