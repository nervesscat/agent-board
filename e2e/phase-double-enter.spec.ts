import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** The phase added is held on its way until the test lets it go. */
const holdPhases = async (page: Page, id: number) => {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  await page.route(new RegExp(`/api/tickets/${id}/tasks$`), async (route) => {
    if (route.request().method() === 'POST') await gate
    await route.continue()
  })
  return release
}

test('pressing Enter twice in the add-a-phase field adds the phase once', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Phase pressed twice' })
  const release = await holdPhases(page, t.id)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const field = page.getByRole('region', { name: 'Tasks' }).getByPlaceholder(/^Add a phase/)
  await field.click()
  await field.pressSequentially('write the docs')
  // A second Enter before the board has answered the first.
  await field.press('Enter')
  await field.press('Enter')
  release()

  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).tasks.map((x) => x.text))
    .toContain('write the docs')
  // The field is cleared by the answer: a second add sent with the first has landed by now.
  await expect(field).toHaveValue('')
  const texts = (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).tasks.map((x) => x.text)
  expect(texts.filter((x) => x === 'write the docs')).toHaveLength(1)
})
