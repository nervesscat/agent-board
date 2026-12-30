import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { Project, TicketFull } from '#/lib/api'
import { inDatabase } from './db'
import { png } from './files'
import { expect, expectTooltip, ok, seedProject, test } from './fixtures'
import { hold as holdAnswers } from './loading'

/** The project menu: the sidebar's navigation, with the pages of what is picked. */
const sidebar = (page: Page) =>
  page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'PR queue', exact: true }) })

/** The project selector in the top bar. */
const selector = (page: Page) => page.getByRole('button', { name: 'Project', exact: true })

async function pickAll(page: Page) {
  await selector(page).click()
  await page.getByRole('button', { name: 'All projects', exact: true }).click()
  await expect(selector(page)).toContainText('All projects')
}

/** The sidebar is on the page with its items, and is still there once the page has settled. */
async function expectSidebar(page: Page) {
  const menu = sidebar(page)
  await expect(menu).toBeVisible()
  for (const name of ['Overview', 'PR queue', 'Ongoing features', 'Roadmap'])
    await expect(menu.getByRole('link', { name, exact: true })).toBeVisible()
}

test('choosing All projects on Home keeps the sidebar', async ({ page, project, human }) => {
  await seedProject(human, `Several ${project.id}`)
  await page.goto(`/?project=${project.id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await pickAll(page)
  await expectSidebar(page)
  await page.reload()
  await expect(selector(page)).toContainText('All projects')
  await expectSidebar(page)
})

test('choosing All projects on a project page keeps the sidebar', async ({ page, project, human }) => {
  await seedProject(human, `Several ${project.id}`)
  await page.goto(`/projects/${project.id}/roadmap`)
  await expectSidebar(page)
  await pickAll(page)
  await expectSidebar(page)
})

// --- three projects, two of them picked ---

const PAGES = [
  ['Overview', ''],
  ['PR queue', '/prs'],
  ['Ongoing features', '/features'],
  ['Roadmap', '/roadmap'],
  ['Previews', '/previews'],
  ['Gallery', '/gallery'],
  ['Team', '/agents'],
  ['Workflow', '/workflow'],
  ['Daily', '/daily'],
  ['Cleanup', '/cleanup'],
  ['Repositories', '/repositories'],
  ['Instructions', '/instructions'],
] as const

const newTicket = (human: APIRequestContext, projectId: number, title: string, more: object = {}) =>
  ok<TicketFull>(
    human.post(`/api/projects/${projectId}/tickets`, { data: { title, status: 'in_progress', ...more } }),
  )

let prNumbers = 9_000
/** An open PR that waits on the human, written where a read of GitHub would put it; its number. */
function pr(project: Project, title: string) {
  const number = ++prNumbers
  const now = new Date().toISOString()
  inDatabase((db) =>
    db
      .prepare(
        `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
           waiting_on, review_stage, updated_at, fetched_at, involves_me, open)
         values (?, ?, ?, ?, ?, 'someone', ?, 'main', 'abcdef1234567', 'me', 'pending', ?, ?, 1, 1)`,
      )
      .run(
        project.id,
        project.repos[0]!.id,
        number,
        title,
        `https://github.com/e/r/pull/${number}`,
        `b-${number}`,
        now,
        now,
      ),
  )
  return number
}

const hide = (human: APIRequestContext, p: Project, ...pages: string[]) =>
  ok(
    human.patch(`/api/projects/${p.id}`, {
      data: { layout: p.layout.map((it) => (pages.includes(it.id) ? { ...it, hidden: true } : it)) },
    }),
  )

/** The test's project and two more, each with a ticket in work named for it. A, B and C, in name order. */
async function three(human: APIRequestContext, project: Project) {
  await ok(human.patch(`/api/projects/${project.id}`, { data: { name: `A ${project.id}` } }))
  const a = { ...project, name: `A ${project.id}` }
  const b = await seedProject(human, `B ${project.id}`)
  const c = await seedProject(human, `C ${project.id}`)
  const tickets = {
    a: await newTicket(human, a.id, `Work of A ${project.id}`),
    b: await newTicket(human, b.id, `Work of B ${project.id}`),
    c: await newTicket(human, c.id, `Work of C ${project.id}`),
  }
  return { a, b, c, tickets, pair: `${a.id},${b.id}` }
}

const box = (page: Page, name: string) => page.getByRole('checkbox', { name: `Include ${name}`, exact: true })
const main = (page: Page) => page.getByRole('main')

async function noSideways(page: Page, what: string) {
  const over = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await expect.poll(over, { message: `${what} scrolls sideways` }).toBeLessThanOrEqual(1)
}

const pathOf = (page: Page) => new URL(page.url()).pathname

for (const [name, path] of PAGES)
  test(`from ${name} of a project, All projects keeps the page, and its sidebar`, async ({
    page,
    project,
    human,
  }) => {
    await seedProject(human, `Several ${project.id}`)
    await page.goto(`/projects/${project.id}${path}`)
    await expectSidebar(page)
    await pickAll(page)
    await expect(page).toHaveURL(new RegExp(`/projects/all${path}(\\?.*)?$`))
    await expectSidebar(page)
    await expect(sidebar(page).getByRole('link', { name, exact: true })).toHaveClass(/(^| )active( |$)/)
  })

