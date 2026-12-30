import type { Locator, Page } from '@playwright/test'

import { canvasOf, png } from './files'
import { expect, test } from './fixtures'

/** The picture the canvas draws on, by its own accessible name. */
const pictureOf = (canvas: Locator) => canvas.getByRole('img', { name: 'Picture to annotate' })
const control = (canvas: Locator, name: string) => canvas.getByRole('button', { name, exact: true })
const words = (canvas: Locator) => canvas.getByRole('textbox', { name: 'Text', exact: true })

/** A ticket with a 300-pixel grey picture picked for its instructions: the annotate window is open on it. */
async function openCanvas(page: Page, t: { projectId: number; id: number }) {
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const chooser = page.waitForEvent('filechooser')
  await page
    .getByRole('region', { name: 'Instructions' })
    .getByRole('button', { name: /attach/i })
    .click()
  await (
    await chooser
  ).setFiles({ name: 'words.png', mimeType: 'image/png', buffer: png(300, [240, 240, 240]) })
  const canvas = canvasOf(page)
  await expect(pictureOf(canvas)).toBeVisible()
  // The dialog zooms in as it opens: a point of the picture is only where it measures once that has ended.
  await canvas.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  return canvas
}

/** A click on the picture, at a point of its own pixels. */
async function click(page: Page, canvas: Locator, x: number, y: number) {
  const box = (await pictureOf(canvas).boundingBox())!
  await page.mouse.click(box.x + x, box.y + y)
}

/** How many pixels of a part of the picture are in the marks' red, as the person sees it: the first letters'
 * part, since the caret is as red and stands after the last one. */
const ink = (canvas: Locator, [x, y, w, h]: [number, number, number, number]) =>
  pictureOf(canvas).evaluate(
    (el, [x, y, w, h]) => {
      const { data } = (el as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, w, h)
      let n = 0
      for (let i = 0; i < data.length; i += 4) if (data[i]! > 180 && data[i + 1]! < 120) n++
      return n
    },
    [x, y, w, h] as const,
  )

test('a click with the Text tool begins a text there, and what is typed is on the picture at once', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'Words on a picture' })
  const canvas = await openCanvas(page, t)
  await control(canvas, 'Text').click()

  await click(page, canvas, 40, 60)
  await page.keyboard.type('Frday')
  expect(await ink(canvas, [40, 60, 30, 20])).toBeGreaterThan(30)
  await page.keyboard.press('Enter')
  await expect(words(canvas)).not.toBeFocused()

  // A click on it takes it up again: a letter left out is put in.
  await click(page, canvas, 50, 68)
  await expect(words(canvas)).toHaveValue('Frday')
  await words(canvas).fill('Friday')

  // A click elsewhere begins another, and Attach takes both as they stand.
  await click(page, canvas, 40, 200)
  await expect(words(canvas)).toHaveValue('')
  await page.keyboard.type('8 pm')
  await control(canvas, 'Attach').click()
  await expect(canvas).toBeHidden()

  await expect.poll(async () => (await api.getTicket(t.id)).attachments.length).toBe(1)
  const { items } = (await api.getTicket(t.id)).attachments[0]!.annotations!
  expect(items.map((i) => [i.kind, i.text])).toEqual([
    ['text', 'Friday'],
    ['text', '8 pm'],
  ])
  expect(Math.abs(items[0]!.from![0] - 40)).toBeLessThan(3)
  expect(Math.abs(items[0]!.from![1] - 60)).toBeLessThan(3)
})

test('a text begun and left empty leaves nothing, and Escape ends the writing before it closes the window', async ({
  page,
  api,
}) => {
  const canvas = await openCanvas(page, await api.ticket({ title: 'Nothing written' }))
  await control(canvas, 'Text').click()
  await click(page, canvas, 40, 60)
  await expect(words(canvas)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(canvas).toBeVisible()
  await expect(words(canvas)).not.toBeFocused()
  await expect(control(canvas, 'Undo')).toBeDisabled()

  // Typed and taken back letter by letter: the mark goes with the last one, and the place is kept.
  await click(page, canvas, 40, 60)
  await page.keyboard.type('No')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  expect(await ink(canvas, [60, 60, 100, 20])).toBe(0)
  await page.keyboard.type('Yes')
  await page.keyboard.press('Escape')
  expect(await ink(canvas, [40, 60, 30, 20])).toBeGreaterThan(30)

  // The whole word is one step.
  await control(canvas, 'Undo').click()
  expect(await ink(canvas, [40, 60, 30, 20])).toBe(0)
  await control(canvas, 'Redo').click()
  expect(await ink(canvas, [40, 60, 30, 20])).toBeGreaterThan(30)
})

test('words typed before the place is chosen go where the next click lands, once', async ({ page, api }) => {
  const canvas = await openCanvas(page, await api.ticket({ title: 'Typed first' }))
  await control(canvas, 'Text').click()
  await words(canvas).fill('Here')
  await click(page, canvas, 40, 60)
  expect(await ink(canvas, [40, 60, 30, 20])).toBeGreaterThan(30)
  await expect(words(canvas)).toHaveValue('')

  // The next click does not stamp them again: it begins a text of its own.
  await click(page, canvas, 40, 200)
  await expect(words(canvas)).toBeFocused()
  await page.keyboard.type('There')
  expect(await ink(canvas, [40, 200, 30, 20])).toBeGreaterThan(30)
  expect(await ink(canvas, [40, 60, 30, 20])).toBeGreaterThan(30)
})

test('the Note tool puts the cursor in the note of the mark it clicks', async ({ page, api }) => {
  const canvas = await openCanvas(page, await api.ticket({ title: 'A note at once' }))
  await control(canvas, 'Box').click()
  const box = (await pictureOf(canvas).boundingBox())!
  await page.mouse.move(box.x + 60, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + 140, { steps: 4 })
  await page.mouse.up()

  await control(canvas, 'Note').click()
  await click(page, canvas, 100, 100)
  await page.keyboard.type('too dark')
  await expect(canvas.getByRole('listitem')).toHaveText('1. too dark')
})

test('a text too long for the room beside the click breaks, and no edge of the picture cuts it', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'A long text' })
  const canvas = await openCanvas(page, t)
  const said = 'Make this button a little larger, and move it up'
  await control(canvas, 'Text').click()
  // Near the corner: there is room for neither the line nor the ones after it.
  await click(page, canvas, 280, 285)
  await page.keyboard.type(said)
  await page.keyboard.press('Enter')
  expect(await ink(canvas, [140, 200, 150, 95])).toBeGreaterThan(200)
  expect(await ink(canvas, [299, 0, 1, 300])).toBe(0)
  expect(await ink(canvas, [0, 299, 300, 1])).toBe(0)

  // An agent reads the sentence, not the lines it was drawn in.
  await control(canvas, 'Attach').click()
  await expect(canvas).toBeHidden()
  await expect.poll(async () => (await api.getTicket(t.id)).attachments.length).toBe(1)
  const { items } = (await api.getTicket(t.id)).attachments[0]!.annotations!
  expect(items).toHaveLength(1)
  expect(items[0]!.text).toBe(said)
  expect(items[0]!).not.toHaveProperty('lines')
})
