import { expect, ok, section, test } from './fixtures'

/**
 * What a reader unfolds on a page is still unfolded when they come back to it (Back, a reload), so they are where they
 * were. A new visit starts folded.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

test('a list of the Overview unfolded on a phone is so after Back, with the reader at the entry they opened', async ({
  page,
  project,
  api,
}) => {
  for (let i = 1; i <= 9; i++) await api.ticket({ title: `Step ${i}`, status: 'in_progress' })
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'In progress')
  const entries = card.getByRole('listitem')
  await expect(entries).toHaveCount(3)
  await card.getByRole('button', { name: 'View all 9' }).click()
  await expect(entries).toHaveCount(9)
  const last = entries.last().getByRole('link').first()
  await last.scrollIntoViewIfNeeded()
  const name = await last.textContent()
  const at = await page.evaluate(() => window.scrollY)

  await last.click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Step')
  await page.goBack()
  await expect(card.getByRole('button', { name: 'Show fewer' })).toBeVisible()
  await expect(entries).toHaveCount(9)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(at)
  await expect(entries.last().getByRole('link').first()).toHaveText(name!)
  await expect(entries.last().getByRole('link').first()).toBeInViewport()
  await page.reload()
  await expect(entries).toHaveCount(9)

  // Another visit starts with the first three.
  await page.goto(`/projects/${project.id}/features`)
  await page.goto(`/projects/${project.id}`)
  await expect(entries).toHaveCount(3)
})

test('the instructions, the timeline and the stage history of a ticket stay unfolded after Back', async ({
  page,
  project,
  human,
  api,
}) => {
  const body = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the instructions.`).join('\n\n')
  const t = await api.ticket({ title: 'A long read', status: 'todo', body })
  // A move, so the timeline has a story to unfold.
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions', exact: true })
  await instructions.getByRole('button', { name: 'Show more' }).click()
  for (const name of ['Timeline', 'Stage history']) {
    const card = page.getByRole('region', { name, exact: true })
    await card.getByRole('button', { name: 'Show more' }).click()
    await expect(card.getByRole('button', { name: 'Show less' })).toBeVisible()
  }
  await page.getByRole('navigation', { name: 'Breadcrumb' }).first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/features(\?|$)/)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('A long read')
  // One of each: the instructions, the timeline and the stage history.
  await expect(page.getByRole('button', { name: 'Show less' })).toHaveCount(3)
  await expect(page.getByText('Paragraph 30 of the instructions.')).toBeVisible()
})

test('an agent of the Team and the report settings stay unfolded after Back', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post(`/api/projects/${project.id}/agents`, {
      data: { name: 'folder', instructions: 'Keeps its place.', delegation: '', reportTemplate: '' },
    }),
  )
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Held for it', assignee: 'folder' } }),
  )
  await page.goto(`/projects/${project.id}/agents`)
  const agent = page.getByRole('button', { name: 'folder', exact: true })
  await agent.click()
  await page.getByRole('link', { name: /Held for it/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Held for it')
  await page.goBack()
  await expect(agent).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('Keeps its place.')).toBeVisible()

  await page.goto(`/projects/${project.id}/daily`)
  const settings = page.getByRole('button', { name: /^Report settings/ })
  await settings.click()
  await page.reload()
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('group', { name: 'Prompt' })).toBeVisible()
})
