import type { Locator } from '@playwright/test'

import type { TicketFull, TicketRow } from '#/lib/api'
import { expect, ok, test } from './fixtures'

const look = (code: Locator) =>
  code.evaluate((el) => {
    const style = getComputedStyle(el)
    const pseudo = (which: string) => getComputedStyle(el, which).content
    return {
      before: pseudo('::before'),
      after: pseudo('::after'),
      background: style.backgroundColor,
      color: style.color,
      padding: style.paddingLeft,
    }
  })

/** No generated text either side: `none` (or `normal`, the same for these). */
const NO_CONTENT = /^(none|normal)$/

test('inline code renders as a tinted chip without backticks; a code block keeps its look', async ({
  page,
  api,
}) => {
  const t = await api.ticket({
    title: 'Code in the text',
    body: 'Run `pnpm dev` in the worktree.\n\n```\nconst port = 47101\n```',
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  const inline = instructions.locator('p code')
  const block = instructions.locator('pre code')
  await expect(inline).toHaveText('pnpm dev')
  await expect(block).toContainText('const port = 47101')
  // The chip takes the code block's own background and text colour, in either theme.
  const blockLook = await look(instructions.locator('pre'))
  expect(blockLook.background).not.toBe('rgba(0, 0, 0, 0)')

  const chip = await look(inline)
  expect(chip.before).toMatch(NO_CONTENT)
  expect(chip.after).toMatch(NO_CONTENT)
  expect(chip.background).toBe(blockLook.background)
  expect(chip.color).toBe(blockLook.color)
  expect(parseFloat(chip.padding)).toBeGreaterThan(0)
  // The paragraph reads as written: no backtick in what the page shows.
  expect(await instructions.locator('p').first().innerText()).toBe('Run pnpm dev in the worktree.')

  // The block's code is the typography plugin's: no chip inside the block.
  const code = await look(block)
  expect(code.before).toMatch(NO_CONTENT)
  expect(code.after).toMatch(NO_CONTENT)
  expect(code.background).toBe('rgba(0, 0, 0, 0)')
  expect(code.padding).toBe('0px')
  // As large as the chip: small prose does not shrink it twice.
  const size = (el: Element) => getComputedStyle(el).fontSize
  expect(await block.evaluate(size)).toBe(await inline.evaluate(size))

  // The editor shows inline code the same way.
  await instructions.getByRole('button', { name: 'Edit' }).click()
  const edited = instructions.getByRole('textbox', { name: 'Instructions' }).locator('p code')
  await expect(edited).toHaveText('pnpm dev')
  const inEditor = await look(edited)
  expect(inEditor.before).toMatch(NO_CONTENT)
  expect(inEditor.after).toMatch(NO_CONTENT)
  expect(inEditor.background).toBe(blockLook.background)
  expect(inEditor.color).toBe(blockLook.color)
})

/**
 * How the paragraphs in `el` are set: the space between each one and the next (from the bottom of
 * one box to the top of the next, so margins are not counted), and the first one's line height and
 * font size.
 */
const paragraphs = (el: Locator) =>
  el.locator('p').evaluateAll((ps) => {
    const boxes = ps.map((p) => p.getBoundingClientRect())
    const style = getComputedStyle(ps[0]!)
    return {
      count: ps.length,
      gaps: boxes.slice(1).map((b, i) => b.top - boxes[i]!.bottom),
      pitches: boxes.slice(1).map((b, i) => b.top - boxes[i]!.top),
      heights: boxes.map((b) => b.height),
      lineHeight: parseFloat(style.lineHeight),
      fontSize: parseFloat(style.fontSize),
    }
  })

/** Lines a paragraph apart sit about a line apart: at most a quarter of a line between them. */
function expectLinesClose(set: Awaited<ReturnType<typeof paragraphs>>, what: string) {
  expect(set.lineHeight, `${what}: line height`).toBeGreaterThan(0)
  for (const gap of set.gaps) {
    expect(gap, `${what}: gap between lines`).toBeGreaterThanOrEqual(0)
    expect(gap, `${what}: gap between lines`).toBeLessThanOrEqual(set.lineHeight / 4)
  }
  for (const pitch of set.pitches)
    expect(pitch, `${what}: from line to line`).toBeLessThanOrEqual(set.lineHeight * 1.25)
}

/** The same type, and the same space between the lines, within a pixel. */
function expectSameSpacing(
  a: Awaited<ReturnType<typeof paragraphs>>,
  b: Awaited<ReturnType<typeof paragraphs>>,
  what: string,
) {
  expect(b.count, what).toBe(a.count)
  expect(b.lineHeight, `${what}: line height`).toBe(a.lineHeight)
  expect(b.fontSize, `${what}: font size`).toBe(a.fontSize)
  for (const [i, gap] of a.gaps.entries())
    expect(Math.abs(b.gaps[i]! - gap), `${what}: gap ${i + 1}, ${gap} and ${b.gaps[i]}`).toBeLessThanOrEqual(
      1,
    )
}

test('lines typed with Enter sit a line apart in the editor, are saved as paragraphs, and render as they were typed', async ({
  page,
  project,
  human,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill('Three lines')
  const text = dialog.getByRole('textbox', { name: 'Instructions' })
  await text.click()
  await page.keyboard.type('line 1')
  await page.keyboard.press('Enter')
  await page.keyboard.type('line 2')
  await page.keyboard.press('Enter')
  await page.keyboard.type('line 3')
  await expect(text.locator('p')).toHaveText(['line 1', 'line 2', 'line 3'])
  const typed = await paragraphs(text)
  expectLinesClose(typed, 'in the New ticket editor')

  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  const [row] = await ok<TicketRow[]>(human.get(`/api/projects/${project.id}/tickets`))
  const ticket = await ok<TicketFull>(human.get(`/api/tickets/${row!.id}`))
  expect(ticket.body).toBe('line 1\n\nline 2\n\nline 3')

  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  await expect(instructions.locator('p')).toHaveText(['line 1', 'line 2', 'line 3'])
  const rendered = await paragraphs(instructions)
  expectLinesClose(rendered, 'rendered')
  expectSameSpacing(typed, rendered, 'rendered as typed')

  // Edited again, the editor sets them as they render.
  await instructions.getByRole('button', { name: 'Edit' }).click()
  const edited = instructions.getByRole('textbox', { name: 'Instructions' })
  await expect(edited.locator('p')).toHaveText(['line 1', 'line 2', 'line 3'])
  expectSameSpacing(rendered, await paragraphs(edited), 'in the editor on the ticket')
})

test('Shift+Enter breaks the line inside one paragraph, saved as a hard break and rendered one line under the other', async ({
  page,
  project,
  human,
}) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill('A broken line')
  const text = dialog.getByRole('textbox', { name: 'Instructions' })
  await text.click()
  await page.keyboard.type('line 1')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('line 2')
  await expect(text.locator('p')).toHaveCount(1)
  await expect(text.locator('p br')).not.toHaveCount(0)
  const typed = await paragraphs(text)
  // Two lines in the one paragraph, a line height each.
  expect(Math.abs(typed.heights[0]! - 2 * typed.lineHeight)).toBeLessThanOrEqual(1)

  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  const [row] = await ok<TicketRow[]>(human.get(`/api/projects/${project.id}/tickets`))
  const ticket = await ok<TicketFull>(human.get(`/api/tickets/${row!.id}`))
  expect(ticket.body).toBe('line 1  \nline 2')

  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  await expect(instructions.locator('p')).toHaveCount(1)
  await expect(instructions.locator('p br')).toHaveCount(1)
  const rendered = await paragraphs(instructions)
  expect(rendered.lineHeight).toBe(typed.lineHeight)
  expect(Math.abs(rendered.heights[0]! - typed.heights[0]!)).toBeLessThanOrEqual(1)
})

test('a wide table scrolls inside its own column; a narrow one fits as before', async ({ page, api }) => {
  const cols = Array.from({ length: 14 }, (_, i) => `Column header number ${i + 1}`)
  const wide = [
    `| ${cols.join(' | ')} |`,
    `| ${cols.map(() => '---').join(' | ')} |`,
    `| ${cols.map((c) => `${c} value that is long`).join(' | ')} |`,
  ].join('\n')
  const narrow = '| A | B |\n| - | - |\n| 1 | 2 |'
  const t = await api.ticket({ title: 'Wide table', body: `${wide}\n\nBetween.\n\n${narrow}` })
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  const scrolls = instructions.locator('[data-md-table-scroll]')
  await expect(scrolls).toHaveCount(2)

  const measure = (el: Locator) =>
    el.evaluate((box) => ({
      scrollWidth: box.scrollWidth,
      clientWidth: box.clientWidth,
      right: box.getBoundingClientRect().right,
      tableInside: box.firstElementChild?.tagName === 'TABLE',
    }))
  const region = await instructions.boundingBox()
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth)

  const w = await measure(scrolls.first())
  expect(w.tableInside).toBe(true)
  expect(w.scrollWidth).toBeGreaterThan(w.clientWidth)
  expect(w.right).toBeLessThanOrEqual(region!.x + region!.width + 0.5)
  // Nothing on the page is pushed sideways by it.
  expect(pageWidth).toBeLessThanOrEqual(1400)

  const n = await measure(scrolls.nth(1))
  expect(n.tableInside).toBe(true)
  expect(n.scrollWidth).toBe(n.clientWidth)
})

test('a wide table keeps readable columns and scrolls sideways; the page does not', async ({ page, api }) => {
  const head = [
    'Ticket',
    'Branch',
    'Base',
    'Pushed',
    'PR',
    'CI',
    'Preview',
    'Reviewer',
    'Last update',
    'Notes',
  ]
  const note = 'Waiting on the reviewer to look again at the migration before the release can go out'
  const row = (i: number) =>
    `| #${i} | \`dependabot/npm_and_yarn/some-long-package-name-${i}\` | dev | yes | #${i} | green | up | claude | today | ${note} |`
  const wide = [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- |').join('')}`, row(1), row(2)].join('\n')
  const t = await api.ticket({ title: 'Natural table', body: wide })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const box = page.getByRole('region', { name: 'Instructions' }).locator('[data-md-table-scroll]')
  await expect(box).toHaveCount(1)
  // Measured only once the box has a size: until the page lays it out, it reads 0 wide, and nothing is
  // said about the table until it is.
  await expect(box).toBeVisible()

  const m = await box.evaluate((el) => {
    const notes = [...el.querySelectorAll('tbody tr')].map((tr) =>
      tr.lastElementChild!.getBoundingClientRect(),
    )
    const ths = [...el.querySelectorAll('thead th')].map((th) => th.getBoundingClientRect())
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      noteWidth: notes[0]!.width,
      noteHeight: notes[0]!.height,
      headerHeights: ths.map((r) => r.height),
      headerTops: ths.map((r) => r.top),
      lineHeight: parseFloat(getComputedStyle(el.querySelector('td')!).lineHeight),
    }
  })
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth)
  // The sentence column is wider than a few words, so its rows stay a few lines tall.
  expect(m.noteWidth).toBeGreaterThan(200)
  expect(m.noteHeight).toBeLessThan(m.lineHeight * 5)
  // Header cells all start on the same line with none wrapped taller than the rest.
  expect(new Set(m.headerTops.map(Math.round)).size).toBe(1)
  expect(Math.max(...m.headerHeights) - Math.min(...m.headerHeights)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280)
})