for (const part of [0, 1, 2])
  test(`the combined sidebar's items open with the picked projects, and no error (${part + 1} of 3)`, async ({
    page,
    project,
    human,
  }) => {
    const { a, b, c, tickets, pair } = await three(human, project)
    pr(a, 'Review of A')
    pr(b, 'Review of B')
    pr(c, 'Review of C')
    const failed: string[] = []
    page.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 400) failed.push(`${r.status()} ${r.url()}`)
    })
    page.on('pageerror', (e) => failed.push(e.message))
    await page.goto(`/projects/${pair}`)
    for (const [name, path] of PAGES.slice(part * 4, part * 4 + 4)) {
      await sidebar(page).getByRole('link', { name, exact: true }).click()
      await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}${path}`)
      // What says it is of the picked two and not of the third.
      if (name === 'PR queue') {
        await expect(main(page).getByText('Review of A')).toBeVisible()
        await expect(main(page).getByText('Review of B')).toBeVisible()
        await expect(main(page).getByText('Review of C')).toHaveCount(0)
      } else if (['Overview', 'Ongoing features', 'Roadmap'].includes(name)) {
        await expect(main(page).getByText(tickets.a.title).first()).toBeVisible()
        await expect(main(page).getByText(tickets.b.title).first()).toBeVisible()
        await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)
      } else if (name === 'Daily') {
        await main(page).getByRole('button', { name: 'Open all' }).click()
        await expect(main(page).getByText(tickets.a.title).first()).toBeVisible()
        await expect(main(page).getByText(tickets.b.title).first()).toBeVisible()
        await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)
      } else if (!['Previews', 'Gallery', 'Cleanup'].includes(name)) {
        await expect(main(page).getByRole('link', { name: new RegExp(`^${a.name}`) })).toBeVisible()
        await expect(main(page).getByRole('link', { name: new RegExp(`^${b.name}`) })).toBeVisible()
        await expect(main(page).getByRole('link', { name: new RegExp(`^${c.name}`) })).toHaveCount(0)
      }
    }
    expect(failed).toEqual([])
  })

test('ticking picks two of three: the pages show those, the button says them, and one Back undoes the run', async ({
  page,
  project,
  human,
}) => {
  const { a, b, c, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${c.id}/features?view=list`)
  await expect(main(page).getByText(tickets.c.title)).toBeVisible()
  await selector(page).click()
  await expect(box(page, c.name)).toBeChecked()
  await box(page, a.name).click()
  await box(page, b.name).click()
  await box(page, c.name).click()
  // The list stays open, with the two ticked.
  await expect(box(page, a.name)).toBeChecked()
  await expect(box(page, b.name)).toBeChecked()
  await expect(box(page, c.name)).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/features`)
  await expect(selector(page)).toContainText(a.name)
  await expect(selector(page)).toContainText('+1')
  await expect(selector(page)).toHaveAccessibleDescription(`${a.name}, ${b.name}`)
  await expect(main(page).getByText(tickets.a.title)).toBeVisible()
  await expect(main(page).getByText(tickets.b.title)).toBeVisible()
  await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)

  // Three ticks, one entry.
  await page.goBack()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${c.id}/features`)
  await expect(main(page).getByText(tickets.c.title)).toBeVisible()

  // The name picks that one alone. No box ticked is All projects, and the first tick starts a choice.
  await selector(page).click()
  await page.getByRole('button', { name: new RegExp(`^${b.name}`) }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/features`)
  await selector(page).click()
  await box(page, b.name).click()
  await expect.poll(() => pathOf(page)).toBe('/projects/all/features')
  await expect(selector(page)).toContainText('All projects')
  await expect(box(page, b.name)).not.toBeChecked()
  await box(page, a.name).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id}/features`)
})

const bothOf =
  ({ a, tickets }: Awaited<ReturnType<typeof three>>) =>
  async (on: Page) => {
    await expect(main(on).getByText(tickets.a.title).first()).toBeVisible()
    await expect(main(on).getByText(tickets.b.title).first()).toBeVisible()
    await expect(main(on).getByText(tickets.c.title)).toHaveCount(0)
    await expect(selector(on)).toContainText(`${a.name}+1`)
  }

test('a reload shows the same projects', async ({ page, project, human }) => {
  const seeded = await three(human, project)
  const both = bothOf(seeded)
  await page.goto(`/projects/${seeded.pair}/roadmap`)
  await both(page)
  // The comma reads as one.
  expect(page.url()).toContain(`/projects/${seeded.pair}/roadmap`)
  await page.reload()
  await both(page)
})

test('a bare visit to Home shows the projects picked last, and so does its reload', async ({
  page,
  project,
  human,
}) => {
  const seeded = await three(human, project)
  const both = bothOf(seeded)
  await page.goto(`/projects/${seeded.pair}/instructions`)
  await expect(selector(page)).toContainText('+1')
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${seeded.pair}$`))
  await both(page)
  await expectSidebar(page)
  await page.reload()
  await both(page)
})

test('a link opened in a fresh browser shows the same projects, however it is written', async ({
  page,
  project,
  human,
}) => {
  const seeded = await three(human, project)
  // This browser has no choice yet: every test has one of its own.
  await page.goto(`/projects/${seeded.pair.split(',').reverse().join('%2C')}/roadmap`)
  await expect.poll(() => pathOf(page)).toBe(`/projects/${seeded.pair}/roadmap`)
  await bothOf(seeded)(page)
})

test('a card alone of its project moves among the others, where the line says', async ({
  page,
  project,
  human,
}) => {
  const { pair } = await three(human, project)
  await page.setViewportSize({ width: 2600, height: 900 })
  await page.goto(`/projects/${pair}/features?view=board`)
  const cards = page.locator('[data-column="active:in progress"] [data-card]')
  const order = () => cards.evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.card)))
  await expect(cards).toHaveCount(2)
  const [upper, lower] = await order()
  const to = (await page.locator(`[data-card="${upper}"]`).boundingBox())!
  const placed = page.waitForResponse((r) => r.request().method() === 'PATCH')
  await page.locator(`[data-card="${lower}"]`).getByRole('link').hover()
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 6, { steps: 8 })
  await page.mouse.move(to.x + 62, to.y + 6, { steps: 2 })
  await expect(page.locator('[data-drop-indicator]')).toBeVisible()
  await page.mouse.up()
  expect((await placed).ok()).toBe(true)
  await expect.poll(order).toEqual([lower, upper])
  await page.reload()
  await expect.poll(order).toEqual([lower, upper])
})

test('with a filter on, no line where the cards it hides keep the order as it is', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  const p1 = await newTicket(human, a.id, 'Kept of A', { status: 'in_progress', tags: ['keep'] })
  const q1 = await newTicket(human, b.id, 'Kept of B', { status: 'in_progress', tags: ['keep'] })
  // Each second in its own project: hidden, the first of B stays above the kept one wherever it is dropped.
  for (const [id, position] of [[tickets.a.id, 1], [p1.id, 2], [tickets.b.id, 1], [q1.id, 2]] as const) // prettier-ignore
    await ok(human.patch(`/api/tickets/${id}`, { data: { position } }))
  await page.setViewportSize({ width: 2600, height: 900 })
  await page.goto(`/projects/${pair}/features?view=board&tag=keep`)
  const cards = page.locator('[data-column="active:in progress"] [data-card]')
  await expect(cards).toHaveCount(2)
  const to = (await page.locator(`[data-card="${p1.id}"]`).boundingBox())!
  const held = page.locator(`[data-card="${q1.id}"]`).getByRole('link')
  await held.hover()
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 6, { steps: 8 })
  await page.mouse.move(to.x + 62, to.y + 6, { steps: 2 })
  await expect(held).toHaveClass(/opacity-40/)
  await expect(page.locator('[data-drop-indicator]')).toHaveCount(0)
  await page.mouse.up()
})

test('a ticket opened from a link to Home of several projects keeps them picked', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  // This browser has no choice yet.
  await page.goto(`/?project=${pair}`)
  await main(page)
    .getByRole('link', { name: new RegExp(tickets.b.title) })
    .first()
    .click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/features/${tickets.b.id}`)
  await expect(page.getByRole('heading', { name: tickets.b.title })).toBeVisible()
  await expect(selector(page)).toContainText(`${a.name}+1`)
  // The selector names several: the ticket says whose it is.
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByTestId('row-project')).toHaveText(
    b.name,
  )
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`\\?project=${pair}$`))
})

