import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { Attachment, Project, TicketFull } from '#/lib/api'
import { png } from './files'
import { expect, ok, test } from './fixtures'
import { hold } from './loading'
import { addRun } from './runs'
import { addPosts } from './scrolling'
import { create, record } from './workTimeline'

/**
 * How much the page draws again between a press and its answer. A ticket of many cards that is drawn again before
 * the next one's title shows keeps the press waiting, longer the slower the machine: what is counted here is the
 * parts drawn, which is the same on every machine, not the time they take.
 */

declare global {
  interface Window {
    /** The parts drawn since it was last set to 0. */
    drawn: number
    /** While set, what is drawn counts only until this title shows. */
    until: string | null
  }
}

/** Has React say, at each of its commits, how many components it drew: the hook its developer tools use. */
async function countDrawn(page: Page) {
  await page.addInitScript(() => {
    interface Part {
      tag: number
      flags: number
      child: Part | null
      sibling: Part | null
      alternate: Part | null
    }
    const COMPONENTS = [0, 1, 11, 14, 15]
    const DREW = 1
    const count = (now: Part, before: Part | null): number => {
      if (now === before) return 0
      let n = COMPONENTS.includes(now.tag) && (!before || now.flags & DREW) ? 1 : 0
      if (!before || now.child !== before.child)
        for (let c = now.child; c; c = c.sibling) n += count(c, c.alternate)
      return n
    }
    window.drawn = 0
    window.until = null
    const title = () =>
      [...document.querySelectorAll('main h1')].find((h) => h.checkVisibility())?.textContent
    Object.assign(window, {
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        supportsFiber: true,
        renderers: new Map(),
        inject: () => 1,
        onCommitFiberUnmount: () => {},
        onPostCommitFiberRoot: () => {},
        onCommitFiberRoot: (_id: number, root: { current: Part }) => {
          if (window.until === '') return
          window.drawn += count(root.current, root.current.alternate)
          if (window.until && title()?.includes(window.until)) window.until = ''
        },
      },
    })
  })
}

/** Presses, and answers how many parts were drawn until `title` showed. */
async function press(page: Page, title: string, act: () => unknown) {
  await page.evaluate((title) => {
    window.drawn = 0
    window.until = title
  }, title)
  await act()
  await page.waitForFunction(() => window.until === '')
  return page.evaluate(() => {
    window.until = null
    return window.drawn
  })
}

/** Everything the page has, once nothing of it is waiting. */
async function settled(page: Page, posts: number) {
  await expect(page.locator('main article:visible')).toHaveCount(posts)
  await expect(page.locator('[data-waiting]')).toHaveCount(0)
  await expect(page.locator('[data-put-away]')).toHaveCount(0)
  await page.waitForLoadState('networkidle')
}

/** A ticket with something in every card: steps, lanes, a run, a worked timeline, a summary, pictures, replies. */
async function variedTicket(human: APIRequestContext, agent: APIRequestContext, project: Project) {
  const t = await create(human, project, {
    title: 'Ticket of many cards',
    status: 'in_progress',
    body: Array.from(
      { length: 12 },
      (_, i) => `Paragraph ${i + 1}, with a [link](https://example.com).`,
    ).join('\n\n'),
  })
  await ok(
    human.post(`/api/tickets/${t.id}/tasks`, {
      data: {
        tasks: Array.from({ length: 6 }, (_, i) => ({ text: `Phase ${i}`, subtasks: ['One', 'Two'] })),
      },
    }),
  )
  for (let i = 0; i < 4; i++)
    await create(human, project, { title: `Lane ${i}`, status: 'in_progress', parentId: t.id })
  await addRun(human, project.repos[0]!.id, { name: `Run for ${t.id}` })
  for (let i = 0; i < 12; i++) {
    const { spanId } = await record(agent, project, t.id, {
      kind: 'span_start',
      phase: 'review',
      round: i + 1,
    })
    await record(agent, project, t.id, { kind: 'handoff', from: 'claude', to: `claude/hunt-${i}` })
    await record(agent, project, t.id, { kind: 'span_end', spanId })
  }
  await ok(agent.put(`/api/tickets/${t.id}/summary`, { data: { body: 'What it does.\n\n- One\n- Two' } }))
  for (let i = 1; i <= 24; i++) {
    const file = await ok<Attachment>(
      human.post('/api/uploads', { data: { name: `shot-${i}.png`, base64: png(64).toString('base64') } }),
    )
    const post = await ok<{ id: number }>(
      human.post(`/api/tickets/${t.id}/updates`, {
        data: { body: `Post ${i}, with **words**.`, attachmentIds: [file.id], progress: false },
      }),
    )
    if (i % 6 === 0)
      await ok(
        human.post('/api/comments', { data: { parentType: 'update', parentId: post.id, body: 'A reply.' } }),
      )
  }
  return t as TicketFull
}

test('a press on a ticket of many cards is answered before anything of it is drawn again', async ({
  page,
  human,
  agent,
  project,
}) => {
  const next = await create(human, project, { title: 'Next one', status: 'in_progress' })
  const t = await variedTicket(human, agent, project)
  await countDrawn(page)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // Its 24 posts and its summary.
  await settled(page, 25)

  const step = page.getByRole('link', { name: /^(Next|Previous) / })
  const drawn: Record<string, number> = {}
  drawn.step = await press(page, next.title, () => step.click())
  await settled(page, 0)
  drawn.back = await press(page, t.title, () => page.goBack())
  await settled(page, 25)
  drawn.forward = await press(page, next.title, () => page.goForward())
  await expect(page).toHaveURL(new RegExp(`/features/${next.id}$`))
  // The next ticket's header and the menu beside it are a few hundred parts; the cards of the one left, over a thousand.
  for (const [move, parts] of Object.entries(drawn)) expect(parts, move).toBeLessThan(1_000)
})

