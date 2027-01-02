import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { Gallery } from '#/lib/api'
import { fileSize, localDate, shiftDate } from '#/lib/format'
import { AGENT, e2eEnv } from './env'
import { uploadedAt } from './db'
import { type Api, expect, expectTooltip, ok, test } from './fixtures'
import { png, pdf } from './files'
import {
  addPosts,
  box,
  coveredAt,
  feedDrawn,
  longTicket,
  openLong,
  scrollTo,
  ticketHeader,
} from './scrolling'

/**
 * The project's Gallery: every file on its tickets as a grid, filtered by kind and upload day in the
 * URL, a page at a time; a tile opens its file in the lightbox and links to its ticket, and to the post
 * or reply it came with.
 */

type Row = { id: number }
type Upload = { id: number; url: string; size: number }

const env = e2eEnv()

// Not a playable video: enough for the tile to be a <video>, which only reads its metadata.
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01])

async function upload(ctx: APIRequestContext, name: string, data: Buffer, mime?: string) {
  return ok<Upload>(ctx.post('/api/uploads', { data: { name, base64: data.toString('base64'), mime } }))
}
const postWith = (ctx: APIRequestContext, ticketId: number, attachmentIds: number[], body = 'Files.') =>
  ok<Row>(ctx.post(`/api/tickets/${ticketId}/updates`, { data: { body, attachmentIds } }))

const gallery = (page: Page, projectId: number, search = '') =>
  page.goto(`/projects/${projectId}/gallery${search}`)
const tiles = (page: Page) => page.locator('li[data-file]')
const tile = (page: Page, name: string) => tiles(page).filter({ has: page.getByText(name, { exact: true }) })
const names = (page: Page) => tiles(page).locator('[data-slot="file-name"]')
/** The names on the tiles now: only once the tiles are known to be there (allInnerTexts does not wait). */
const tileNames = (page: Page) => names(page).allInnerTexts()
const thumb = (t: Locator) => t.getByRole('link', { name: /^Open (?!thread:).+\./ })

/**
 * What the pointer would hit at the middle of `l`, and which bar that is when a bar it is: the
 * ticket's own sticky header (`inTicketHeader`) or the one at the very top (`inTopBar`). A copy
 * button lets the pointer through until it is hovered or focused, so `l` has to be one of those for
 * this to say anything about it. `html` is what is there, for a failure that says what instead.
 */
const topAt = (l: Locator) =>
  l.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    const bar = hit?.closest('header') ?? null
    return {
      self: Boolean(hit && el.contains(hit)),
      inTicketHeader: Boolean(bar?.closest('main')),
      inTopBar: Boolean(bar && !bar.closest('main')),
      html: hit ? hit.outerHTML.slice(0, 120) : 'nothing',
    }
  })

/** Scrolls the page by `dy`, the way a wheel does, and returns where it landed. */
const scrollBy = (page: Page, dy: number) =>
  page.evaluate((dy) => {
    window.scrollBy(0, dy)
    return window.scrollY
  }, dy)

const typeChips = (page: Page) => page.getByRole('group', { name: 'File type' })
const chip = (page: Page, name: string) => typeChips(page).getByRole('button', { name, exact: true })
const dayButton = (page: Page, name: 'From' | 'To') =>
  page.getByRole('button', { name: new RegExp(`^${name}\\b`) })
const calendar = (page: Page) => page.locator('[data-slot="popover-content"]')

/**
 * Opens the From or To date picker on the month of `day` (YYYY-MM-DD), going back a month or two to
 * reach it, and returns that day's button.
 */
async function openOn(page: Page, name: 'From' | 'To', day: string) {
  await dayButton(page, name).click()
  const cell = calendar(page).locator(`td[data-day="${day}"]:not([data-outside]) button`)
  for (let back = 0; back < 3 && !(await cell.isVisible()); back++)
    await calendar(page)
      .getByRole('button', { name: /previous month/i })
      .click()
  return cell
}

/** Picks `day` (YYYY-MM-DD) in the From or To date picker. */
async function pickDay(page: Page, name: 'From' | 'To', day: string) {
  await (await openOn(page, name, day)).click()
  await expect(calendar(page)).toHaveCount(0)
}

const scrollsSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

