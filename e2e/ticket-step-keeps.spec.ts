import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** The step to the previous or the next ticket, in the ticket page's header. */
const step = (page: Page) => page.getByRole('link', { name: /^(Next|Previous) / })
const statusPicker = (page: Page, stage: string) =>
  // On the ticket shown: the one just left may still be on its way out.
  page.locator('[data-slot="select-trigger"]').filter({ hasText: stage, visible: true })
const tasks = (page: Page) => page.getByRole('region', { name: 'Tasks' })
const phaseField = (page: Page) => tasks(page).getByPlaceholder(/^Add a phase/)

test('the browser Back closes the send-back question on the ticket it was asked on', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const first = await api.ticket({ title: 'Back first', status: 'review' })
  await api.ticket({ title: 'Back second', status: 'review' })

  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(page.getByRole('heading', { name: /Back first/ })).toBeVisible({ timeout: 60_000 })
  await step(page).first().click()
  await expect(page.getByRole('heading', { name: /Back second/ })).toBeVisible({ timeout: 60_000 })
  // The question about the second ticket is left open; the browser's Back is pressed instead of Cancel.
  await statusPicker(page, 'In review').click()
  await page.getByRole('option', { name: 'In progress' }).click()
  const dialog = page.getByTestId('send-back-dialog')
  await expect(dialog).toBeVisible()
  // Back closes what is open on the page; the next one leaves the page.
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /Back second/ })).toBeVisible()
  await page.goBack()

  await expect(page.getByRole('heading', { name: /Back first/ })).toBeVisible({ timeout: 60_000 })
  await expect(dialog).toHaveCount(0)
  // Neither ticket was moved by the question.
  expect((await ok<TicketFull>(human.get(`/api/tickets/${first.id}`))).status).toBe('review')
})

test('a phase or a new lane typed on one ticket is not in the field of the ticket after it', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const first = await api.ticket({ title: 'Draft first', status: 'in_progress' })
  const second = await api.ticket({ title: 'Draft second', status: 'in_progress' })

  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(page.getByRole('heading', { name: /Draft first/ })).toBeVisible({ timeout: 60_000 })
  await step(page).first().click()
  await expect(page.getByRole('heading', { name: /Draft second/ })).toBeVisible({ timeout: 60_000 })
  // Typed in the phase field and in a New lane that is closed again, both on the second ticket.
  await phaseField(page).fill('only for Second')
  await page.getByRole('button', { name: 'New lane' }).first().click()
  await page.getByRole('dialog', { name: 'New lane' }).getByLabel('Title').fill('lane of Second')
  await page.keyboard.press('Escape')

  await step(page).first().click()
  await expect(page.getByRole('heading', { name: /Draft first/ })).toBeVisible({ timeout: 60_000 })
  await expect(phaseField(page)).toHaveValue('')
  await page.getByRole('button', { name: 'New lane' }).first().click()
  await expect(page.getByRole('dialog', { name: 'New lane' }).getByLabel('Title')).toHaveValue('')
  await page.keyboard.press('Escape')

  // Enter in the field adds nothing to the first ticket.
  await phaseField(page).press('Enter')
  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${first.id}`))).tasks.map((x) => x.text))
    .not.toContain('only for Second')
  expect(
    (await ok<TicketFull>(human.get(`/api/tickets/${second.id}`))).tasks.map((x) => x.text),
  ).not.toContain('only for Second')
})