test('each combined row names its project and opens there, and the ticket keeps the choice', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/features?view=list`)
  const row = main(page).getByRole('listitem').filter({ hasText: tickets.b.title })
  await expect(row.getByTestId('row-project')).toHaveText(b.name)
  await row.getByRole('link').click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/features/${tickets.b.id}`)
  await expect(page.getByRole('heading', { name: tickets.b.title })).toBeVisible()
  // The choice stays, after a reload too, in the selector, the sidebar and the way back.
  for (const again of [false, true]) {
    if (again) await page.reload()
    await expect(selector(page)).toContainText(`${a.name}+1`)
    await expect(sidebar(page).getByRole('link', { name: 'PR queue', exact: true })).toHaveAttribute(
      'href',
      `/projects/${pair}/prs`,
    )
  }
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Ongoing features' })
    .click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/features`)
  await expect(main(page).getByText(tickets.a.title)).toBeVisible()
})

test('a ticket opened from several projects on a slow line shows what the list knows, and goes back to them', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/features?view=list`)
  const row = main(page).getByRole('listitem').filter({ hasText: tickets.b.title })
  await expect(row).toBeVisible()
  // Neither the ticket nor its own project has been read: both are on their way from the press.
  const late = await holdAnswers(page, new RegExp(`^/api/(tickets/${tickets.b.id}|projects/${b.id})($|\\?)`))
  await row.getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1, name: tickets.b.title })).toBeVisible()
  await expect.poll(() => [...new Set(late.asked)].length).toBe(2)
  const header = main(page).locator('header').filter({ visible: true })
  await expect(header).toContainText('In progress')
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' }).filter({ visible: true })
  await expect(crumbs.getByTestId('row-project')).toHaveText(b.name)
  await expect(crumbs.getByRole('link').first()).toHaveAttribute('href', `/projects/${pair}/features`)
  await expect(selector(page)).toContainText(`${a.name}+1`)

  await late.release()
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await expect(crumbs.getByTestId('row-project')).toHaveText(b.name)
  // Deleted, it goes back to the projects picked, not to its own alone.
  await header.locator('button:has(.trash-icon)').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/features`)
  await expect(main(page).getByText(tickets.a.title)).toBeVisible()
  await expect(main(page).getByText(tickets.b.title)).toHaveCount(0)
})

test('a ticket opened from the Roadmap, then one from the palette, keep the choice', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/roadmap`)
  await main(page).getByRole('link', { name: tickets.b.title }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/features/${tickets.b.id}`)
  await expect(selector(page)).toContainText(`${a.name}+1`)
  await page.keyboard.press('Control+f')
  await page.getByRole('combobox', { name: 'Search' }).fill(tickets.a.title)
  await page.getByRole('option', { name: tickets.a.title }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id}/features/${tickets.a.id}`)
  await expect(selector(page)).toContainText(`${a.name}+1`)
})

/** What puts a ticket of B on each page that is no list of tickets, and the link to it there. */
const OPENED_FROM: Record<string, (human: APIRequestContext, b: Project, t: TicketFull) => Promise<unknown>> =
  {
    prs: (human, b, t) =>
      ok(human.patch(`/api/tickets/${t.id}`, { data: { prNumber: pr(b, 'Review of B') } })),
    previews: async (human, _, t) => {
      await ok(
        human.post(`/api/tickets/${t.id}/workspaces`, {
          data: { name: 'wt', branch: '', path: '', previewUrl: 'http://127.0.0.1:9' },
        }),
      )
      // The page opens on what is in review.
      await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))
    },
    gallery: async (human, _, t) => {
      const file = await ok<{ id: number }>(
        human.post('/api/uploads', { data: { name: 'b.png', base64: png().toString('base64') } }),
      )
      await ok(
        human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'File', attachmentIds: [file.id] } }),
      )
    },
    cleanup: async (human, _, t) => {
      await ok(
        human.post(`/api/tickets/${t.id}/workspaces`, {
          data: { name: 'wt', branch: '', path: '/tmp/none-such' },
        }),
      )
      await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'done' } }))
    },
  }

