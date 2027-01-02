import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { PrRow, Project } from '#/lib/api'
import { inDatabase } from './db'
import { HUMAN } from './env'
import { type Api, expect, ok, section, test } from './fixtures'
import { box, coveredAt, feedDrawn, longTicket, scrollTo, ticketHeader } from './scrolling'

/**
 * Each entry of Needs you links to the thing waiting on the human: a post, a reply in its thread, the
 * hand-off, a PR's card or a reply under it. The page brings it into view below its stuck header once
 * its data is drawn, and marks it for a moment (data-revealed).
 */

type Row = { id: number }

const needsYou = (page: Page) => section(page, 'Needs you')
const overview = (page: Page, project: Project) => page.goto(`/projects/${project.id}`)
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const post = (page: Page, id: number) => page.locator(`#post-${id}`)
const reply = (page: Page, id: number) => page.locator(`#reply-${id}`)
const threadToggle = (article: Locator) =>
  // The first of a post's actions opens and closes its replies.
  article.getByRole('group', { name: 'Post actions' }).getByRole('button').first()

/** A question for the human on the ticket, as an agent asks it: a decision with two options. */
const askDecision = (agent: APIRequestContext, ticketId: number, body: string) =>
  ok<Row>(
    agent.post(`/api/tickets/${ticketId}/decisions`, {
      data: { body, options: [{ label: 'One way' }, { label: 'The other' }] },
    }),
  )

/** The human's own post (not progress) and an agent's reply under it: a thread waiting on the human. */
async function answeredPost(
  human: APIRequestContext,
  agent: APIRequestContext,
  ticketId: number,
  text: string,
) {
  const p = await ok<Row>(
    human.post(`/api/tickets/${ticketId}/updates`, { data: { body: `${text}?`, progress: false } }),
  )
  const r = await ok<Row>(
    agent.post('/api/comments', { data: { parentType: 'update', parentId: p.id, body: `${text}: done` } }),
  )
  return { post: p.id, reply: r.id }
}

/**
 * The target was just brought into view: marked, and only it, below the stuck header (or the top bar),
 * with nothing drawn over it, after the page scrolled to it.
 */
async function expectRevealed(page: Page, target: Locator, under: Locator = ticketHeader(page)) {
  await expect(target).toHaveAttribute('data-revealed', '')
  await expect(page.locator('[data-revealed]')).toHaveCount(1)
  await expectInView(target, under)
}

async function expectInView(target: Locator, under: Locator) {
  await expect(target).toBeInViewport()
  const top = await box(under)
  expect((await box(target)).y).toBeGreaterThanOrEqual(top.y + top.height - 1)
  // Cards are rounded: their very corners are not theirs to hit.
  expect(await coveredAt(target, 6)).toEqual([])
}

/** The mark fades and goes within a few seconds, from any element. */
async function expectMarkGone(page: Page) {
  await expect(page.locator('[data-revealed]')).toHaveCount(0, { timeout: 5_000 })
}

/** The link as a shared one: opened in a tab of its own, with nothing of this one's in memory. */
async function openFresh(page: Page, href: string) {
  const fresh = await page.context().newPage()
  await fresh.goto(href)
  // Its buttons work once React has taken the page over.
  await fresh.waitForFunction(() => Object.keys(document.body).some((k) => k.startsWith('__reactFiber')))
  return fresh
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

test('a decision lands on its post, marked for a moment; Back is the Overview again, Forward the post', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let decision = 0
  const t = await longTicket(api, human, 'Decide deep in the feed', 'in_progress', async (id) => {
    decision = (await askDecision(agent, id, 'Which way should the parser go')).id
  })

  await overview(page, project)
  const link = needsYou(page).getByRole('link', { name: 'Decide: Which way should the parser go' })
  await expect(link).toHaveAttribute('href', `/projects/${project.id}/features/${t.id}#post-${decision}`)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#post-${decision}$`))
  await feedDrawn(page)
  await expectRevealed(page, post(page, decision))
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  await expectInView(post(page, decision).getByRole('group', { name: 'Decision' }), ticketHeader(page))
  // The tint is drawn, then fades: gone within a few seconds.
  expect(await post(page, decision).evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  await expectMarkGone(page)

  // Back is the Overview again. The click filed the entry away: Needs you no longer asks for it.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
  await expect(
    needsYou(page).getByRole('link', { name: 'Decide: Which way should the parser go' }),
  ).toHaveCount(0)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#post-${decision}$`))
  await expectInView(post(page, decision), ticketHeader(page))
})

test('an entry opens wherever it is pressed, also under its title and at its end', async ({
  page,
  project,
  api,
  agent,
}) => {
  for (const end of [0.97, 0.5]) {
    const ticket = await api.ticket({ title: 'Press me anywhere' })
    const asked = await askDecision(agent, ticket.id, `Which way, at ${end}?`)
    await overview(page, project)
    const row = needsYou(page)
      .getByRole('listitem')
      .filter({ hasText: `at ${end}?` })
    await expect(row).toBeVisible()
    const { width, height } = await box(row)
    await row.click({ position: { x: width * end, y: height - 3 } })
    await expect(page).toHaveURL(new RegExp(`/features/${ticket.id}#post-${asked.id}$`))
  }
})

test('a question on the ticket lands on the post that asks it, also opened fresh from the link', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let question = 0
  const t = await longTicket(api, human, 'Asked about early on', 'in_progress', async (id) => {
    question = (
      await ok<Row>(
        agent.post('/api/comments', {
          data: { parentType: 'ticket', parentId: id, body: 'Should the parser keep comments?' },
        }),
      )
    ).id
  })

  await overview(page, project)
  const link = needsYou(page).getByRole('link', { name: `#${t.id} Asked about early on`, exact: true })
  const href = await link.getAttribute('href')
  expect(href).toBe(`/projects/${project.id}/features/${t.id}#post-${question}`)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`#post-${question}$`))
  await expectRevealed(page, post(page, question))
  await expect(post(page, question)).toContainText('Should the parser keep comments?')

  // The same URL, loaded on its own: the ticket is read after the page is up, and still lands there.
  const fresh = await openFresh(page, href!)
  await feedDrawn(fresh)
  await expectRevealed(fresh, post(fresh, question))
  await expect.poll(() => scrollY(fresh)).toBeGreaterThan(0)
})

test('a reply lands inside its opened thread, its replies read after the ticket; fresh too', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Reply buried in a thread', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Is the cache warm')
  })

  await overview(page, project)
  const entry = needsYou(page).getByRole('listitem').filter({ hasText: 'Is the cache warm: done' })
  const link = entry.getByRole('link')
  const href = `/projects/${project.id}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`
  await expect(link).toHaveAttribute('href', href)
  await link.click()
  await expect(threadToggle(post(page, thread.post))).toHaveAttribute('aria-expanded', 'true')
  await expectRevealed(page, reply(page, thread.reply))
  await expect(reply(page, thread.reply)).toContainText('Is the cache warm: done')
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)

  const fresh = await openFresh(page, href)
  await expect(threadToggle(post(fresh, thread.post))).toHaveAttribute('aria-expanded', 'true')
  await expectRevealed(fresh, reply(fresh, thread.reply))
})

test('a reply to a reply lands on itself, marked alone', async ({ page, project, api, human, agent }) => {
  let ids = { post: 0, first: 0, nested: 0 }
  await longTicket(api, human, 'Nested replies', 'in_progress', async (id) => {
    const p = await ok<Row>(
      human.post(`/api/tickets/${id}/updates`, { data: { body: 'Where do logs go?', progress: false } }),
    )
    const first = await ok<Row>(
      human.post('/api/comments', { data: { parentType: 'update', parentId: p.id, body: 'Maybe stdout.' } }),
    )
    const nested = await ok<Row>(
      agent.post('/api/comments', {
        data: {
          parentType: 'update',
          parentId: p.id,
          replyTo: first.id,
          body: 'Stdout it is, rotated daily.',
        },
      }),
    )
    ids = { post: p.id, first: first.id, nested: nested.id }
  })

  await overview(page, project)
  await needsYou(page)
    .getByRole('listitem')
    .filter({ hasText: 'Stdout it is, rotated daily.' })
    .getByRole('link')
    .click()
  await expect(page).toHaveURL(new RegExp(`#post-${ids.post}-reply-${ids.nested}$`))
  await expectRevealed(page, reply(page, ids.nested))
  await expect(reply(page, ids.first)).not.toHaveAttribute('data-revealed')
  await expect(post(page, ids.post)).not.toHaveAttribute('data-revealed')
})

