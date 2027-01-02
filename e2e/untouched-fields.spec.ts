import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** The board reads the ticket again every 10 s: wait past one read, so the page has the agent's change. */
const pastARead = () => new Promise((r) => setTimeout(r, 15_000))

const current = async (human: import('@playwright/test').APIRequestContext, id: number) =>
  ok<TicketFull>(human.get(`/api/tickets/${id}`))

/** Clicks away from the page's fields, so an open field closes. */
const clickAway = (page: Page) => page.locator('body').click({ position: { x: 2, y: 2 } })

test('opening the title and leaving it untouched keeps a title an agent set meanwhile', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Before' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('heading', { level: 1 }).getByText('Before').click()
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeVisible()

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { title: 'Renamed by agent' } }))
  await pastARead()
  await clickAway(page)

  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveCount(0)
  expect((await current(human, t.id)).title).toBe('Renamed by agent')
})

test('opening the tags and leaving them untouched keeps tags an agent set meanwhile', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Tagged', tags: ['UI'] })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('button', { name: /UI/ }).click()
  await expect(page.getByRole('textbox', { name: 'Tags, comma separated' })).toBeVisible()

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { tags: ['UI', 'Bug'] } }))
  await pastARead()
  await clickAway(page)

  await expect(page.getByRole('textbox', { name: 'Tags, comma separated' })).toHaveCount(0)
  expect((await current(human, t.id)).tags).toEqual(['UI', 'Bug'])
})

test('instructions opened and left untouched have nothing to save, and keep what an agent wrote meanwhile', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Untouched instructions', body: 'Old text' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const instructions = page.locator('#instructions')
  await instructions.getByText('Edit', { exact: true }).click()
  await expect(instructions.getByRole('textbox', { name: 'Instructions' })).toBeVisible()

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { body: 'New text by agent' } }))
  await pastARead()
  await expect(instructions.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await instructions.getByRole('button', { name: 'Cancel', exact: true }).click()

  await expect(instructions.getByRole('textbox', { name: 'Instructions' })).toHaveCount(0)
  expect((await current(human, t.id)).body).toBe('New text by agent')
})
