import type { Locator, Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'

/**
 * A keydown the way an input method sends the Enter that confirms a word: keyCode 229, with the composition
 * still on (isComposing), or, in Safari, the composition already ended (isComposing false, keyCode 229).
 */
function ime(field: Locator, key: string, isComposing: boolean) {
  return field.evaluate(
    (el, { key, isComposing }) => {
      const event = new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true })
      // The constructor leaves keyCode at 0 whatever it is given.
      Object.defineProperty(event, 'keyCode', { get: () => 229 })
      el.dispatchEvent(event)
    },
    { key, isComposing },
  )
}

const box = (page: Page) => page.getByRole('combobox', { name: 'Search the board' })

/** Opens the palette from the keyboard, as Ctrl+F does on every board page. */
async function openPalette(page: Page) {
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeVisible()
  await expect(box(page)).toBeFocused()
}

test('an Enter that confirms an IME word leaves the ticket title open and unsaved', async ({
  page,
  api,
  project,
}) => {
  const ticket = await api.ticket({ title: 'Invoice draft' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await page.getByRole('button', { name: 'Invoice draft' }).click()
  const field = page.getByRole('textbox', { name: 'Title' })
  await expect(field).toBeFocused()
  await field.fill('見積書')

  // While the composition is on, Enter and Escape are the input method's.
  await ime(field, 'Enter', true)
  await expect(field).toBeVisible()
  await ime(field, 'Escape', true)
  await expect(field).toBeVisible()
  await expect(field).toHaveValue('見積書')
  expect((await api.getTicket(ticket.id)).title).toBe('Invoice draft')

  // Safari ends the composition just before the keydown of the Enter that confirms it.
  await ime(field, 'Enter', false)
  await expect(field).toBeVisible()
  expect((await api.getTicket(ticket.id)).title).toBe('Invoice draft')

  // The same Enter once the composition is over saves.
  await field.press('Enter')
  await expect(field).toBeHidden()
  await expect.poll(async () => (await api.getTicket(ticket.id)).title).toBe('見積書')
})

test('an Enter that confirms an IME word in the search palette keeps the palette open', async ({
  page,
  api,
  project,
}) => {
  const ticket = await api.ticket({ title: 'Kiwi release checklist' })
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()
  await openPalette(page)
  await box(page).fill('Kiwi')
  await expect(page.getByRole('option').filter({ hasText: 'Kiwi release checklist' })).toBeVisible()

  await ime(box(page), 'Enter', true)
  await expect(box(page)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features$`))
  await ime(box(page), 'Enter', false)
  await expect(box(page)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features$`))

  // The Enter that is not the input method's opens the first result.
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${ticket.id}$`))
})

test('an Enter that confirms an IME word in a stage name leaves the name as it was', async ({
  page,
  human,
  project,
}) => {
  await page.goto(`/projects/${project.id}/settings#stages`)
  const field = page
    .getByRole('region', { name: 'Stages' })
    .getByRole('textbox', { name: 'Stage name' })
    .first()
  await expect(field).toBeVisible()
  const original = await field.inputValue()
  const names = async () =>
    (await ok<{ name: string }[]>(human.get(`/api/projects/${project.id}/stages`))).map((s) => s.name)

  await field.fill('見積書')
  await ime(field, 'Enter', true)
  await expect(field).toBeFocused()
  expect(await names()).toContain(original)
  expect(await names()).not.toContain('見積書')

  await field.press('Enter')
  await expect.poll(names).toContain('見積書')
})

test('an Enter that Safari sends for an IME word adds no tag to the Tags field', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByLabel('Tags', { exact: true })
  await expect(dialog.getByLabel('Stage')).toBeVisible()
  const chips = input.locator('..').locator(':scope > span')

  await input.fill('かな')
  await ime(input, 'Enter', false)
  await expect(input).toHaveValue('かな')
  await expect(chips).toHaveCount(0)

  await input.press('Enter')
  await expect(chips).toHaveCount(1)
  await expect(input).toHaveValue('')
})