test('a ticket in review lands on its summary, the hand-off, not on the task list under it', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  const t = await longTicket(api, human, 'Ready for a look', 'review', (id) =>
    ok(
      agent.put(`/api/tickets/${id}/summary`, {
        data: { body: 'The importer tries again.\n\nTry it with the broken file.' },
      }),
    ),
  )
  await overview(page, project)
  const link = needsYou(page).getByRole('link', { name: `#${t.id} Ready for a look`, exact: true })
  await expect(link).toHaveAttribute('href', `/projects/${project.id}/features/${t.id}#summary`)
  await recordMarks(page)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#summary$`))
  const summary = page.locator('#summary')
  await expect(summary).toContainText('Try it with the broken file.')
  await expect.poll(() => marks(page)).toEqual([{ id: 'summary', shown: `#${t.id} Ready for a look` }])
  await expectInView(summary, ticketHeader(page))
  await expect(page.getByRole('region', { name: 'Hand-off' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('needs-you-review-lands-on-summary.png') })
})

test('a ticket in review with no summary lands on its posts', async ({ page, project, api, human }) => {
  const t = await longTicket(api, human, 'Three covers', 'review')
  await overview(page, project)
  await recordMarks(page)
  await needsYou(page)
    .getByRole('link', { name: `#${t.id} Three covers`, exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#summary$`))
  await expect.poll(() => marks(page)).toEqual([{ id: 'summary', shown: `#${t.id} Three covers` }])
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeInViewport()
  await expect(page.locator('#activity').getByRole('article').first()).toBeInViewport()
})

test('a second entry on a ticket already loaded lands on its own target', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let decision = 0
  let thread = { post: 0, reply: 0 }
  await longTicket(api, human, 'Two things waiting', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Which port')
    decision = (await askDecision(agent, id, 'Keep the old flag')).id
  })

  await overview(page, project)
  await needsYou(page).getByRole('link', { name: 'Decide: Keep the old flag' }).click()
  await expectRevealed(page, post(page, decision))
  await page.goBack()
  await needsYou(page).getByRole('listitem').filter({ hasText: 'Which port: done' }).getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`#post-${thread.post}-reply-${thread.reply}$`))
  await expectRevealed(page, reply(page, thread.reply))
})

test('the page is the reader’s after landing: refetches neither scroll back nor close the thread', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  test.slow()
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Stay where I scrolled', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Ship it today')
  })
  await page.goto(`/projects/${project.id}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`)
  await expectRevealed(page, reply(page, thread.reply))

  expect(await scrollTo(page, 0)).toBe(0)
  // Something new in the feed and in the thread: drawn by the 10 s refetches of each.
  await ok(human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'Fresh on top.' } }))
  await ok(
    agent.post('/api/comments', {
      data: { parentType: 'update', parentId: thread.post, body: 'One more thing.' },
    }),
  )
  await expect(page.getByRole('article').filter({ hasText: 'Fresh on top.' })).toHaveCount(1, {
    timeout: 15_000,
  })
  await expect(post(page, thread.post)).toContainText('One more thing.', { timeout: 15_000 })
  expect(await scrollY(page)).toBe(0)
  await expect(threadToggle(post(page, thread.post))).toHaveAttribute('aria-expanded', 'true')
})

test('a #link on an open ticket lands on its post; back and forward return to where the reader was', async ({
  page,
  api,
  human,
}) => {
  let older = 0
  let newer = 0
  const t = await longTicket(api, human, 'Linked posts', 'in_progress', async (id) => {
    older = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, { data: { body: 'The first finding.', progress: false } }),
      )
    ).id
    newer = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, {
          data: { body: `Follows [the first finding](#post-${older}).`, progress: false },
        }),
      )
    ).id
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${newer}`)
  await expectRevealed(page, post(page, newer))
  await expectMarkGone(page)

  const link = post(page, newer).getByRole('link', { name: 'the first finding' })
  await link.scrollIntoViewIfNeeded()
  const leftNewer = await scrollY(page)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`#post-${older}$`))
  await expectRevealed(page, post(page, older))
  await expectMarkGone(page)
  // The reader moves on from it.
  const leftOlder = await scrollTo(page, 2000)

  // Back and Forward go to where the reader was on each, unmarked: not to the anchor again.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#post-${newer}$`))
  await expect.poll(() => scrollY(page)).toBe(leftNewer)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(leftNewer)
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#post-${older}$`))
  await expect.poll(() => scrollY(page)).toBe(leftOlder)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(leftOlder)
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

/** Two posts on a long ticket, the newer one linking to the older one: `#link` steps on one page. */
async function linkedPosts(api: Api, human: APIRequestContext, title: string) {
  let older = 0
  let newer = 0
  const t = await longTicket(api, human, title, 'in_progress', async (id) => {
    older = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, { data: { body: 'The first finding.', progress: false } }),
      )
    ).id
    newer = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, {
          data: { body: `Follows [the first finding](#post-${older}).`, progress: false },
        }),
      )
    ).id
  })
  return { t, older, newer }
}

/**
 * The reader's last scroll, not yet told when the history moves: the browser tells of a scroll on its
 * next frame, and Back or Forward can be taken before that. Here the window scrolls to `y` as the
 * history moves, before the page hears of the move, so no scroll event can come in between. The
 * listener that does it is the page's first (see scrollingAsHistoryMoves).
 */
const scrollAsHistoryMoves = (page: Page, y: number) =>
  page.evaluate((y) => {
    ;(window as unknown as { scrollOnPop: number }).scrollOnPop = y
  }, y)

/** Put before the page's own scripts: scrolls the window on the next history move, when asked to. */
const scrollingAsHistoryMoves = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { scrollOnPop?: number }
    window.addEventListener('popstate', () => {
      if (w.scrollOnPop === undefined) return
      window.scrollTo(0, w.scrollOnPop)
      w.scrollOnPop = undefined
    })
  })

test('Back and Forward return to a place scrolled to right before them', async ({ page, api, human }) => {
  const { t, older, newer } = await linkedPosts(api, human, 'Scrolled, then back')
  await scrollingAsHistoryMoves(page)
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${newer}`)
  await expectRevealed(page, post(page, newer))
  await expectMarkGone(page)
  // Already where the link lands (that scroll told), and clicked where it is: landing on the post does
  // not scroll, so nothing on the next step tells of the window before the reader scrolls it.
  await post(page, older).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const leftNewer = await scrollY(page)
  await post(page, newer)
    .getByRole('link', { name: 'the first finding' })
    .evaluate((a: HTMLElement) => a.click())
  await expectRevealed(page, post(page, older))
  expect(await scrollY(page)).toBe(leftNewer)
  await expectMarkGone(page)
  await recordMarks(page)

  await scrollAsHistoryMoves(page, 2000)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#post-${newer}$`))
  await expect.poll(() => scrollY(page)).toBe(leftNewer)
  // And the other way: a place scrolled to right before Forward is where the next Back returns.
  await scrollAsHistoryMoves(page, 1000)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#post-${older}$`))
  await expect.poll(() => scrollY(page)).toBe(2000)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(2000)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#post-${newer}$`))
  await expect.poll(() => scrollY(page)).toBe(1000)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(1000)
  expect(await marks(page)).toEqual([])
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

test('going back two steps at once returns to where the reader was there, unmarked', async ({
  page,
  api,
  human,
}) => {
  let first = 0
  let second = 0
  let third = 0
  await scrollingAsHistoryMoves(page)
  const t = await longTicket(api, human, 'Two steps back', 'in_progress', async (id) => {
    third = (
      await ok<Row>(human.post(`/api/tickets/${id}/updates`, { data: { body: 'The end.', progress: false } }))
    ).id
    second = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, {
          data: { body: `Goes on to [the end](#post-${third}).`, progress: false },
        }),
      )
    ).id
    first = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, {
          data: { body: `Starts with [the middle](#post-${second}).`, progress: false },
        }),
      )
    ).id
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${first}`)
  await expectRevealed(page, post(page, first))
  await expectMarkGone(page)
  const toSecond = post(page, first).getByRole('link', { name: 'the middle' })
  await toSecond.scrollIntoViewIfNeeded()
  const leftFirst = await scrollY(page)
  await toSecond.click()
  await expectRevealed(page, post(page, second))
  await expectMarkGone(page)
  await scrollTo(page, 1000)
  await post(page, second).getByRole('link', { name: 'the end' }).click()
  await expectRevealed(page, post(page, third))
  await expectMarkGone(page)
  await recordMarks(page)

  await scrollAsHistoryMoves(page, 2000)
  await page.evaluate(() => history.go(-2))
  await expect(page).toHaveURL(new RegExp(`#post-${first}$`))
  await expect.poll(() => scrollY(page)).toBe(leftFirst)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(leftFirst)
  expect(await marks(page)).toEqual([])
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

test('Back to the page as it was before a #link takes its mark off at once', async ({ page, api, human }) => {
  const { t, older, newer } = await linkedPosts(api, human, 'Back to no anchor')
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  await feedDrawn(page)
  await post(page, newer).getByRole('link', { name: 'the first finding' }).click()
  await expect(post(page, older)).toHaveAttribute('data-revealed', '')
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
  // Gone with the step back, not left to fade.
  await expect(page.locator('[data-revealed]')).toHaveCount(0, { timeout: 300 })
})

