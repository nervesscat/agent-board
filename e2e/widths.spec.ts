import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'

/* The widths between a phone and a desktop, and titles that cannot be broken at a space. */

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('on a tablet the header of Ongoing features stays in the window, New ticket beside its name', async ({
  page,
  project,
  api,
}) => {
  await api.ticket({ title: 'Seen from the sofa', status: 'in_progress' })
  for (const width of [768, 820, 912, 1024]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`/projects/${project.id}/features`)
    await expect(page.getByText('Seen from the sofa')).toBeVisible()
    const button = (await page.getByRole('button', { name: 'New ticket' }).boundingBox())!
    expect(button.x + button.width, `${width}`).toBeLessThanOrEqual(width)
    expect(await sideways(page), `${width}`).toBe(0)
  }
})

test('a title that is one long word, an address, wraps on the ticket, the List and the archive', async ({
  page,
  project,
  api,
  human,
}) => {
  const title = `https://example.com/${'orders/'.repeat(22)}list`
  const t = await api.ticket({ title, status: 'done' })
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title)
    expect(await sideways(page), `ticket at ${width}`).toBe(0)
    await page.goto(`/projects/${project.id}/features?view=list`)
    await expect(page.getByRole('link', { name: new RegExp(`#${t.id}`) })).toBeVisible()
    expect(await sideways(page), `list at ${width}`).toBe(0)
  }
  expect((await human.post(`/api/tickets/${t.id}/archive`)).ok()).toBe(true)
  await page.goto(`/projects/${project.id}/features?view=archived`)
  await expect(page.getByRole('link', { name: new RegExp(`#${t.id}`) })).toBeVisible()
  expect(await sideways(page), 'archive').toBe(0)
})

test('on a phone the note of an answer has a line to itself, over the button', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Asked on a phone', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: { body: 'Which tea first?', options: [{ label: 'Green' }, { label: 'Black' }] },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('article').filter({ hasText: 'Which tea first?' })
  const note = (await card.getByRole('textbox', { name: 'Note for the agent' }).boundingBox())!
  const option = (await card.getByRole('radio', { name: 'Green' }).boundingBox())!
  const decide = (await card.getByRole('button', { name: 'Decide' }).boundingBox())!
  expect(Math.abs(note.width - option.width)).toBeLessThanOrEqual(1)
  expect(decide.y).toBeGreaterThanOrEqual(note.y + note.height)
  expect(Math.abs(decide.width - note.width)).toBeLessThanOrEqual(1)
})
