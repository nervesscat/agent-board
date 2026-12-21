import type { Page } from '@playwright/test'

import { expect, seedProject, test } from './fixtures'

/** The Roadmap of a project, at the plain address or with a choice in its query. */
const roadmapOf = (projectId: number, query = '') => `/projects/${projectId}/roadmap${query}`

const filterButton = (page: Page) => page.getByRole('button', { name: 'Filter tickets' })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Filters' })
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search tickets' })
/** A ticket's section on the Roadmap, by its number and title (as the section is named). */
const ticket = (page: Page, id: number, title: string) =>
  page.getByRole('region', { name: `#${id} ${title}` })

/** The choice this browser remembers for the project, as stored (null: none). */
const stored = (page: Page, projectId: number) =>
  page.evaluate((key) => localStorage.getItem(key), `roadmap.filters.${projectId}`)

/** Three tickets on the Roadmap: two being worked, one in review. */
async function seed(api: {
  ticket: (i: { title: string; status?: string; tags?: string[] }) => Promise<{ id: number }>
}) {
  const feed = await api.ticket({ title: 'Import the feed', status: 'in_progress', tags: ['UI'] })
  const review = await api.ticket({ title: 'Feed review', status: 'review', tags: ['UI', 'Roadmap'] })
  const billing = await api.ticket({ title: 'Billing export', status: 'in_progress', tags: ['Billing'] })
  return { feed, review, billing }
}

test('a stage, a tag and a search narrow the rows, and the URL carries them', async ({
  page,
  project,
  api,
}) => {
  const { review, billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()

  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await expect(page).toHaveURL(/stage=review/)
  await panel(page).getByRole('checkbox', { name: 'UI', exact: true }).click()
  await expect(page).toHaveURL(/tag=UI/)
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)

  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()
  await expect(page.getByTestId('roadmap')).not.toContainText('Import the feed')
  await expect(page.getByTestId('roadmap')).not.toContainText('Billing export')
  await expect(page.getByText('Showing 1 of 3 tickets')).toBeVisible()
  await expect(page.getByText('Stage: In review')).toBeVisible()
})

test('Back from a ticket and a reload keep the filters and the search', async ({ page, project, api }) => {
  const { review } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)

  await page.getByRole('link', { name: /Feed review/ }).click()
  await expect(page).toHaveURL(/\/features\/\d+/)
  await page.goBack()
  await expect(page).toHaveURL(/stage=review/)
  await expect(page).toHaveURL(/q=feed/)
  await expect(search(page)).toHaveValue('feed')
  await expect(ticket(page, review.id, 'Feed review')).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(/stage=review/)
  await expect(search(page)).toHaveValue('feed')
  await expect(page.getByText('Showing 1 of 3 tickets')).toBeVisible()
})

test('a bare visit in a new page takes the stored choice, per project', async ({
  page,
  context,
  project,
  api,
  human,
}) => {
  await seed(api)
  const other = await seedProject(human, `${project.name} other`)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/stage=review/)

  const fresh = await context.newPage()
  await fresh.goto(roadmapOf(project.id))
  await expect(fresh).toHaveURL(/stage=review/)
  await expect(fresh.getByTestId('roadmap')).not.toContainText('Billing export')
  await expect(fresh.getByText('Showing 1 of 3 tickets')).toBeVisible()

  // Another project starts clean.
  await fresh.goto(roadmapOf(other.id))
  await expect(fresh).not.toHaveURL(/stage=/)
  await fresh.close()
})

test('Reset filters clears the URL, the search and the stored choice', async ({ page, project, api }) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await filterButton(page).click()
  await panel(page).getByRole('checkbox', { name: 'In review' }).click()
  await page.keyboard.press('Escape')
  await search(page).fill('feed')
  await expect(page).toHaveURL(/q=feed/)
  expect(await stored(page, project.id)).toContain('review')

  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page).not.toHaveURL(/stage=|q=/)
  expect(new URL(page.url()).search).toBe('')
  await expect(search(page)).toHaveValue('')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
  expect(await stored(page, project.id)).toBeNull()
})

test('a search that matches nothing says so, and Reset brings the tickets back', async ({
  page,
  project,
  api,
}) => {
  const { billing } = await seed(api)
  await page.goto(roadmapOf(project.id))
  await search(page).fill('no such ticket')
  await expect(page.getByText('No ticket matches these filters.')).toBeVisible()

  await page.locator('[data-slot="empty"]').getByRole('button', { name: 'Reset filters' }).click()
  await expect(search(page)).toHaveValue('')
  await expect(ticket(page, billing.id, 'Billing export')).toBeVisible()
})

test('the keyboard alone opens the panel, ticks a box, and Escape closes it with focus back on the button', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(roadmapOf(project.id))
  const button = filterButton(page)
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(panel(page)).toBeVisible()

  const inReview = panel(page).getByRole('checkbox', { name: 'In review' })
  await inReview.focus()
  await page.keyboard.press('Space')
  await expect(inReview).toBeChecked()
  await expect(page).toHaveURL(/stage=review/)

  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(button).toBeFocused()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('several chips wrap, and the page does not scroll sideways', async ({ page, project, api }) => {
    await seed(api)
    await page.goto(
      roadmapOf(
        project.id,
        '?stage=review,in_progress&tag=UI,Billing,Roadmap&who=-,enrique&complexity=mid,high&updated=7d&q=feed',
      ),
    )
    await expect(page.getByText(/Showing \d+ of 3 tickets/)).toBeVisible()
    await expect(page.getByText('Updated: Last 7 days')).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