test('the Gallery module lists the files with their size, uploader, time and ticket, and opens them in place', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Screens of the parser', status: 'in_progress' })
  const longName = 'a-very-long-file-name-for-the-screenshot-of-the-parser-error-dialog.png'
  const image = await upload(agent, longName, png(64))
  const doc = await upload(agent, 'spec.pdf', pdf('Spec'))
  const video = await upload(agent, 'clip.webm', WEBM, 'video/webm')
  const notes = await upload(agent, 'notes.md', Buffer.from('# Notes\n\nThe parser is fixed.'))
  const blob = await upload(agent, 'blob.bin', Buffer.alloc(3000, 1))
  await postWith(agent, t.id, [image.id, doc.id, video.id, notes.id, blob.id])

  // Every request the page makes, to show the PDF's bytes are not read before it is opened.
  const requested: string[] = []
  page.on('request', (r) => requested.push(new URL(r.url()).pathname))

  await page.goto(`/projects/${project.id}`)
  const link = page.getByRole('navigation').getByRole('link', { name: 'Gallery', exact: true })
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/gallery$`))
  await expect(link).toHaveClass(/active/)
  await expect(page.getByRole('heading', { level: 1, name: 'Gallery' })).toBeVisible()
  await expect(tiles(page)).toHaveCount(5)

  const shot = tile(page, longName)
  await expect(shot).toContainText('just now')
  await expect(shot).toContainText(`#${t.id} Screens of the parser`)
  // The name is cut short on the tile; the whole of it shows on hover, with the size, as do who and when exactly.
  await expectTooltip(shot.getByText(longName, { exact: true }), `${longName} · ${fileSize(image.size)}`)
  await expectTooltip(shot.locator('time'), new RegExp(`^By ${AGENT}, .*\\d`))

  // An image is its small copy, loaded lazily; a video only its first frame, never playing.
  await expect(thumb(shot).locator('img')).toHaveAttribute('loading', 'lazy')
  await expect(thumb(shot).locator('img')).toHaveAttribute('src', `${image.url}?size=small`)
  const clip = thumb(tile(page, 'clip.webm')).locator('video')
  await expect(clip).toHaveAttribute('preload', 'metadata')
  expect(await clip.evaluate((v: HTMLVideoElement) => v.autoplay || v.hasAttribute('autoplay'))).toBe(false)
  // A PDF, a text file and any other file are icons with their name.
  for (const name of ['spec.pdf', 'notes.md', 'blob.bin']) {
    await expect(thumb(tile(page, name)).locator('img, video, iframe, canvas')).toHaveCount(0)
    await expect(thumb(tile(page, name)).locator('svg')).toHaveCount(1)
  }
  await expect(thumb(tile(page, 'notes.md'))).toContainText('MD')

  await page.waitForLoadState('networkidle')
  expect(requested).toContain(image.url)
  expect(requested).not.toContain(doc.url)

  // Opened in place: the lightbox, stepping through the gallery's tiles; the URL stays on the gallery.
  const dialog = page.getByRole('dialog')
  await thumb(shot).click()
  await expect(dialog.locator(`img[src="${image.url}?size=screen"]`)).toBeVisible()
  await expect(dialog).toContainText('/ 5')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await thumb(tile(page, 'spec.pdf')).click()
  await expect(dialog.locator('iframe')).toHaveAttribute('src', doc.url)
  await expect.poll(() => requested.includes(doc.url)).toBe(true)
  await page.keyboard.press('Escape')

  await thumb(tile(page, 'notes.md')).click()
  await expect(dialog).toContainText('The parser is fixed.')
  await page.keyboard.press('Escape')

  await thumb(tile(page, 'blob.bin')).click()
  await expect(dialog.getByText('No preview for this file type.')).toBeVisible()
  // The panel's own Download link (the header's is an icon).
  await expect(dialog.getByText('Download', { exact: true })).toHaveAttribute('href', blob.url)
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/gallery$`))
})

test('an annotated picture lists its notes in the gallery lightbox', async ({
  page,
  project,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'An annotated screenshot' })
  // What the canvas stores beside the flattened picture: each mark, and what it means.
  const annotations = {
    version: 1,
    width: 1600,
    height: 1200,
    items: [
      {
        id: 'mark-1',
        kind: 'rect',
        color: '#e11d48',
        width: 4,
        rect: { x: 4, y: 4, w: 40, h: 40 },
        note: 'the header is missing',
      },
    ],
  }
  const image = await ok<Upload>(
    human.post('/api/uploads', {
      multipart: {
        file: { name: 'shot.png', mimeType: 'image/png', buffer: png(1600, [220, 40, 40], 0, 1200) },
        annotations: JSON.stringify(annotations),
      },
    }),
  )
  await postWith(human, t.id, [image.id])

  await gallery(page, project.id)
  await thumb(tile(page, 'shot.png')).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator(`img[src="${image.url}?size=screen"]`)).toBeVisible()
  // The notes ride with the picture into the lightbox, numbered as the picture numbers them.
  const notes = dialog.locator('[aria-label="Notes on the picture"]')
  await expect(notes).toContainText('1. the header is missing')

  // Beside the picture on a wide window, under it on a narrow one, never over the marks they explain.
  const picture = dialog.locator(`img[src="${image.url}?size=screen"]`)
  const over = async () => {
    const [a, b] = [(await picture.boundingBox())!, (await notes.boundingBox())!]
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  }
  await expect.poll(over).toBe(false)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(notes).toBeVisible()
  await expect.poll(over).toBe(false)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('an image tile copies the image to the clipboard from its own button, and no other file has one', async ({
  page,
  context,
  project,
  api,
  agent,
}, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: env.baseURL })
  const t = await api.ticket({ title: 'Copied screens', status: 'in_progress' })
  const image = await upload(agent, 'shot.png', png(64))
  const doc = await upload(agent, 'spec.pdf', pdf('Spec'))
  await postWith(agent, t.id, [image.id, doc.id])

  await gallery(page, project.id)
  const shot = tile(page, 'shot.png')
  const copy = shot.getByRole('button', { name: 'Copy image' })
  await expect(copy).toHaveCount(1)
  // Only images: a PDF tile has no button at all.
  await expect(tile(page, 'spec.pdf').getByRole('button', { name: 'Copy image' })).toHaveCount(0)

  // Out of the way until the tile is hovered.
  await expect(copy).toHaveCSS('opacity', '0')
  await shot.hover()
  await expect(copy).toHaveCSS('opacity', '1')
  await page.screenshot({ path: testInfo.outputPath('gallery-copy-image.png') })

  await copy.click()
  // Says it copied, then goes back on its own.
  await expect(copy).toHaveAttribute('data-state', 'copied')
  await expect(copy).toHaveAttribute('data-state', 'idle', { timeout: 5000 })
  // The image itself is on the clipboard, not a link or its name.
  const types = await page.evaluate(async () =>
    (await navigator.clipboard.read()).flatMap((item) => item.types),
  )
  expect(types).toContain('image/png')

  // Copying never opened the lightbox; a click on the tile still does.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await thumb(shot).click()
  await expect(page.getByRole('dialog').locator(`img[src="${image.url}?size=screen"]`)).toBeVisible()
})

test('a file attached meanwhile shows in a gallery left open, and the times go on', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Files as they come', status: 'in_progress' })
  const first = await upload(agent, 'first.csv', Buffer.from('a\n'), 'text/csv')
  await postWith(agent, t.id, [first.id])
  await page.clock.install()
  await gallery(page, project.id)
  await expect(tile(page, 'first.csv')).toContainText('just now')
  const second = await upload(agent, 'second.csv', Buffer.from('b\n'), 'text/csv')
  await postWith(agent, t.id, [second.id])
  await page.clock.fastForward('05:00')
  await expect(tile(page, 'second.csv')).toBeVisible()
  await expect(tile(page, 'first.csv')).toContainText('5 min ago')
})

test('a file on a post says its size as the Gallery does, a tiny one and a large one too', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Files to import', status: 'in_progress' })
  const tiny = await upload(agent, 'one-mistake.csv', Buffer.from('sku;name;price\n'), 'text/csv')
  const large = await upload(agent, 'catalogue.csv', Buffer.alloc(2_500_000, 'x'), 'text/csv')
  await ok(
    agent.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'Two files.', attachmentIds: [tiny.id, large.id], progress: false },
    }),
  )
  const sizes = { 'one-mistake.csv': '15 B', 'catalogue.csv': '2.4 MB' }
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  for (const [name, size] of Object.entries(sizes))
    await expect(page.getByRole('article').getByRole('link', { name })).toHaveText(`${name} (${size})`)
  await page.goto(`/projects/${project.id}/gallery`)
  for (const [name, size] of Object.entries(sizes))
    await expectTooltip(
      page.getByRole('listitem').filter({ hasText: name }).getByText(name, { exact: true }),
      `${name} · ${size}`,
    )
})

test('a small picture on a ticket opens when it is pressed: the copy button is in the viewer', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'An icon', status: 'in_progress' })
  const icon = await upload(agent, 'icon.png', png(40))
  await ok(
    agent.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'The icon.', attachmentIds: [icon.id], progress: false },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await page.getByRole('img', { name: 'icon.png' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Copy image' })).toBeVisible()
})

test('an image attachment on a ticket, and the lightbox it opens, copy it from their own button', async ({
  page,
  context,
  project,
  api,
  agent,
}, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: env.baseURL })
  const t = await api.ticket({ title: 'Screens on a ticket', status: 'in_progress' })
  const shot = await upload(agent, 'ticket-shot.png', png(240))
  const doc = await upload(agent, 'ticket-spec.pdf', pdf('Spec'))
  // In the Main tab, where the page opens.
  await ok(
    agent.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'Two files.', attachmentIds: [shot.id, doc.id], progress: false },
    }),
  )

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const picture = page.getByRole('img', { name: 'ticket-shot.png' })
  const copy = picture.locator('xpath=../..').getByRole('button', { name: 'Copy image' })
  await expect(copy).toHaveCount(1)
  // The image has one; the PDF beside it none.
  await expect(page.getByRole('button', { name: 'Copy image' })).toHaveCount(1)
  await expect(page.getByRole('link').filter({ hasText: 'ticket-spec.pdf' }).getByRole('button')).toHaveCount(
    0,
  )

  // Out of the way until the thumbnail is hovered, as on the gallery's tiles. Hover its far corner: the
  // button sits over the top-right one.
  await page.mouse.move(0, 0)
  await expect(copy).toHaveCSS('opacity', '0')
  await picture.hover({ position: { x: 4, y: 4 } })
  await expect(copy).toHaveCSS('opacity', '1')
  await page.screenshot({ path: testInfo.outputPath('attachment-copy.png') })

  await copy.click()
  await expect(copy).toHaveAttribute('data-state', 'copied')
  const types = await page.evaluate(async () =>
    (await navigator.clipboard.read()).flatMap((item) => item.types),
  )
  expect(types).toContain('image/png')
  // Copying never opened the lightbox; the picture still does.
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.mouse.move(0, 0)
  await picture.click({ position: { x: 4, y: 4 } })
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator(`img[src="${shot.url}?size=screen"]`)).toBeVisible()
  // The same button in the viewer's top-right corner, always shown there.
  const opened = dialog.getByRole('button', { name: 'Copy image' })
  await expect(opened).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('lightbox-copy.png') })
  await opened.click()
  await expect(opened).toHaveAttribute('data-state', 'copied')
  await page.keyboard.press('Escape')

  // A PDF opens in the viewer without one.
  await page.getByRole('link').filter({ hasText: 'ticket-spec.pdf' }).click()
  await expect(dialog.locator('iframe')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Copy image' })).toHaveCount(0)
})

test("an attachment's copy button goes under the ticket's sticky header as the picture scrolls beneath it", async ({
  page,
  context,
  project,
  api,
  human,
  agent,
}, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: env.baseURL })
  // The picture is the newest post, at the top of a feed several screens long below it: the page can
  // scroll it up under the header, and go on past it.
  const t = await api.ticket({
    title: 'Screens down a long feed',
    status: 'in_progress',
    body: Array.from({ length: 4 }, (_, i) => `Paragraph ${i + 1} of the instructions.`).join('\n\n'),
  })
  await addPosts(human, t.id)
  const shot = await upload(agent, 'scrolled-shot.png', png(240))
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: { body: 'A picture.', attachmentIds: [shot.id], progress: false },
    }),
  )
  await openLong(page, `/projects/${project.id}/features/${t.id}`)

  const picture = page.getByRole('img', { name: 'scrolled-shot.png' })
  const copy = picture.locator('xpath=../..').getByRole('button', { name: 'Copy image' })
  const header = ticketHeader(page)
  // The header's last row: the step controls, the pager among them.
  const pager = header.locator('> div').last()

  // Reached by the keyboard, which shows the button too, and leaves it taking the pointer: a hit
  // test at its middle then means something.
  await picture.locator('xpath=..').focus()
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS('opacity', '1')

  // Down the page, past where its header stops at the top: it stays put from here on, whatever the
  // page does under it.
  await scrollTo(page, 1000)
  const pagerBefore = await box(pager)
  const at = await box(copy)
  const dy = at.y + at.height / 2 - (pagerBefore.y + pagerBefore.height / 2)
  // The thumbnail's top-right corner, the button with it, now lies in the pager's row.
  await scrollBy(page, dy)
  expect((await box(pager)).y).toBe(pagerBefore.y)
  const under = await box(copy)
  expect(under.y + under.height / 2).toBeGreaterThanOrEqual(pagerBefore.y)
  expect(under.y + under.height / 2).toBeLessThanOrEqual(pagerBefore.y + pagerBefore.height)
  await page.screenshot({ path: testInfo.outputPath('attachment-under-header.png') })

  // A click there lands on the header, the pager in it, not on the button the thumbnail carries.
  const scrolled = await topAt(copy)
  expect(scrolled.self, scrolled.html).toBe(false)
  expect(scrolled.inTicketHeader, scrolled.html).toBe(true)

  // Back up where the picture shows whole: the button takes the click at its middle again, and it
  // copies the picture without opening it.
  await scrollBy(page, -300)
  const open = await topAt(copy)
  expect(open.self, open.html).toBe(true)
  await copy.click()
  await expect(copy).toHaveAttribute('data-state', 'copied')
  const types = await page.evaluate(async () =>
    (await navigator.clipboard.read()).flatMap((item) => item.types),
  )
  expect(types).toContain('image/png')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('an image tile scrolled under the top bar keeps the bar over its copy button', async ({
  page,
  context,
  project,
  api,
  agent,
}, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: env.baseURL })
  // Enough tiles for the grid to scroll a row up under the top bar.
  const t = await api.ticket({ title: 'A grid to scroll', status: 'in_progress' })
  const ids: number[] = []
  for (let i = 0; i < 18; i++)
    ids.push((await upload(agent, `grid-${String(i).padStart(2, '0')}.png`, png())).id)
  await postWith(agent, t.id, ids)

  await gallery(page, project.id)
  // The newest, which is the first tile: the row that can be scrolled up under the bar.
  const shot = tiles(page).first()
  const copy = shot.getByRole('button', { name: 'Copy image' })
  const bar = page.getByRole('banner')

  // The keyboard shows the button and leaves it taking the pointer, as on a ticket's attachment.
  await thumb(shot).focus()
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS('opacity', '1')

  // The first row scrolls up until the button's middle is under the bar at the top.
  const barBefore = await box(bar)
  const at = await box(copy)
  const dy = at.y + at.height / 2 - (barBefore.y + barBefore.height / 2)
  expect(dy).toBeGreaterThan(0)
  await scrollBy(page, dy)
  expect((await box(bar)).y).toBe(barBefore.y)
  const under = await box(copy)
  expect(under.y + under.height / 2).toBeGreaterThanOrEqual(barBefore.y)
  expect(under.y + under.height / 2).toBeLessThanOrEqual(barBefore.y + barBefore.height)
  await page.screenshot({ path: testInfo.outputPath('tile-under-top-bar.png') })

  // The bar takes the click there, never the tile's button.
  const scrolled = await topAt(copy)
  expect(scrolled.self, scrolled.html).toBe(false)
  expect(scrolled.inTopBar, scrolled.html).toBe(true)

  // Back down, the button is over its own tile again: it copies the picture and opens nothing.
  await scrollBy(page, -dy)
  const open = await topAt(copy)
  expect(open.self, open.html).toBe(true)
  await copy.click()
  await expect(copy).toHaveAttribute('data-state', 'copied')
  const types = await page.evaluate(async () =>
    (await navigator.clipboard.read()).flatMap((item) => item.types),
  )
  expect(types).toContain('image/png')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the type, day and archived filters live in the URL, survive a reload, and show an empty state', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  await gallery(page, project.id)
  await expect(page.getByText('No files on this project yet.')).toBeVisible()

  const t = await api.ticket({ title: 'Filtered', status: 'in_progress' })
  const files = [
    await upload(agent, 'shot.png', png()),
    await upload(agent, 'spec.pdf', pdf()),
    await upload(agent, 'notes.md', Buffer.from('notes')),
  ]
  await postWith(
    agent,
    t.id,
    files.map((f) => f.id),
  )
  // A done ticket the human archived: its file shows only with Include archived.
  const old = await api.ticket({ title: 'Shipped long ago', status: 'done' })
  const archivedFile = await upload(agent, 'archived.png', png())
  await postWith(agent, old.id, [archivedFile.id])
  await ok(human.post(`/api/tickets/${old.id}/archive`))
  // All uploaded on one local day, a minute apart in this order: the day filters and the order then
  // hold in any time zone and at any hour the test runs, midnight too. The 15th of last month: the
  // days around it, and three days before it, are in its month whatever today's date is.
  const now = new Date()
  const day = localDate(new Date(now.getFullYear(), now.getMonth() - 1, 15))
  for (const [i, f] of [...files, archivedFile].entries()) uploadedAt(f.id, new Date(`${day}T12:0${i}:00`))

  await gallery(page, project.id)
  await expect(tiles(page)).toHaveCount(3)
  // The kinds are chips like the PR queue's, any number on at once; no checkboxes.
  await expect(typeChips(page).getByRole('button')).toHaveText([
    'Images',
    'Videos',
    'PDFs',
    'Documents and text',
    'Other',
  ])
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  // How many files a filter leaves stands beside it, and only then.
  await expect(page.getByRole('status', { name: /files?$/ })).toHaveCount(0)
  await chip(page, 'Images').click()
  await expect(page.getByRole('status', { name: '1 file' })).toBeVisible()
  await chip(page, 'PDFs').click()
  await expect(page).toHaveURL(/[?&]type=image(,|%2C)pdf(&|$)/)
  await expect(tiles(page)).toHaveCount(2)
  expect((await tileNames(page)).sort()).toEqual(['shot.png', 'spec.pdf'])
  await expect(chip(page, 'Images')).toHaveAttribute('aria-pressed', 'true')
  await expect(chip(page, 'Images')).toHaveAttribute('data-active', '')
  await expect(chip(page, 'Videos')).toHaveAttribute('aria-pressed', 'false')
  // Off again, and on: the URL follows each toggle.
  await chip(page, 'PDFs').click()
  await expect(page).toHaveURL(/[?&]type=image(&|$)/)
  await expect(tiles(page)).toHaveCount(1)
  await chip(page, 'PDFs').click()
  await expect(page).toHaveURL(/[?&]type=image(,|%2C)pdf(&|$)/)

  // The days are date pickers, each a button opening a calendar; no native date inputs.
  await expect(page.locator('input[type="date"]')).toHaveCount(0)
  await expect(dayButton(page, 'From')).toHaveText('From')
  await expect(dayButton(page, 'To')).toHaveText('To')
  await pickDay(page, 'From', day)
  await expect(page).toHaveURL(new RegExp(`from=${day}`))
  // To cannot be before From: the day before it is off.
  await openOn(page, 'To', day)
  await expect(
    calendar(page).locator(`td[data-day="${shiftDate(day, -1)}"]:not([data-outside]) button`),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(calendar(page)).toHaveCount(0)
  await pickDay(page, 'To', day)
  await expect(page).toHaveURL(new RegExp(`to=${day}`))
  await expect(tiles(page)).toHaveCount(2)
  // And From cannot be after To.
  await openOn(page, 'From', day)
  await expect(
    calendar(page).locator(`td[data-day="${shiftDate(day, 1)}"]:not([data-outside]) button`),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(calendar(page)).toHaveCount(0)
  const shown = new Date(`${day}T00:00:00`).toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
  await expect(dayButton(page, 'From')).toHaveText(shown)

  await page.reload()
  await expect(tiles(page)).toHaveCount(2)
  expect((await tileNames(page)).sort()).toEqual(['shot.png', 'spec.pdf'])
  await expect(chip(page, 'Images')).toHaveAttribute('aria-pressed', 'true')
  await expect(chip(page, 'PDFs')).toHaveAttribute('aria-pressed', 'true')
  await expect(chip(page, 'Videos')).toHaveAttribute('aria-pressed', 'false')
  await expect(dayButton(page, 'From')).toHaveText(shown)
  await expect(dayButton(page, 'To')).toHaveText(shown)

  // Each day clears on its own.
  await page.getByRole('button', { name: 'Clear To' }).click()
  await expect(page).not.toHaveURL(/[?&]to=/)
  await expect(page).toHaveURL(new RegExp(`from=${day}`))
  await expect(dayButton(page, 'To')).toHaveText('To')
  await page.getByRole('button', { name: 'Clear From' }).click()
  await expect(page).not.toHaveURL(/[?&]from=/)
  await expect(dayButton(page, 'From')).toHaveText('From')
  await expect(tiles(page)).toHaveCount(2)

  // A day with no upload: the empty state, and no error.
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await pickDay(page, 'From', shiftDate(day, -3))
  await pickDay(page, 'To', shiftDate(day, -1))
  await expect(page.getByText('No files match these filters.')).toBeVisible()
  await page.locator('[data-slot="empty"]').getByRole('button', { name: 'Reset filters' }).click()
  await expect(tiles(page)).toHaveCount(3)
  expect(errors).toEqual([])

  const archived = page.getByRole('switch', { name: 'Include archived' })
  await archived.click()
  await expect(page).toHaveURL(/[?&]archived=include/)
  await expect(tile(page, 'archived.png')).toContainText(`#${old.id} Shipped long ago`)
  await expect(tiles(page)).toHaveCount(4)
  await page.reload()
  await expect(archived).toBeChecked()
  await expect(tiles(page)).toHaveCount(4)
  // The switch is kept for the project, so it goes off again before the plain visits below.
  await archived.click()
  await expect(tiles(page)).toHaveCount(3)

  // Oldest first, from the URL. The tiles come once the list has loaded: wait for them, in order.
  await gallery(page, project.id, '?sort=oldest')
  await expect(names(page)).toHaveText(['shot.png', 'spec.pdf', 'notes.md'])
  await gallery(page, project.id)
  await expect(names(page)).toHaveText(['notes.md', 'spec.pdf', 'shot.png'])

  // Values it does not know are left out: the gallery unfiltered on that count.
  await gallery(page, project.id, '?type=bogus&from=someday&sort=sideways')
  await expect(tiles(page)).toHaveCount(3)
  await expect(chip(page, 'Images')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('combobox', { name: 'Sort' })).toContainText('Newest first')
  await expect(names(page)).toHaveText(['notes.md', 'spec.pdf', 'shot.png'])
  await expect(page.getByText('No files match')).toHaveCount(0)
})

