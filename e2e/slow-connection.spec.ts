import type { Page } from '@playwright/test'

import type { Attachment } from '#/lib/api'
import { png } from './files'
import { expect, ok, seedProject, test } from './fixtures'
import { hold } from './loading'
import { addPosts, scrollTo } from './scrolling'

/**
 * The board on a slow connection: what a press shows before its answer is there. The answers are held back by
 * the test and let go when it says so, so nothing here depends on how fast the machine or the network is.
 */

type Upload = Attachment & { url: string }
type Human = Parameters<typeof addPosts>[0]
const upload = (human: Human, name: string) =>
  ok<Upload>(human.post('/api/uploads', { data: { name, base64: png(64).toString('base64') } }))

/** A ticket with a post of `count` pictures, picture-1.png and on. */
async function withPictures(human: Human, ticketId: number, count: number) {
  const files: Upload[] = []
  for (let i = 1; i <= count; i++) files.push(await upload(human, `picture-${i}.png`))
  await ok(
    human.post(`/api/tickets/${ticketId}/updates`, {
      data: { body: 'Pictures.', attachmentIds: files.map((f) => f.id), progress: false },
    }),
  )
  return files
}

const viewer = (page: Page) => page.getByRole('dialog')
const shown = (page: Page) => viewer(page).locator('img')
const picture = (page: Page, n: number) => page.getByRole('img', { name: `picture-${n}.png` })
/** Opens a picture by its corner: on one this small the copy button covers the middle. */
const open = (page: Page, name: string) =>
  page.getByRole('img', { name }).click({ position: { x: 4, y: 40 } })
const step = (page: Page) => page.getByRole('link', { name: /^(Next|Previous) / })

test('the viewer answers a press at once, with the picture on its way', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Pictures on a slow line' })
  const files = await withPictures(human, t.id, 3)
  const late = await hold(page, new RegExp(`^/api/uploads/${files[1]!.id}\\?size=screen`))
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await open(page, 'picture-1.png')
  await expect(shown(page)).toHaveAttribute('src', `${files[0]!.url}?size=screen`)

  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).getByRole('heading', { name: 'picture-2.png' })).toBeVisible()
  await expect(viewer(page)).toContainText('2 / 3')
  // Its own small copy, never the picture before it, and a word that more is coming.
  await expect(shown(page)).toHaveCount(1)
  await expect(shown(page)).toHaveAttribute('src', `${files[1]!.url}?size=small`)
  await expect(viewer(page).getByRole('status', { name: 'Loading picture…' })).toBeVisible()

  await late.release()
  await expect(shown(page)).toHaveAttribute('src', `${files[1]!.url}?size=screen`)
  await expect(viewer(page).getByRole('status', { name: 'Loading picture…' })).toHaveCount(0)
})

test('the viewer loads the next picture ahead, and drops what quick presses leave behind', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Many pictures on a slow line' })
  const files = await withPictures(human, t.id, 7)
  const id = (n: number) => files[n - 1]!.id
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(picture(page, 7)).toBeVisible()
  const dropped: string[] = []
  page.on('requestfailed', (r) => dropped.push(new URL(r.url()).pathname))

  const first = await hold(page, new RegExp(`^/api/uploads/${id(1)}\\?size=screen`))
  const rest = await hold(page, new RegExp(`^/api/uploads/(?!${id(1)}\\?)\\d+\\?size=screen`))
  await open(page, 'picture-1.png')
  await expect.poll(() => first.asked.length).toBeGreaterThan(0)
  await expect(viewer(page).getByRole('status', { name: 'Loading picture…' })).toBeVisible()
  // Nothing competes with the picture being looked at.
  expect(rest.asked).toEqual([])
  await first.release()
  await expect.poll(() => rest.asked[0]).toBe(`/api/uploads/${id(2)}?size=screen`)

  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await expect(viewer(page).getByRole('heading', { name: 'picture-5.png' })).toBeVisible()
  await expect.poll(() => rest.asked).toContain(`/api/uploads/${id(5)}?size=screen`)
  await expect.poll(() => dropped).toContain(`/api/uploads/${id(2)}`)
  expect(dropped).not.toContain(`/api/uploads/${id(5)}`)
  await rest.release()
  await expect(shown(page)).toHaveAttribute('src', `${files[4]!.url}?size=screen`)
})

