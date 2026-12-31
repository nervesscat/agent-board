import { expect, test } from './fixtures'

test('every list to pick from says what it is, not only what is picked', async ({ page, api, project }) => {
  const t = await api.ticket({ title: 'Named', status: 'in_progress' })
  const pages = [
    `/projects/${project.id}/features?view=list`,
    `/projects/${project.id}/features/${t.id}`,
    `/projects/${project.id}/previews`,
    `/projects/${project.id}/gallery`,
    `/settings?tab=project&project=${project.id}`,
  ]
  for (const url of pages) {
    await page.goto(url)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('main').getByRole('combobox').first()).toBeVisible()
    // Asked again for a moment: a list has its own id, which its label points at, a moment after it is drawn.
    await expect
      .poll(() =>
        page.locator('button[role="combobox"]').evaluateAll(
          (all, url) =>
            all
              .filter((el) => {
                const labels = [...((el as HTMLButtonElement).labels ?? [])]
                return !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !labels.length
              })
              .map((el) => `${url}: ${el.textContent}`),
          url,
        ),
      )
      .toEqual([])
  }
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('In progress')
})