for (const [path, seed] of Object.entries(OPENED_FROM))
  test(`a ticket opened from ${path} of several projects keeps the choice`, async ({
    page,
    project,
    human,
  }) => {
    const { a, b, tickets, pair } = await three(human, project)
    await seed(human, b, tickets.b)
    await page.goto(`/projects/${pair}/${path}`)
    await main(page)
      .locator(`a[href="/projects/${b.id}/features/${tickets.b.id}"]`)
      .filter({ visible: true })
      .first()
      .click()
    await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/features/${tickets.b.id}`)
    await expect(page.getByRole('heading', { name: tickets.b.title })).toBeVisible()
    await expect(selector(page)).toContainText(`${a.name}+1`)
    await expect(sidebar(page).getByRole('link', { name: 'PR queue', exact: true })).toHaveAttribute(
      'href',
      `/projects/${pair}/prs`,
    )
    await expect(
      page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Ongoing features' }),
    ).toHaveAttribute('href', `/projects/${pair}/features`)
    await page.goBack()
    await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/${path}`)
    await expect(selector(page)).toContainText(`${a.name}+1`)
  })

test('Daily of several projects: the day of the picked ones, and only the reports that are on', async ({
  page,
  project,
  human,
}) => {
  const { a, b, c, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/daily`)
  await main(page).getByRole('button', { name: 'Open all' }).click()
  await expect(main(page).getByText(tickets.a.title).first()).toBeVisible()
  await expect(main(page).getByText(tickets.b.title).first()).toBeVisible()
  await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)
  // No report is on: nothing is said of them.
  await expect(main(page).getByRole('heading', { name: 'Reports' })).toHaveCount(0)
  await ok(
    human.patch(`/api/projects/${b.id}/report-settings`, {
      data: { enabled: true, cadence: 'daily', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.reload()
  const reports = main(page).getByRole('region', { name: 'Reports' })
  await expect(reports.getByRole('link')).toHaveCount(1)
  await expect(reports.getByRole('link', { name: new RegExp(`^${b.name}`) })).toBeVisible()
  await reports.getByRole('link').click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}/daily`)
  // Off again: left on, it is late once the day's shift ends, and says so above every other test's page.
  await ok(human.patch(`/api/projects/${b.id}/report-settings`, { data: { enabled: false } }))
  // The bare address of every project's day goes on with what is picked.
  await page.goto(`/projects/${pair}/roadmap`)
  await expect(selector(page)).toContainText(`${a.name}+1`)
  await page.goto('/daily')
  await expect(main(page).getByRole('heading', { level: 1, name: 'Daily' })).toBeVisible()
  await expect(selector(page)).toContainText(`${a.name}+1`)
  await expect(main(page).getByText(tickets.b.title).first()).toBeVisible()
  await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)
  expect(c.id).not.toBe(b.id)
})

test('the page of what each project holds says nothing of one that holds nothing', async ({
  page,
  project,
  human,
}) => {
  const { a, b, pair } = await three(human, project)
  await ok(human.put(`/api/projects/${a.id}/instructions`, { data: { instructions: 'Be brief.' } }))
  await page.goto(`/projects/${pair}/instructions`)
  const row = (p: Project) => main(page).getByRole('link', { name: new RegExp(`^${p.name}`) })
  await expect(row(a)).toHaveText(/Changed/)
  await expect(row(b)).toHaveText(b.name)
  // One line, in the height a finger needs, with no room kept for a second.
  expect((await row(b).boundingBox())!.height).toBe(44)
  // The workflow every project starts with is not said.
  await page.goto(`/projects/${pair}/workflow`)
  await expect(row(a)).toHaveText(a.name)
})

test("an agent's picture on a combined page is its own project's, whoever else has the name", async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  const picture = async (p: Project, rgb: [number, number, number]) => {
    const file = await ok<{ id: number }>(
      human.post('/api/uploads', { data: { name: 'face.png', base64: png(8, rgb).toString('base64') } }),
    )
    const agent = await ok<{ avatarUrl: string }>(
      human.post(`/api/projects/${p.id}/agents`, { data: { name: 'painter', avatarId: file.id } }),
    )
    return agent.avatarUrl
  }
  const ofA = await picture(a, [220, 40, 40])
  const ofB = await picture(b, [40, 40, 220])
  // Both are there before the name signs in: a project takes no agent under a name that already does.
  for (const [p, ticket] of [
    [a, tickets.a],
    [b, tickets.b],
  ] as const)
    await ok(
      human.patch(`/api/tickets/${ticket.id}`, {
        data: { assignee: 'painter', title: `Painted in ${p.name}` },
        headers: { 'X-Test-Actor': 'agent:painter' },
      }),
    )
  expect(ofA).not.toBe(ofB)
  // The Roadmap: whose ticket it is. Daily: who did it.
  for (const path of ['roadmap', 'daily']) {
    await page.goto(`/projects/${pair}/${path}`)
    if (path === 'daily') await main(page).getByRole('button', { name: 'Open all' }).click()
    for (const [p, src] of [
      [a, ofA],
      [b, ofB],
    ] as const) {
      const row = main(page)
        .getByRole(path === 'roadmap' ? 'region' : 'listitem')
        .filter({ hasText: `Painted in ${p.name}` })
      await expect(row.locator('img').first()).toBeVisible()
      const shown = await row
        .locator('img')
        .evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('src')))])
      // Its small copy: a face is drawn a few pixels wide.
      expect(shown, `${path}, ${p.name}`).toEqual([`${src}?size=small`])
    }
  }
})

