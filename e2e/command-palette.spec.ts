import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, expectTooltip, ok, test } from './fixtures'

const box = (page: Page) => page.getByRole('combobox', { name: 'Search the board' })
const searchButton = (page: Page) => page.getByRole('button', { name: 'Search the board' })

/** Opens the palette from the keyboard, as Ctrl+F does on every board page. */
async function openPalette(page: Page) {
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeVisible()
  await expect(box(page)).toBeFocused()
}

test('Ctrl+F opens the palette, a ticket number finds its ticket, Enter opens it, Esc gives the focus back', async ({
  page,
  api,
  project,
}) => {
  const ticket = await api.ticket({ title: 'Kiwi release checklist', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()

  // From the header button's focus, Ctrl+F opens over the page instead of the browser's find.
  await searchButton(page).focus()
  await openPalette(page)
  await expect(page.getByRole('dialog', { name: 'Search the board' })).toBeVisible()

  await box(page).fill(`#${ticket.id}`)
  const found = page.getByRole('option').filter({ hasText: `#${ticket.id}` })
  await expect(found).toContainText('Kiwi release checklist')
  // The ticket's stage comes with it.
  await expect(found).toContainText('In progress')
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${ticket.id}$`))
  await expect(page.getByRole('heading', { name: /Kiwi release checklist/ })).toBeVisible()

  // Escape closes and hands the focus back where it was.
  await searchButton(page).focus()
  await openPalette(page)
  await page.keyboard.press('Escape')
  await expect(box(page)).toBeHidden()
  await expect(searchButton(page)).toBeFocused()
})

test('the pages stand in the order of the menu, the project’s own too', async ({ page, project, human }) => {
  const menu = page.locator('aside nav').getByRole('link')
  const pages = page.getByRole('option')
  const sameOrder = async () => {
    const names = await menu.allInnerTexts()
    expect(names.length).toBeGreaterThan(8)
    await openPalette(page)
    await expect
      .poll(async () => (await pages.allInnerTexts()).map((t) => t.split('\n')[0]).slice(0, names.length))
      .toEqual(names)
    return names
  }
  await page.goto(`/projects/${project.id}`)
  const first = await sameOrder()
  const { layout } = await ok<{ layout: { id: string; area: string }[] }>(
    human.get(`/api/projects/${project.id}`),
  )
  const nav = layout.filter((it) => it.area === 'nav')
  const moved = [nav[0]!, nav.at(-1)!, ...nav.slice(1, -1), ...layout.filter((it) => it.area !== 'nav')]
  await ok(human.patch(`/api/projects/${project.id}`, { data: { layout: moved } }))
  await page.reload()
  await expect.poll(() => menu.allInnerTexts()).not.toEqual(first)
  await sameOrder()
})

test('Ctrl+K opens it too, except in a text editor, where K is the editor’s own', async ({
  page,
  api,
  project,
}) => {
  const ticket = await api.ticket({ title: 'Kiwi release checklist', status: 'in_progress' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page.getByRole('heading', { name: /Kiwi release checklist/ })).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(box(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(box(page)).toBeHidden()

  const editor = page.locator('[contenteditable="true"]').last()
  await editor.click()
  await page.keyboard.type('a word')
  await page.keyboard.press('Control+k')
  await expect(box(page)).toBeHidden()
  await expect(page.getByRole('textbox', { name: 'Link to' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText('a word')
})

test('Ctrl+F pressed again is the browser’s own search: it finds a word on a long page', async ({
  page,
  project,
}) => {
  // Whether each Ctrl+F was left to the browser, read once the page has had it.
  await page.addInitScript(() => {
    const left: boolean[] = []
    Object.assign(window, { left })
    document.addEventListener('DOMContentLoaded', () =>
      window.addEventListener(
        'keydown',
        (e) => e.key === 'f' && e.ctrlKey && setTimeout(() => left.push(!e.defaultPrevented)),
        true,
      ),
    )
  })
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeFocused()
  await expect(page.getByRole('dialog', { name: 'Search the board' })).toContainText(
    'Ctrl F again: find on this page',
  )
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { left: boolean[] }).left))
    .toEqual([false, true])
  // And the next one is the board's again.
  await page.keyboard.press('Control+f')
  await expect(box(page)).toBeFocused()
})

test('on macOS the search is ⌘F or ⌘K, and says so', async ({ page, project }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' }),
  )
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing features' })).toBeVisible()
  await expectTooltip(searchButton(page), 'Search the board (⌘F)')
  await page.mouse.move(0, 0)
  // There, Ctrl+K cuts the rest of a line in a field: it is left alone.
  await page.keyboard.press('Control+k')
  await expect(box(page)).toBeHidden()
  await page.keyboard.press('Meta+k')
  await expect(box(page)).toBeFocused()
  // What F does next is said to whoever pressed it.
  const dialog = page.getByRole('dialog', { name: 'Search the board' })
  await expect(dialog).not.toContainText('find on this page')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+f')
  await expect(dialog).toContainText('⌘ F again: find on this page')
})

test('the palette finds a lane by its name and its number, and Enter opens the lane', async ({
  page,
  api,
  project,
  human,
}) => {
  const parent: TicketFull = await api.ticket({ title: 'Parent of a lane', status: 'done' })
  const lane = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane orchid mapping', parentId: parent.id },
    }),
  )
  await page.goto(`/projects/${project.id}/features`)
  await openPalette(page)

  await box(page).fill('orchid mapping')
  const found = page.getByRole('option').filter({ hasText: 'Lane orchid mapping' })
  await expect(found).toBeVisible()
  await expect(found).toContainText(`lane of #${parent.id} Parent of a lane`)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${lane.id}$`))
  await expect(page.getByRole('heading', { name: /Lane orchid mapping/ })).toBeVisible()

  // The number finds the lane too.
  await openPalette(page)
  await box(page).fill(`#${lane.id}`)
  await expect(page.getByRole('option').filter({ hasText: `#${lane.id}` })).toContainText(
    'Lane orchid mapping',
  )
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${lane.id}$`))
})

/** Opens a ticket through the palette: its title typed, and its row clicked once the search has found it. */
/** Opens a ticket from the palette, from wherever the page is now (the app moves on inside the page). */
async function openFromPalette(page: Page, projectId: number, title: string, ticketId: number) {
  await openPalette(page)
  await box(page).fill(title)
  await page.getByRole('option').filter({ hasText: title }).first().click()
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/features/${ticketId}$`))
  // The palette closes and gives focus back once the app has moved on: reopen it only after that.
  await expect(page.getByRole('dialog', { name: 'Search the board' })).toBeHidden()
}

test('Recent lists the lanes opened from the palette with their parent line, and a top-level ticket opened before them stays', async ({
  page,
  api,
  human,
  project,
}) => {
  const top = await api.ticket({ title: 'Recent top ticket', status: 'todo' })
  const parent = await api.ticket({ title: 'Recent parent', status: 'todo' })
  const titles = ['Recent lane one', 'Recent lane two', 'Recent lane three']
  const lanes: TicketFull[] = []
  for (const title of titles)
    lanes.push(
      await ok<TicketFull>(
        human.post(`/api/projects/${project.id}/tickets`, { data: { title, parentId: parent.id } }),
      ),
    )

  // The top-level ticket first, then the lanes: all of them are remembered. One page load: the palette
  // moves the app on inside the page, and the recents live in the browser.
  await page.goto(`/projects/${project.id}/features`)
  await openFromPalette(page, project.id, 'Recent top ticket', top.id)
  for (const [i, title] of titles.entries()) await openFromPalette(page, project.id, title, lanes[i]!.id)

  // Opened again with nothing typed, every one of them is in Recent, the lanes with their parent.
  await openPalette(page)
  await expect(page.getByText('Recent', { exact: true })).toBeVisible()
  for (const title of titles)
    await expect(page.getByRole('option').filter({ hasText: title })).toContainText(
      `lane of #${parent.id} Recent parent`,
    )
  await expect(page.getByRole('option').filter({ hasText: 'Recent top ticket' })).toBeVisible()
})

test('pages, settings and actions are searchable, recents come back when the box is empty, and no match says so', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await openPalette(page)

  // A settings section deep-links to its place on the Settings page.
  await box(page).fill('stages')
  const stages = page.getByRole('option').filter({ hasText: 'Stages' }).first()
  await expect(stages).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/settings\\?tab=project&project=${project.id}#stages$`))
  await expect(page.locator('#stages')).toBeInViewport()

  // Opened again with nothing typed, the last pick is first.
  await openPalette(page)
  await expect(page.getByText('Recent', { exact: true })).toBeVisible()
  await expect(page.getByRole('option').first()).toContainText('Stages')
  await page.keyboard.press('Escape')

  // An action: New ticket opens the dialog the button opens.
  await openPalette(page)
  await box(page).fill('new ticket')
  await expect(page.getByRole('option').filter({ hasText: 'New ticket' }).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'New ticket' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'New ticket' })).toBeHidden()

  // Nothing found is said, not an empty box.
  await openPalette(page)
  await box(page).fill('zzqq no such thing')
  await expect(page.getByText('No matches for “zzqq no such thing”.')).toBeVisible()
  await expect(page.getByRole('option')).toHaveCount(0)
})

