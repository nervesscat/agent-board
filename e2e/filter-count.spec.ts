import type { Page } from '@playwright/test'

import { expect, expectTooltip, ok, test } from './fixtures'

/**
 * The count beside the filters of Ongoing features: a ticket icon and the number, with the words
 * ("2 tickets") in its tooltip and for screen readers, in the Board and in the List.
 */

const count = (page: Page) => page.getByRole('status', { name: /tickets?$/ })

async function seed(api: {
  ticket: (i: { title: string; status?: string; tags?: string[] }) => Promise<unknown>
}) {
  await api.ticket({ title: 'Count one', status: 'todo', tags: ['Counted'] })
  await api.ticket({ title: 'Count two', status: 'in_progress', tags: ['Counted'] })
  await api.ticket({ title: 'Count none', status: 'todo' })
}

for (const view of ['board', 'list'] as const) {
  test(`the ${view} shows the tag's count as an icon and the number, its words in the tooltip`, async ({
    page,
    project,
    api,
  }) => {
    await seed(api)
    await page.goto(`/projects/${project.id}/features?view=${view}&tag=Counted`)
    const pill = count(page)
    await expect(pill).toHaveAccessibleName('2 tickets')
    // What is seen is the number alone: the words are only for screen readers and the tooltip.
    await expect(pill).toBeVisible()
    await expect(pill.getByText('2', { exact: true })).toBeVisible()
    const words = pill.getByText('2 tickets', { exact: true })
    await expect(words).toHaveClass(/\bsr-only\b/)
    expect(await words.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1)
    expect(await pill.locator('svg').getAttribute('aria-hidden')).toBe('true')
    await expectTooltip(pill, '2 tickets')
  })
}

test('a tag and a search that match nothing show 0, not an empty space', async ({ page, project, api }) => {
  await seed(api)
  await page.goto(`/projects/${project.id}/features?view=list&tag=Counted`)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('zzqxnomatch')
  const pill = count(page)
  await expect(pill).toHaveAccessibleName('0 tickets')
  await expect(pill).toBeVisible()
  await expect(pill.getByText('0', { exact: true })).toBeVisible()
})

test('a search or a state alone shows its count too, and the archive offers nothing to reset for them', async ({
  page,
  project,
  api,
}) => {
  await seed(api)
  await page.goto(`/projects/${project.id}/features?view=list`)
  await expect(count(page)).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Search tickets' }).fill('Count none')
  await expect(count(page)).toHaveAccessibleName('1 ticket')
  // The one in progress, with no agent on it.
  await page.goto(`/projects/${project.id}/features?view=board&state=nothing`)
  await expect(count(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toBeVisible()
  await page.getByRole('tab', { name: 'Archived', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
  await expect(count(page)).toHaveCount(0)
})

test('the number beside a state is what picking it leaves, on the List with the lanes', async ({
  page,
  project,
  human,
  api,
}) => {
  const parent = await api.ticket({ title: 'With a lane', status: 'in_progress' })
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Its lane', status: 'in_progress', parentId: parent.id },
    }),
  )
  for (const [view, left] of [
    ['board', '1'],
    ['list', '2'],
  ] as const) {
    await page.goto(`/projects/${project.id}/features?view=${view}`)
    await page.getByRole('button', { name: 'All states' }).click()
    const option = page.locator('label').filter({ hasText: 'Nothing open' })
    await expect(option).toHaveText(`Nothing open${left}`)
    await option.click()
    await expect(count(page)).toHaveAccessibleName(left === '1' ? '1 ticket' : '2 tickets')
    await page.evaluate(() => localStorage.clear())
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the count fits 390 px with the filters, without sideways scroll', async ({ page, project, api }) => {
    await seed(api)
    await page.goto(`/projects/${project.id}/features?view=list&tag=Counted`)
    const pill = count(page)
    await expect(pill).toHaveAccessibleName('2 tickets')
    const box = (await pill.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(await pill.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
    ).toBe(false)
  })
})