test('a reload lands on the anchor again and marks it, wherever the reader had scrolled', async ({
  page,
  api,
  human,
}) => {
  const { t, newer } = await linkedPosts(api, human, 'Reloaded')
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${newer}`)
  await expectRevealed(page, post(page, newer))
  await expectMarkGone(page)
  await scrollTo(page, 0)
  await page.reload()
  await expectRevealed(page, post(page, newer))
  expect(await scrollY(page)).toBeGreaterThan(0)
})

test('Back right after a #link takes its mark off at once', async ({ page, api, human }) => {
  let older = 0
  let newer = 0
  const t = await longTicket(api, human, 'Back at once', 'in_progress', async (id) => {
    older = (
      await ok<Row>(human.post(`/api/tickets/${id}/updates`, { data: { body: 'Earlier.', progress: false } }))
    ).id
    newer = (
      await ok<Row>(
        human.post(`/api/tickets/${id}/updates`, {
          data: { body: `After [the earlier one](#post-${older}).`, progress: false },
        }),
      )
    ).id
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${newer}`)
  await expectRevealed(page, post(page, newer))
  await expectMarkGone(page)
  await post(page, newer).getByRole('link', { name: 'the earlier one' }).click()
  await expect(post(page, older)).toHaveAttribute('data-revealed', '')
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#post-${newer}$`))
  // Gone with the step back, not left to fade.
  await expect(page.locator('[data-revealed]')).toHaveCount(0, { timeout: 300 })
})

test('a #link clicked while the last target is still held in place lands on its reply', async ({
  page,
  api,
  human,
  agent,
}) => {
  let bottom = 0
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Two links in a row', 'in_progress', async (id) => {
    bottom = (
      await ok<Row>(human.post(`/api/tickets/${id}/updates`, { data: { body: 'Bottom.', progress: false } }))
    ).id
    // Above it in the feed, and answered.
    thread = await answeredPost(human, agent, id, 'Higher up')
    await ok(
      human.patch(`/api/updates/${bottom}`, {
        data: { body: `See [the answer](#post-${thread.post}-reply-${thread.reply}).` },
      }),
    )
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${bottom}`)
  await expect(post(page, bottom)).toHaveAttribute('data-revealed', '')
  // Right away, while the post is held where it landed: opening the thread above it pushes it down.
  await post(page, bottom).getByRole('link', { name: 'the answer' }).click()
  await expect(page).toHaveURL(new RegExp(`#post-${thread.post}-reply-${thread.reply}$`))
  await expect(threadToggle(post(page, thread.post))).toHaveAttribute('aria-expanded', 'true')
  await expectRevealed(page, reply(page, thread.reply))
})

test("a lane's post linked on its parent shows with the lanes' posts folded in", async ({
  page,
  project,
  api,
  human,
}) => {
  let lanePost = 0
  const t = await longTicket(api, human, 'Parent of a lane', 'in_progress', async (id) => {
    const lane = await ok<Row>(
      human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'The lane', parentId: id } }),
    )
    lanePost = (
      await ok<Row>(
        human.post(`/api/tickets/${lane.id}/updates`, {
          data: { body: 'Found in the lane.', progress: false },
        }),
      )
    ).id
  })
  await page.goto(`/projects/${project.id}/features/${t.id}#post-${lanePost}`)
  await expect(page.getByRole('switch', { name: 'Include lane posts' })).toBeChecked()
  await expectRevealed(page, post(page, lanePost))
  await expect(post(page, lanePost)).toContainText('Found in the lane.')
})

test('an anchor that matches nothing leaves the page as it is', async ({ page, project, api, human }) => {
  const t = await longTicket(api, human, 'Nothing to land on', 'in_progress', async (id) => {
    await ok(human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'A lane', parentId: id } }))
  })
  const folds: string[] = []
  page.on('request', (r) => {
    if (r.url().includes(`/api/tickets/${t.id}?lanes=1`)) folds.push(r.url())
  })
  await page.goto(`/projects/${project.id}/features/${t.id}#post-999999999`)
  await feedDrawn(page)
  // Not among the ticket's posts, so the lanes' posts are folded in once to look there; still nothing.
  const lanes = page.getByRole('switch', { name: 'Include lane posts' })
  await expect(lanes).toBeChecked()
  await page.waitForTimeout(3_000)
  await expect(lanes).toBeChecked()
  expect(folds.length).toBeLessThanOrEqual(2)
  expect(await scrollY(page)).toBe(0)
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
  await expect(page.locator('[aria-expanded="true"]')).toHaveCount(0)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Nothing to land on')
})

test('a reply that is gone lands on its post', async ({ page, api, human, agent }) => {
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Reply deleted since', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Still there')
  })
  await ok(human.delete(`/api/comments/${thread.reply}`))
  await page.goto(`/projects/${t.projectId}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`)
  await expectRevealed(page, post(page, thread.post))
  await expect(reply(page, thread.reply)).toHaveCount(0)
})

test('without motion, in either theme, the mark is a still tint for the same moment', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let decision = 0
  const t = await longTicket(api, human, 'Still marks', 'in_progress', async (id) => {
    decision = (await askDecision(agent, id, 'Hold still')).id
  })
  const tints: string[] = []
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme })
    // Loaded afresh each time (from another page: the same URL again would only move to its anchor).
    await overview(page, project)
    await page.goto(`/projects/${project.id}/features/${t.id}#post-${decision}`)
    await expectRevealed(page, post(page, decision))
    const style = await post(page, decision).evaluate((el) => {
      const s = getComputedStyle(el)
      return { animation: s.animationName, shadow: s.boxShadow }
    })
    expect(style.animation).toBe('none')
    expect(style.shadow).not.toBe('none')
    tints.push(style.shadow)
    await expectMarkGone(page)
  }
  expect(tints[0]).not.toBe(tints[1])
})

test('Home links its entries to the same places', async ({ page, project, api, agent }) => {
  const t = await api.ticket({ title: 'Asked from Home', status: 'in_progress' })
  const d = await askDecision(agent, t.id, `Which project is it, ${project.id}`)
  await page.goto('/')
  await expect(
    page.getByRole('link', { name: `Decide: Which project is it, ${project.id}` }),
  ).toHaveAttribute('href', `/projects/${project.id}/features/${t.id}#post-${d.id}`)
})

// --- the PR queue ---

let prNumbers = 1000

/** A PR row as a refresh from GitHub would leave it (the e2e repo has no remote, so none comes). */
function seedPr(
  project: Project,
  pr: {
    title: string
    author?: string
    waitingOn?: 'me' | 'others'
    stage?: string
    updatedAt?: string
    /** False: found only by the repo's plain list of open PRs (shown by All PRs alone). */
    involvesMe?: boolean
    /** Merged now: it left the open queue. */
    merged?: boolean
  },
) {
  const number = ++prNumbers
  const id = inDatabase(
    (db) =>
      (
        db
          .prepare(
            `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
               waiting_on, review_stage, updated_at, fetched_at, involves_me, open, merged_at)
             values (?, ?, ?, ?, ?, ?, ?, 'main', 'abcdef1234567', ?, ?, ?, ?, ?, ?, ?) returning id`,
          )
          .get(
            project.id,
            project.repos[0]!.id,
            number,
            pr.title,
            `https://github.com/example/repo/pull/${number}`,
            pr.author ?? 'someone',
            `branch-${number}`,
            pr.waitingOn ?? 'me',
            pr.stage ?? 'pending',
            pr.updatedAt ?? new Date().toISOString(),
            new Date().toISOString(),
            pr.involvesMe === false ? 0 : 1,
            pr.merged ? 0 : 1,
            pr.merged ? new Date().toISOString() : null,
          ) as Row
      ).id,
  )
  return { id, number }
}

const topBar = (page: Page) => page.getByRole('banner')

test('a PR to review lands on its card, whatever filter this browser remembers', async ({
  page,
  project,
}) => {
  const target = seedPr(project, { title: 'Review me first', updatedAt: '2026-01-01T00:00:00.000Z' })
  // Others before it in the queue (newest first), so its card starts below the fold.
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Another PR ${i}` })
  await overview(page, project)
  await page.evaluate(() => localStorage.setItem('prs.filter', 'others'))
  await overview(page, project)

  const link = needsYou(page).getByRole('link', { name: `Review PR #${target.number} Review me first` })
  await expect(link).toHaveAttribute('href', `/projects/${project.id}/prs#pr-${target.id}`)
  await link.click()
  const card = page.locator(`#pr-${target.id}`)
  await expectRevealed(page, card, topBar(page))
  await expect(card).toContainText('Review me first')
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  // Shown for this visit, not remembered.
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('others')
})