test('the whole picture is downloaded for zoom only', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Zoomed picture' })
  const [file] = await withPictures(human, t.id, 1)
  const whole: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith(file!.url)) whole.push(r.url())
  })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(picture(page, 1)).toHaveAttribute('src', `${file!.url}?size=small`)
  await open(page, 'picture-1.png')
  await expect(shown(page)).toHaveAttribute('src', `${file!.url}?size=screen`)
  expect(whole).toEqual([])
  await page.keyboard.press('+')
  await expect(shown(page)).toHaveAttribute('src', file!.url)
})

test('a picture that does not load says so and loads on Retry', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Broken line' })
  const files = await withPictures(human, t.id, 2)
  let broken = true
  await page.route(
    (url) => url.pathname === files[0]!.url,
    (route) => (broken ? route.abort() : route.continue()),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const thumbnail = page.getByRole('main').getByRole('button', { name: 'Retry' })
  await expect(thumbnail).toBeVisible()
  await open(page, 'picture-2.png')
  await page.keyboard.press('ArrowLeft')
  const problem = viewer(page).getByRole('alert').filter({ hasText: 'Could not load the picture' })
  await expect(problem).toBeVisible()
  broken = false
  await problem.getByRole('button', { name: 'Retry' }).click()
  await expect(shown(page)).toHaveAttribute('src', `${files[0]!.url}?size=screen`)
  await expect(problem).toHaveCount(0)
  await page.keyboard.press('Escape')
  await thumbnail.click()
  await expect(thumbnail).toHaveCount(0)
  await expect(viewer(page)).toHaveCount(0)
})

test('moving to a ticket shows its title and stage at once, then the rest in place', async ({
  page,
  api,
  project,
}) => {
  const first = await api.ticket({ title: 'Alpha slow ticket', status: 'in_progress' })
  const second = await api.ticket({ title: 'Bravo slow ticket', status: 'in_progress', body: 'Bravo body.' })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(step(page)).toBeVisible()
  const late = await hold(page, new RegExp(`^/api/tickets/${second.id}($|\\?)`))
  await step(page).click()

  const title = page.getByRole('heading', { level: 1, name: 'Bravo slow ticket' })
  await expect(title).toBeVisible()
  // The one on the screen: the page put away for it may still be on its way out, with a header of its own.
  const header = page.getByRole('main').locator('header').filter({ visible: true })
  await expect(header).toContainText('In progress')
  // The top bar names it, as the way back: the page shows nothing of it.
  await expect(page.getByRole('main').getByText('Alpha slow ticket')).toHaveCount(0)
  await expect(page.getByRole('status', { name: 'Loading ticket…' })).toBeVisible()
  const before = await title.boundingBox()
  const font = () =>
    title.evaluate((el) => {
      const { fontFamily, fontSize, fontWeight, letterSpacing } = getComputedStyle(el)
      return [fontFamily, fontSize, fontWeight, letterSpacing]
    })
  const fontBefore = await font()
  // The picker, not the words of the steps beside it.
  const stage = header.locator('[data-slot="select-trigger"]').filter({ hasText: 'In progress' })
  const stageBefore = await stage.boundingBox()

  await late.release()
  await expect(page.getByText('Bravo body.')).toBeVisible()
  await expect(title).toHaveCount(1)
  // A title in another font could break into other lines, and move what is under it.
  expect(await font()).toEqual(fontBefore)
  expect((await title.boundingBox())!.y).toBeCloseTo(before!.y, 0)
  expect((await title.boundingBox())!.x).toBeCloseTo(before!.x, 0)
  expect((await stage.boundingBox())!.x).toBeCloseTo(stageBefore!.x, 0)
  expect((await stage.boundingBox())!.y).toBeCloseTo(stageBefore!.y, 0)
})

