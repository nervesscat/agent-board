import type { Locator, Page } from '@playwright/test'

import type { Attachment } from '#/lib/api'
import { pdf, png } from './files'
import { expect, ok, test } from './fixtures'
import { hold } from './loading'

/**
 * Retry on a load that stands still. The browser joins a second request for a file to the one already on its
 * way, so asking again beside a stalled one gets nothing new: Retry has to give the first up. Each test holds
 * the first request for good, lets the next ones through, and presses Retry.
 */

type Upload = Attachment & { url: string }
type Human = import('@playwright/test').APIRequestContext

async function ticketWith(
  human: Human,
  ticketId: number,
  files: [name: string, bytes: Buffer, mime: string][],
) {
  const made: Upload[] = []
  for (const [name, bytes, mime] of files)
    made.push(
      await ok<Upload>(
        human.post('/api/uploads', { data: { name, base64: bytes.toString('base64'), mime } }),
      ),
    )
  await ok(
    human.post(`/api/tickets/${ticketId}/updates`, {
      data: { body: 'Files.', attachmentIds: made.map((f) => f.id), progress: false },
    }),
  )
  return made
}
const pictures = (human: Human, ticketId: number, count = 2) =>
  ticketWith(
    human,
    ticketId,
    Array.from({ length: count }, (_, i) => [`picture-${i + 1}.png`, png(200), 'image/png']),
  )

const viewer = (page: Page) => page.getByRole('dialog')
const shown = (page: Page) => viewer(page).locator('img')
const open = (page: Page, name: string) =>
  page
    .getByRole('main')
    .getByRole('img', { name })
    .click({ position: { x: 4, y: 100 } })
const slowIn = (where: Page | Locator) =>
  where.getByRole('status').filter({ hasText: 'Slow connection, still loading' })

/** Waits until the load is said to be slow, and presses Retry: that is said no more, and it is asked for again. */
async function retryStalled(page: Page, late: Awaited<ReturnType<typeof hold>>, slow: Locator, presses = 1) {
  await expect.poll(() => late.asked.length).toBeGreaterThan(0)
  await page.clock.runFor(11_000)
  await expect(slow).toBeVisible()
  const before = late.asked.length
  late.pass()
  const retry = slow.getByRole('button', { name: 'Retry' })
  if (presses === 2) await retry.dblclick()
  else await retry.click()
  await expect(slow).toHaveCount(0)
  await page.clock.runFor(1_000)
  await expect.poll(() => late.asked.length).toBeGreaterThan(before)
}

test.beforeEach(async ({ page }) => {
  await page.clock.install()
})

test("Retry asks again for the viewer's picture, once or twice pressed", async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Stalled in the viewer' })
  const files = await pictures(human, t.id, 5)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  for (const [n, presses] of [
    [1, 1],
    [3, 2],
  ] as const) {
    const url = `${files[n - 1]!.url}?size=screen`
    const late = await hold(page, new RegExp(`/${files[n - 1]!.id}\\?size=screen$`))
    await open(page, `picture-${n}.png`)
    await retryStalled(page, late, slowIn(viewer(page)), presses)
    await expect(shown(page)).toHaveAttribute('src', url)
    await page.keyboard.press('Escape')
    await expect(viewer(page)).toHaveCount(0)
  }
})

