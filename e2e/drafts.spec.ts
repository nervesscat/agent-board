import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

const roadmap = (page: Page) => page.getByRole('link', { name: 'Roadmap', exact: true }).first()

test('a post being written is there again after another page, the next ticket and a reload, until it is sent', async ({
  page,
  project,
  api,
}) => {
  const t = await api.ticket({ title: 'Answered in two sittings', status: 'in_progress' })
  const other = await api.ticket({ title: 'The next one', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const post = page.getByRole('textbox', { name: 'New post' })
  await post.click()
  await page.keyboard.type('Half a thought')

  await roadmap(page).click()
  await expect(page).toHaveURL(/\/roadmap$/)
  await page.goBack()
  await expect(post).toHaveText('Half a thought')

  // The draft is this ticket's, not the next one's.
  await page.goto(`/projects/${project.id}/features/${other.id}`)
  await expect(post).toHaveText('')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(post).toHaveText('Half a thought')

  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(post).toHaveText('')
  await page.reload()
  await expect(page.getByText('Half a thought')).toBeVisible()
  await expect(post).toHaveText('')
})

test('a reply and the note of an answer are kept the same way', async ({
  page,
  project,
  human,
  agent,
  api,
}) => {
  const t = await api.ticket({ title: 'Asked twice', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'Which tea first?', decision: [{ label: 'Green' }, { label: 'Black' }] },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('textbox', { name: 'A note for the agent' }).fill('Green, but in small packs')
  await page
    .getByRole('button', { name: /^Reply/ })
    .first()
    .click()
  const reply = page.getByRole('textbox', { name: 'Reply' })
  await reply.click()
  await page.keyboard.type('I will ask the shop')

  await page.reload()
  await expect(page.getByRole('textbox', { name: 'A note for the agent' })).toHaveValue(
    'Green, but in small packs',
  )
  await expect(async () => {
    if (!(await reply.isVisible()))
      await page
        .getByRole('button', { name: /^Reply/ })
        .first()
        .click()
    await expect(reply).toHaveText('I will ask the shop', { timeout: 1000 })
  }).toPass()

  await page.getByRole('radio', { name: /Green/ }).click()
  await page.getByRole('button', { name: 'Decide' }).click()
  await expect
    .poll(async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).updates[0]!.decidedOption)
    .toBe(0)
  await page.reload()
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'A note for the agent' })).toHaveValue('')
})
