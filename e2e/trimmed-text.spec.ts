import { expect, test } from './fixtures'

/**
 * Text that only said again what a heading, a label or a card already said was taken out (the Team,
 * Repositories and Previews headings, the Default look, the Getting started card). These checks keep the
 * forms and controls around it named for screen readers, and the sentences stay gone.
 */

test('the Team form names each field by its label', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/agents`)
  const nameField = page.getByRole('textbox', { name: 'Name', exact: true })
  const newAgent = page.getByRole('button', { name: 'New agent' })
  // The click can land before React has hydrated the page; retry it until the form opens. The button
  // is gone once the form is open, so a retry clicks only while it is still there.
  await expect(async () => {
    if (await newAgent.isVisible()) await newAgent.click()
    await expect(nameField).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 30000 })
  await page.getByRole('button', { name: 'Run report template', exact: true }).click()
  for (const name of ['Instructions', 'When to delegate', 'Run report template'])
    await expect(page.getByRole('textbox', { name, exact: true })).toBeVisible()
})

test('the Repositories heading stands alone, and its add button keeps its name', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/repositories`)
  await expect(page.getByRole('heading', { name: 'Repositories', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New repository', exact: true })).toBeVisible()
  await expect(page.getByText('Checkouts this project reads')).toHaveCount(0)
})

test('the Previews heading stands alone, with no sentence under it repeating it', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/previews`)
  await expect(page.getByRole('heading', { name: 'Previews', exact: true })).toBeVisible()
  await expect(page.getByText('Every preview, running or not')).toHaveCount(0)
})

test('the look picker is a named radio group, and the Default card is named by its look', async ({
  page,
}) => {
  await page.goto('/settings')
  const group = page.getByRole('radiogroup', { name: 'Look', exact: true })
  await expect(group).toBeVisible()
  await expect(group.getByRole('radio', { name: 'Default', exact: true })).toBeVisible()
  await expect(page.getByText('The board as it is by default.')).toHaveCount(0)
})

test('a card on the board leaves out a tag it has no room for, and cuts none', async ({
  page,
  project,
  api,
}) => {
  const tags = ['High', 'Accessibility', 'Catalogue', 'Performance', 'Translation']
  const t = await api.ticket({ title: 'Many tags', status: 'in_progress', tags })
  await page.goto(`/projects/${project.id}/features?view=board`)
  const card = page.locator(`[data-card="${t.id}"]`)
  await expect(card.getByText('High', { exact: true })).toBeVisible()
  const { row, chips } = await card.getByText('High', { exact: true }).evaluate((chip) => {
    const box = (el: Element) => {
      const { top, bottom, right } = el.getBoundingClientRect()
      return { top, bottom, right }
    }
    const parent = chip.parentElement!
    return { row: box(parent), chips: [...parent.children].map(box) }
  })
  expect(chips).toHaveLength(tags.length)
  const shown = chips.filter((c) => c.top < row.bottom)
  // Some fit and some do not; the ones that do are whole.
  expect(shown.length).toBeGreaterThan(0)
  expect(shown.length).toBeLessThan(tags.length)
  for (const c of shown) {
    expect(c.right).toBeLessThanOrEqual(row.right + 0.5)
    expect(c.bottom).toBeLessThanOrEqual(row.bottom + 0.5)
  }
})
