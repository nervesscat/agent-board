import type { Page } from '@playwright/test'

import { expect, okRetrying, seedProject, test } from './fixtures'

/**
 * Each project's board keeps its own place: the board's elements stay when only the project changes, so
 * neither the place it restores nor the one the router carries over may be the other project's.
 */

test.use({ viewport: { width: 1100, height: 800 } })

const scroller = (page: Page) => page.locator('[data-column="backlog"]').locator('xpath=../..')
const done = (page: Page) => page.locator('[data-column="done"]')

/** Where the board stands: sideways, and down its done column. */
const place = async (page: Page) => ({
  left: await scroller(page).evaluate((el) => el.scrollLeft),
  top: await done(page).evaluate((el) => el.scrollTop),
})

/** Scrolls the board there, and waits until it is remembered as that project's place. */
async function scrollBoard(page: Page, projectId: number, left: number, top: number) {
  await done(page).evaluate((el, y) => (el.scrollTop = y), top)
  await scroller(page).evaluate((el, x) => (el.scrollLeft = x), left)
  await page.waitForFunction(
    ([id, x, y]) => {
      const saved = JSON.parse(sessionStorage.getItem(`features.board.${id}`) ?? '{}')
      return saved.left === x && saved.columns?.done === y
    },
    [projectId, left, top],
  )
}

test("switching project shows each board at its own place, not at the other's", async ({
  page,
  human,
  project,
}) => {
  test.setTimeout(120_000)
  const other = await seedProject(human, `Other board ${project.id}`)
  try {
    const cards = new Map<number, number>()
    for (const p of [project, other])
      for (let i = 0; i < 15; i++) {
        const t = await okRetrying<{ id: number }>(() =>
          human.post(`/api/projects/${p.id}/tickets`, { data: { title: `Done ${i}`, status: 'done' } }),
        )
        cards.set(p.id, t.id)
      }
    const switchTo = async (p: { id: number; name: string }) => {
      await page.getByRole('button', { name: 'Project', exact: true }).click()
      await page.getByRole('button').filter({ hasText: p.name }).last().click()
      await expect(page).toHaveURL(new RegExp(`/projects/${p.id}/features`))
      await expect(page.locator(`[data-card="${cards.get(p.id)}"]`)).toBeAttached()
    }

    // Both boards looked at once, so that each switch from here on keeps the board on screen.
    await page.goto(`/projects/${other.id}/features`)
    await expect(page.locator(`[data-card="${cards.get(other.id)}"]`)).toBeAttached()
    await switchTo(project)
    await scrollBoard(page, project.id, 900, 240)

    // The other project's board was never scrolled: it opens at its start.
    await switchTo(other)
    await expect.poll(() => place(page)).toEqual({ left: 0, top: 0 })
    await scrollBoard(page, other.id, 300, 120)

    // And each comes back where it was left, every time.
    await switchTo(project)
    await expect.poll(() => place(page)).toEqual({ left: 900, top: 240 })
    await switchTo(other)
    await expect.poll(() => place(page)).toEqual({ left: 300, top: 120 })
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features`))
    await expect.poll(() => place(page)).toEqual({ left: 900, top: 240 })
  } finally {
    await human.delete(`/api/projects/${other.id}`)
  }
})