test('the stage keeps its place on a phone beside what the ticket waits for', async ({
  page,
  api,
  project,
  human,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const first = await api.ticket({ title: 'Alpha before', status: 'in_progress' })
  const needed = await api.ticket({ title: 'Needed one' })
  const second = await api.ticket({ title: 'Bravo waits', status: 'in_progress', body: 'Bravo body.' })
  await ok(human.patch(`/api/tickets/${second.id}`, { data: { needs: [needed.id] } }))
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(step(page)).toBeVisible()
  const late = await hold(page, new RegExp(`^/api/tickets/${second.id}($|\\?)`))
  await step(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Bravo waits' })).toBeVisible()
  const header = page.getByRole('main').locator('header').filter({ visible: true })
  // The picker, not the words of the steps beside it.
  const stage = header.locator('[data-slot="select-trigger"]').filter({ hasText: 'In progress' })
  await expect(header).toContainText(`#${needed.id}`)
  // Whole pixels, or nothing in the frame where one header takes the other's place.
  const place = async () => {
    const box = await stage.boundingBox()
    return box && [Math.round(box.x), Math.round(box.y)]
  }
  let before: number[] | null = null
  await expect.poll(async () => (before = await place())).not.toBeNull()
  await late.release()
  await expect(page.getByText('Bravo body.')).toBeVisible()
  await expect.poll(place).toEqual(before)
})

test('a ticket already here shows the places of its cards while it is drawn', async ({
  page,
  api,
  project,
  human,
}) => {
  await api.ticket({ title: 'Short one', status: 'in_progress' })
  const t = await api.ticket({ title: 'Long one', status: 'in_progress' })
  await addPosts(human, t.id, 30)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.locator('li[data-waiting]')).toHaveCount(0)
  await step(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Short one' })).toBeVisible()
  await expect(page.locator('[data-put-away]')).toHaveCount(0)
  await page.evaluate(() => {
    const w = window as unknown as { saw: { cards: boolean; loading: boolean } }
    w.saw = { cards: false, loading: false }
    new MutationObserver(() => {
      if (document.querySelector('[data-drawing]')?.checkVisibility()) w.saw.cards = true
      if (document.querySelector('[role=status][aria-label="Loading ticket…"]')) w.saw.loading = true
    }).observe(document.body, { childList: true, subtree: true })
  })
  // Slow enough that drawing it is felt on any machine.
  const cpu = await page.context().newCDPSession(page)
  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  await page.goBack()
  await expect(page.locator('main article').first()).toBeVisible()
  await cpu.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  expect(await page.evaluate(() => (window as unknown as { saw: object }).saw)).toEqual({
    cards: true,
    loading: false,
  })
})

test('the step keys go on through tickets that are still on their way, lanes too', async ({
  page,
  api,
  project,
  human,
}) => {
  const make = (title: string, more: object = {}) =>
    ok<{ id: number }>(
      human.post(`/api/projects/${project.id}/tickets`, { data: { title, status: 'in_progress', ...more } }),
    )
  const parent = await api.ticket({ title: 'Holds the lanes', status: 'todo' })
  const column = [await make('Column one'), await make('Column two'), await make('Column three')]
  const lanes = []
  for (const n of ['one', 'two', 'three']) lanes.push(await make(`Lane ${n}`, { parentId: parent.id }))
  const heading = page.getByRole('heading', { level: 1 }).filter({ visible: true })
  const steps = (dir: string) =>
    page.getByRole('link', { name: new RegExp(`^${dir} `) }).filter({ visible: true })
  for (const list of [column, lanes]) {
    await page.unrouteAll()
    await page.goto(`/projects/${project.id}/features/${list[1]!.id}`)
    await expect(steps('Next')).toBeVisible()
    await expect(steps('Previous')).toBeVisible()
    const ids = list.map((t) => t.id)
    await hold(page, new RegExp(`^/api/tickets/(${ids[0]}|${ids[2]})($|\\?)`))
    const start = await heading.textContent()
    // To an end of the list, back over the middle, and on to the other end: neither end ever comes.
    await page.keyboard.press(']')
    await expect(heading).not.toHaveText(start!)
    await expect(steps('Next')).toHaveCount(0)
    const end = await heading.textContent()
    await page.keyboard.press('[')
    await expect(heading).toHaveText(start!)
    await page.keyboard.press('[')
    await expect(heading).not.toHaveText(start!)
    await expect(heading).not.toHaveText(end!)
    await expect(steps('Previous')).toHaveCount(0)
    await steps('Next').click()
    await expect(heading).toHaveText(start!)
  }
})

test('a ticket that does not load says so and loads on Retry', async ({ page, api, project }) => {
  const first = await api.ticket({ title: 'Alpha failing ticket' })
  const second = await api.ticket({ title: 'Bravo failing ticket', body: 'Bravo body.' })
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(step(page)).toBeVisible()
  let broken = true
  await page.route(`**/api/tickets/${second.id}`, (route) => (broken ? route.abort() : route.continue()))
  await step(page).click()
  const problem = page.getByRole('alert').filter({ hasText: 'Could not load this ticket' })
  await expect(problem).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Bravo failing ticket' })).toBeVisible()
  broken = false
  await problem.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Bravo body.')).toBeVisible()
  await expect(problem).toHaveCount(0)
})

test('a load that stands still says that it is slow', async ({ page, api, project }) => {
  const first = await api.ticket({ title: 'Alpha stalled ticket' })
  const second = await api.ticket({ title: 'Bravo stalled ticket', body: 'Bravo body.' })
  await page.clock.install()
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await expect(step(page)).toBeVisible()
  const late = await hold(page, new RegExp(`^/api/tickets/${second.id}($|\\?)`))
  await step(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Bravo stalled ticket' })).toBeVisible()
  await page.clock.runFor(11_000)
  const slow = page.getByRole('status').filter({ hasText: 'Slow connection, still loading' })
  await expect(slow).toBeVisible()
  late.pass()
  await slow.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Bravo body.')).toBeVisible()
})

test('a ticket seen before is there after a reload, then brought up to date', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Kept ticket', body: 'As it was.' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByText('As it was.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { body: 'As it is now.' } }))
  // Holding requests back would switch the browser's cache off: here the line itself is slow.
  const line = await page.context().newCDPSession(page)
  await line.send('Network.enable')
  await page.reload({ waitUntil: 'commit' })
  await line.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 4_000,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  await expect(page.getByText('As it was.')).toBeVisible()
  await expect(page.getByText('As it is now.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('As it was.')).toHaveCount(0)
})

test('a ticket this browser kept, deleted since, is not shown as if it were there', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Here for now', body: 'Its words.' })
  const address = `/projects/${project.id}/features/${t.id}`
  await page.goto(address)
  await expect(page.getByText('Its words.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await ok(human.delete(`/api/tickets/${t.id}`))
  await page.goto(address)
  await expect(page.getByRole('heading', { level: 1, name: 'This ticket does not exist' })).toBeVisible()
  await expect(page.getByText('Its words.')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'New post' })).toHaveCount(0)
})