test('an open ticket nobody touches is not drawn again as the seconds pass', async ({
  page,
  human,
  agent,
  project,
}) => {
  const t = await variedTicket(human, agent, project)
  await countDrawn(page)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await settled(page, 25)
  // The seconds pass at once, and with them no read of the board comes due.
  const drawn = await page.evaluate(async () => {
    window.drawn = 0
    await new Promise((r) => setTimeout(r, 2_500))
    return window.drawn
  })
  expect(drawn).toBeLessThan(200)
})

test('a move that names no other ticket leaves the page as it is, and what is typed in it', async ({
  page,
  api,
  human,
  project,
}) => {
  const t = await api.ticket({ title: 'Stays put', body: 'Down to [the activity](#activity).' })
  await addPosts(human, t.id, 3)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const title = page.getByRole('heading', { level: 1, name: 'Stays put' })
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.fill('Half a thought')
  await title.evaluate((h) => (h.dataset.same = 'yes'))

  await page.getByRole('link', { name: 'the activity' }).click()
  await expect(page).toHaveURL(/#activity$/)
  await expect(box).toHaveText('Half a thought')
  await expect(page.locator('h1[data-same]')).toBeVisible()

  // The next page's code is on its way: until it is here this one stays, under its own title.
  const code = await hold(page, /\/assets\/agents-[\w-]+\.js/)
  await page.getByRole('link', { name: 'Connect an agent' }).first().click()
  await expect.poll(() => code.asked.length).toBeGreaterThan(0)
  await expect(page).toHaveURL(/\/agents$/)
  await expect(page.locator('h1[data-same]')).toBeVisible()
  await expect(box).toHaveText('Half a thought')
  await code.release()
  await expect(page.locator('h1[data-same]')).toHaveCount(0)
})

/**
 * Stops the page's clock, and with it the taking down of a long ticket that was left: it stays put away until the
 * clock goes on. `until` lets a few milliseconds by, one at a time, for what the page needs to show the next one.
 */
async function stopClock(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000))
  return {
    until: async (there: Locator) => {
      await expect
        .poll(async () => (await there.isVisible()) || (await page.clock.runFor(1), false), {
          intervals: [250],
        })
        .toBe(true)
      await expect(page.locator('[data-put-away]')).toHaveCount(1)
    },
  }
}

/** The title on the page: found under a dialog too, which hides the page from the roles. */
const titled = (page: Page, title: string) => page.locator('main h1').filter({ hasText: title })

test('the step keys belong to the ticket on the screen, not to a long one put away', async ({
  page,
  api,
  human,
  project,
}) => {
  const ends = [await api.ticket({ title: 'One end' })]
  const long = await api.ticket({ title: 'Long in the middle' })
  await addPosts(human, long.id, 14)
  // Made last: a post brings its ticket to the top of the column.
  ends.push(await api.ticket({ title: 'Other end' }))
  await page.clock.install()
  const address = `/projects/${project.id}/features/${long.id}`
  await page.goto(address)
  await settled(page, 14)
  await expect(page.getByRole('link', { name: /^(Next|Previous) / })).toHaveCount(2)
  const late = await hold(page, new RegExp(`^/api/tickets/(${ends.map((t) => t.id).join('|')})($|\\?)`))
  const clock = await stopClock(page)
  await page.keyboard.press(']')
  await clock.until(titled(page, 'end'))
  // The next one is on its way, and already has steps of its own: back to the long one. The steps of the one put
  // away would go past it, to the other end.
  await page.keyboard.press('[')
  await expect(page).toHaveURL(address)
  expect(late.asked.length).toBeGreaterThan(0)
  await late.release()
  await expect(titled(page, 'Long in the middle')).toBeVisible()
})

for (const [what, ask] of [
  [
    'the delete question',
    (page: Page) => page.getByRole('main').locator('header button:has(.trash-icon)').click(),
  ],
  [
    'the send-back question',
    async (page: Page) => {
      await page.locator('[data-slot="select-trigger"]').filter({ hasText: 'In review' }).click()
      await page.getByRole('option', { name: 'In progress' }).click()
    },
  ],
  [
    'the canvas of a picture',
    (page: Page) =>
      page
        .locator('#activity form input[type=file]')
        .setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png(64) }),
  ],
] as const)
  test(`${what} of a long ticket closes when the ticket is left`, async ({ page, api, human, project }) => {
    await api.ticket({ title: 'Short one', status: 'review' })
    const long = await api.ticket({ title: 'Long one that asks', status: 'review' })
    await addPosts(human, long.id, 14)
    await page.clock.install()
    await page.goto(`/projects/${project.id}/features/${long.id}`)
    const step = page.getByRole('link', { name: /^(Next|Previous) / })
    await step.click()
    await settled(page, 0)
    await step.click()
    await settled(page, 14)

    const asked = page.locator('[role=dialog][data-open], [role=alertdialog][data-open]')
    await ask(page)
    await expect(asked).toHaveCount(1)
    // Back closes what is open on the page; the next one leaves the page.
    await page.goBack()
    await expect(asked).toHaveCount(0)
    const clock = await stopClock(page)
    await page.goBack()
    await clock.until(titled(page, 'Short one'))
    await expect(asked).toHaveCount(0)
    // Nor is it asked again on the way back.
    await page.goForward()
    await expect(titled(page, 'Long one that asks')).toBeVisible()
    await expect(asked).toHaveCount(0)
  })