test('the language is found by its own name in any language, the archive by its name, and a word finds nothing it is not in', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  const options = page.getByRole('option')
  await openPalette(page)
  await box(page).fill('deutsch')
  await expect(options).toHaveCount(1)
  await expect(options).toContainText('Language')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings#language$/)
  await expect(page.locator('#language')).toBeInViewport()

  await page.goto(`/projects/${project.id}/features`)
  await openPalette(page)
  // "refund" is in none of the pages, letter by letter in several of their sentences.
  await box(page).fill('refund')
  await expect(page.getByText('No matches for “refund”.')).toBeVisible()
  await box(page).fill('archive')
  await expect(options.filter({ hasText: 'Archived' })).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/view=archived/)
  await expect(page.getByRole('tab', { name: 'Archived' })).toHaveAttribute('aria-selected', 'true')
})

test('Report a bug is found from any page, and opens its section on the Board tab of Settings', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await openPalette(page)
  await box(page).fill('report a bug')
  await page.getByRole('option').filter({ hasText: 'Bug and crash reports' }).click()
  await expect(page).toHaveURL(/\/settings#reports$/)
  await expect(page.locator('#reports').getByRole('button', { name: 'Report a bug' })).toBeVisible()
})

test('a section the page does not draw with sign-in off is not offered', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/features`)
  await openPalette(page)

  // This board runs with sign-in off, so Settings draws no #devices: the palette must not send it there.
  await box(page).fill('passkeys')
  await expect(page.getByText('No matches for “passkeys”.')).toBeVisible()
  await expect(page.getByRole('option').filter({ hasText: 'Devices and passkeys' })).toHaveCount(0)

  // The rest of Settings is still there.
  await box(page).fill('settings')
  await expect(page.getByRole('option', { name: 'Settings', exact: true })).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the header button opens the palette and a ticket number lands on its ticket', async ({
    page,
    api,
    project,
  }) => {
    const ticket = await api.ticket({ title: 'Phone palette ticket', status: 'todo' })
    await page.goto(`/projects/${project.id}/features`)
    await searchButton(page).tap()

    await expect(box(page)).toBeVisible()
    await box(page).fill(String(ticket.id))
    const found = page.getByRole('option').filter({ hasText: `#${ticket.id}` })
    await expect(found).toContainText('Phone palette ticket')
    await expect(found).toHaveAttribute('aria-selected', 'true')
    await box(page).press('Enter')

    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${ticket.id}$`))
    await expect(page.getByRole('heading', { name: /Phone palette ticket/ })).toBeVisible()
  })

  test('a lane with a long parent title keeps its tags in view on a phone', async ({
    page,
    api,
    human,
    project,
  }) => {
    const parent = await api.ticket({
      title:
        'A long parent ticket about checkout reliability, retries and the nightly payment reconciliation job',
      status: 'todo',
    })
    const lane = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: 'Phone lane tagged step', parentId: parent.id },
      }),
    )
    await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['phonetag'] } }))
    await page.goto(`/projects/${project.id}/features`)
    await searchButton(page).tap()

    await box(page).fill('phone lane tagged')
    const found = page.getByRole('option').filter({ hasText: 'Phone lane tagged step' })
    await expect(found).toContainText('phonetag')
    // The line with the assignee and the tags is drawn whole: nothing of it is cut off at the row's edge.
    const meta = found.getByTestId('palette-meta')
    await expect(meta).toBeInViewport()
    expect(await meta.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})