test('the instructions of a project deleted since this browser kept them are not shown', async ({
  page,
  project,
  human,
}) => {
  const gone = await seedProject(human, `Kept ${project.id}`)
  await ok(human.put(`/api/projects/${gone.id}/instructions`, { data: { instructions: 'Rules of old.' } }))
  await page.goto(`/projects/${gone.id}/instructions`)
  // The text itself: the page's history says the same words.
  await expect(page.getByText('Rules of old.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await ok(human.delete(`/api/projects/${gone.id}`))
  await page.goto(`/projects/${gone.id}/instructions`)
  await expect(page.getByRole('heading', { level: 1, name: 'This project does not exist' })).toBeVisible()
  await expect(page.getByText('Rules of old.')).toHaveCount(0)
})

test('an unchanged ticket is not sent again, and a changed one is sent zipped', async ({ api, human }) => {
  const t = await api.ticket({ title: 'Sent once', body: 'Words. '.repeat(400) })
  const url = `/api/tickets/${t.id}`
  const first = await human.get(url)
  const etag = first.headers().etag!
  expect(first.headers()['content-encoding']).toBe('gzip')
  const again = await human.get(url, { headers: { 'If-None-Match': etag } })
  expect(again.status()).toBe(304)
  expect((await again.body()).length).toBe(0)
  await ok(human.patch(url, { data: { title: 'Sent twice' } }))
  expect((await human.get(url, { headers: { 'If-None-Match': etag } })).status()).toBe(200)
})

test('a long feed is drawn whole, and stays where it was on Back', async ({ page, api, project, human }) => {
  await api.ticket({ title: 'Short ticket' })
  const t = await api.ticket({ title: 'Long ticket' })
  await addPosts(human, t.id, 45)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const posts = page.getByRole('article').filter({ hasText: /Post \d+\./ })
  await expect(posts).toHaveCount(45)
  await expect(page.locator('[data-waiting]')).toHaveCount(0)

  // Its texts are read once: what else changes on the page leaves them as they are.
  await posts.last().evaluate((el) => ((el.querySelector('.prose p') as HTMLElement).dataset.same = 'yes'))
  await page.getByRole('textbox', { name: 'New post' }).fill('Typing redraws the box, not the feed.')
  await expect(page.locator('[data-same]')).toHaveCount(1)

  // Left from where it is (a click would scroll to its link first): to the board, from there to the other
  // ticket, and Back twice.
  const at = await scrollTo(page, 2_400)
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link')
    .first()
    .evaluate((el: HTMLElement) => el.click())
  await page
    .getByRole('link', { name: /Short ticket/ })
    .first()
    .click()
  await expect(page.getByRole('heading', { level: 1, name: 'Short ticket' })).toBeVisible()
  await page.goBack()
  await page.goBack()
  await expect(posts).toHaveCount(45)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(at, -1)
})

test('a long ticket left and come back to at once is whole again', async ({ page, api, project, human }) => {
  const short = await api.ticket({ title: 'Short neighbour' })
  const t = await api.ticket({ title: 'Long and left' })
  await addPosts(human, t.id, 45)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const posts = page.getByRole('article').filter({ hasText: /Post \d+\./ })
  await expect(posts).toHaveCount(45)
  // Forward and Back while the feed is on its way down, then on its way up again.
  for (let i = 0; i < 3; i++) {
    await step(page).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Short neighbour' })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Long and left' })).toBeVisible()
  }
  await expect(posts).toHaveCount(45)
  // Left for good, nothing of it stays behind.
  await step(page).click()
  await expect(page).toHaveURL(new RegExp(`/features/${short.id}$`))
  await expect(page.locator('[data-row]')).toHaveCount(0)
  await expect(page.locator('#activity')).toHaveCount(1)
})

