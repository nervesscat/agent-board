import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/**
 * The board opens where the reader left it: a phone keeps the one stage it picked, and a desktop
 * keeps its sideways position and each column's own top. Both are per tab, and both come back after
 * a ticket and after a reload.
 */

const pickStage = async (page: Page, name: string) => {
  await page.getByRole('combobox', { name: 'Stage' }).tap()
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).tap()
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the stage picked comes back after a ticket and after a reload', async ({ page, api, project }) => {
    await api.ticket({ title: 'Waiting in todo', status: 'todo' })
    const review = await api.ticket({ title: 'Looking at it', status: 'review' })
    await page.goto(`/projects/${project.id}/features`)
    // The board starts on the first stage with tickets (To do).
    await expect(page.locator('[data-column="todo"]')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('To do')

    await pickStage(page, 'In review')
    await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('In review')
    await expect(page.locator('[data-column="review"]')).toBeVisible()
    await expect(page.locator(`[data-card="${review.id}"]`)).toBeVisible()

    // Open the ticket from the picked stage, then come back.
    await page.locator(`[data-card="${review.id}"] a`).tap()
    await expect(page).toHaveURL(new RegExp(`/features/${review.id}$`))
    await page.goBack()
    await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('In review')
    await expect(page.locator('[data-column="review"]')).toBeVisible()
    await expect(page.locator('[data-column="todo"]')).toBeHidden()

    // And it is still there after a reload.
    await page.reload()
    await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('In review')
    await expect(page.locator('[data-column="review"]')).toBeVisible()
    await expect(page.locator('[data-column="todo"]')).toBeHidden()
  })

  test('with nothing picked it opens on the stage the work is in, not on the backlog', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'An idea for later', status: 'backlog' })
    await page.goto(`/projects/${project.id}/features`)
    const stage = page.getByRole('combobox', { name: 'Stage' })
    await expect(stage).toContainText('Backlog 1')
    const worked = await api.ticket({ title: 'Being built', status: 'in_progress' })
    await page.reload()
    await expect(stage).toContainText('In progress 1')
    await expect(page.locator(`[data-card="${worked.id}"]`)).toBeVisible()

    // The backlog picked by hand stays, work or not.
    await pickStage(page, 'Backlog')
    await page.reload()
    await expect(stage).toContainText('Backlog 1')
  })

  test('New ticket is beside the page’s name, and the stage is written once', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'Being built', status: 'in_progress' })
    await api.ticket({ title: 'Finished', status: 'done' })
    await page.goto(`/projects/${project.id}/features`)
    await expect(page.locator('[data-column="in_progress"]')).toBeVisible()
    const middle = async (role: 'heading' | 'button', name: string) => {
      const box = (await page.getByRole(role, { name, exact: true }).boundingBox())!
      return box.y + box.height / 2
    }
    expect(
      Math.abs((await middle('heading', 'Ongoing features')) - (await middle('button', 'New ticket'))),
    ).toBeLessThanOrEqual(2)
    // The picker says it, with its count: the column under it does not say it again.
    await expect(page.getByRole('combobox', { name: 'Stage' })).toContainText('In progress 1')
    await expect(page.getByRole('heading', { name: 'In progress', exact: true })).toBeHidden()
    // A finished column keeps its Archive all.
    await pickStage(page, 'Done')
    await expect(page.getByRole('button', { name: 'Archive all' })).toBeVisible()
  })
})

test.describe('desktop', () => {
  test.use({ viewport: { width: 1400, height: 900 } })

  test('the cards of every column start on one line, Archive all or not', async ({ page, api, project }) => {
    for (const status of ['todo', 'review', 'done']) await api.ticket({ title: `In ${status}`, status })
    await page.goto(`/projects/${project.id}/features`)
    await expect(page.getByRole('button', { name: 'Archive all' })).toBeVisible()
    const tops = await page
      .locator('[data-column]')
      .evaluateAll((columns) => columns.map((c) => c.getBoundingClientRect().top))
    expect(new Set(tops).size).toBe(1)
  })

  test('its sideways position and a column top come back after a ticket', async ({ page, api, project }) => {
    await api.ticket({ title: 'Waiting in todo', status: 'todo' })
    const review = await api.ticket({ title: 'Looking at it', status: 'review' })
    for (let i = 0; i < 25; i++) await api.ticket({ title: `Done ${i}`, status: 'done' })

    await page.goto(`/projects/${project.id}/features`)
    const scroller = page.locator('[data-column="backlog"]').locator('xpath=../..')
    const done = page.locator('[data-column="done"]')
    // Sideways to the review stage, and down the done column: where the reader was.
    await scroller.evaluate((el) => {
      el.scrollLeft = 900
    })
    await done.evaluate((el) => {
      el.scrollTop = 240
    })
    await page.waitForFunction((id) => {
      const raw = sessionStorage.getItem(`features.board.${id}`)
      if (!raw) return false
      const saved = JSON.parse(raw) as { left?: number; columns?: Record<string, number> }
      return saved.left === 900 && saved.columns?.done === 240
    }, project.id)
    const card = page.locator(`[data-card="${review.id}"] a`)
    await expect(card).toBeInViewport()
    await card.click()
    await expect(page).toHaveURL(new RegExp(`/features/${review.id}$`))

    await page.goBack()
    await expect(page.locator('[data-column="review"]')).toBeVisible()
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(900)
    expect(await done.evaluate((el) => el.scrollTop)).toBe(240)
  })
})