test('another page of one project picks that project', async ({ page, project, human }) => {
  const { a, tickets, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/instructions`)
  await expect(selector(page)).toContainText('+1')
  await page.goto(`/projects/${a.id}/prs`)
  await expect(selector(page)).not.toContainText('+1')
  await page.goto(`/projects/${a.id}/features/${tickets.a.id}`)
  await expect(selector(page)).not.toContainText('+1')
})

test('Settings and Connect an agent go back to the combined page', async ({ page, project, human }) => {
  const { a, pair } = await three(human, project)
  for (const to of ['/settings', '/agents']) {
    await page.goto(`/projects/${pair}/roadmap`)
    await expectSidebar(page)
    await page.getByRole('banner').locator(`a[href="${to}"]`).click()
    await expect(selector(page)).toContainText(`${a.name}+1`)
    await page.getByRole('link', { name: 'Back to Roadmap' }).click()
    await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/roadmap`)
  }
})

// --- the board ---

/** The board scrolled so that In progress is the first column in view, with the ones after it. */
const fromInProgress = (page: Page) =>
  page
    .locator('[data-scroll-restoration-id^="features.board."]')
    .first()
    .evaluate((el) => {
      const first = el.querySelector('[data-column="active:in progress"]')!.parentElement!
      el.scrollLeft += first.getBoundingClientRect().left - el.getBoundingClientRect().left
    })

/** Takes hold of a card and holds it over a column, without letting go. */
async function hold(page: Page, card: Locator, over: Locator) {
  await card.getByRole('link').hover()
  const to = (await over.boundingBox())!
  await page.mouse.down()
  const [x, y] = [to.x + 40, to.y + Math.min(to.height - 8, 60)]
  await page.mouse.move(x, y, { steps: 8 })
  await expect(card.getByRole('link')).toHaveClass(/opacity-40/)
  await page.mouse.move(x, y, { steps: 2 })
}

test("the board merges columns, a drop takes the project's own stage, and a column it lacks refuses", async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  type Stage = { id: number; key: string; name: string; kind: string }
  // The same name in another casing under another key, and a stage only B has.
  const mine = await ok<Stage>(
    human.post(`/api/projects/${a.id}/stages`, { data: { name: 'Checking', kind: 'active' } }),
  )
  const spare = await ok<Stage>(
    human.post(`/api/projects/${b.id}/stages`, { data: { name: 'Checked', kind: 'active' } }),
  )
  await ok(human.patch(`/api/projects/${b.id}/stages/${spare.id}`, { data: { name: 'CHECKING' } }))
  await ok(human.post(`/api/projects/${b.id}/stages`, { data: { name: 'Only B', kind: 'active' } }))
  expect(mine.key).not.toBe(spare.key)

  await page.setViewportSize({ width: 2600, height: 900 })
  await page.goto(`/projects/${pair}/features?view=board`)
  const column = (name: string) => page.locator(`[data-column="active:${name}"]`)
  const card = (id: number) => page.locator(`[data-card="${id}"]`)
  await expect(column('checking')).toHaveCount(1)
  await expect(column('in progress').locator('[data-card]')).toHaveCount(2)
  await expect(card(tickets.b.id).getByTestId('row-project')).toHaveText(b.name)

  // B's own stage of the column, not A's.
  await fromInProgress(page)
  await hold(page, card(tickets.b.id), column('checking'))
  await page.mouse.up()
  await expect(column('checking').locator(`[data-card="${tickets.b.id}"]`)).toBeVisible()
  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${tickets.b.id}`))).status)
    .toBe(spare.key)

  // A has no "Only B": the column says so while the card is held, and does not take it.
  const patches: string[] = []
  page.on('request', (r) => r.method() === 'PATCH' && patches.push(r.url()))
  await hold(page, card(tickets.a.id), column('only b'))
  const refusing = page.locator('[data-refuses]').filter({ has: column('only b') })
  await expect(refusing).toHaveCount(1)
  await expect(refusing.getByLabel('Its project has no such stage')).toBeVisible()
  await expect(page.locator('[data-refuses]').filter({ has: column('checking') })).toHaveCount(0)
  await page.mouse.up()
  await expect(page.locator('[data-refuses]')).toHaveCount(0)
  await expect(column('in progress').locator(`[data-card="${tickets.a.id}"]`)).toBeVisible()
  expect(patches).toEqual([])
})

test('archive all of a merged column archives what it counted, each in its project', async ({
  page,
  project,
  human,
}) => {
  const { a, b, c, pair } = await three(human, project)
  const done = await Promise.all(
    [a, b, c].map((p) => newTicket(human, p.id, `Done in ${p.name}`, { status: 'done' })),
  )
  await page.setViewportSize({ width: 2600, height: 900 })
  await page.goto(`/projects/${pair}/features?view=board`)
  const column = page
    .locator('div')
    .filter({ has: page.locator('> [data-column="done:done"]') })
    .last()
  await column.getByRole('button', { name: 'Archive all' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('2')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.locator('[data-column="done:done"] [data-card]')).toHaveCount(0)
  const archived = async (id: number) => (await ok<TicketFull>(human.get(`/api/tickets/${id}`))).archivedAt
  expect(await archived(done[0]!.id)).not.toBeNull()
  expect(await archived(done[1]!.id)).not.toBeNull()
  expect(await archived(done[2]!.id)).toBeNull()
})

test('a send-back over several projects still asks why, and a place is one among its own project', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  const review = await newTicket(human, b.id, 'In review of B', { status: 'review' })
  const second = await newTicket(human, a.id, 'Second of A')
  await page.setViewportSize({ width: 2600, height: 900 })
  await page.goto(`/projects/${pair}/features?view=board`)
  const column = page.locator('[data-column="active:in progress"]')
  const order = () =>
    column
      .locator('[data-card]')
      .evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.card)))
  await expect(column.locator('[data-card]')).toHaveCount(3)
  // A's first ticket goes above A's second: placed among A's two, and shown so after the list is read again.
  const place = page.waitForRequest(
    (r) => r.method() === 'PATCH' && r.url().endsWith(`/tickets/${tickets.a.id}`),
  )
  const target = page.locator(`[data-card="${second.id}"]`)
  await page.locator(`[data-card="${tickets.a.id}"]`).getByRole('link').hover()
  const to = (await target.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 6, { steps: 8 })
  await expect(page.locator(`[data-card="${tickets.a.id}"]`).getByRole('link')).toHaveClass(/opacity-40/)
  await page.mouse.move(to.x + 62, to.y + 6, { steps: 2 })
  await expect(page.locator('[data-drop-indicator]')).toBeVisible()
  await page.mouse.up()
  expect((await place).postDataJSON()).toEqual({
    position: 1,
    beside: { ticketId: second.id, side: 'above' },
  })
  const above = async () => {
    const shown = await order()
    return shown.indexOf(tickets.a.id) < shown.indexOf(second.id)
  }
  await expect.poll(above).toBe(true)
  await page.reload()
  await expect(column.locator('[data-card]')).toHaveCount(3)
  expect(await above()).toBe(true)

  await fromInProgress(page)
  await hold(page, page.locator(`[data-card="${review.id}"]`), column)
  await page.mouse.up()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  expect((await ok<TicketFull>(human.get(`/api/tickets/${review.id}`))).status).toBe('review')
})

test('what a page remembers does not cross between a project and several', async ({
  page,
  project,
  human,
}) => {
  const { a, pair } = await three(human, project)
  await page.goto(`/projects/${a.id}/features`)
  await page.getByRole('tab', { name: 'List' }).click()
  await expect(page).toHaveURL(/view=list/)
  await page.goto(`/projects/${pair}/features`)
  await expect(page.locator('[data-view="board"]')).toBeVisible()
  await page.goto(`/projects/${pair}/prs`)
  await page.getByRole('tab', { name: /All PRs/ }).click()
  await expect(page).toHaveURL(/filter=all/)
  await page.goto(`/projects/${a.id}/prs`)
  await expect(page.getByRole('tab', { name: /To review/ })).toHaveAttribute('aria-selected', 'true')
  await page.goto(`/projects/${pair}/prs`)
  await expect(page.getByRole('tab', { name: /All PRs/ })).toHaveAttribute('aria-selected', 'true')
})

// --- pages, projects and requests ---

test('a page one project hides shows the others and names it; hidden in all it is not in the menu', async ({
  page,
  project,
  human,
}) => {
  const { a, b, tickets, pair } = await three(human, project)
  await hide(human, b, 'nav.roadmap', 'nav.gallery')
  await hide(human, a, 'nav.gallery')
  await page.goto(`/projects/${pair}/roadmap`)
  await expect(main(page).getByText(tickets.a.title)).toBeVisible()
  await expect(main(page).getByText(tickets.b.title)).toHaveCount(0)
  await expectTooltip(
    page.getByRole('button', { name: 'Projects left out' }),
    `This page is hidden in the menu of: ${b.name}`,
  )
  await expect(sidebar(page).getByRole('link', { name: 'Gallery', exact: true })).toHaveCount(0)
  // A link still opens it, with all of them.
  await page.goto(`/projects/${pair}/gallery`)
  await expect(page.getByRole('heading', { level: 1, name: 'Gallery' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Projects left out' })).toHaveCount(0)
  // Picking only the one that hides the page gives way to its Overview.
  await page.goto(`/projects/${a.id}/roadmap`)
  await selector(page).click()
  await page.getByRole('button', { name: new RegExp(`^${b.name}`) }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${b.id}`)
})