test('a table whose words can wrap fits its box; a word or two stay on one line', async ({ page, api }) => {
  const body = [
    '| | Page | What was wrong |',
    '|---|---|---|',
    '| **Did nothing, or misled** | | |',
    '| C47 | Every button that sends | Pressed twice very fast, it made two orders or two messages |',
    '| C48 | Notifications, Account | Switches stood still until the shop had answered |',
  ].join('\n')
  const t = await api.ticket({ title: 'Three columns', body })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const box = page.getByRole('region', { name: 'Instructions' }).locator('[data-md-table-scroll]')
  await expect(box).toBeVisible()
  const room = () => box.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(await room()).toBe(0)
  // On a phone it may scroll, but its sentences are not squeezed to a word a line.
  await page.setViewportSize({ width: 390, height: 844 })
  const line = await box.evaluate((el) => parseFloat(getComputedStyle(el.querySelector('td')!).lineHeight))
  const sentence = await box.getByRole('cell', { name: 'Pressed twice very fast' }).boundingBox()
  expect(sentence!.height).toBeLessThan(line * 5)
  expect((await box.getByRole('cell', { name: 'C47' }).boundingBox())!.height).toBe(sentence!.height)
})

test('a short table still fills its column as before', async ({ page, api }) => {
  const t = await api.ticket({ title: 'Short table', body: '| A | B |\n| - | - |\n| 1 | 2 |' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const box = page.getByRole('region', { name: 'Instructions' }).locator('[data-md-table-scroll]')
  const m = await box.evaluate((el) => ({
    box: el.clientWidth,
    scroll: el.scrollWidth,
    table: el.firstElementChild!.getBoundingClientRect().width,
  }))
  expect(m.scroll).toBe(m.box)
  expect(Math.abs(m.table - m.box)).toBeLessThanOrEqual(1)
})

test('a table in the editor stands as it does in the text, and a wide one scrolls in its own box on a phone', async ({
  page,
  api,
}) => {
  const row = (...cells: string[]) => `| ${cells.join(' | ')} |`
  const body = [
    row('File', 'Why it changed', 'Who asked', 'Since'),
    row('---', '---', '---', '---'),
    row('src/features/checkout/cart.ts', 'It keeps the cart for 30 days', 'the owner', 'December'),
  ].join('\n')
  const t = await api.ticket({ title: 'A table to edit', body })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  const height = async () => (await instructions.getByRole('table').boundingBox())!.height
  await expect(instructions.getByRole('table')).toBeVisible()
  const read = await height()
  await instructions.getByRole('button', { name: 'Edit' }).click()
  const editor = instructions.getByRole('textbox', { name: 'Instructions' })
  await expect(editor).toBeVisible()
  expect(Math.abs((await height()) - read)).toBeLessThanOrEqual(1)
  const lefts = (cell: string) =>
    editor.locator(`${cell} p`).evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().left))
  expect(await lefts('th')).toEqual(await lefts('td'))

  await page.setViewportSize({ width: 390, height: 844 })
  await expect
    .poll(() => editor.locator('.tableWrapper').evaluate((box) => box.scrollWidth > box.clientWidth))
    .toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})