test('a link to a PR that Just me as reviewer hides lands on its card, with Involving me for the visit', async ({
  page,
  project,
}) => {
  // A PR for me to review that GitHub does not ask of me (a seeded row's default), below the fold.
  const target = seedPr(project, { title: 'Not asked of me', updatedAt: '2026-01-01T00:00:00.000Z' })
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Queue filler ${i}` })
  // From another page, so the link is a full load with the queue mounting on it.
  await overview(page, project)
  await page.evaluate(() => {
    localStorage.setItem('prs.filter', 'me')
    localStorage.setItem('prs.reviewer', 'mine')
  })

  // The remembered switch hides it, so the visit opens the side to every PR, as a filter that hides it
  // does: the hash stays, and the card comes into view.
  const card = page.locator(`#pr-${target.id}`)
  await page.goto(`/projects/${project.id}/prs#pr-${target.id}`)
  await expectRevealed(page, card, topBar(page))
  await expect(card).toContainText('Not asked of me')
  await expect(page.getByRole('tab', { name: 'Involving me' })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/[?&]reviewer=all(&|#|$)/)
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  // Shown for this visit, not remembered.
  expect(await page.evaluate(() => localStorage.getItem('prs.reviewer'))).toBe('mine')
})

test('a link to a PR that involves me not lands on its card under All PRs, for the visit', async ({
  page,
  project,
}) => {
  // Only All PRs shows it; the filter this browser remembers is a side, and stays so.
  const target = seedPr(project, {
    title: 'Nobody asked me',
    involvesMe: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Involving filler ${i}` })
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Stranger filler ${i}`, involvesMe: false })
  await overview(page, project)
  await page.evaluate(() => {
    localStorage.setItem('prs.filter', 'others')
    localStorage.setItem('prs.reviewer', 'mine')
  })
  const card = page.locator(`#pr-${target.id}`)
  await page.goto(`/projects/${project.id}/prs#pr-${target.id}`)
  await expectRevealed(page, card, topBar(page))
  await expect(card).toContainText('Nobody asked me')
  await expect(page.getByRole('tab', { name: /^All PRs/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: /^Pending/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/[?&]filter=all(&|#|$)/)
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('others')
  expect(await page.evaluate(() => localStorage.getItem('prs.reviewer'))).toBe('mine')
})

test('with All PRs picked, a link to an open PR stays there and one to a merged PR goes to its side', async ({
  page,
  project,
}) => {
  const open = seedPr(project, { title: 'Open under all', involvesMe: false })
  const mine = seedPr(project, { title: 'Mine under all', waitingOn: 'others' })
  const merged = seedPr(project, { title: 'Merged under all', merged: true })
  await overview(page, project)
  await page.evaluate(() => localStorage.setItem('prs.filter', 'all'))
  const filter = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) })

  await page.goto(`/projects/${project.id}/prs#pr-${open.id}`)
  await expect(page.locator(`#pr-${open.id}`)).toContainText('Open under all')
  await expect(filter('All PRs')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/[?&]filter=all(&|#|$)/)

  await page.goto(`/projects/${project.id}/prs#pr-${mine.id}`)
  await expect(page.locator(`#pr-${mine.id}`)).toContainText('Mine under all')
  await expect(filter('All PRs')).toHaveAttribute('aria-selected', 'true')

  // All PRs cannot show a merged one: its side does, under Done.
  await page.goto(`/projects/${project.id}/prs#pr-${merged.id}`)
  await expect(page.locator(`#pr-${merged.id}`)).toContainText('Merged under all')
  await expect(filter('To review')).toHaveAttribute('aria-selected', 'true')
  await expect(filter('Done')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/[?&]filter=me(&|#|$)/)
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('all')
})

/**
 * The PR queue visited once (its list now loaded), a filter that hides the PR picked there, then the
 * Overview's link to the PR: the list is drawn at once, then filtered as remembered, then switched to
 * the filter that shows the PR.
 */
async function expandNeedsYouOnPhone(page: Page) {
  if ((page.viewportSize()?.width ?? 0) > 640) return
  const more = needsYou(page).getByRole('button', { name: /^View all/ })
  const fewer = needsYou(page).getByRole('button', { name: 'Show fewer' })
  // Unfolded once, it is still so on the way back to the page.
  await expect(more.or(fewer)).toBeVisible()
  if (await more.isVisible()) await more.click()
  await expect(fewer).toBeVisible()
}

async function reviewFromCachedQueue(page: Page, project: Project) {
  const target = seedPr(project, { title: 'Review me again', updatedAt: '2026-01-01T00:00:00.000Z' })
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Queued PR ${i}` })
  await overview(page, project)
  const link = needsYou(page).getByRole('link', { name: `Review PR #${target.number} Review me again` })
  await expandNeedsYouOnPhone(page)
  await link.click()
  await expect(page.locator(`#pr-${target.id}`)).toHaveAttribute('data-revealed', '')
  await page.getByRole('tab', { name: /^Waiting on others/ }).click()
  await expect(page.locator(`#pr-${target.id}`)).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('others')
  // Back is the Overview, the entry filed away by the click, and the queue still loaded.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
  await expect(link).toHaveCount(0)

  // Another PR to review: the queue is loaded and the filter this browser remembers hides it.
  const again = seedPr(project, { title: 'Review me once more', updatedAt: '2026-01-01T00:00:00.000Z' })
  await overview(page, project)
  const next = needsYou(page).getByRole('link', { name: `Review PR #${again.number} Review me once more` })
  await expandNeedsYouOnPhone(page)
  await recordMarks(page)
  await next.click()
  await expect(page).toHaveURL(new RegExp(`filter=me#pr-${again.id}$`))
  await expect(page.getByRole('tab', { name: /^To review/ })).toHaveAttribute('aria-selected', 'true')
  // The queued PR lands on To review with the switch it starts on: Involving me, since none was picked.
  const filterRow = page.getByRole('tablist').filter({ has: page.getByRole('tab', { name: /^To review/ }) })
  await expect(filterRow.getByRole('tab')).toHaveCount(3)
  await expect(page.getByRole('tab', { name: 'Involving me' })).toHaveAttribute('aria-selected', 'true')
  const card = page.locator(`#pr-${again.id}`)
  await expectRevealed(page, card, topBar(page))
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  expect(await noSidewaysScroll(page)).toBe(true)
  // Shown for this visit, not remembered.
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('others')
  // Revealed once, after the list settled, and the filter put in the URL on the way is no step of
  // the history.
  await expectMarkGone(page)
  expect((await marks(page)).map((m) => m.id)).toEqual([`pr-${again.id}`])
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
}

test('a PR to review lands on its card with the queue already loaded and a filter that hides it', async ({
  page,
  project,
}) => {
  await reviewFromCachedQueue(page, project)
})

test('a second link to a PR in the same visit, after the reader picked a filter that hides it, shows it again', async ({
  page,
  project,
  human,
}) => {
  const target = seedPr(project, {
    title: 'Linked twice',
    waitingOn: 'others',
    stage: 'reviewed',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  for (let i = 0; i < 12; i++)
    seedPr(project, { title: `Mine too ${i}`, waitingOn: 'others', stage: 'reviewed' })
  // A PR to review whose review result links back to the first one.
  const other = seedPr(project, { title: 'Points back' })
  await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: {
        prNumber: other.number,
        sha: 'abcdef1234567',
        verdict: 'SHIP',
        summaryMd: `Goes with [the first one](#pr-${target.id}).`,
      },
    }),
  )
  // Read under the review result too, which hides the queue from assistive tech while it is open.
  const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`), includeHidden: true })
  const card = page.locator(`#pr-${target.id}`)

  await page.goto(`/projects/${project.id}/prs#pr-${target.id}`)
  await expect(page).toHaveURL(new RegExp(`filter=others#pr-${target.id}$`))
  await expectRevealed(page, card, topBar(page))
  await expectMarkGone(page)
  // A stage the reader picks while the link stays is theirs: the list read again does not undo it.
  await tab('Done').click()
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
  const reread = page.waitForResponse((r) => r.url().includes(`/api/projects/${project.id}/prs?refresh=1`))
  await page.getByRole('button', { name: 'Refresh' }).click()
  await reread
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(new RegExp(`filter=others#pr-${target.id}$`))
  // A filter the reader picks hides the PR, and the link's anchor goes with it.
  await tab('To review').click()
  await expect(page).toHaveURL(new RegExp(`/prs\\?filter=me$`))
  await expect(card).toHaveCount(0)
  await tab('Pending').click()
  await page.locator(`#pr-${other.id}`).getByRole('link', { name: 'SHIP' }).click()
  await expect(resultDialog(page)).toContainText('Goes with the first one')

  // The same link again, in the same visit: its stage and the filter that shows it, then the card.
  await recordMarks(page)
  await resultDialog(page).getByRole('link', { name: 'the first one' }).click()
  await expect(page).toHaveURL(new RegExp(`filter=others.*#pr-${target.id}$`))
  await expect(tab('Waiting on others')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  // The review result stays open over it, so the card is only checked to be marked and in view.
  await expect(card).toHaveAttribute('data-revealed', '')
  await expect(page.locator('[data-revealed]')).toHaveCount(1)
  await expect(card).toBeInViewport()
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  await expectMarkGone(page)
  expect((await marks(page)).map((m) => m.id)).toEqual([`pr-${target.id}`])
  // Shown for this visit, not remembered.
  expect(await page.evaluate(() => localStorage.getItem('prs.filter'))).toBe('me')
})

test('Back or Forward to a link to a PR, after the reader picked a stage, keeps their stage and marks nothing', async ({
  page,
  project,
  human,
}) => {
  const target = seedPr(project, { title: 'Linked once', stage: 'reviewed' })
  // A PR to review whose review result links to the first one.
  const other = seedPr(project, { title: 'Points to it' })
  await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: {
        prNumber: other.number,
        sha: 'abcdef1234567',
        verdict: 'SHIP',
        summaryMd: `Goes with [the linked one](#pr-${target.id}).`,
      },
    }),
  )
  // Read under the review result too, which hides the queue from assistive tech while it is open.
  const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`), includeHidden: true })
  const card = page.locator(`#pr-${target.id}`)
  const unmarked = async () => {
    await page.waitForTimeout(1_000)
    expect(await marks(page)).toEqual([])
    await expect(page.locator('[data-revealed]')).toHaveCount(0)
  }

  await page.goto(`/projects/${project.id}/prs#pr-${target.id}`)
  await expectRevealed(page, card, topBar(page))
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  await expectMarkGone(page)
  // Another stage picked, then a review result opened from it: a step without the anchor.
  await tab('Pending').click()
  await page.locator(`#pr-${other.id}`).getByRole('link', { name: 'SHIP' }).click()
  await expect(resultDialog(page)).toContainText('Goes with the linked one')
  await expect(page).not.toHaveURL(/#/)

  // Back where the reader was: the stage they picked, nothing marked.
  await recordMarks(page)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  await expect(resultDialog(page)).toHaveCount(0)
  await unmarked()
  await expect(tab('Pending')).toHaveAttribute('aria-selected', 'true')

  // The link in the review result followed: a new arrival, its stage and the card marked.
  await page.goForward()
  await expect(resultDialog(page)).toContainText('Goes with the linked one')
  await resultDialog(page).getByRole('link', { name: 'the linked one' }).click()
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  await expect(card).toHaveAttribute('data-revealed', '')
  await expectMarkGone(page)
  // Back to the review result, closed there, another stage picked, and Forward to the link again.
  await page.goBack()
  await expect(page).not.toHaveURL(/#/)
  await resultDialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(resultDialog(page)).toHaveCount(0)
  await tab('Done').click()
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
  await recordMarks(page)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  await unmarked()
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
})

test('a link to a PR typed into the address bar after the reader picked a stage shows its stage and card', async ({
  page,
  project,
}) => {
  const target = seedPr(project, {
    title: 'Typed in',
    waitingOn: 'others',
    stage: 'reviewed',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  for (let i = 0; i < 12; i++)
    seedPr(project, { title: `Typed past ${i}`, waitingOn: 'others', stage: 'reviewed' })
  const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) })
  const card = page.locator(`#pr-${target.id}`)

  await page.goto(`/projects/${project.id}/prs`)
  await expect(page.getByRole('heading', { level: 1, name: 'PR queue' })).toBeVisible()
  await tab('Done').click()
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
  // The browser makes a new entry of the history for it, with no state of the router's: what the
  // router reads as a step back through the history.
  await page.evaluate(() => {
    const states: unknown[] = []
    ;(window as unknown as { popped: unknown[] }).popped = states
    window.addEventListener('popstate', (e) => states.push(e.state))
  })
  await recordMarks(page)
  await page.goto(`${page.url()}#pr-${target.id}`)
  expect(await page.evaluate(() => (window as unknown as { popped: unknown[] }).popped)).toEqual([null])

  // An arrival all the same: the PR's stage and the filter that shows it, then the card, marked once.
  await expect(page).toHaveURL(new RegExp(`filter=others#pr-${target.id}$`))
  await expect(tab('Waiting on others')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  await expectRevealed(page, card, topBar(page))
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  await expectMarkGone(page)
  expect((await marks(page)).map((m) => m.id)).toEqual([`pr-${target.id}`])
})

// Held back: the page's scripts, or its stylesheet too. A script inline in the head does not run while a
// stylesheet before it loads, so with the stylesheet held the #link changes before anything in the head ran.
for (const held of ['scripts', 'scripts and stylesheet'] as const)
  test(`Back to where the page was opened, its #link changed before the page took over (${held} held), marks nothing`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const posts: number[] = []
    const t = await longTicket(api, human, 'Linked while loading', 'in_progress', async (id) => {
      for (const body of ['Opened on this one', 'Then on this one'])
        posts.push(
          (await ok<Row>(human.post(`/api/tickets/${id}/updates`, { data: { body, progress: false } }))).id,
        )
    })
    const [first, second] = posts as [number, number]
    // The script that keys the entries is first in the head: the head still hydrates as rendered.
    const mismatches: string[] = []
    const mismatch = /#41[89]|#42[35]|Hydration failed|did not match the client/
    page.on('pageerror', (e) => mismatch.test(e.message) && mismatches.push(e.message))
    page.on('console', (m) => mismatch.test(m.text()) && mismatches.push(m.text()))
    // Opened from a page already up (a goto would wait for the page to be taken over).
    await overview(page, project)
    // The page's scripts held back: until they run, only the browser follows the URL's #link.
    let release = () => {}
    const released = new Promise<void>((r) => (release = r))
    await page.route(
      (url) =>
        url.pathname.startsWith('/assets/') &&
        (url.pathname.endsWith('.js') || (held !== 'scripts' && url.pathname.endsWith('.css'))),
      async (route) => {
        await released
        await route.continue()
      },
    )
    const href = `/projects/${project.id}/features/${t.id}#post-${first}`
    await page.evaluate((h) => (location.href = h), href)
    await page.waitForURL(new RegExp(`/features/${t.id}#post-${first}$`), { waitUntil: 'commit' })
    // With the stylesheet held, the page is still being read (and blank), its head read up to the stylesheet;
    // with only the scripts, it is read.
    if (held === 'scripts') await page.waitForFunction(() => document.readyState !== 'loading')
    else await page.waitForFunction(() => document.querySelector('link[rel="stylesheet"]') !== null)
    // A #link followed (typed, or clicked on the page) while the scripts load: a new entry of the history.
    const state = await page.evaluate((id) => {
      const was = document.readyState
      location.hash = `post-${id}`
      return was
    }, second)
    expect(state === 'loading').toBe(held !== 'scripts')
    await expect(page).toHaveURL(new RegExp(`#post-${second}$`))
    expect(
      await page.evaluate(() => Object.keys(document.body ?? {}).some((k) => k.startsWith('__reactFiber'))),
    ).toBe(false)
    release()
    await page.waitForFunction(() =>
      Object.keys(document.body ?? {}).some((k) => k.startsWith('__reactFiber')),
    )
    await feedDrawn(page)
    await expectRevealed(page, post(page, second))
    await expectMarkGone(page)

    // Back to the entry the page was opened on, then Forward: returns both, nothing marked.
    await recordMarks(page)
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`#post-${first}$`))
    await page.waitForTimeout(1_000)
    expect(await marks(page)).toEqual([])
    await expect(page.locator('[data-revealed]')).toHaveCount(0)
    await page.goForward()
    await expect(page).toHaveURL(new RegExp(`#post-${second}$`))
    await page.waitForTimeout(1_000)
    expect(await marks(page)).toEqual([])
    await expect(page.locator('[data-revealed]')).toHaveCount(0)
    expect(mismatches).toEqual([])
  })

/** A PR in Reviewed with a review result, its summary `md`. */
async function pointingTo(
  human: APIRequestContext,
  project: Project,
  title: string,
  waitingOn: 'me' | 'others',
  md: string,
) {
  const pr = seedPr(project, { title, waitingOn, stage: 'reviewed' })
  await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: pr.number, sha: 'abcdef1234567', verdict: 'SHIP', summaryMd: md },
    }),
  )
  return pr
}

