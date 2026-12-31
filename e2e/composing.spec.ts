import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'

/**
 * Writes as a Japanese keyboard does on a Mac: the word stays underlined until Enter accepts it, and a key pressed
 * meanwhile carries the key code 229.
 */
async function japaneseKeyboard(page: Page) {
  const keyboard = await page.context().newCDPSession(page)
  return {
    write: (text: string) =>
      keyboard.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
    press: async (key: 'Enter' | 'Escape' | 'ArrowDown') => {
      const pressed = { key, code: key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 }
      await keyboard.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...pressed })
      await keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', ...pressed })
    },
    accept: (text: string) => keyboard.send('Input.insertText', { text }),
  }
}

test('a search leaves Enter, Escape and the arrows to the word being composed', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({ title: '注文 one' })
  await api.ticket({ title: '注文 two' })
  await page.goto(`/projects/${project.id}/features?view=list`)
  const keyboard = await japaneseKeyboard(page)

  const list = page.getByRole('searchbox', { name: 'Search tickets' })
  await list.click()
  await keyboard.accept('注文')
  await expect(list).toHaveValue('注文')
  await keyboard.write('ひと')
  await keyboard.press('Escape')
  await expect(list).toHaveValue('注文ひと')
  await keyboard.accept('')
  await expect(list).toHaveValue('注文')
  await page.keyboard.press('Escape')
  await expect(list).toHaveValue('')

  await page.keyboard.press('Control+f')
  const board = page.getByRole('combobox', { name: 'Search the board' })
  await expect(board).toBeFocused()
  await keyboard.accept('注文')
  const picked = page.getByRole('option', { selected: true })
  await expect(page.getByRole('option').filter({ hasText: '注文' })).toHaveCount(2)
  const first = await picked.innerText()
  await keyboard.write('ひと')
  await keyboard.press('ArrowDown')
  await keyboard.press('Enter')
  await keyboard.press('Escape')
  await expect(board).toHaveValue('注文ひと')
  await expect(page).toHaveURL(/view=list/)
  await keyboard.accept('')
  await expect(picked).toHaveText(first, { useInnerText: true })
})

test('in the Tags field a Japanese comma ends a tag, and a word being composed is left as it is', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Stage')).toBeVisible()
  const tags = dialog.getByLabel('Tags', { exact: true })
  const chips = tags.locator('..').locator(':scope > span')
  await tags.click()

  const keyboard = await japaneseKeyboard(page)
  // The comma is part of what is still being composed: nothing is taken from under it.
  await keyboard.write('たか、ふぉーむ')
  await expect(tags).toHaveValue('たか、ふぉーむ')
  await expect(chips).toHaveCount(0)
  await keyboard.accept('高、フォーム')
  await expect(chips).toHaveText(['高'])
  await expect(tags).toHaveValue('フォーム')
  await page.keyboard.press('Enter')
  await expect(chips).toHaveText(['高', 'フォーム'])

  // A Chinese keyboard gives its comma at once.
  await page.keyboard.insertText('表单')
  await page.keyboard.insertText('，')
  await expect(chips).toHaveText(['高', 'フォーム', '表单'])
  await expect(tags).toHaveValue('')
})
