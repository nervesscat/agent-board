import type { Page } from '@playwright/test'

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

test('a reply and the note of an answer are kept the same way', async ({ page, project, agent, api }) => {
  const t = await api.ticket({ title: 'Asked twice', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: { body: 'Which tea first?', options: [{ label: 'Green' }, { label: 'Black' }] },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('article').filter({ hasText: 'Which tea first?' })
  const note = card.getByRole('textbox', { name: 'Note for the agent' })
  await note.fill('Green, but in small packs')
  const replying = card.getByRole('button', { name: 'reply', exact: true })
  const reply = card.getByRole('textbox', { name: 'Reply' })
  await replying.click()
  await reply.click()
  await page.keyboard.type('I will ask the shop')

  // A new visit: the replies are closed again, and what was written is there as they open.
  await page.goto(`/projects/${project.id}/features/${t.id}?again=1`)
  await expect(note).toHaveValue('Green, but in small packs')
  await replying.click()
  await expect(reply).toHaveText('I will ask the shop')

  await card.getByRole('radio', { name: /Green/ }).click()
  await card.getByRole('button', { name: 'Decide' }).click()
  await expect(card).toContainText('decided by')
  await page.reload()
  await card.getByRole('button', { name: 'change', exact: true }).click()
  await expect(note).toHaveValue('')
})

test('a new ticket being written is there again after another page, can be started over, and that undone', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  const open = page.getByRole('button', { name: 'New ticket' })
  const dialog = page.getByRole('dialog')
  const title = dialog.getByLabel('Title')
  const instructions = dialog.getByRole('textbox', { name: 'Instructions' })
  await open.click()
  await expect(dialog.getByRole('button', { name: 'Start over' })).toHaveCount(0)
  await title.fill('Wrap a gift')
  await instructions.click()
  await page.keyboard.type('With a card, please.')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await roadmap(page).click()
  await expect(page).toHaveURL(/\/roadmap$/)
  await page.goto(`/projects/${project.id}/features`)
  await open.click()
  await expect(title).toHaveValue('Wrap a gift')
  await expect(instructions).toHaveText('With a card, please.')

  await dialog.getByRole('button', { name: 'Start over' }).click()
  await expect(title).toHaveValue('')
  await expect(title).toBeFocused()
  await expect(instructions).toHaveText('')
  await dialog.getByRole('button', { name: 'Undo' }).click()
  await expect(title).toHaveValue('Wrap a gift')
  await expect(instructions).toHaveText('With a card, please.')

  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('Wrap a gift').first()).toBeVisible()
  await page.reload()
  await open.click()
  await expect(title).toHaveValue('')
})