test('New ticket asks for the project, keeps the draft when it changes, and is made there', async ({
  page,
  project,
  human,
}) => {
  const { a, b, pair } = await three(human, project)
  await page.goto(`/projects/${pair}/features?view=list`)
  const dialog = page.getByRole('dialog', { name: 'New ticket' })
  const open = () => page.getByRole('button', { name: 'New ticket' }).click()
  await open()
  const field = dialog.getByRole('combobox', { name: 'Project' })
  await expect(field).toContainText(a.name)
  await dialog.getByLabel('Title').fill('Made in B')
  await dialog.getByRole('textbox', { name: 'Initial tasks' }).fill('A task typed')
  await field.click()
  await page.getByRole('option', { name: b.name }).click()
  await expect(field).toContainText(b.name)
  await expect(dialog.getByLabel('Title')).toHaveValue('Made in B')
  await expect(dialog.getByRole('textbox', { name: 'Initial tasks' })).toHaveValue('A task typed')
  // Left for another page, the draft is for the same project when it is taken up again.
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await sidebar(page).getByRole('link', { name: 'Roadmap' }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${pair}/roadmap`)
  await page.goBack()
  await open()
  await expect(dialog.getByLabel('Title')).toHaveValue('Made in B')
  await expect(field).toContainText(b.name)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  // The combined list has it without a reload, in its project.
  const row = main(page).getByRole('listitem').filter({ hasText: 'Made in B' })
  await expect(row.getByTestId('row-project')).toHaveText(b.name, { timeout: 5_000 })
  const made = await ok<{ title: string }[]>(human.get(`/api/projects/${b.id}/tickets`))
  expect(made.map((t) => t.title)).toContain('Made in B')
  // The next one opens on the project of the last.
  await open()
  await expect(field).toContainText(b.name)
})

test('a project deleted while it is picked leaves the list', async ({ page, project, human }) => {
  const { a, b, c, tickets } = await three(human, project)
  await page.goto(`/projects/${a.id},${b.id},${c.id}/features?view=list`)
  await expect(main(page).getByText(tickets.c.title)).toBeVisible()
  await selector(page).click()
  await page.getByRole('button', { name: 'Manage projects…' }).click()
  await page.getByRole('button', { name: `Delete ${c.name}`, exact: true }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id},${b.id}/features`)
  await page.keyboard.press('Escape')
  await expect(main(page).getByText(tickets.c.title)).toHaveCount(0)
  await expect(main(page).getByText(tickets.a.title)).toBeVisible()
})