for (const away of ['reloaded on a review result', 'left for the Overview'] as const)
  test(`Back to a link to a PR, the queue ${away} since, shows the PR's stage again`, async ({
    page,
    project,
    human,
  }) => {
    const target = seedPr(project, { title: 'Linked before', waitingOn: 'others', stage: 'reviewed' })
    const other = await pointingTo(human, project, 'Its neighbour', 'others', 'Nothing linked.')
    const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`), includeHidden: true })
    const card = page.locator(`#pr-${target.id}`)

    await page.goto(`/projects/${project.id}/prs#pr-${target.id}`)
    await expect(page).toHaveURL(new RegExp(`filter=others#pr-${target.id}$`))
    await expectRevealed(page, card, topBar(page))
    await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
    await expectMarkGone(page)
    // A review result opened from the same stage: a step without the anchor, no stage picked.
    await page.locator(`#pr-${other.id}`).getByRole('link', { name: 'SHIP' }).click()
    await expect(resultDialog(page)).toContainText('Nothing linked.')
    await expect(page).not.toHaveURL(/#/)
    if (away === 'reloaded on a review result') {
      await page.reload()
      await expect(resultDialog(page)).toContainText('Nothing linked.')
    } else {
      await resultDialog(page).getByRole('button', { name: 'Close' }).click()
      await expect(resultDialog(page)).toHaveCount(0)
      await page.locator('aside nav').getByRole('link', { name: 'Overview' }).click()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
      // The router puts the URL in history before it draws the page: Back before the Overview is drawn
      // only calls that off, and the queue never leaves.
      await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/prs$`))
      await expect(page.getByRole('heading', { level: 1, name: 'PR queue' })).toBeVisible()
      // The queue drawn again, on the stage it starts on, which nobody picked.
      await expect(tab('Pending')).toHaveAttribute('aria-selected', 'true')
    }

    // Back to the link: the queue holds no stage of the reader's, so the PR's stage shows, with it.
    await recordMarks(page)
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`filter=others#pr-${target.id}$`))
    await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
    await expect(card).toBeVisible()
    // A return marks nothing.
    await page.waitForTimeout(1_000)
    expect(await marks(page)).toEqual([])
    await expect(page.locator('[data-revealed]')).toHaveCount(0)
  })

test("Back from a link to one PR to a link to another shows the other's stage, unless the reader picked one since", async ({
  page,
  project,
  human,
}) => {
  const first = seedPr(project, { title: 'First linked', stage: 'reviewed' })
  const second = seedPr(project, { title: 'Second linked', stage: 'done' })
  const other = await pointingTo(
    human,
    project,
    'Points on',
    'me',
    `Goes with [the second one](#pr-${second.id}).`,
  )
  const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`), includeHidden: true })
  const card = (pr: { id: number }) => page.locator(`#pr-${pr.id}`)

  await page.goto(`/projects/${project.id}/prs#pr-${first.id}`)
  await expectRevealed(page, card(first), topBar(page))
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  await expectMarkGone(page)
  // From a review result in the same stage, its link to the second PR: that PR's stage.
  await card(other).getByRole('link', { name: 'SHIP' }).click()
  await resultDialog(page).getByRole('link', { name: 'the second one' }).click()
  await expect(page).toHaveURL(new RegExp(`#pr-${second.id}$`))
  await expect(tab('Done')).toHaveAttribute('aria-selected', 'true')
  await expect(card(second)).toHaveAttribute('data-revealed', '')
  await expectMarkGone(page)

  // Back to the first link, past the review result: the stage shown is the second link's, not the
  // reader's, so the first PR's stage shows again, marking nothing.
  await recordMarks(page)
  await page.goBack()
  await expect(page).not.toHaveURL(/#/)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/prs#pr-${first.id}$`))
  await expect(tab('Reviewed')).toHaveAttribute('aria-selected', 'true')
  await expect(card(first)).toBeVisible()
  await page.waitForTimeout(1_000)
  expect(await marks(page)).toEqual([])

  // A stage the reader picks there is theirs: Forward to the second link keeps it.
  await tab('Pending').click()
  await expect(tab('Pending')).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await expect(page).not.toHaveURL(/#/)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#pr-${second.id}$`))
  await page.waitForTimeout(1_000)
  await expect(tab('Pending')).toHaveAttribute('aria-selected', 'true')
  expect(await marks(page)).toEqual([])
})

test('Forward to a PR the reader scrolled away from returns to where they left it, under a filter remembered since', async ({
  page,
  project,
}) => {
  const target = seedPr(project, { title: 'Come back to me', updatedAt: '2026-01-01T00:00:00.000Z' })
  for (let i = 0; i < 12; i++) seedPr(project, { title: `Queued PR ${i}` })
  await overview(page, project)
  await needsYou(page)
    .getByRole('link', { name: `Review PR #${target.number} Come back to me` })
    .click()
  await expectRevealed(page, page.locator(`#pr-${target.id}`), topBar(page))
  await expectMarkGone(page)
  const left = await scrollTo(page, 600)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
  // Picked meanwhile (in another tab of the queue): it hides the PR, so the list is filtered, then
  // switched to the one that shows it, on the way back.
  await page.evaluate(() => localStorage.setItem('prs.filter', 'others'))
  await recordMarks(page)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#pr-${target.id}$`))
  await expect.poll(() => scrollY(page)).toBe(left)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(left)
  expect(await marks(page)).toEqual([])
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

/**
 * The Overview, longer than the window and scrolled down, with what this browser remembers already
 * set: the page the reader leaves by `link`, clicked where it is (a click that scrolls it into view
 * would move the place being left). Returns where the reader left the Overview.
 *
 * The scroll is told two frames before the click, or with `sameFrame` it comes in the same frame as
 * the click: the browser tells of it only once the router has started the move.
 */
async function leaveOverview(
  page: Page,
  project: Project,
  remembered: Record<string, string>,
  link: Locator,
  { sameFrame = false } = {},
) {
  // Needs you scrolls within a card of its own height, so a short window makes the page the longer.
  await page.setViewportSize({ width: 1280, height: 360 })
  await overview(page, project)
  await page.evaluate((r) => Object.entries(r).forEach(([k, v]) => localStorage.setItem(k, v)), remembered)
  await overview(page, project)
  // Its whole length comes with one read: Needs you drawn, the page is.
  await expect(
    needsYou(page)
      .getByRole('link', { name: /^Review PR #/ })
      .first(),
  ).toBeVisible()
  await expect(link).toBeAttached()
  if (sameFrame) {
    const left = await link.evaluate((a: HTMLElement) => {
      window.scrollTo(0, 400)
      const y = window.scrollY
      a.click()
      return y
    })
    expect(left).toBe(400)
    return left
  }
  const left = await scrollTo(page, 400)
  expect(left).toBe(400)
  // The scroll told before the link is followed.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await link.evaluate((a: HTMLElement) => a.click())
  return left
}

/** Back to the Overview: where the reader left it, and it stays there. */
async function expectBackAt(page: Page, project: Project, left: number) {
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
  await expect.poll(() => scrollY(page)).toBe(left)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(left)
}

/** PRs waiting on the human, enough for the Overview's Needs you to run well past the window. */
function manyPrs(project: Project) {
  const target = seedPr(project, { title: 'Review me last', updatedAt: '2026-01-01T00:00:00.000Z' })
  for (let i = 0; i < 16; i++) seedPr(project, { title: `Waiting PR ${i}` })
  return target
}

test('Back from a PR to review, under a filter remembered that hides it, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  const target = manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'prs.filter': 'others' },
    needsYou(page).getByRole('link', { name: `Review PR #${target.number} Review me last` }),
  )
  // The remembered filter put in the URL as the queue shows, then the one that shows the PR.
  await expect(page).toHaveURL(new RegExp(`filter=me#pr-${target.id}$`))
  await expectRevealed(page, page.locator(`#pr-${target.id}`), topBar(page))
  await expectBackAt(page, project, left)
})

test('Back from the PR queue, its filter remembered, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'prs.filter': 'others' },
    page.getByRole('navigation').getByRole('link', { name: 'PR queue' }),
  )
  await expect(page).toHaveURL(new RegExp(`/prs\\?filter=others$`))
  await expect(page.getByRole('tab', { name: /^Waiting on others/ })).toHaveAttribute('aria-selected', 'true')
  await expectBackAt(page, project, left)
})

test('Back from Ongoing features, its view remembered, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'features.view': 'list' },
    page.getByRole('navigation').getByRole('link', { name: 'Ongoing features' }),
  )
  await expect(page).toHaveURL(new RegExp(`/features\\?view=list$`))
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()
  await expectBackAt(page, project, left)
})

/**
 * The same, with the scroll in the same frame as the click: the page puts what this browser remembers
 * in its URL only once the router has finished the move to it, so the place kept for the Overview is
 * where the reader left it, not the top of the page that follows.
 */
test('Back from the PR queue, its filter remembered, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'prs.filter': 'others' },
    page.getByRole('navigation').getByRole('link', { name: 'PR queue' }),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(new RegExp(`/prs\\?filter=others$`))
  await expect(page.getByRole('tab', { name: /^Waiting on others/ })).toHaveAttribute('aria-selected', 'true')
  await expectBackAt(page, project, left)
})

test('Back from Ongoing features, its view remembered, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'features.view': 'list' },
    page.getByRole('navigation').getByRole('link', { name: 'Ongoing features' }),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(new RegExp(`/features\\?view=list$`))
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()
  await expectBackAt(page, project, left)
})