test('the count and what stands after it stay while the files of the next filter are on their way', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Filtered', status: 'in_progress' })
  const shot = await upload(agent, 'shot.png', png(64))
  const spec = await upload(agent, 'spec.pdf', pdf('a document'))
  await postWith(agent, t.id, [shot.id, spec.id])
  await gallery(page, project.id)
  await chip(page, 'Images').click()
  const count = page.getByRole('status', { name: /files?$/ })
  await expect(count).toHaveAccessibleName('1 file')
  const reset = page.getByRole('button', { name: 'Reset filters' })
  const at = (await reset.boundingBox())!.x

  let go: () => void = () => {}
  const held = new Promise<void>((resolve) => (go = resolve))
  await page.route(/\/gallery\?.*pdf/i, async (route) => {
    await held
    await route.continue()
  })
  await chip(page, 'PDFs').click()
  await expect(page.locator('[aria-busy="true"]', { has: tiles(page) })).toBeVisible()
  await expect(count).toHaveAccessibleName('1 file')
  expect((await reset.boundingBox())!.x).toBe(at)
  go()
  await expect(count).toHaveAccessibleName('2 files')
})

test('the sort control offers every order with an icon, names the current one on hover, and keeps it in the URL', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Sorted', status: 'in_progress' })
  // Uploaded in this order, a minute apart; names, sizes and kinds each in another order.
  const named = ['beta.pdf', 'Alpha.png', 'gamma.md', 'delta.png']
  const made = [
    await upload(agent, named[0]!, pdf('a longer document than the others, by a fair few bytes')),
    await upload(agent, named[1]!, png(8)),
    await upload(agent, named[2]!, Buffer.from('a note')),
    await upload(agent, named[3]!, png(64)),
  ]
  await postWith(
    agent,
    t.id,
    made.map((f) => f.id),
  )
  const day = shiftDate(localDate(), -2)
  for (const [i, f] of made.entries()) uploadedAt(f.id, new Date(`${day}T12:0${i}:00`))
  const bySize = made
    .map((f, i) => ({ ...f, name: named[i]! }))
    .sort((a, b) => b.size - a.size || b.id - a.id)
    .map((f) => f.name)

  await gallery(page, project.id)
  await expect(names(page)).toHaveText(['delta.png', 'gamma.md', 'Alpha.png', 'beta.pdf'])
  const sort = page.getByRole('combobox', { name: 'Sort' })
  await expect(sort).toContainText('Newest first')
  // The order's icon, then the chevron.
  await expect(sort.locator('svg')).toHaveCount(2)
  await expectTooltip(sort, 'Sort: Newest first')
  await expect(sort).not.toHaveAttribute('title')

  await sort.click()
  const options = page.getByRole('option')
  await expect(options).toHaveText([
    'Newest first',
    'Oldest first',
    'Name A to Z',
    'Name Z to A',
    'Largest first',
    'Smallest first',
    'By type',
  ])
  for (const option of await options.all()) await expect(option.locator('svg').first()).toBeVisible()
  await page.getByRole('option', { name: 'Name A to Z' }).click()
  await expect(page).toHaveURL(/[?&]sort=name(&|$)/)
  await expect(names(page)).toHaveText(['Alpha.png', 'beta.pdf', 'delta.png', 'gamma.md'])
  await page.reload()
  await expect(names(page)).toHaveText(['Alpha.png', 'beta.pdf', 'delta.png', 'gamma.md'])
  await expect(sort).toContainText('Name A to Z')
  await expectTooltip(sort, 'Sort: Name A to Z')

  const orders: [string, string, string[]][] = [
    ['Name Z to A', 'name-desc', ['gamma.md', 'delta.png', 'beta.pdf', 'Alpha.png']],
    ['Largest first', 'largest', bySize],
    ['Smallest first', 'smallest', [...bySize].reverse()],
    ['By type', 'type', ['Alpha.png', 'delta.png', 'beta.pdf', 'gamma.md']],
    ['Oldest first', 'oldest', ['beta.pdf', 'Alpha.png', 'gamma.md', 'delta.png']],
  ]
  for (const [label, key, order] of orders) {
    await sort.click()
    await page.getByRole('option', { name: label }).click()
    await expect(page).toHaveURL(new RegExp(`[?&]sort=${key}(&|$)`))
    await expect(names(page)).toHaveText(order)
  }
  // Newest first is the default: no sort in the URL.
  await sort.click()
  await page.getByRole('option', { name: 'Newest first' }).click()
  await expect(page).not.toHaveURL(/[?&]sort=/)
  await expect(names(page)).toHaveText(['delta.png', 'gamma.md', 'Alpha.png', 'beta.pdf'])
})

