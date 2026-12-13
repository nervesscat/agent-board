import type { Locator } from '@playwright/test'

import { expect, ok, test } from './fixtures'

/**
 * A text field that sits inside a box the app draws around it (the tag filter's search row, the Tags box,
 * the rich editor's frame) shows its focus on that box, so it draws no outline of its own. A look's global
 * focus outline would otherwise draw a second rectangle inside the box. Every look is checked; '' is the default.
 */
const LOOKS = [
  '',
  'aero',
  'blueprint',
  'botanic',
  'brutalist',
  'chalk',
  'clay',
  'deco',
  'editorial',
  'midcentury',
  'pixel',
  'retro-os',
  'riso',
  'synthwave',
  'terminal',
  'zen',
]

/** The outline a field draws, as computed, once it has the focus. */
const outlineOf = (field: Locator) => field.evaluate((el) => getComputedStyle(el).outlineStyle)

for (const look of LOOKS) {
  test(`fields inside their own frame draw no outline of their own in the ${look || 'default'} look`, async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}`, { data: { tagSuggestions: ['Bug', 'UI'] } }))
    await page.addInitScript((stored) => localStorage.setItem('look', stored), look)

    // The tag filter's search row: a bordered popup with the field in it.
    await page.goto(`/projects/${project.id}/features?view=board`)
    await page.getByRole('combobox', { name: 'Filter by tag' }).click()
    const search = page.getByRole('combobox', { name: 'Search tags' })
    await search.focus()
    await expect(search).toBeFocused()
    expect(await outlineOf(search), 'the tag filter search field').toBe('none')
    await page.keyboard.press('Escape')

    // The new ticket dialog: the Tags box (its field, framed) and the rich editor (its frame).
    await page.getByRole('button', { name: 'New ticket' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Title')).toBeFocused()
    const tags = dialog.getByLabel('Tags (optional)')
    await tags.focus()
    await expect(tags).toBeFocused()
    expect(await outlineOf(tags), 'the Tags field in its box').toBe('none')
    const text = dialog.getByRole('textbox', { name: 'Instructions' })
    await text.focus()
    await expect(text).toBeFocused()
    expect(await outlineOf(text), 'the rich editor in its frame').toBe('none')
  })
}