test('a link to projects one of which is gone goes on as the ones left', async ({ page, project, human }) => {
  const { a, b, c } = await three(human, project)
  await ok(human.delete(`/api/projects/${c.id}`))
  await page.goto(`/projects/${a.id},${b.id},${c.id}/roadmap`)
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id},${b.id}/roadmap`)
  await ok(human.delete(`/api/projects/${b.id}`))
  await page.goto(`/projects/${a.id},${b.id}/features`)
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id}/features`)
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${a.id}$`))
})

const LISTS: [string, RegExp, number?][] = [
  ['prs', /^\/api\/projects\/[^/]+\/prs/],
  ['features?view=board', /^\/api\/projects\/[^/]+\/tickets/],
  ['features?view=list', /^\/api\/projects\/[^/]+\/tickets/],
  ['features?view=archived', /^\/api\/projects\/[^/]+\/tickets/],
  ['roadmap', /\/roadmap/],
  ['previews', /\/previews/],
  ['gallery', /\/gallery/],
  ['daily', /^\/api\/daily/],
  // The rows at once, then what is merged.
  ['cleanup', /\/cleanup/, 2],
  ['agents', /^\/api\/projects\/[^/]+\?page=/],
  ['workflow', /^\/api\/projects\/[^/]+\?page=/],
  ['instructions', /^\/api\/projects\/[^/]+\?page=/],
  ['', /^\/api\/summary/],
]

for (const [path, list, times = 1] of LISTS)
  test(`a combined page makes one list request, and none per project: ${path || 'Overview'}`, async ({
    page,
    project,
    human,
  }) => {
    const { a, b, pair } = await three(human, project)
    const asked: string[] = []
    page.on('request', (r) => {
      const url = new URL(r.url())
      if (url.pathname.startsWith('/api/')) asked.push(url.pathname + url.search)
    })
    await page.goto(`/projects/${pair}/${path}`)
    await expectSidebar(page)
    await page.waitForLoadState('networkidle')
    const read = asked.filter((u) => list.test(u))
    // A queue still being read from GitHub is read again, by design.
    if (path === 'prs') expect(new Set(read).size).toBe(1)
    else expect(read).toHaveLength(times)
    const own = [a, b].map((p) => `/api/projects/${p.id}`)
    expect(
      asked.filter((u) => own.some((o) => u === o || (/^[/?]/.test(u.slice(o.length)) && u.startsWith(o)))),
    ).toEqual([])
  })

test('cleanup shows the rows at once, and nothing to delete until what is merged is known', async ({
  page,
  project,
  human,
}) => {
  const { a, pair } = await three(human, project)
  // A closed ticket with a registered folder is a leftover.
  const t = await newTicket(human, a.id, 'Closed with a workspace', { status: 'done' })
  await ok(
    human.post(`/api/tickets/${t.id}/workspaces`, {
      data: { name: 'wt', branch: '', path: '/tmp/none-such' },
    }),
  )
  let answer!: () => void
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(
    (url) =>
      url.pathname.endsWith('/cleanup') && !url.searchParams.has('reach') && url.pathname.includes('/api/'),
    async (route) => {
      await held
      await route.continue()
    },
  )
  await page.goto(`/projects/${pair}/cleanup`)
  await expect(page.getByRole('link', { name: t.title }).first()).toBeVisible()
  await expect(page.getByText('Working out what is merged')).toBeVisible()
  await expect(main(page).getByRole('button', { name: /^(Delete|Remove)/ })).toHaveCount(0)
  answer()
  await expect(page.getByText('Working out what is merged')).toHaveCount(0)
  await expect(page.getByRole('link', { name: t.title }).first()).toBeVisible()
  await expect(main(page).getByRole('button', { name: `Delete what #${t.id} left` })).toBeEnabled()
  // The row names its project, and nothing deletes in several at once.
  await expect(main(page).getByRole('listitem').getByTestId('row-project')).toHaveText(a.name)
  await expect(main(page).getByRole('button', { name: /^Delete all/ })).toHaveCount(0)
})

test('a project that could not be read is named, and the others show', async ({ page, project, human }) => {
  const { a, b, pair } = await three(human, project)
  pr(a, 'Still here')
  await page.route(
    (url) => url.pathname === `/api/projects/${pair}/prs`,
    async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      await route.fulfill({
        response: res,
        json: { ...body, refreshing: [], errors: [{ projectId: b.id, project: b.name, error: 'no token' }] },
      })
    },
  )
  await page.goto(`/projects/${pair}/prs`)
  await expect(main(page).getByRole('alert')).toHaveText(`Could not read ${b.name}: no token`)
  await expect(main(page).getByText('Still here')).toBeVisible()
})

test('the PR queue is read again while GitHub is still being read', async ({ page, project, human }) => {
  const { a, pair } = await three(human, project)
  let reads = 0
  await page.route(
    (url) => url.pathname === `/api/projects/${pair}/prs`,
    async (route) => {
      const res = await route.fetch()
      reads++
      await route.fulfill({
        response: res,
        json: { ...(await res.json()), refreshing: reads < 2 ? [a.id] : [] },
      })
    },
  )
  await page.goto(`/projects/${pair}/prs`)
  const refresh = main(page).getByRole('button', { name: 'Refresh' })
  await expect(refresh).toHaveAttribute('aria-busy', 'true')
  await expect(refresh).not.toHaveAttribute('aria-busy', 'true', { timeout: 10_000 })
  expect(reads).toBe(2)
})

test('the bell follows every picked project and says whose each alert is', async ({
  page,
  project,
  human,
}) => {
  const { b, c, pair } = await three(human, project)
  for (const p of [b, c])
    await ok(human.post('/api/test/alerts', { data: { projectId: p.id, title: `Alert of ${p.name}` } }))
  await page.goto(`/projects/${pair}`)
  await page.getByRole('button', { name: 'Notifications' }).click()
  const item = page.getByRole('listitem').filter({ hasText: `Alert of ${b.name}` })
  await expect(item.getByTestId('row-project')).toHaveText(b.name)
  await expect(page.getByText(`Alert of ${c.name}`)).toHaveCount(0)
})