test("a tile links to its ticket, a lane's to the top-level ticket, and a thread link lands on the post or reply, marked", async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  let thread = { post: 0, reply: 0 }
  // The reply is deep down a long feed, in a thread that loads only once opened.
  const t = await longTicket(api, human, 'Deep thread', 'in_progress', async (id) => {
    const p = await ok<Row>(
      human.post(`/api/tickets/${id}/updates`, { data: { body: 'Does it render?', progress: false } }),
    )
    const shot = await upload(agent, 'reply-shot.png', png())
    const r = await ok<Row>(
      agent.post('/api/comments', {
        data: { parentType: 'update', parentId: p.id, body: 'It does, see this.', attachmentIds: [shot.id] },
      }),
    )
    thread = { post: p.id, reply: r.id }
  })
  const postFile = await upload(agent, 'post-shot.png', png())
  const post = await postWith(agent, t.id, [postFile.id], 'A post with a file.')
  await ok(
    human.post(`/api/tickets/${t.id}/attachments`, {
      data: { attachmentIds: [(await upload(human, 'brief.pdf', pdf())).id] },
    }),
  )
  const lane = await ok<Row>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'The lane', parentId: t.id, status: 'in_progress' },
    }),
  )
  const lanePost = await postWith(agent, lane.id, [(await upload(agent, 'lane-shot.png', png())).id])

  await gallery(page, project.id)
  await expect(tiles(page)).toHaveCount(4)
  // A lane's file is under its top-level ticket, with the lane named below it.
  const laneTile = tile(page, 'lane-shot.png')
  await expect(laneTile).toContainText(`#${t.id} Deep thread`)
  await expect(laneTile).toContainText(`in lane #${lane.id} The lane`)
  await expectTooltip(laneTile.getByText(`in lane #${lane.id} The lane`), `In lane #${lane.id} The lane`)
  // Instructions have no post to land on: only the ticket.
  await expect(tile(page, 'brief.pdf').getByRole('link', { name: 'Open thread' })).toHaveCount(0)
  await expect(tile(page, 'brief.pdf').getByRole('link', { name: `#${t.id} Deep thread` })).toHaveAttribute(
    'href',
    `/projects/${project.id}/features/${t.id}`,
  )

  await laneTile.getByRole('link', { name: `#${t.id} Deep thread` }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${t.id}$`))
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Deep thread')

  // The lane's post is shown on the top-level ticket's page, its lanes' posts folded in, and marked.
  await gallery(page, project.id)
  await tile(page, 'lane-shot.png').getByRole('link', { name: 'Open thread' }).click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#post-${lanePost.id}$`))
  // An agent's progress post is in the Agents tab, which the link opens; the long feed is in Main.
  const shown = page.locator(`#post-${lanePost.id}`)
  await expect(shown).toHaveAttribute('data-revealed', '')
  await expect(page.locator('[data-revealed]')).toHaveCount(1)
  await expect(shown).toBeInViewport()
  await expect(shown).toContainText('The lane')

  await gallery(page, project.id)
  const replyLink = tile(page, 'reply-shot.png').getByRole('link', { name: 'Open thread' })
  await expect(replyLink).toHaveAttribute(
    'href',
    `/projects/${project.id}/features/${t.id}#post-${thread.post}-reply-${thread.reply}`,
  )
  await replyLink.click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#post-${thread.post}-reply-${thread.reply}$`))
  await feedDrawn(page)
  const reply = page.locator(`#reply-${thread.reply}`)
  await expect(reply).toHaveAttribute('data-revealed', '')
  await expect(page.locator('[data-revealed]')).toHaveCount(1)
  await expect(reply).toBeInViewport()
  await expect(reply).toContainText('It does, see this.')
  // Below the ticket's stuck header, with nothing drawn over it.
  const header = await box(ticketHeader(page))
  expect((await box(reply)).y).toBeGreaterThanOrEqual(header.y + header.height - 1)
  expect(await coveredAt(reply, 6)).toEqual([])

  await gallery(page, project.id)
  await tile(page, 'post-shot.png').getByRole('link', { name: 'Open thread' }).click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}#post-${post.id}$`))
  await expect(page.locator(`#post-${post.id}`)).toHaveAttribute('data-revealed', '')
  await expect(page.locator(`#post-${post.id}`)).toBeInViewport()
})

