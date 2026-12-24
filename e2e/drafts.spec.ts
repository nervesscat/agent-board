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
  await page.goBack()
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
  await open.click()
  await expect(title).toHaveValue('')
})

test('changed instructions of a ticket are not thrown away by Escape, a link or a save the board refuses', async ({
  page,
  project,
  human,
}) => {
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Tea by post', body: 'Send it in a small box.' },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Instructions' })
  const text = card.getByRole('textbox', { name: 'Instructions' })
  const ask = page.getByRole('alertdialog')
  await card.getByText('Send it in a small box.').click()
  await text.press('Control+End')
  await page.keyboard.type(' With a card.')

  await page.keyboard.press('Escape')
  await expect(ask).toContainText('Discard your changes?')
  await ask.getByRole('button', { name: 'Keep editing' }).click()
  await expect(text).toHaveText('Send it in a small box. With a card.')

  // A jump within the ticket asks nothing; another page does.
  await page.getByRole('tab', { name: 'Timeline', exact: true }).click()
  await expect(ask).toHaveCount(0)
  await roadmap(page).click()
  await expect(ask).toContainText('This text has unsaved changes.')
  await ask.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}`))

  await page.route(`**/api/tickets/${t.id}`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'the disk is full' } })
      : route.fallback(),
  )
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('[data-sonner-toast]')).toHaveText('the disk is full')
  await expect(text).toHaveText('Send it in a small box. With a card.')

  await page.unroute(`**/api/tickets/${t.id}`)
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(text).toHaveCount(0)
  await expect(card).toContainText('With a card.')
})

test('a changed post asks before Escape throws the change away, and an unchanged one does not', async ({
  page,
  project,
  human,
  api,
}) => {
  const t = await api.ticket({ title: 'Said in a hurry', status: 'in_progress' })
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'Try the green one', progress: false } }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const post = page.getByRole('article').filter({ hasText: 'Try the green one' })
  const text = page.getByRole('textbox', { name: 'Edit text' })
  const edit = async () => {
    await post.hover()
    await post.getByRole('button', { name: 'edit', exact: true }).click()
    await expect(text).toBeFocused()
  }
  await edit()
  await page.keyboard.press('Escape')
  await expect(text).toHaveCount(0)
  await edit()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' first')
  await page.keyboard.press('Escape')
  const ask = page.getByRole('alertdialog')
  await expect(ask).toContainText('This text has unsaved changes.')
  await ask.getByRole('button', { name: 'Discard' }).click()
  await expect(text).toHaveCount(0)
  await expect(post).toContainText('Try the green one')
})