// --- keyboard, phone, themes ---

test('keyboard alone: open, search, tick, untick, Escape, and the focus back on the button', async ({
  page,
  project,
  human,
}) => {
  const { a, b } = await three(human, project)
  const more = await Promise.all(
    Array.from({ length: 6 }, (_, i) => seedProject(human, `Z${i} ${project.id}`)),
  )
  await page.goto(`/projects/${a.id}/roadmap`)
  await expectSidebar(page)
  await selector(page).focus()
  await page.keyboard.press('Enter')
  const search = page.getByRole('searchbox', { name: 'Search projects' })
  await expect(search).toBeFocused()
  await page.keyboard.type(b.name)
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: new RegExp(`^${b.name}`) })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(box(page, b.name)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(box(page, b.name)).toBeChecked()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id},${b.id}/roadmap`)
  await page.keyboard.press('Space')
  await expect(box(page, b.name)).not.toBeChecked()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${a.id}/roadmap`)
  await page.keyboard.press('Escape')
  await expect(selector(page)).toBeFocused()
  await Promise.all(more.map((p) => ok(human.delete(`/api/projects/${p.id}`))))
})

test('keyboard alone: All projects, and the focus back on the button', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/roadmap`)
  await expectSidebar(page)
  await selector(page).focus()
  await page.keyboard.press('Enter')
  // The focus starts on the search, which a board of 8 projects or more has (other tests' are on this one
  // too), one step above All projects; with fewer it starts on All projects itself.
  const all = page.getByRole('button', { name: 'All projects', exact: true })
  const search = page.getByRole('searchbox', { name: 'Search projects' })
  await expect(all.or(search).and(page.locator(':focus'))).toBeVisible()
  if (await search.isVisible()) await page.keyboard.press('ArrowDown')
  await expect(all).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => pathOf(page)).toBe('/projects/all/roadmap')
  await expect(selector(page)).toBeFocused()
})

/** Every combined page and view, with the page the phone's picker says it is. */
const PHONE = [
  ...PAGES.map(([name, path]) => [name, path, name] as const),
  ['List', '/features?view=list', 'Ongoing features'],
  ['Archived', '/features?view=archived', 'Ongoing features'],
  ['Home', null, 'Overview'],
] as const
for (const [name, path, picker] of PHONE)
  test(`at 390 px, light and dark, ${name} of several projects does not scroll sideways`, async ({
    page,
    project,
    human,
  }) => {
    const { a, b, pair } = await three(human, project)
    pr(a, `A pull request with a long title ${'word '.repeat(20)}`)
    await ok(human.patch(`/api/projects/${b.id}`, { data: { name: `B ${project.id} ${'long'.repeat(20)}` } }))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path === null ? `/?project=${pair}` : `/projects/${pair}${path}`)
    await expect(main(page).getByRole('combobox', { name: 'Project page' })).toContainText(picker)
    await page.waitForLoadState('networkidle')
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await noSideways(page, `${name}, ${colorScheme}`)
    }
  })

for (const width of [390, 360])
  test(`at ${width} px, with the test mode badge, the selector says what is picked`, async ({
    page,
    project,
    human,
  }) => {
    const { a, b, c, pair } = await three(human, project)
    await ok(human.patch(`/api/projects/${a.id}`, { data: { name: `A ${'long name '.repeat(8)}` } }))
    await page.setViewportSize({ width, height: 844 })
    const label = selector(page).locator('span.truncate')
    for (const [picked, more] of [
      [`${a.id}`, 0],
      [pair, 1],
      [`${a.id},${b.id},${c.id}`, 2],
    ] as const) {
      await page.goto(`/projects/${picked}/roadmap`)
      await expect(page.getByRole('banner').getByText('Test mode')).toBeVisible()
      await expect(label).toContainText('A long name')
      if (more) await expect(selector(page).getByText(`+${more}`)).toBeVisible()
      // Enough of the name to tell it by: some six letters.
      await expect.poll(async () => (await label.boundingBox())!.width).toBeGreaterThanOrEqual(40)
      await noSideways(page, `${width} px, ${picked}`)
    }
  })

test('at 390 px the selector has room for a finger', async ({ page, project, human }) => {
  const { a, pair } = await three(human, project)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/projects/${pair}/roadmap`)
  await selector(page).click()
  // Measured once the list has opened: it grows out of its button.
  const name = page.getByRole('button', { name: new RegExp(`^${a.name}`) })
  await expect.poll(async () => (await name.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // The box's own hit area reaches past its 16 px: a tap 20 px off its middle still ticks it.
  const at = (await box(page, a.name).boundingBox())!
  await page.mouse.click(at.x + at.width / 2 + 20, at.y + at.height / 2)
  await expect(box(page, a.name)).not.toBeChecked()
  await noSideways(page, 'the open list')
})

test('one project picked asks for what it did, and an old remembered value is read', async ({
  page,
  project,
  human,
}) => {
  await three(human, project)
  // As the version before several could be picked kept it.
  await page.addInitScript((id) => {
    if (!localStorage.getItem('current-project')) localStorage.setItem('current-project', id)
  }, String(project.id))
  await page.goto('/')
  await expect(page).toHaveURL(new RegExp(`/\\?project=${project.id}$`))
  await expectSidebar(page)
  const asked: string[] = []
  page.on('request', (r) => asked.push(new URL(r.url()).pathname))
  await sidebar(page).getByRole('link', { name: 'Ongoing features' }).click()
  await expect.poll(() => pathOf(page)).toBe(`/projects/${project.id}/features`)
  await expect(main(page).getByText(`Work of A ${project.id}`)).toBeVisible()
  expect(asked.filter((p) => /^\/api\/projects\/(all|\d+,)/.test(p))).toEqual([])
  expect(asked).toContain(`/api/projects/${project.id}/tickets`)
  await expect(page.getByTestId('row-project')).toHaveCount(0)
})