/** `count` small files on one post of a new ticket, each its own upload. */
async function manyFiles(api: Api, agent: APIRequestContext, count: number) {
  const t = await api.ticket({ title: 'Many files' })
  const ids: number[] = []
  for (let i = 0; i < count; i++)
    ids.push(
      (
        await upload(
          agent,
          `build-output-with-a-rather-long-name-number-${String(i).padStart(3, '0')}.bin`,
          Buffer.from([i]),
        )
      ).id,
    )
  await postWith(agent, t.id, ids)
  return t
}

const more = (page: Page) => page.locator('[data-slot="more-files"]')

test('a large gallery comes a page at a time, the next as the grid is scrolled to its end', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  await manyFiles(api, agent, 61)
  const first = await ok<Gallery>(human.get(`/api/projects/${project.id}/gallery`))
  expect(first.items).toHaveLength(60)
  expect(first.next).toBeTruthy()

  await gallery(page, project.id)
  await expect(tiles(page)).toHaveCount(60)
  // Nothing more until the end of the grid nears the screen.
  await expect(more(page)).not.toBeInViewport()
  await page.waitForLoadState('networkidle')
  await expect(tiles(page)).toHaveCount(60)

  await more(page).scrollIntoViewIfNeeded()
  await expect(tiles(page)).toHaveCount(61)
  // After the last page there is nothing more to load.
  await expect(more(page)).toHaveCount(0)
  // The last page brought the oldest, and none twice.
  expect(new Set(await tileNames(page)).size).toBe(61)
  await expect(tiles(page).last()).toContainText('number-000.bin')

  // The lightbox steps through every tile loaded.
  await thumb(tiles(page).last()).click()
  await expect(page.getByRole('dialog')).toContainText('61 / 61')
})

