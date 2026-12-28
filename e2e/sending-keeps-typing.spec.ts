import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * The send is held back until the test lets it go, so what is typed meanwhile is typed while it is on its way,
 * however slowly the machine types. Returns the function that lets the held sends go.
 */
const holdSends = async (page: Page, pattern: RegExp) => {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  await page.route(pattern, async (route) => {
    if (route.request().method() === 'POST') await gate
    await route.continue()
  })
  return release
}

test('what is typed while a post is sent stays in the post box', async ({ page, project, api, human }) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Typing while sending' })
  const release = await holdSends(page, new RegExp(`/api/tickets/${t.id}/updates$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  await box.pressSequentially('First post')
  await box.press('ControlOrMeta+Enter')
  // Typed while the post is on its way.
  await box.pressSequentially(' and then more')
  release()

  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).updates.map((u) => u.body))
    .toContain('First post')
  await expect(box).toHaveText('and then more')
})

test('what is typed while a phase is added stays in the phase field', async ({
  page,
  project,
  api,
  human,
}) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Phases while adding' })
  const release = await holdSends(page, new RegExp(`/api/tickets/${t.id}/tasks$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const field = page.getByRole('region', { name: 'Tasks' }).getByPlaceholder(/^Add a phase/)
  await field.click()
  await field.pressSequentially('phase one')
  await field.press('Enter')
  await field.pressSequentially(' and then')
  release()

  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).tasks.map((x) => x.text))
    .toContain('phase one')
  await expect(field).toHaveValue('and then')
})

test('what is typed while a reply is sent stays in the reply box', async ({ page, project, api, human }) => {
  test.setTimeout(240_000)
  const t = await api.ticket({ title: 'Replies while sending' })
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'A question for the reply', progress: false },
    }),
  )
  const release = await holdSends(page, /\/api\/comments$/)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.locator('article').filter({ hasText: 'A question for the reply' })
  const reply = card.getByRole('textbox', { name: 'Reply' })
  await card.getByRole('button', { name: 'reply', exact: true }).first().click()
  await reply.click()
  await reply.pressSequentially('The answer')
  await reply.press('ControlOrMeta+Enter')
  await reply.pressSequentially(' and more')
  release()

  await expect(card.getByText('The answer', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(reply).toHaveText('and more')
})