test('Back from a PR to review, under a filter remembered that hides it, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  const target = manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'prs.filter': 'others' },
    needsYou(page).getByRole('link', { name: `Review PR #${target.number} Review me last` }),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(new RegExp(`filter=me#pr-${target.id}$`))
  await expectRevealed(page, page.locator(`#pr-${target.id}`), topBar(page))
  await expectBackAt(page, project, left)
})

test('Back from Previews, its stage remembered, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { [`previews.stage.${project.id}`]: 'done' },
    page.getByRole('navigation').getByRole('link', { name: 'Previews', exact: true }),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(new RegExp(`/previews\\?stage=done$`))
  await expect(page.getByRole('heading', { name: 'Previews' })).toBeVisible()
  await expectBackAt(page, project, left)
})

// The project's Team page keeps no shell of its own (the install lines live on Connect an agent, below), so
// nothing is remembered for it: its URL stays plain, and the Back place is the same as for the pages above.
test("Back from the project's Team, scrolled as the link is clicked, returns to where the reader left the Overview", async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    {},
    page.locator(`a[href="/projects/${project.id}/agents"]`),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/agents$`))
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'About Team' })).toBeVisible()
  await expectBackAt(page, project, left)
})

test('Back from Connect an agent, its shell remembered, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    { 'agents.shell': 'powershell' },
    page.locator('header a[href="/agents"]'),
    { sameFrame: true },
  )
  await expect(page).toHaveURL(/\/\/[^/]+\/agents\?shell=powershell$/)
  await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
  await expectBackAt(page, project, left)
})

test('Back from the PR queue, nothing remembered, scrolled as the link is clicked, returns to where the reader left the Overview', async ({
  page,
  project,
}) => {
  manyPrs(project)
  const left = await leaveOverview(
    page,
    project,
    {},
    page.getByRole('navigation').getByRole('link', { name: 'PR queue' }),
    { sameFrame: true },
  )
  await expect(page.getByRole('tab', { name: /^To review/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/prs$`))
  await expectBackAt(page, project, left)
})

