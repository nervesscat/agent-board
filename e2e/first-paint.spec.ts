import type { APIRequestContext, Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'

/** The bar the stylesheet draws over the page until the app has it: its opacity, or null when there is none. */
const bar = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const drawn = getComputedStyle(main, '::before')
    return drawn.content === 'none' ? null : Number(drawn.opacity)
  })

test('a page whose app is still on its way shows a loading bar, and the bar moves nothing when it goes', async ({
  context,
  project,
}) => {
  // A page of its own: the tests' own one waits for the app in every goto.
  const page = await context.newPage()
  // The page the server drew is there; the scripts that fill it are held back, as on a slow line.
  let release = () => {}
  const held = new Promise<void>((go) => (release = go))
  await page.route(/\.js(\?.*)?$/, async (route) => {
    await held
    await route.continue().catch(() => {})
  })
  await page.goto(`/projects/${project.id}/agents`, { waitUntil: 'commit' })
  const heading = page.getByRole('heading', { level: 1, name: 'Team' })
  await expect(heading).toBeVisible()
  await expect.poll(() => bar(page)).toBeGreaterThan(0.5)
  // Where the heading stands in the page: a banner that comes with the app may push the whole page down.
  const place = () =>
    heading.evaluate((h) => h.getBoundingClientRect().top - h.closest('main')!.getBoundingClientRect().top)
  const before = await place()

  release()
  await expect(page.locator('html')).toHaveAttribute('data-ready', '')
  await expect.poll(() => bar(page)).toBeNull()
  expect(await place()).toBe(before)
})

test('the page the server sends does not start with what stands at its end', async ({
  page,
  browser,
  baseURL,
  project,
  human,
}) => {
  // A change of the instructions, for the history to have something to say.
  await ok(
    human.put(`/api/projects/${project.id}/instructions`, { data: { instructions: 'Run the checks.' } }),
  )
  // And a hand-off, for the send-backs to count: without one that part leaves the page as soon as it has been read.
  const handedOff = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Look at it', status: 'in_progress' },
    }),
  )
  await ok(human.patch(`/api/tickets/${handedOff.id}`, { data: { status: 'review' } }))
  const ends = [
    { path: 'agents', heading: 'Team', last: page.getByTestId('send-back-stats') },
    { path: 'instructions', heading: 'Instructions', last: page.locator('#instructions-history') },
  ]
  // As it arrives, before any script: its heading, and not the part that belongs under the list or the text.
  const bare = await browser.newContext({ javaScriptEnabled: false, baseURL })
  const sent = await bare.newPage()
  for (const { path, heading } of ends) {
    await sent.goto(`/projects/${project.id}/${path}`)
    await expect(sent.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible()
    await expect(sent.locator('main').getByText(/^(Send-backs by week|Instructions history)$/)).toBeHidden()
  }
  await bare.close()
  // Once the page is there, so is its end.
  for (const { path, last } of ends) {
    await page.goto(`/projects/${project.id}/${path}`)
    await expect(last).toBeVisible()
    // Still there once everything has been read, not only while it is on its way.
    await page.waitForLoadState('networkidle')
    await expect(last).toBeVisible()
  }
})

/** The pages the project's menu names, in order. */
const menu = (page: Page) => page.locator('aside nav').getByRole('link')
const PAGES = ['Overview', 'Ongoing tracks', 'Roadmap', 'Gallery', 'Team', 'Workflow', 'Daily', 'Folders']
const musicProject = (human: APIRequestContext) =>
  ok<{ id: number; name: string }>(
    human.post('/api/projects', { data: { name: `Winter EP ${Date.now()}`, kinds: ['music'] } }),
  )

test('the page the server sends has the menu and the name of its project, not of any other', async ({
  browser,
  baseURL,
  human,
  project,
}) => {
  const music = await musicProject(human)
  // A software project that hides two of its pages.
  await ok(
    human.patch(`/api/projects/${project.id}`, {
      data: {
        layout: [
          { id: 'nav.gallery', area: 'nav', hidden: true },
          { id: 'nav.cleanup', area: 'nav', hidden: true },
        ],
      },
    }),
  )
  const bare = await browser.newContext({ javaScriptEnabled: false, baseURL })
  const sent = await bare.newPage()

  await sent.goto(`/projects/${music.id}/features`)
  await expect(menu(sent)).toHaveText([...PAGES, 'Instructions'])
  await expect(sent.getByRole('heading', { level: 1 })).toHaveText('Ongoing tracks')
  await expect(sent.getByRole('button', { name: 'Project', exact: true })).toHaveText(music.name)

  await sent.goto(`/projects/${project.id}`)
  await expect(menu(sent).filter({ hasText: 'PR queue' })).toBeVisible()
  await expect(menu(sent).filter({ hasText: /^(Gallery|Cleanup|Folders)$/ })).toHaveCount(0)

  // One that is not there has none to show: the page still comes.
  await sent.goto('/projects/99999999')
  await expect(sent.getByRole('button', { name: 'Project', exact: true })).toHaveText('')
  await bare.close()
})

test('going to another project shows its own menu at once, before the project itself is read', async ({
  page,
  human,
  project,
}) => {
  const music = await musicProject(human)
  await page.goto(`/projects/${project.id}`)
  await expect(menu(page).filter({ hasText: 'PR queue' })).toBeVisible()
  let release = () => {}
  const held = new Promise<void>((go) => (release = go))
  await page.route(
    (url) => url.pathname === `/api/projects/${music.id}`,
    async (route) => {
      await held
      await route.continue().catch(() => {})
    },
  )
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: music.name }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${music.id}$`))
  await expect(menu(page)).toHaveText([...PAGES, 'Instructions'])
  release()
  await expect(menu(page)).toHaveText([...PAGES, 'Instructions'])
})
