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

/** Opens the annotate window on a tall picture, picked with the dialog's attach button. */
async function openTall(page: Page, projectId: number, title: string) {
  const dialog = await openNewTicket(page, projectId, title)
  const chooser = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: 'attach' }).click()
  await (
    await chooser
  ).setFiles({
    name: 'tall.png',
    mimeType: 'image/png',
    buffer: png(TALL.width, [250, 250, 250], 0, TALL.height),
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
 * the picture's own pixels (not the scaled ones).
 */
function fitsTheScreen(name: string) {
  test(name, async ({ page, project, human }) => {
    const { dialog, canvas } = await openTall(page, project.id, 'Tall picture')

    // The whole window, the toolbar and both buttons are on screen: nothing needs the page scrolled.
    await inViewport(page, canvasOf(page))
    await inViewport(page, control(canvas, 'Select'))
    await inViewport(page, control(canvas, 'Box'))
    await inViewport(page, control(canvas, 'Attach'))
    await inViewport(page, control(canvas, 'Attach original'))
    await inViewport(page, pictureOf(canvas))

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
    fitsTheScreen(FITS)
  })

  test.describe('on a small phone, 375 by 667', () => {
    test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true })
    fitsTheScreen(FITS)
  })

  test.describe('on a desktop, 1280 by 720', () => {
    test.use({ viewport: { width: 1280, height: 720 } })
    fitsTheScreen(FITS)
  })
})