test('a result address that spells its number 1.0 opens the same result', async ({
  page,
  project,
  human,
}) => {
  const result = await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: {
        prNumber: 4546,
        sha: 'abcdef1234568',
        verdict: 'SHIP',
        summaryMd: 'The number spelled as typed.',
      },
    }),
  )
  await page.goto(`/projects/${project.id}/prs?result=${result.id}.0`)
  await expect(resultDialog(page)).toContainText('The number spelled as typed.')
})

test('Back and Forward over a #link in a review result mark nothing', async ({ page, project, human }) => {
  const summaryMd = [
    'A claim with a note.[^1]',
    ...Array.from({ length: 40 }, (_, i) => `Finding ${i + 1}: all good here.`),
    '[^1]: The note behind the claim.',
  ].join('\n\n')
  const result = await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 4545, sha: 'abcdef1234567', verdict: 'SHIP', summaryMd },
    }),
  )
  await page.goto(`/projects/${project.id}/prs?result=${result.id}`)
  await expect(resultDialog(page)).toContainText('Finding 40')
  // Each block's footnote ids carry the block's own prefix (Markdown.tsx), so the test reads them from the
  // claim's link rather than fixing them: the note's id, and the claim's id that the note links back to.
  const noteHref = await resultDialog(page).locator('a[href$="-fn-1"]').getAttribute('href')
  expect(noteHref).toMatch(/^#md\w+-fn-1$/)
  const noteId = noteHref?.slice(1) ?? ''
  const claimId = noteId.replace(/-fn-1$/, '-fnref-1')
  // To the note, and from the note back to the claim: two steps, the window behind never moving
  // (clicked where they are, as the reader does, without scrolling anything to them first).
  await resultDialog(page)
    .locator(`a[href="#${noteId}"]`)
    .evaluate((a: HTMLElement) => a.click())
  await expect(page).toHaveURL(new RegExp(`#${noteId}$`))
  await expect(page.locator(`#${noteId}`)).toHaveAttribute('data-revealed', '')
  await expectMarkGone(page)
  await resultDialog(page)
    .locator(`a[href="#${claimId}"]`)
    .evaluate((a: HTMLElement) => a.click())
  await expect(page).toHaveURL(new RegExp(`#${claimId}$`))
  await expect(page.locator(`#${claimId}`)).toHaveAttribute('data-revealed', '')
  await expectMarkGone(page)

  await recordMarks(page)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#${noteId}$`))
  await page.waitForTimeout(1_000)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#${claimId}$`))
  await page.waitForTimeout(1_000)
  expect(await marks(page)).toEqual([])
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

test("a PR's card opens its ticket, and has no thread", async ({ page, project, human }) => {
  const pr = seedPr(project, {
    title: 'Mine, reviewed',
    author: HUMAN,
    waitingOn: 'others',
    stage: 'reviewed',
  })
  // The refresh opens a ticket for each open PR that no feature ticket names.
  const rows = await ok<PrRow[]>(human.get(`/api/projects/${project.id}/prs?refresh=1`))
  const ticket = rows.find((p) => p.id === pr.id)?.ticket
  expect(ticket).toBeTruthy()
  await page.goto(`/projects/${project.id}/prs#pr-${pr.id}`)
  const card = page.locator(`#pr-${pr.id}`)
  await expect(card.getByRole('link', { name: 'Open ticket' })).toHaveAttribute(
    'href',
    `/projects/${project.id}/features/${ticket!.id}`,
  )
  await expect(card.getByRole('button', { name: 'thread', exact: true })).toHaveCount(0)
  await expectRevealed(page, card, topBar(page))
})

test('a reply on a review result opens it, scrolled to the reply', async ({
  page,
  project,
  human,
  agent,
}) => {
  const summaryMd = Array.from({ length: 40 }, (_, i) => `Finding ${i + 1}: all good here.`).join('\n\n')
  const result = await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 4242, sha: 'abcdef1234567', verdict: 'SHIP', summaryMd },
    }),
  )
  const r = await ok<Row>(
    agent.post('/api/comments', {
      data: { parentType: 'review', parentId: result.id, body: 'Re-ran it, same.' },
    }),
  )
  await overview(page, project)
  const link = needsYou(page).getByRole('link', { name: 'review of PR #4242 (SHIP)' })
  await expect(link).toHaveAttribute('href', `/projects/${project.id}/prs?result=${result.id}#reply-${r.id}`)
  await link.click()
  const dialog = page.getByRole('dialog', { name: 'Review result' })
  await expect(dialog).toBeVisible()
  await expect(reply(page, r.id)).toHaveAttribute('data-revealed', '')
  await expect(reply(page, r.id)).toBeInViewport()
  expect(await dialog.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
})

// --- the reader's own scrolling, and the next ticket ---

/** A review result with a long summary and an agent's reply under it, waiting on the human. */
async function answeredResult(project: Project, human: APIRequestContext, agent: APIRequestContext) {
  const summaryMd = Array.from({ length: 40 }, (_, i) => `Finding ${i + 1}: all good here.`).join('\n\n')
  const result = await ok<Row>(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 4343, sha: 'abcdef1234567', verdict: 'SHIP', summaryMd },
    }),
  )
  const r = await ok<Row>(
    agent.post('/api/comments', {
      data: { parentType: 'review', parentId: result.id, body: 'Looked again.' },
    }),
  )
  return { href: `/projects/${project.id}/prs?result=${result.id}#reply-${r.id}`, reply: r.id }
}

/** Threads' replies answer `ms` late, as on a slow connection. */
const slowReplies = (page: Page, ms: number) =>
  page.route(
    (url) => url.pathname === '/api/comments',
    async (route) => {
      await new Promise((r) => setTimeout(r, ms))
      await route.continue()
    },
  )

/** The review result's dialog: a box that scrolls on its own, inside the page. */
const resultDialog = (page: Page) => page.getByRole('dialog', { name: 'Review result' })
const setScrollTop = (box: Locator, top: number) =>
  box.evaluate((el, top) => {
    el.scrollTop = top
    return el.scrollTop
  }, top)

test('right after landing, a scroll the reader makes is kept, in the page or in a box', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  // A scrollbar dragged fires no wheel, touch or key: only the scroll itself, as a script's does.
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Scrolled away at once', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Right away')
  })
  await page.goto(`/projects/${project.id}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`)
  await expect(reply(page, thread.reply)).toHaveAttribute('data-revealed', '')
  expect(await scrollTo(page, 300)).toBe(300)
  await page.waitForTimeout(800)
  expect(await scrollY(page)).toBe(300)

  const result = await answeredResult(project, human, agent)
  await page.goto(result.href)
  await expect(reply(page, result.reply)).toHaveAttribute('data-revealed', '')
  expect(await setScrollTop(resultDialog(page), 0)).toBe(0)
  await page.waitForTimeout(800)
  expect(await resultDialog(page).evaluate((el) => el.scrollTop)).toBe(0)
})