test('the files of a long feed are all in the steps of the viewer', async ({ page, api, project, human }) => {
  const t = await api.ticket({ title: 'Long ticket with pictures' })
  await withPictures(human, t.id, 2)
  for (let i = 1; i <= 30; i++)
    await ok(
      human.post(`/api/tickets/${t.id}/updates`, {
        data: {
          body: `Post ${i}.`,
          progress: false,
          attachmentIds: i === 30 ? [(await upload(human, 'newest.png')).id] : [],
        },
      }),
    )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await open(page, 'newest.png')
  await expect(viewer(page)).toContainText('1 / 3')
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).getByRole('heading', { name: 'picture-1.png' })).toBeVisible()
})

test('the viewer names no total and does not go round while posts wait to be drawn', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Pictures at both ends' })
  await withPictures(human, t.id, 2)
  await addPosts(human, t.id, 30)
  await ok(
    human.post(`/api/tickets/${t.id}/updates`, {
      data: {
        body: 'Newest.',
        progress: false,
        attachmentIds: [(await upload(human, 'newest.png')).id, (await upload(human, 'second.png')).id],
      },
    }),
  )
  // The page's clock stands still but for the steps made here: so do the posts still to be drawn.
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const newest = page.getByRole('main').getByRole('img', { name: 'newest.png' })
  await expect
    .poll(async () => (await newest.isVisible()) || (await page.clock.runFor(1), false), {
      intervals: [20],
    })
    .toBe(true)
  await open(page, 'newest.png')
  await expect(page.locator('li[data-waiting]')).not.toHaveCount(0)
  const total = viewer(page).getByText(/^\d+ \/ /)
  await expect(total).toHaveText('1 / …')
  // It takes the focus by the page's clock.
  await viewer(page).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(viewer(page).getByRole('heading', { name: 'newest.png' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).getByRole('heading', { name: 'second.png' })).toBeVisible()
  await expect(total).toHaveText('2 / …')
  await page.keyboard.press('ArrowLeft')

  await page.clock.resume()
  await expect(total).toHaveText('1 / 4')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer(page).getByRole('heading', { name: 'picture-2.png' })).toBeVisible()
  await expect(total).toHaveText('4 / 4')
})

