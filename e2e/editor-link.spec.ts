import type { Locator, Page } from '@playwright/test'

import { expect, test } from './fixtures'

const linkButton = (page: Page) =>
  page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Link', exact: true })
const address = (page: Page) => page.getByRole('textbox', { name: 'Link to' })

/** The post editor of a new ticket's page, with the words typed in it. */
async function writing(page: Page, t: { projectId: number; id: number }, words: string) {
  // The desktop app has no window.prompt: a link that asks through it is a link nobody there can make.
  await page.addInitScript(() => {
    window.prompt = () => {
      throw new Error('prompt() is not supported.')
    }
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const editor = page.getByRole('textbox', { name: 'New post' })
  await editor.click()
  await page.keyboard.type(words)
  return editor
}

/** Selects the last `n` letters with the keyboard. */
async function selectBack(page: Page, n: number) {
  await page.keyboard.down('Shift')
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.up('Shift')
}

/** The links of the editor, as their words and where they go. */
const links = (editor: Locator) =>
  editor.locator('a').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href')]))

test('the words selected become a link, to the web even when https is left out', async ({ page, api }) => {
  const editor = await writing(page, await api.ticket({ title: 'A song' }), 'Listen to the reference')
  await selectBack(page, 'reference'.length)
  await linkButton(page).click()
  // The window says which words it is for, and takes the address at once.
  await expect(page.locator('[data-slot="popover-content"]')).toContainText('reference')
  await expect(address(page)).toBeFocused()
  await page.keyboard.type('example.org/song')
  await page.keyboard.press('Enter')
  await expect(address(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
  expect(await links(editor)).toEqual([['reference', 'https://example.org/song']])

  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const posted = page.getByRole('article').getByRole('link', { name: 'reference' })
  await expect(posted).toHaveAttribute('href', 'https://example.org/song')
})

test('with nothing selected the address stands for itself, and what is typed next is not part of it', async ({
  page,
  api,
}) => {
  const editor = await writing(page, await api.ticket({ title: 'An address' }), 'It is at ')
  await linkButton(page).click()
  await expect(address(page)).toBeFocused()
  await page.keyboard.type('example.org')
  await page.getByRole('button', { name: 'Save link' }).click()
  await expect(editor).toBeFocused()
  await page.keyboard.type('for now')
  await expect(editor).toHaveText('It is at example.org for now')
  expect(await links(editor)).toEqual([['example.org', 'https://example.org']])
})

test('on a link it shows where that goes, to change it or take it away', async ({ page, api }) => {
  const editor = await writing(page, await api.ticket({ title: 'A link to mend' }), 'See the plan')
  await selectBack(page, 'plan'.length)
  await linkButton(page).click()
  await expect(address(page)).toBeFocused()
  await page.keyboard.type('https://example.org/old')
  await page.keyboard.press('Enter')

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await expect(linkButton(page)).toHaveAttribute('aria-pressed', 'true')
  await linkButton(page).click()
  await expect(address(page)).toHaveValue('https://example.org/old')
  await address(page).fill('https://example.org/new')
  await page.keyboard.press('Enter')
  expect(await links(editor)).toEqual([['plan', 'https://example.org/new']])

  await linkButton(page).click()
  await page.getByRole('button', { name: 'Remove link' }).click()
  expect(await links(editor)).toEqual([])
  await expect(editor).toHaveText('See the plan')
})

test('what is no address is said beside the field, and Escape leaves the text and the ticket as they were', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog', { name: 'New ticket' })
  const editor = dialog.getByRole('textbox', { name: 'Instructions' })
  await editor.click()
  await page.keyboard.type('Read this')
  await selectBack(page, 'this'.length)
  await linkButton(page).click()
  await expect(address(page)).toBeFocused()
  await page.keyboard.type('not an address')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'Write an address' })).toBeVisible()
  await expect(address(page)).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(address(page)).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('Read this')
  // The words are still selected: typing goes over them.
  await page.keyboard.type('that')
  await expect(editor).toHaveText('Read that')
})

test('a file name typed in a text stays a file name, and an address becomes a link by itself', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'Read the notes' })
  const editor = await writing(page, t, 'Update README.md and build.sh ')
  await page.keyboard.type('as example.org and https://example.org/a say ')
  expect(await links(editor)).toEqual([
    ['example.org', 'https://example.org'],
    ['https://example.org/a', 'https://example.org/a'],
  ])
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.getByRole('article').getByRole('link')).toHaveCount(2)
  // An agent reads the name as it was typed, not a link around it.
  expect((await api.getTicket(t.id)).updates[0]!.body).toContain('Update README.md and build.sh as ')
})