test('a reply drawn late is not scrolled to once the reader has scrolled the page', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let thread = { post: 0, reply: 0 }
  const t = await longTicket(api, human, 'Slow replies', 'in_progress', async (id) => {
    thread = await answeredPost(human, agent, id, 'Late answer')
  })
  await slowReplies(page, 3_000)
  await page.goto(`/projects/${project.id}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`)
  await feedDrawn(page)
  // The browser's own scroll anchoring may nudge the page a few pixels when the late reply grows the
  // feed above the window (the sticky sidebar makes this likelier); that is not the board scrolling.
  await page.addStyleTag({ content: '*{overflow-anchor:none!important}' })
  expect(await scrollTo(page, 1200)).toBe(1200)
  await expect(reply(page, thread.reply)).toHaveCount(1)
  await page.waitForTimeout(1_000)
  expect(await scrollY(page)).toBe(1200)
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

test('a reply drawn late is not scrolled to once the reader has scrolled the dialog it is in', async ({
  page,
  project,
  human,
  agent,
}) => {
  const result = await answeredResult(project, human, agent)
  await slowReplies(page, 3_000)
  await page.goto(result.href)
  await expect(resultDialog(page)).toContainText('Finding 40')
  expect(await setScrollTop(resultDialog(page), 300)).toBe(300)
  await expect(reply(page, result.reply)).toHaveCount(1)
  await page.waitForTimeout(1_000)
  expect(await resultDialog(page).evaluate((el) => el.scrollTop)).toBe(300)
  await expect(page.locator('[data-revealed]')).toHaveCount(0)
})

/** Records each element marked from now on, with the ticket on screen at that moment. */
const recordMarks = (page: Page) =>
  page.evaluate(() => {
    const marks: { id: string; shown: string }[] = []
    ;(window as unknown as { marks: typeof marks }).marks = marks
    new MutationObserver((changes) => {
      for (const c of changes) {
        const el = c.target as Element
        if (el.hasAttribute('data-revealed'))
          marks.push({ id: el.id, shown: document.querySelector('main h1')?.textContent ?? '' })
      }
    }).observe(document.body, { subtree: true, attributeFilter: ['data-revealed'] })
  })
const marks = (page: Page) =>
  page.evaluate(() => (window as unknown as { marks: { id: string; shown: string }[] }).marks)

test('going to another ticket with an anchor, nothing on the one still shown is marked or scrolled', async ({
  page,
  project,
  api,
  human,
}) => {
  const a = await longTicket(api, human, 'First in review', 'review')
  const b = await longTicket(api, human, 'Second in review', 'review')
  await page.goto(`/projects/${project.id}/features/${a.id}`)
  await feedDrawn(page)
  expect(await scrollTo(page, 1500)).toBe(1500)
  await recordMarks(page)
  // The next ticket answers late.
  await page.route(
    (url) => url.pathname === `/api/tickets/${b.id}`,
    async (route) => {
      await new Promise((r) => setTimeout(r, 2_000))
      await route.continue()
    },
  )
  // A link inside the app, as the router follows it.
  await page.evaluate(
    (href) =>
      (
        window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
      ).__TSR_ROUTER__.navigate({
        href,
      }),
    `/projects/${project.id}/features/${b.id}#tasks`,
  )
  await expect(page).toHaveURL(new RegExp(`/features/${b.id}#tasks$`))
  await page.waitForTimeout(1_000)
  // Still loading: placeholders stand in for the ticket left, which is no longer on screen under the next
  // one's number, and nothing was marked on the way.
  await expect(page.getByRole('status', { name: 'Loading ticket…' })).toBeVisible()
  // Its title is known from the list: that one shows, and never the title of the ticket left.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`#${b.id} Second in review`)
  expect(await marks(page)).toEqual([])

  await expect(page.getByRole('region', { name: 'Tasks' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Second in review')
  await expectRevealed(page, page.getByRole('region', { name: 'Tasks' }))
  expect(await marks(page)).toEqual([{ id: 'tasks', shown: `#${b.id} Second in review` }])
})

for (const cached of [true, false])
  test(`Back to a ticket with an anchor${cached ? '' : ', no longer loaded,'} returns to where the reader left it`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const a = await longTicket(api, human, 'Stepped to', 'review')
    const b = await longTicket(api, human, 'Linked first', 'review')
    await page.goto(`/projects/${project.id}/features/${b.id}#tasks`)
    await expectRevealed(page, page.getByRole('region', { name: 'Tasks' }))
    await expectMarkGone(page)
    // The reader scrolls away from it, then steps to the other ticket in the column by its key.
    const left = await scrollTo(page, 1200)
    // The step link to it: its name is only Previous or Next, its target says which ticket.
    const step = page.locator(
      `a[aria-keyshortcuts][href$="/features/${a.id}"], a[aria-keyshortcuts][href*="/features/${a.id}?"]`,
    )
    await page.keyboard.press((await step.getAttribute('aria-keyshortcuts'))!)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Stepped to')
    await feedDrawn(page)
    expect(await scrollTo(page, 1500)).toBe(1500)
    await recordMarks(page)
    if (!cached) {
      // Out of the cache, and slow to come back: the ticket is drawn well after the router restores.
      await page.evaluate(
        (id) =>
          (
            window as unknown as {
              __TSR_ROUTER__: {
                options: { context: { queryClient: { removeQueries(f: { queryKey: unknown[] }): void } } }
              }
            }
          ).__TSR_ROUTER__.options.context.queryClient.removeQueries({ queryKey: ['ticket', String(id)] }),
        b.id,
      )
      await page.route(
        (url) => url.pathname === `/api/tickets/${b.id}`,
        async (route) => {
          await new Promise((r) => setTimeout(r, 1_500))
          await route.continue()
        },
      )
    }
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/features/${b.id}#tasks$`))
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Linked first')
    await expect.poll(() => scrollY(page)).toBe(left)
    await page.waitForTimeout(1_000)
    expect(await scrollY(page)).toBe(left)
    expect(await marks(page)).toEqual([])
    await expect(page.locator('[data-revealed]')).toHaveCount(0)
  })

// --- on a phone ---

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a PR to review lands on its card with the queue already loaded and a filter that hides it', async ({
    page,
    project,
  }) => {
    await reviewFromCachedQueue(page, project)
  })

  test('a decision, a question and a reply land below the stuck header', async ({
    page,
    project,
    api,
    human,
    agent,
  }) => {
    let decision = 0
    let question = 0
    let thread = { post: 0, reply: 0 }
    const t = await longTicket(api, human, 'All on a phone', 'in_progress', async (id) => {
      thread = await answeredPost(human, agent, id, 'Phone thread')
      decision = (await askDecision(agent, id, 'Pick on the phone')).id
      question = (
        await ok<Row>(
          agent.post('/api/comments', {
            data: { parentType: 'ticket', parentId: id, body: 'Asked on the phone' },
          }),
        )
      ).id
    })

    await overview(page, project)
    await needsYou(page).getByRole('link', { name: 'Decide: Pick on the phone' }).click()
    await expectRevealed(page, post(page, decision))
    await expectInView(post(page, decision).getByRole('group', { name: 'Decision' }), ticketHeader(page))
    expect(await noSidewaysScroll(page)).toBe(true)

    await page.goBack()
    await needsYou(page)
      .getByRole('link', { name: `#${t.id} All on a phone`, exact: true })
      .click()
    await expectRevealed(page, post(page, question))
    expect(await noSidewaysScroll(page)).toBe(true)

    await page.goBack()
    await needsYou(page)
      .getByRole('listitem')
      .filter({ hasText: 'Phone thread: done' })
      .getByRole('link')
      .click()
    await expect(threadToggle(post(page, thread.post))).toHaveAttribute('aria-expanded', 'true')
    await expectRevealed(page, reply(page, thread.reply))
    expect(await noSidewaysScroll(page)).toBe(true)
  })

  test('a ticket in review lands on its summary, below the stuck header', async ({
    page,
    project,
    api,
    human,
    agent,
  }) => {
    const t = await longTicket(api, human, 'Review on a phone', 'review', (id) =>
      ok(agent.put(`/api/tickets/${id}/summary`, { data: { body: 'Try it with the broken file.' } })),
    )
    await overview(page, project)
    await needsYou(page)
      .getByRole('link', { name: `#${t.id} Review on a phone`, exact: true })
      .click()
    await expect(page).toHaveURL(new RegExp(`/features/${t.id}#summary$`))
    await expectRevealed(page, page.locator('#summary'))
    expect(await noSidewaysScroll(page)).toBe(true)
  })
})
