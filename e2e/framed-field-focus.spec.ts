import type { Locator } from '@playwright/test'

import { expect, ok, test } from './fixtures'

/**
 * A text field that sits inside a box the app draws around it (the tag filter's search row, the Tags box,
 * the rich editor's frame, the command palette's search row) draws no outline of its own, and the box shows
 * its focus instead. A look's global focus outline would otherwise draw a second rectangle inside the box.
 * Every look is checked; '' is the default.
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

/** What marks a box as focused: its outline, its borders and its shadow, as computed. */
const markOf = (box: Locator) =>
  box.evaluate((el) => {
    const cs = getComputedStyle(el)
    return [cs.outlineStyle, cs.borderTopColor, cs.borderBottomColor, cs.borderLeftColor, cs.boxShadow].join(
      '|',
    )
  })

/**
 * The box a field gets its focus mark from (the box is the field as the person sees it): the field draws
 * no outline of its own, and the box's mark changes when the field takes the focus.
 */
async function expectFocusOnBox(field: Locator, box: Locator, what: string) {
  await field.evaluate((el) => (el as HTMLElement).blur())
  const unfocused = await markOf(box)
  await field.focus()
  await expect(field).toBeFocused()
  expect(await outlineOf(field), `${what}: the field itself`).toBe('none')
  // Its colours settle through a transition, so the box is polled for the change.
  await expect.poll(() => markOf(box), { message: `${what}: the box shows focus` }).not.toBe(unfocused)
}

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
    await expectFocusOnBox(search, search.locator('xpath=..'), 'the tag filter search row')
    await page.keyboard.press('Escape')

    // The command palette's search row (Ctrl+F), a bordered row in the palette.
    await page.keyboard.press('Control+f')
    const palette = page.getByRole('combobox', { name: 'Search the board' })
    await expect(palette).toBeFocused()
    await expectFocusOnBox(palette, palette.locator('xpath=..'), 'the command palette search row')
    await page.keyboard.press('Escape')

    // The new ticket dialog: the Tags box (its field, framed) and the rich editor (its frame).
    await page.getByRole('button', { name: 'New ticket' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Title')).toBeFocused()
    const tags = dialog.getByLabel('Tags (optional)')
    await expectFocusOnBox(tags, tags.locator('xpath=..'), 'the Tags field in its box')
    const text = dialog.getByRole('textbox', { name: 'Instructions' })
    await expectFocusOnBox(
      text,
      text.locator('xpath=ancestor::div[contains(concat(" ", @class, " "), " rounded-md ")][1]'),
      'the rich editor in its frame',
    )
  })
}
