import type { Page } from '@playwright/test'

import { sendFile } from './files'
import { expect, test } from './fixtures'

const CSV = { name: 'prices.csv', mime: 'text/csv', data: Buffer.from('tea,price\nsencha,8\n') }

/** Moves a file over an element, as a drag from the desktop does, and says what the page answered. */
const dragOver = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const data = new DataTransfer()
    data.items.add(new File(['x'], 'prices.csv', { type: 'text/csv' }))
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data })
    el.dispatchEvent(over)
    return { taken: over.defaultPrevented, effect: data.dropEffect }
  })

test('a file let go beside the form goes to the new post, and the browser does not open it', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'A list of prices' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const title = page.getByRole('heading', { level: 1, name: 'A list of prices' })
  await expect(title).toBeVisible()
  // The cards are drawn from the top down: the form that takes the file is the last of them.
  await expect(page.getByRole('textbox', { name: 'New post' })).toBeVisible()

  // While it is over the page, the page says where it goes; it stops saying so once the drag has left.
  const notice = page.getByText('Let go to attach it to your post')
  expect(await dragOver(page, 'main h1')).toMatchObject({ taken: true })
  await expect(notice).toBeVisible()
  await expect(notice).toHaveCount(0)

  await sendFile(page, 'main h1', 'drop', CSV)
  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'New post' }) })
  await expect(form.getByRole('button', { name: 'Remove prices.csv' })).toBeInViewport()
  await expect(notice).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
})

test('where nothing takes a file, or under an open window, it is refused and the page stays', async ({
  page,
  api,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(await dragOver(page, 'main h1')).toMatchObject({ taken: true, effect: 'none' })
  await sendFile(page, 'main h1', 'drop', CSV)
  await expect(page).toHaveURL(/\/features$/)

  const t = await api.ticket({ title: 'Under the search' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  await page.getByRole('banner').getByRole('button', { name: 'Search' }).click()
  await expect(page.getByRole('dialog', { name: 'Search the board' })).toBeVisible()
  await sendFile(page, 'main h1', 'drop', CSV)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Remove prices.csv' })).toHaveCount(0)
})