test('the total comes in the viewer also when a step is taken as the last posts are drawn', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'Stepping as it grows' })
  await withPictures(human, t.id, 2)
  await addPosts(human, t.id, 30)
  await withPictures(human, t.id, 3)
  // The page's clock goes by the steps made here, so the step in the viewer comes before its next look at the page.
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1_000)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const waiting = page.locator('li[data-waiting]')
  const first = page.getByRole('main').getByRole('img', { name: 'picture-1.png' }).first()
  const until = (done: () => Promise<boolean>) =>
    expect
      .poll(async () => (await done()) || (await page.clock.runFor(1), false), { intervals: [20] })
      .toBe(true)
  await until(() => first.isVisible())
  await first.click({ position: { x: 4, y: 40 } })
  await expect(waiting).not.toHaveCount(0)
  const total = viewer(page).getByText(/^\d+ \/ /)
  await expect(total).toHaveText('1 / …')
  await until(async () => (await waiting.count()) === 0)
  await expect(total).toHaveText('1 / …')
  await viewer(page).getByRole('button', { name: 'Next' }).click()
  await expect(total).toHaveText('2 / …')
  await page.clock.runFor(250)
  await expect(total).toHaveText('2 / 5')
})

test('a ticket opened from the Overview shows its title and stage at once', async ({
  page,
  api,
  project,
}) => {
  const t = await api.ticket({ title: 'Named on the Overview', status: 'in_progress', body: 'Its body.' })
  // Neither the ticket nor the board's list of tickets is here yet: only the Overview's own data.
  const late = await hold(page, new RegExp(`^/api/(tickets/${t.id}|projects/${project.id}/tickets)($|\\?)`))
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('main').getByRole('link', { name: 'Named on the Overview' }).first().click()
  await expect(page).toHaveURL(new RegExp(`/features/${t.id}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Named on the Overview' })).toBeVisible()
  await expect(page.getByRole('main').locator('header')).toContainText('In progress')
  await late.release()
  await expect(page.getByText('Its body.')).toBeVisible()
})

test("Retry asks for the ticket with its lanes' posts when the page shows them", async ({
  page,
  api,
  project,
  human,
}) => {
  const first = await api.ticket({ title: 'Alpha with a lane' })
  const second = await api.ticket({ title: 'Bravo with a lane', body: 'Bravo body.' })
  for (const t of [first, second])
    await ok(human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'A lane', parentId: t.id } }))
  await page.goto(`/projects/${project.id}/features/${first.id}`)
  await page.getByRole('switch', { name: 'Include lane posts' }).click()
  await expect(step(page)).toBeVisible()
  let broken = true
  await page.route(`**/api/tickets/${second.id}?lanes=1`, (route) =>
    broken ? route.abort() : route.continue(),
  )
  await step(page).click()
  const problem = page.getByRole('alert').filter({ hasText: 'Could not load this ticket' })
  await expect(problem).toBeVisible()
  broken = false
  const asked: string[] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname === `/api/tickets/${second.id}`) asked.push(url.search)
  })
  await problem.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => asked[0]).toBe('?lanes=1')
  await expect(page.getByText('Bravo body.')).toBeVisible()
})

test('the ages on a ticket count while nothing else on it changes', async ({
  page,
  api,
  project,
  human,
  agent,
}) => {
  const t = await api.ticket({ title: 'Nothing changes here' })
  await ok(agent.put(`/api/tickets/${t.id}/summary`, { data: { body: 'Where it stands.' } }))
  const card = await ok<{ id: number }>(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: { body: 'Which one?', options: [{ label: 'This' }, { label: 'That' }] },
    }),
  )
  await ok(human.put(`/api/updates/${card.id}/decision`, { data: { option: 0 } }))
  await page.clock.install()
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const summary = page.getByRole('article', { name: 'Summary' })
  const decision = page.getByRole('group', { name: 'Decision', exact: true })
  await expect(summary).toContainText('just now')
  await expect(decision).toContainText('just now')
  await page.clock.fastForward('03:00:30')
  await expect(summary).toContainText('3 h ago')
  await expect(decision).toContainText('3 h ago')
})

/** Reads the project again as the window comes back to the front: what the page holds is old by then. */
async function comeBack(page: Page) {
  await page.clock.fastForward(60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

test('a settings field nobody edited follows the board, one being edited keeps what was typed', async ({
  page,
  project,
  human,
}) => {
  const url = `/api/projects/${project.id}`
  await ok(human.patch(url, { data: { stallMinutes: 30, waitingLongDays: 3, resumeTimeoutMinutes: 20 } }))
  await page.clock.install()
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const region = (name: string) => page.getByRole('region', { name, exact: true })
  const stall = region('Stalled tickets')
  const waiting = region('Waiting too long')
  const resume = region('Resume')
  await expect(stall.getByRole('spinbutton')).toHaveValue('30')
  await waiting.getByRole('spinbutton').fill('9')
  await resume.getByLabel('Resume command', { exact: true }).fill('claude --continue')

  await ok(
    human.patch(url, {
      data: {
        kinds: ['software', 'music'],
        tagSuggestions: ['Fresh tag'],
        stallMinutes: 77,
        waitingLongDays: 5,
        resumeTimeoutMinutes: 45,
      },
    }),
  )
  await comeBack(page)
  await expect(stall.getByRole('spinbutton')).toHaveValue('77')
  await expect(stall.getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(region('Tag suggestions').getByRole('listitem')).toHaveText(['Fresh tag'])
  await expect(region('Tag suggestions').getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(page.locator('#kinds').getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(resume.getByLabel('Stop it after (minutes)')).toHaveValue('45')
  // Typed, and not saved yet.
  await expect(waiting.getByRole('spinbutton')).toHaveValue('9')
  await expect(resume.getByLabel('Resume command', { exact: true })).toHaveValue('claude --continue')

  await resume.getByRole('button', { name: 'Save' }).click()
  await expect
    .poll(async () => ok<object>(human.get(url)))
    .toMatchObject({ resumeCommand: 'claude --continue', resumeTimeoutMinutes: 45, stallMinutes: 77 })
})

for (const of of ['project', 'ticket'] as const)
  test(`the instructions of a ${of} opened before the new text is here are edited from the new text`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const t = await api.ticket({ title: 'With instructions' })
    const write = (text: string) =>
      ok(
        of === 'project'
          ? human.patch(`/api/projects/${project.id}`, { data: { instructions: text } })
          : human.patch(`/api/tickets/${t.id}`, { data: { body: text } }),
      )
    await write('Old rules.')
    await page.clock.install()
    await page.goto(`/projects/${project.id}/${of === 'project' ? 'instructions' : `features/${t.id}`}`)
    await page.getByRole('main').getByText('Old rules.').first().click()
    const editor = page.getByRole('textbox', { name: /instructions/i })
    await expect(editor).toHaveText('Old rules.')
    await write('New rules.')
    await comeBack(page)
    await expect(editor).toHaveText('New rules.')
    // Typed in, it is the reader's own.
    await editor.fill('Mine.')
    await write('Newer rules.')
    const read = page.waitForResponse(
      (r) => new URL(r.url()).pathname === `/api/${of}s/${of === 'project' ? project.id : t.id}`,
    )
    await comeBack(page)
    await read
    await expect(editor).toHaveText('Mine.')
  })

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a swipe answers at once, inside the screen', async ({ page, api, project, human }) => {
    const t = await api.ticket({ title: 'Pictures on a phone' })
    const files = await withPictures(human, t.id, 2)
    const late = await hold(page, new RegExp(`^/api/uploads/${files[1]!.id}\\?size=screen`))
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await picture(page, 1).tap({ position: { x: 4, y: 60 } })
    await expect(shown(page)).toHaveAttribute('src', `${files[0]!.url}?size=screen`)
    const line = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
      line.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 420 }] })
    // From beside the picture, which is small: the swipe is the viewer's, wherever it starts.
    for (const x of [300, 260, 180, 80]) await touch(x === 300 ? 'touchStart' : 'touchMove', x)
    await touch('touchEnd')
    await expect(viewer(page).getByRole('heading', { name: 'picture-2.png' })).toBeVisible()
    await expect(shown(page)).toHaveAttribute('src', `${files[1]!.url}?size=small`)
    await late.release()
    await expect(shown(page)).toHaveAttribute('src', `${files[1]!.url}?size=screen`)
    const box = (await shown(page).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  })
})

test('a page whose code is still on its way says at once that the press was taken', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  await page.waitForLoadState('networkidle')
  const line = await page.context().newCDPSession(page)
  await line.send('Network.enable')
  await line.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 2_500,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
  const coming = page.locator('[data-slot="coming-page"]')
  await expect(coming).toBeHidden()
  await page.getByRole('link', { name: 'Roadmap', exact: true }).click()
  await expect(coming).toHaveJSProperty('hidden', false)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible({ timeout: 20_000 })
  await expect(coming).toBeHidden()
})
