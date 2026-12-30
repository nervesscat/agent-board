import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { TicketFull, TicketRow } from '#/lib/api'
import type { Annotation } from '#/lib/annotations'
import { canvasOf, png } from './files'
import { expect, ok, test } from './fixtures'

/** A phone screenshot: tall, so the picture would overrun a phone's screen at its own size. */
const TALL = { width: 1179, height: 2556 }

/** The picture the canvas draws on, by its own accessible name. */
const pictureOf = (canvas: Locator) => canvas.getByRole('img', { name: 'Picture to annotate' })
const control = (canvas: Locator, name: string) => canvas.getByRole('button', { name, exact: true })

/** Opens the New ticket dialog on the project's features page. */
async function openNewTicket(page: Page, projectId: number, title: string) {
  await page.goto(`/projects/${projectId}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog', { name: 'New ticket' })
  await dialog.getByLabel('Title').fill(title)
  return dialog
}

/** Opens the annotate window on a tall picture, or one of the size given, picked with the dialog's attach button. */
async function openTall(page: Page, projectId: number, title: string, size = TALL) {
  const dialog = await openNewTicket(page, projectId, title)
  const chooser = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: 'attach' }).click()
  await (
    await chooser
  ).setFiles({
    name: 'tall.png',
    mimeType: 'image/png',
    buffer: png(size.width, [250, 250, 250], 0, size.height),
  })
  const canvas = canvasOf(page)
  await expect(pictureOf(canvas)).toBeVisible()
  // The dialog zooms in as it opens: a point of the picture is only where it measures once that has ended.
  await canvas.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  return { dialog, canvas }
}

/** A point of the picture, in the picture's own pixels, as a page position. */
async function at(canvas: Locator, [x, y]: [number, number]) {
  const el = pictureOf(canvas)
  const box = (await el.boundingBox())!
  const size = await el.evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height }))
  return { x: box.x + (x * box.width) / size.w, y: box.y + (y * box.height) / size.h }
}

/** A box between two points of the picture, drawn with the Box tool. */
async function drawBox(page: Page, canvas: Locator, from: [number, number], to: [number, number]) {
  await control(canvas, 'Box').click()
  const a = await at(canvas, from)
  const b = await at(canvas, to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
}

/** Whether a box lies inside the viewport, top to bottom and side to side. */
async function inViewport(page: Page, locator: Locator) {
  const box = (await locator.boundingBox())!
  const view = page.viewportSize()!
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  return box
}

/** Attaches the picture as drawn, creates the ticket with it, and returns the stored marks. */
async function attachAndCreate(
  human: APIRequestContext,
  projectId: number,
  dialog: Locator,
  canvas: Locator,
): Promise<Annotation> {
  await control(canvas, 'Attach').click()
  await expect(canvas).toBeHidden()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  const [row] = await ok<TicketRow[]>(human.get(`/api/projects/${projectId}/tickets`))
  const ticket = await ok<TicketFull>(human.get(`/api/tickets/${row!.id}`))
  expect(ticket.attachments).toHaveLength(1)
  const items = ticket.attachments[0]!.annotations!.items
  expect(items).toHaveLength(1)
  return items[0]!
}

/**
 * The window fits the screen with a tall picture: the picture shrinks to the room left and keeps its
 * shape, the toolbar and the buttons stay on screen without the page scrolling, and a drawn box lands at
 * the picture's own pixels (not the scaled ones). `share` is how much of the window's height it has at the least.
 */
function fitsTheScreen(name: string, share: number) {
  test(name, async ({ page, project, human }) => {
    const { dialog, canvas } = await openTall(page, project.id, 'Tall picture')

    // The whole window, the toolbar and both buttons are on screen: nothing needs the page scrolled.
    await inViewport(page, canvasOf(page))
    await inViewport(page, control(canvas, 'Select'))
    await inViewport(page, control(canvas, 'Box'))
    await inViewport(page, control(canvas, 'Attach'))
    await inViewport(page, control(canvas, 'Attach original'))
    await inViewport(page, pictureOf(canvas))

    // Most of the window is the picture's: on a phone the tools are their icons, in two rows.
    const all = (await canvasOf(page).boundingBox())!
    const picture = (await pictureOf(canvas).boundingBox())!
    expect(picture.height / all.height).toBeGreaterThan(share)

    // The picture is scaled, not cropped: its shape is the picture's own.
    // The client size leaves out the picture's border, so the ratio is the picture's own, to a pixel.
    const shown = await pictureOf(canvas).evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight }))
    expect(Math.abs(shown.w / shown.h - TALL.width / TALL.height)).toBeLessThan(0.01)
    expect(shown.h).toBeLessThan(TALL.height)

    // The page behind the window stays where it is.
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    // A box drawn on the scaled picture lands at the picture's own pixels.
    await drawBox(page, canvas, [300, 400], [900, 1600])
    const item = await attachAndCreate(human, project.id, dialog, canvas)
    expect(item.kind).toBe('rect')
    const rect = item.rect!
    expect(Math.abs(rect.x - 300)).toBeLessThan(3)
    expect(Math.abs(rect.y - 400)).toBeLessThan(3)
    expect(Math.abs(rect.w - 600)).toBeLessThan(3)
    expect(Math.abs(rect.h - 1200)).toBeLessThan(3)
  })
}

const FITS = 'fits the screen, keeps the shape, and maps a drawn box to the picture pixels'

test.describe('an attach window with a tall picture', () => {
  test.describe('on a phone, 390 by 844', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    fitsTheScreen(FITS, 0.6)
  })

  test.describe('on a small phone, 375 by 667', () => {
    test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true })
    fitsTheScreen(FITS, 0.5)
  })

  test.describe('on a desktop, 1280 by 720', () => {
    test.use({ viewport: { width: 1280, height: 720 } })
    fitsTheScreen(FITS, 0.5)
  })
})

/**
 * A photo from a phone has eleven of its own pixels in each pixel of the screen, a sharp screen's
 * screenshot three: a mark is as thick there as on a small picture, its text can be read, and a tap
 * beside it still picks it.
 */
function drawsAsLarge(name: string, size: { width: number; height: number }) {
  test(name, async ({ page, project, human }) => {
    const { dialog, canvas } = await openTall(page, project.id, 'A large picture', size)
    const shown = await pictureOf(canvas).evaluate((el) => el.getBoundingClientRect().width)
    const k = size.width / shown
    expect(k).toBeGreaterThan(2)

    await drawBox(page, canvas, [size.width * 0.2, size.height * 0.2], [size.width * 0.5, size.height * 0.4])
    await control(canvas, 'Text').click()
    await canvas.getByRole('textbox', { name: 'Text' }).fill('Larger, please')
    const place = await at(canvas, [size.width * 0.2, size.height * 0.6])
    await page.mouse.click(place.x, place.y)

    // A click with the pencil that slips by a pixel of the screen on the way is a dot of that size; a box
    // that slips so is no box.
    await control(canvas, 'Box').click()
    const slip = await at(canvas, [size.width * 0.8, size.height * 0.8])
    await page.mouse.move(slip.x, slip.y)
    await page.mouse.down()
    await page.mouse.move(slip.x + 2, slip.y + 2)
    await page.mouse.up()

    // Five pixels of the screen outside the box: near enough for a finger.
    await control(canvas, 'Select').click()
    const edge = await at(canvas, [size.width * 0.2, size.height * 0.3])
    await page.mouse.click(edge.x - 5, edge.y)
    await expect(canvas.getByRole('textbox', { name: 'Note' })).toBeEnabled()
    await canvas.getByRole('textbox', { name: 'Note' }).fill('this box')

    await control(canvas, 'Attach').click()
    await expect(canvas).toBeHidden()
    await dialog.getByRole('button', { name: 'Create' }).click()
    await expect(dialog).toBeHidden()
    const [row] = await ok<TicketRow[]>(human.get(`/api/projects/${project.id}/tickets`))
    const ticket = await ok<TicketFull>(human.get(`/api/tickets/${row!.id}`))
    const items = ticket.attachments[0]!.annotations!.items
    expect(items.map((i) => [i.kind, i.note])).toEqual([
      ['rect', 'this box'],
      ['text', undefined],
    ])
    // The slider's 4, in pixels of the screen; text is four times that.
    for (const item of items) expect(item.width / k).toBeCloseTo(4, 1)
  })
}

const LARGE = 'marks are as thick, and picked as easily, as on a small one'

test.describe('drawing on a large picture', () => {
  test.describe('a photo, on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    drawsAsLarge(LARGE, { width: 4032, height: 3024 })
  })

  test.describe("a sharp screen's screenshot, on a desktop", () => {
    test.use({ viewport: { width: 1280, height: 720 } })
    drawsAsLarge(LARGE, { width: 2880, height: 1800 })
  })
})