test('Retry asks again for a small copy the page behind waits for too', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Stalled small copy' })
  const files = await pictures(human, t.id)
  const late = await hold(page, new RegExp(`/${files[0]!.id}\\?size=small$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByRole('main').getByRole('img', { name: 'picture-2.png' })).toBeVisible()
  await open(page, 'picture-2.png')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer(page).getByRole('heading', { name: 'picture-1.png' })).toBeVisible()
  await retryStalled(page, late, slowIn(viewer(page)))
  await expect(shown(page)).toHaveAttribute('src', `${files[0]!.url}?size=screen`)
  // The thumbnail behind got it as well.
  await page.keyboard.press('Escape')
  const thumbnail = page.getByRole('main').getByRole('img', { name: 'picture-1.png' })
  await expect.poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
})

test('Retry asks again for the whole picture after a zoom', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Stalled zoom' })
  const [file] = await pictures(human, t.id, 1)
  const late = await hold(page, new RegExp(`/${file!.id}$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await open(page, 'picture-1.png')
  await expect(shown(page)).toHaveAttribute('src', `${file!.url}?size=screen`)
  await page.keyboard.press('+')
  await retryStalled(page, late, slowIn(viewer(page)))
  await expect(shown(page)).toHaveAttribute('src', file!.url)
})

test('Retry asks again for a picture that stalled while it was loaded ahead', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Stalled ahead' })
  const files = await pictures(human, t.id)
  const late = await hold(page, new RegExp(`/${files[1]!.id}\\?size=screen$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await open(page, 'picture-1.png')
  await expect(shown(page)).toHaveAttribute('src', `${files[0]!.url}?size=screen`)
  await expect.poll(() => late.asked.length).toBe(1)
  await page.keyboard.press('ArrowRight')
  await retryStalled(page, late, slowIn(viewer(page)))
  await expect(shown(page)).toHaveAttribute('src', `${files[1]!.url}?size=screen`)
})

test('Retry on a stalled thumbnail asks again', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Stalled thumbnail' })
  const files = await pictures(human, t.id, 1)
  const late = await hold(page, new RegExp(`/${files[0]!.id}\\?size=small$`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect.poll(() => late.asked.length).toBe(1)
  const thumbnail = page.getByRole('main').getByRole('img', { name: 'picture-1.png' })
  await thumbnail.evaluate((img) => img.scrollIntoView({ block: 'center' }))
  // The page is told that the picture is on the screen, and counts from there.
  const retry = page.getByRole('main').getByRole('button', { name: 'Retry' })
  await expect(async () => {
    await page.clock.runFor(11_000)
    await expect(retry).toBeVisible({ timeout: 500 })
  }).toPass()
  late.pass()
  await retry.click()
  await expect(retry).toHaveCount(0)
  await page.clock.runFor(1_000)
  await expect.poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(viewer(page)).toHaveCount(0)
})

test('Retry asks again for a stalled text, video or PDF', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Stalled files' })
  const files = await ticketWith(human, t.id, [
    ['notes.txt', Buffer.from('The notes, here at last.'), 'text/plain'],
    ['clip.webm', Buffer.from('not much of a clip'), 'video/webm'],
    ['report.pdf', pdf(), 'application/pdf'],
  ])
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  for (const file of files) {
    // The page's own previews of them are here before the viewer's are held.
    await page.waitForLoadState('networkidle')
    const late = await hold(page, new RegExp(`/${file.id}$`))
    await page.locator(`main [data-gallery-src="${file.url}"]`).click()
    await expect(viewer(page).getByRole('heading', { name: file.name })).toBeVisible()
    await retryStalled(page, late, slowIn(viewer(page)))
    if (file.name === 'notes.txt')
      await expect(viewer(page).getByText('The notes, here at last.')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer(page)).toHaveCount(0)
  }
})

test('Retry asks again for a ticket first asked for by resting on its link', async ({
  page,
  api,
  project,
}) => {
  const first = await api.ticket({ title: 'Alpha rested on' })
  const second = await api.ticket({ title: 'Bravo rested on', body: 'Bravo body.' })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  const step = page.getByRole('link', { name: /^(Next|Previous) / })
  const late = await hold(page, new RegExp(`^/api/tickets/${second.id}($|\\?)`))
  // The pointer comes in again when the page moved the link from under it (a banner that comes in late).
  await expect(async () => {
    await page.mouse.move(0, 0)
    await step.hover()
    await page.clock.runFor(1_000)
    expect(late.asked).toHaveLength(1)
  }).toPass({ timeout: 10_000 })
  await step.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Bravo rested on' })).toBeVisible()
  await retryStalled(page, late, slowIn(page.getByRole('main')), 2)
  await expect(page.getByText('Bravo body.')).toBeVisible()
})