test('tabbing through the tiles to the last loads the next page too, and on into it', async ({
  page,
  project,
  api,
  agent,
}) => {
  await manyFiles(api, agent, 61)
  await gallery(page, project.id)
  await expect(tiles(page)).toHaveCount(60)
  // From a tile some rows above the end, by the keyboard alone: each Tab scrolls the focused link into
  // view, and the end of the grid with it, until the next page comes and Tab goes on into it.
  await thumb(tiles(page).nth(44)).focus()
  const focusedTile = () =>
    page.evaluate(() => {
      const li = document.activeElement?.closest('li[data-file]')
      return li ? [...document.querySelectorAll('li[data-file]')].indexOf(li) : -1
    })
  let at = await focusedTile()
  for (let presses = 0; at < 60 && presses < 200; presses++) {
    await page.keyboard.press('Tab')
    at = await focusedTile()
  }
  expect(at).toBe(60)
  await expect(tiles(page)).toHaveCount(61)
  await expect(tiles(page).nth(60)).toContainText('number-000.bin')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('no sideways scroll at 390px: filters, tiles with long names, and the next page as it scrolls', async ({
    page,
    project,
    api,
    agent,
  }) => {
    await manyFiles(api, agent, 61)
    const today = localDate()
    await gallery(
      page,
      project.id,
      `?type=other,docs&archived=include&from=${today}&to=${today}&sort=name-desc`,
    )
    await expect(tiles(page)).toHaveCount(60)
    // The chips scroll inside their own row instead of wrapping; each is reachable and inside the screen.
    await expect(chip(page, 'Other')).toHaveAttribute('aria-pressed', 'true')
    for (const control of [
      ...(await typeChips(page).getByRole('button').all()),
      dayButton(page, 'From'),
      dayButton(page, 'To'),
      page.getByRole('combobox', { name: 'Sort' }),
    ]) {
      await expect(control).toBeVisible()
      await control.scrollIntoViewIfNeeded()
      const b = await box(control)
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(390)
    }
    expect(await scrollsSideways(page)).toBe(false)
    // One tile per row on a phone: the gallery's cards get the whole width.
    const [a, b, c] = await Promise.all([0, 1, 2].map((i) => box(tiles(page).nth(i))))
    expect(a!.y).toBeLessThan(b!.y)
    expect(b!.y).toBeLessThan(c!.y)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await expect(tiles(page)).toHaveCount(61)
    await expect(more(page)).toHaveCount(0)
    expect(new Set(await tileNames(page)).size).toBe(61)
    expect(await scrollsSideways(page)).toBe(false)
  })

  test('the copy button on an image tile is shown without a hover, and is big enough to tap', async ({
    page,
    project,
    api,
    agent,
  }) => {
    const t = await api.ticket({ title: 'Phone copy', status: 'in_progress' })
    await postWith(agent, t.id, [(await upload(agent, 'phone.png', png())).id])
    await gallery(page, project.id)
    const copy = tile(page, 'phone.png').getByRole('button', { name: 'Copy image' })
    await expect(copy).toHaveCSS('opacity', '1')
    const b = await box(copy)
    expect(b.width).toBeGreaterThanOrEqual(44)
    expect(b.height).toBeGreaterThanOrEqual(44)
    // Over the tile, not spilling out of it.
    const tileBox = await box(tile(page, 'phone.png'))
    expect(b.x + b.width).toBeLessThanOrEqual(tileBox.x + tileBox.width)
    expect(await scrollsSideways(page)).toBe(false)
  })

  test('an attachment copy button is always shown and big enough to tap', async ({
    page,
    project,
    api,
    agent,
  }) => {
    const t = await api.ticket({ title: 'Phone attachment', status: 'in_progress' })
    const shot = await upload(agent, 'phone-shot.png', png(240))
    await ok(
      agent.post(`/api/tickets/${t.id}/updates`, {
        data: { body: 'A phone picture.', attachmentIds: [shot.id], progress: false },
      }),
    )
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    const picture = page.getByRole('img', { name: 'phone-shot.png' })
    const copy = picture.locator('xpath=../..').getByRole('button', { name: 'Copy image' })
    await expect(copy).toHaveCSS('opacity', '1')
    const b = await box(copy)
    expect(b.width).toBeGreaterThanOrEqual(44)
    expect(b.height).toBeGreaterThanOrEqual(44)
  })
})
