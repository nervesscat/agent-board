import type { Locator, Page } from '@playwright/test'

import { png } from './files'
import { expect, ok, test } from './fixtures'

const LONG = Array.from(
  { length: 30 },
  (_, i) =>
    `## Part ${i + 1}\n\nA slow page or a lost cart costs orders, so part ${i + 1} says what to do.\n\n- Read the ticket first.\n- Then its posts.`,
).join('\n\n')

/** Where the letters of `words` stand on the screen, `from` letters in. */
const lettersAt = (text: Locator, words: string, from = 0) =>
  text.evaluate(
    (el, [words, from]) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        const at = node.data.indexOf(words)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at + from)
        range.setEnd(node, at + from + 1)
        const r = range.getBoundingClientRect()
        return { x: r.left + 1, y: r.top + r.height / 2 }
      }
      throw new Error(`not in the text: ${words}`)
    },
    [words, from] as const,
  )

/** The caret: the words around it and its height on the screen. */
const caret = (page: Page) =>
  page.evaluate(() => {
    const { anchorNode, anchorOffset } = getSelection()!
    const words = anchorNode?.textContent ?? ''
    const range = getSelection()!.getRangeAt(0).getBoundingClientRect()
    return {
      words: `${words.slice(Math.max(0, anchorOffset - 8), anchorOffset)}|${words.slice(anchorOffset, anchorOffset + 8)}`,
      y: range.top,
    }
  })

test('the instructions are read with the mouse without opening the editor: words, a fold, a copy, a link', async ({
  page,
  api,
}) => {
  const t = await api.ticket({
    title: 'Read me',
    body: 'The accountant needs it by the tenth of each month.\n\n```\npnpm release\n```\n\n<details><summary>Older notes</summary>\n\nKept for later.\n\n</details>\n\nSee [the list](#tasks).',
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Instructions' })
  const editor = card.getByRole('textbox', { name: 'Instructions' })
  const from = await lettersAt(card, 'The accountant')
  const to = await lettersAt(card, 'by the tenth')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()!.toString())).toContain('accountant needs it')
  await expect(editor).toHaveCount(0)
  // The click that takes the selection away does only that.
  await page.mouse.click(from.x, from.y)
  await expect.poll(() => page.evaluate(() => getSelection()!.toString())).toBe('')
  await expect(editor).toHaveCount(0)

  // The title is read the same way.
  const title = page.getByRole('heading', { level: 1 })
  const first = await lettersAt(title, 'Read me')
  const last = await lettersAt(title, 'Read me', 6)
  await page.mouse.move(first.x, first.y)
  await page.mouse.down()
  await page.mouse.move(last.x, last.y, { steps: 5 })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('Read m')
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveCount(0)

  await card.locator('summary').click()
  await expect(card.getByText('Kept for later.')).toBeVisible()
  await card.locator('pre').hover()
  await card.getByRole('button', { name: /copy/i }).first().click()
  await card.getByRole('link', { name: 'the list' }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#tasks$/)
  await expect(editor).toHaveCount(0)

  await page.evaluate(() => scrollTo(0, 0))
  // And a click on a word starts the writing at that word.
  const word = await lettersAt(card, 'The accountant', 4)
  await page.mouse.click(word.x, word.y)
  await expect(editor).toBeFocused()
  await expect.poll(async () => (await caret(page)).words).toBe('The |accounta')
})

for (const size of [
  { name: 'on a desktop', width: 1440, height: 900 },
  { name: 'on a phone', width: 390, height: 844 },
])
  test(`a long text is edited where it is read, its buttons in sight, ${size.name}`, async ({
    page,
    human,
    project,
  }) => {
    await page.setViewportSize(size)
    await ok(human.patch(`/api/projects/${project.id}`, { data: { instructions: LONG } }))
    await page.goto(`/projects/${project.id}/instructions`)
    const bar = page.getByRole('toolbar')
    const text = page.locator('main').getByText('so part 15 says what to do')
    await text.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const word = await lettersAt(page.locator('main'), 'so part 15', 5)
    await page.mouse.click(word.x, word.y)
    const editor = page.getByRole('textbox', { name: 'Instructions' })
    await expect(editor).toBeFocused()
    await expect.poll(async () => (await caret(page)).words).toBe('s, so pa|rt 15 sa')
    expect(Math.abs((await caret(page)).y - word.y)).toBeLessThan(24)
    await expect(bar).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 })
    // Up with the keys, past the top of the screen: the caret stays under the buttons.
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowUp')
    await expect
      .poll(async () => {
        const box = (await bar.boundingBox())!
        return (await caret(page)).y - (box.y + box.height)
      })
      .toBeGreaterThanOrEqual(0)

    // Edit, from the top of a long text, begins at its top; of a short one at its end, to write on.
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await page.evaluate(() => scrollTo(0, 0))
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await expect(editor).toBeFocused()
    await expect.poll(async () => (await caret(page)).words).toBe('|Part 1')
    expect(await page.evaluate(() => scrollY)).toBeLessThan(50)
    await page.keyboard.press('Escape')
    await ok(human.patch(`/api/projects/${project.id}`, { data: { instructions: 'Short.' } }))
    await page.reload()
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await expect(editor).toBeFocused()
    await expect.poll(async () => (await caret(page)).words).toBe('Short.|')
  })

test('a picture pasted into a text that takes none is answered, and the words typed stay', async ({
  page,
  api,
  human,
}) => {
  const project = await api.project()
  await ok(human.patch(`/api/projects/${project.id}`, { data: { instructions: 'Read the ticket.' } }))
  await page.goto(`/projects/${project.id}/instructions`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const text = page.getByRole('textbox', { name: 'Instructions' })
  await text.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' Look here:')
  await text.evaluate(
    (el, bytes) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    [...png()],
  )
  await expect(page.getByText('Files cannot be added to this text')).toHaveCount(1)
  await expect(text).toHaveText('Read the ticket. Look here:')
})
