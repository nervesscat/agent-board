import type { Page } from '@playwright/test'

import type { Upload } from '#/lib/api'
import { png } from './files'
import { expect, ok, test } from './fixtures'

/** A ticket with a picture on a post, opened from the project's board, so that Back has a page to go to. */
async function onTicket(page: Page, t: { projectId: number; id: number; title: string }) {
  await page.goto(`/projects/${t.projectId}/features?view=list`)
  await page.getByRole('link', { name: new RegExp(t.title) }).click()
  await expect(page.getByRole('heading', { level: 1, name: t.title })).toBeVisible()
  return new RegExp(`/projects/${t.projectId}/features/${t.id}`)
}

test('Back closes the picture, the search, the notifications and a list, and stays on the page', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'Three covers' })
  const image = await ok<Upload>(
    human.post('/api/uploads', {
      multipart: { file: { name: 'cover.png', mimeType: 'image/png', buffer: png(400) } },
    }),
  )
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'The first one', progress: false, attachmentIds: [image.id] },
    }),
  )
  const here = await onTicket(page, t)

  const picture = page.getByRole('article').getByRole('img', { name: 'cover.png' })
  await picture.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => window.scrollY)
  await picture.click()
  const viewer = page.getByRole('dialog', { name: 'cover.png' })
  await expect(viewer).toBeVisible()
  await page.goBack()
  await expect(viewer).toHaveCount(0)
  await expect(page).toHaveURL(here)
  // Where the reader was: the page did not go away and come back.
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrolled)).toBeLessThan(5)

  const bar = page.getByRole('banner')
  for (const [button, opened] of [
    ['Search', page.getByRole('dialog').getByRole('combobox')],
    [/^Notifications/, page.locator('[data-slot="popover-content"]')],
  ] as const) {
    await bar.getByRole('button', { name: button }).click()
    await expect(opened).toBeVisible()
    await page.goBack()
    await expect(opened).toHaveCount(0)
    await expect(page).toHaveURL(here)
  }
  await page.locator('main').getByRole('combobox').filter({ hasText: 'To do' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(page).toHaveURL(here)

  // With nothing open, Back is Back.
  await page.goBack()
  await expect(page).toHaveURL(/\/features\?view=list$/)
})

test('windows on top of each other close one at a time, and what was typed is kept', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('navigation').getByRole('link', { name: 'Ongoing features' }).click()
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog', { name: 'New ticket' })
  await dialog.getByLabel('Title').fill('Half a thought')
  await dialog.getByRole('combobox', { name: 'Stage' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()

  await page.goBack()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/features/)
  await page.getByRole('button', { name: 'New ticket' }).click()
  await expect(dialog.getByLabel('Title')).toHaveValue('Half a thought')
})

test('with unsaved changes, Back closes the window on top first, and then asks about them', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('navigation').getByRole('link', { name: 'Instructions' }).click()
  await page.getByRole('button', { name: 'edit' }).click()
  const editor = page.locator('main [contenteditable="true"]')
  await editor.click()
  await page.keyboard.type('Read this first')

  await page.getByRole('banner').getByRole('button', { name: 'Search' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)

  await page.goBack()
  const question = page.getByRole('alertdialog')
  await expect(question).toBeVisible()
  await question.getByRole('button', { name: 'Keep editing' }).click()
  await expect(question).toHaveCount(0)
  await expect(page).toHaveURL(/\/instructions/)
  await expect(editor).toHaveText('Read this first')
})
