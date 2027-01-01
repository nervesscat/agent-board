import fs from 'node:fs'

import type { Locator, Page } from '@playwright/test'

import type { CheckoutUpdates, DesktopUpdates, UpdatesState } from '#/lib/updates'
import { expect, expectTooltip, ok, test } from './fixtures'

// The Updates section of Settings and the top bar's badge. The e2e board runs outside the desktop app, in
// test mode, where its own release check is off (it would ask GitHub); what that check finds when on,
// and the desktop app's answers, are answered to the page by the tests below (the check itself:
// src/server/releaseCheck.test.ts; the app's updater: desktop/updates.test.mjs).

const installed = (
  JSON.parse(fs.readFileSync(new URL('../desktop/app/package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version

test('a board outside the app says its version, that its check is off, and how it updates; the routes are the human’s alone', async ({
  page,
  human,
  agent,
}) => {
  expect(await ok<UpdatesState>(human.get('/api/updates'))).toEqual({
    mode: 'checkout',
    installed,
    status: 'off',
    newest: null,
    checkedAt: null,
    error: null,
  } satisfies CheckoutUpdates)
  for (const [method, route] of [
    ['get', '/api/updates'],
    ['post', '/api/updates/check'],
    ['post', '/api/updates/install'],
    ['patch', '/api/updates/settings'],
  ] as const) {
    const res = await agent[method](route, method === 'patch' ? { data: { autoCheck: false } } : {})
    expect(res.status(), route).toBe(403)
    expect((await res.json()).error, route).toMatch(/^only the human /)
  }
  const install = await human.post('/api/updates/install')
  expect(install.status()).toBe(409)
  const check = await human.post('/api/updates/check')
  expect(check.status()).toBe(409)
  expect((await check.json()).error).toMatch(/the release check is off/)

  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByRole('heading', { name: 'Updates' })).toBeVisible()
  await expect(section.getByTestId('updates-installed')).toHaveText(`CrossBoard ${installed}`)
  await expect(section).toContainText('This board does not check for new releases')
  await expect(section.locator('code', { hasText: 'AGENT_BOARD_UPDATE_CHECK=off' })).toBeVisible()
  // Why it is off and how it is updated are behind the icon while there is nothing to update to, the only button.
  await expectTooltip(
    section.getByRole('button', { name: 'About Updates' }),
    /^AGENT_BOARD_UPDATE_CHECK=off is set, .+\nTo update this board, run git pull on main in its checkout, then pnpm start;/,
  )
  await expect(section.getByRole('button')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Update available' })).toHaveCount(0)
})

const server = (over: Partial<CheckoutUpdates> = {}): CheckoutUpdates => ({
  mode: 'checkout',
  installed: '0.2.9',
  status: 'none',
  newest: null,
  checkedAt: new Date().toISOString(),
  error: null,
  ...over,
})
const serverOffer = {
  version: '0.2.10',
  date: '2030-06-10T00:00:00.000Z',
  link: 'https://github.com/nervesscat/agent-board/releases/tag/v0.2.10',
}

test('a board outside the app with a newer release: the badge, the version, its page and Check now; nothing to install', async ({
  page,
}) => {
  let state = server({ status: 'available', newest: serverOffer })
  const asked: string[] = []
  await page.route(/\/api\/updates(\/\w+)?$/, async (route) => {
    const op = new URL(route.request().url()).pathname.split('/')[3]
    if (!op) return route.fulfill({ json: state })
    asked.push(op)
    if (op !== 'check') return route.fulfill({ status: 500 })
    state = server({
      status: 'error',
      newest: serverOffer,
      error: 'the release feed answered 503 for latest-linux.yml',
    })
    return route.fulfill({ json: state })
  })
  await page.goto('/agents')
  const badge = page.getByRole('link', { name: 'Update available' })
  await expect(badge).toBeVisible()
  await badge.click()
  await expect(page).toHaveURL(/\/settings#updates$/)
  // The card is the app's (it installs): not here.
  await expect(page.getByTestId('update-card')).toHaveCount(0)
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-installed')).toHaveText('CrossBoard 0.2.9')
  await expect(section.getByTestId('updates-newest')).toContainText('CrossBoard 0.2.10')
  await expect(section.getByRole('link', { name: 'Release page' })).toHaveAttribute('href', serverOffer.link)
  await expect(section.locator('code', { hasText: 'pnpm start' })).toBeVisible()
  await expect(section.getByRole('button', { name: 'Download and install' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Install now' })).toHaveCount(0)
  await section.getByRole('button', { name: 'Check now' }).click()
  await expect(section.getByRole('alert')).toHaveText('the release feed answered 503 for latest-linux.yml')
  // A check that failed keeps the release it found, and the badge.
  await expect(section.getByTestId('updates-newest')).toContainText('CrossBoard 0.2.10')
  await expect(badge).toBeVisible()
  expect(asked).toEqual(['check'])
})

test('a board outside the app with nothing newer shows no badge', async ({ page }) => {
  await page.route(/\/api\/updates(\/\w+)?$/, (route) => route.fulfill({ json: server() }))
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-newest')).toHaveText(/^None newer/)
  await expect(section.getByRole('button', { name: 'Check now' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Update available' })).toHaveCount(0)
})

const desktop = (over: Partial<DesktopUpdates> = {}): DesktopUpdates => ({
  mode: 'desktop',
  installed: '0.2.0',
  packageType: 'pacman',
  canInstall: true,
  status: 'none',
  newest: null,
  progress: null,
  error: null,
  checkFailed: false,
  manual: null,
  checkedAt: new Date().toISOString(),
  settings: { autoCheck: true, prereleases: false },
  ...over,
})
const offer = {
  version: '0.3.0',
  notes: "What's new\n\n- Updates from the app",
  notesMarkdown: "## What's new\n\n- Updates from the app",
  download: 'https://example.test/download',
  date: null,
}

/** Answers the page's update routes as the desktop app would: GET with `current`, each action with its own. */
async function answer(
  page: Page,
  current: () => DesktopUpdates,
  actions: Partial<Record<'check' | 'install' | 'settings', (body: unknown) => DesktopUpdates>> = {},
) {
  const asked: string[] = []
  await page.route(/\/api\/updates(\/\w+)?$/, async (route) => {
    const op = new URL(route.request().url()).pathname.split('/')[3] as 'check' | 'install' | 'settings'
    if (!op) return route.fulfill({ json: current() })
    asked.push(op)
    const act = actions[op]
    return act ? route.fulfill({ json: act(route.request().postDataJSON()) }) : route.fulfill({ status: 500 })
  })
  return asked
}

test('with nothing newer: no badge, no Download and install; Check now asks the app', async ({ page }) => {
  let state = desktop({ checkedAt: null, status: 'idle' })
  const asked = await answer(page, () => state, {
    check: () => (state = desktop({ status: 'none' })),
  })
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-installed')).toHaveText('CrossBoard 0.2.0')
  await expect(section.getByTestId('updates-newest')).toHaveText('Not checked yet')
  await section.getByRole('button', { name: 'Check now' }).click()
  await expect(section.getByTestId('updates-newest')).toHaveText(/^None newer/)
  expect(asked).toEqual(['check'])
  await expect(section.getByRole('button', { name: 'Download and install' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Update available' })).toHaveCount(0)
})

test('a newer release: the badge, its notes and Download and install, which shows the download', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  const asked = await answer(page, () => state, {
    install: () =>
      (state = desktop({
        status: 'downloading',
        newest: offer,
        progress: { percent: 40, transferred: 40, total: 100 },
      })),
  })
  // Not from Home: it fetches the notes of every project, hundreds of requests on the shared e2e data,
  // and the browser queues Settings' own requests behind them past the 10 s wait. The badge is in the
  // top bar of every page, so the click is the same from here.
  await page.goto('/agents')
  const badge = page.getByRole('link', { name: 'Update available' })
  await expect(badge).toBeVisible()
  await badge.click()
  await expect(page).toHaveURL(/\/settings#updates$/)
  // The release card is open over the board: dismiss it before using the section under it.
  await expect(page.getByTestId('update-card')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('update-card')).toHaveCount(0)
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-newest')).toHaveText('CrossBoard 0.3.0')
  // The notes are the release's markdown: a heading and a list, not the marks.
  const notes = section.getByTestId('updates-notes')
  await expect(notes.getByRole('heading', { level: 2, name: "What's new" })).toBeVisible()
  await expect(notes.getByRole('listitem')).toHaveText('Updates from the app')
  await expect(notes).not.toContainText('- Updates')
  await expect(section).toContainText(
    'Nothing is downloaded or installed until you press Download and install',
  )
  // Nothing has been asked of the app but its state until the button.
  expect(asked).toEqual([])
  await section.getByRole('button', { name: 'Download and install' }).click()
  await expect(section).toContainText('Downloading 0.3.0… 40%')
  await expect(section.getByRole('button', { name: 'Download and install' })).toHaveCount(0)
  await expect(section.getByRole('button', { name: 'Check now' })).toBeDisabled()
  expect(asked).toEqual(['install'])
})

test('a check that finds nothing newer leaves the section as tall as it was: the notes region stays', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state, {
    check: () => (state = desktop({ status: 'none' })),
  })
  await page.goto('/settings')
  await expect(page.getByTestId('update-card')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('update-card')).toHaveCount(0)
  const section = page.locator('section#updates')
  // The notes are the release's markdown: the list item is a bullet, not the marks.
  await expect(section.getByTestId('updates-notes').getByRole('listitem')).toHaveText('Updates from the app')
  const before = (await section.boundingBox())!.height
  await section.getByRole('button', { name: 'Check now' }).click()
  await expect(section.getByTestId('updates-newest')).toHaveText(/^None newer/)
  const after = (await section.boundingBox())!.height
  // The check's answer is 32 ms; the section must not jump when it lands (the notes region held its height).
  expect(Math.abs(after - before)).toBeLessThanOrEqual(4)
})

test('polkit declined: the exact command with the downloaded file, and the button again', async ({
  page,
}) => {
  const file = '/home/me/.cache/agent-board-updater/pending/agent-board-0.3.0.pacman'
  await answer(page, () =>
    desktop({
      status: 'manual',
      newest: offer,
      error: 'polkit did not authorize the install (pkexec exit 126).',
      manual: { command: `sudo pacman -U ${file}`, file },
    }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByRole('alert')).toHaveText(
    'polkit did not authorize the install (pkexec exit 126).',
  )
  await expect(section.getByTestId('updates-command')).toHaveText(`sudo pacman -U ${file}`)
  await expect(section.getByRole('button', { name: 'Download and install' })).toBeVisible()
  // Never a password: the section has no field to type one in.
  await expect(section.locator('input[type="password"], input[type="text"]')).toHaveCount(0)
})

test('a desktop check that failed says what to do next, with the release page, and keeps the raw error below', async ({
  page,
}) => {
  await answer(page, () =>
    desktop({
      status: 'error',
      checkFailed: true,
      error: 'the release feed answered 503 for latest-linux.yml',
    }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  const next = section.getByTestId('updates-check-failed')
  await expect(next).toContainText(
    'If it keeps failing, check the internet connection or get the newest release here',
  )
  await expect(next.getByRole('link', { name: 'Release page' })).toHaveAttribute(
    'href',
    'https://github.com/nervesscat/agent-board/releases',
  )
  await expect(section.getByRole('alert')).toHaveText('the release feed answered 503 for latest-linux.yml')
  await expect(section.getByRole('button', { name: 'Check now' })).toBeVisible()
})

test('a failed check after a newer release was found: the check-failed paragraph and the release page stay', async ({
  page,
}) => {
  await answer(page, () =>
    desktop({
      status: 'error',
      newest: offer,
      checkFailed: true,
      error: 'the release feed answered 503 for latest-linux.yml',
    }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-newest')).toHaveText('CrossBoard 0.3.0')
  const next = section.getByTestId('updates-check-failed')
  await expect(next).toContainText(
    'If it keeps failing, check the internet connection or get the newest release here',
  )
  await expect(next.getByRole('link', { name: 'Release page' })).toHaveAttribute(
    'href',
    'https://github.com/nervesscat/agent-board/releases',
  )
  await expect(section.getByRole('alert')).toHaveText('the release feed answered 503 for latest-linux.yml')
})

test('a failed download keeps the release it found: no check-failed paragraph, the raw error and the install button', async ({
  page,
}) => {
  await answer(page, () =>
    desktop({
      status: 'error',
      newest: offer,
      checkFailed: false,
      error: 'the download of 0.3.0 failed: ECONNRESET',
    }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-newest')).toHaveText('CrossBoard 0.3.0')
  await expect(section.getByTestId('updates-check-failed')).toHaveCount(0)
  await expect(section.getByRole('alert')).toHaveText('the download of 0.3.0 failed: ECONNRESET')
  await expect(section.getByRole('button', { name: 'Download and install' })).toBeVisible()
})

test('the automatic check and pre-releases are switches the app saves', async ({ page }) => {
  let state = desktop()
  const bodies: unknown[] = []
  await answer(page, () => state, {
    settings: (body) => {
      bodies.push(body)
      return (state = desktop({ settings: { ...state.settings, ...(body as object) } }))
    },
  })
  await page.goto('/settings')
  const auto = page.getByRole('switch', { name: 'Check for updates at start and every six hours' })
  const pre = page.getByRole('switch', { name: /Include pre-releases/ })
  await expect(auto).toBeChecked()
  await expect(pre).not.toBeChecked()
  await auto.click()
  await expect(auto).not.toBeChecked()
  await pre.click()
  await expect(pre).toBeChecked()
  expect(bodies).toEqual([{ autoCheck: false }, { prereleases: true }])
  // Read again from the app (as after a reload), they stay as saved.
  await page.reload()
  await expect(auto).not.toBeChecked()
  await expect(pre).toBeChecked()
})

test('a run from source says so and offers no buttons', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'unsupported', packageType: null, canInstall: false, checkedAt: null }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section).toContainText('This copy of the app runs from source')
  await expect(section.getByRole('button')).toHaveCount(0)
})

test('an unpacked copy checks, offers its file to download instead of the install, and says why', async ({
  page,
}) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section).toContainText('This copy cannot install updates itself')
  await expect(section.getByRole('button', { name: 'Download and install' })).toHaveCount(0)
  await expect(section.getByRole('link', { name: 'Download', exact: true })).toHaveAttribute(
    'href',
    'https://example.test/download',
  )
  // Nothing is installed here, so the note on what an install downloads does not apply.
  await expect(section).not.toContainText('Nothing is downloaded or installed')
  // Still checks of its own: Check now is there, as for any copy.
  await expect(section.getByRole('button', { name: 'Check now' })).toBeVisible()
})

test('an unpacked copy with nothing newer says nothing about installing and offers no Download', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'none', packageType: null, canInstall: false, newest: null }))
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-newest')).toHaveText(/^None newer/)
  await expect(section).not.toContainText('This copy cannot install updates itself')
  await expect(section.getByRole('link', { name: 'Download', exact: true })).toHaveCount(0)
  await expect(section.getByRole('button', { name: 'Download and install' })).toHaveCount(0)
  await expect(section.getByRole('button', { name: 'Check now' })).toBeVisible()
})

test('an unpacked copy: a check that finds a newer release does not move the section nor Check now', async ({
  page,
}) => {
  let state = desktop({ status: 'none', packageType: null, canInstall: false, newest: null })
  await answer(page, () => state, {
    check: () =>
      (state = desktop({ status: 'available', packageType: null, canInstall: false, newest: offer })),
  })
  await page.goto('/settings')
  const section = page.locator('section#updates')
  const check = section.getByRole('button', { name: 'Check now' })
  await expect(section.getByTestId('updates-newest')).toHaveText(/^None newer/)
  // Check now may sit below the fold (the click scrolls to it), so its place is measured from the section's top.
  const offset = async () => (await check.boundingBox())!.y - (await section.boundingBox())!.y
  const before = (await section.boundingBox())!.height
  const buttonAt = await offset()
  await check.click()
  await expect(section.getByRole('link', { name: 'Download', exact: true })).toBeVisible()
  await expect(section).toContainText('This copy cannot install updates itself')
  const after = (await section.boundingBox())!.height
  // The paragraph keeps its space in every state of an unpacked copy: the buttons stay where they were.
  expect(Math.abs(after - before)).toBeLessThanOrEqual(4)
  expect(Math.abs((await offset()) - buttonAt)).toBeLessThanOrEqual(4)
})

test('a double click on Download of a copy that cannot install opens the file once', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await page.clock.install()
  await page.goto('/settings')
  const section = page.locator('section#updates')
  const download = section.getByRole('link', { name: 'Download', exact: true })
  await expect(download).toBeVisible()
  await pauseClock(page)
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  const clicks = await recordLinkClicks(page)
  await download.dblclick()
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  // The second click is a repeat: the guard prevents its default, which is the second window. A removed guard lets it
  // through, and the record says so as the click is made. The page's clock is paused, so the repeat is always inside
  // the window; the link has no hold, so the clock does not run.
  expect(await clicks()).toEqual([false, true])
  expect(opened).toHaveLength(1)
})

test('Enter pressed twice on Download in Settings opens the file once', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await page.clock.install()
  await page.goto('/settings')
  const section = page.locator('section#updates')
  const download = section.getByRole('link', { name: 'Download', exact: true })
  await expect(download).toBeVisible()
  await pauseClock(page)
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  const clicks = await recordLinkClicks(page)
  // Keyboard Enter is a click with no mouse detail: the second Enter comes while the link is still there.
  await download.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  // As in the double click test: the second Enter's click is the repeat the guard prevents.
  expect(await clicks()).toEqual([false, true])
  expect(opened).toHaveLength(1)
})

/**
 * Records each click on a link of the page, as the click is dispatched: whether its default was prevented (a repeat the
 * guard ignores). Returns the reader of the record.
 */
async function recordLinkClicks(page: Page) {
  await page.evaluate(() => {
    const clicks: boolean[] = []
    ;(window as unknown as { linkClicks: boolean[] }).linkClicks = clicks
    window.addEventListener('click', (e) => {
      if (e.target instanceof HTMLAnchorElement) clicks.push(e.defaultPrevented)
    })
  })
  return () => page.evaluate(() => (window as unknown as { linkClicks: boolean[] }).linkClicks)
}

// The update card: the release's artwork and notes over the board at start, once per release this
// browser has not seen. It only exists under the app, so every desktop state here is faked.

/** The card on the page. */
const card = (page: Page) => page.getByTestId('update-card')

/** What this browser remembers, as the page stored it. */
const memory = (page: Page): Promise<unknown> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('update-card') ?? 'null'))

/**
 * Waits until the page has read the update state from the app (its badge is in the top bar), so a count of
 * zero cards after it means the card was not wanted, not that the answer was still on its way. A state the
 * test changes next is then read by the next load only: a page still waiting for its answer would take the
 * new one, show the card and write it as seen, and the reload after it would find nothing to show.
 */
const stateRead = (page: Page) => expect(page.getByRole('link', { name: 'Update available' })).toBeVisible()

/**
 * The card's hold (one second after Skip, Close, Install now or Download) and its repeat window are timers on the
 * page's clock: setTimeout, and performance.now for the guard. A test installs the clock before it loads the page
 * (`page.clock.install()`), and pauses it once the card is on the page, so the hold runs exactly as far as the test
 * runs it (`page.clock.runFor`), not on the machine's time, which a loaded runner stretches past any wait.
 * Paused, the clock fires no timers at all, so nothing waits on one: the page's own queries must have been
 * drawn before the pause, which the visible card shows.
 */
async function pauseClock(page: Page) {
  // The fake clock runs with the system's time, so ten seconds past it is ahead of the page's time the first time this
  // is called. Called again on a fast machine, the page's time may be past that already: a second past its own, then.
  // The jump fires only what is already due, and the card has no timer yet.
  const own = await page.evaluate(() => Date.now())
  await page.clock.pauseAt(Math.max(Date.now() + 10_000, own + 1_000))
}

/** A picture the artwork route can answer, one per theme. */
const SVG = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="${fill}"/></svg>`

/**
 * Answers the card's artwork requests by file name: a name in `files` gets that SVG, any other (a
 * release without that variant, or without artwork at all) a 404, as a build without the file would.
 */
async function artwork(page: Page, files: Record<string, string> = {}) {
  await page.route('**/release-art/**', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? ''
    const body = files[name]
    return body
      ? route.fulfill({ contentType: 'image/svg+xml', body })
      : route.fulfill({ status: 404, body: '' })
  })
}

test('a desktop release shows the card at start, over a page that stays usable', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page, { '0.3.0-dark.svg': SVG('#172033'), '0.3.0-light.svg': SVG('#f5f5f5') })
  await page.goto('/')
  const update = card(page)
  await expect(update).toBeVisible()
  await expect(update).toHaveAttribute('role', 'dialog')
  await expect(update).toHaveAttribute('aria-modal', 'false')
  await expect(update).toHaveAccessibleName(/0\.3\.0/)
  // Seen the moment it showed, and it stays open until it is dismissed (the write does not unmount it).
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
  await page.waitForTimeout(1000)
  await expect(update).toBeVisible()
  // Showing it moves no focus, locks no scroll, and the page behind still takes a click.
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden')
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).not.toBe('fixed')
  await page.getByRole('link', { name: 'Update available' }).click()
  await expect(page).toHaveURL(/\/settings#updates$/)
  await expect(update).toBeVisible()
  // No focus trap: Tab from the card's last control leaves it.
  await update.getByRole('button', { name: 'Install now' }).focus()
  await page.keyboard.press('Tab')
  expect(
    await page.evaluate(() =>
      document.querySelector('[data-testid="update-card"]')?.contains(document.activeElement),
    ),
  ).toBe(false)
})

test('the card is once per release: it writes the version seen and a reload is quiet', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
  await page.reload()
  await stateRead(page)
  await expect(card(page)).toHaveCount(0)
})

test('Skip is remembered, and a later release is shown again', async ({ page }) => {
  let state = desktop({ status: 'available', newest: offer })
  const asked = await answer(page, () => state)
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Skip this version' }).click()
  await expect(card(page)).toHaveCount(0)
  expect(asked).toEqual([])
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
  await page.reload()
  await stateRead(page)
  await expect(card(page)).toHaveCount(0)
  // A later release is offered again.
  state = desktop({ status: 'available', newest: { ...offer, version: '0.4.0' } })
  await page.reload()
  await expect(card(page)).toHaveAccessibleName(/0\.4\.0/)
})

test('Esc and Close dismiss the card and record it seen, not skipped', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
  await page.evaluate(() => localStorage.removeItem('update-card'))
  await page.reload()
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Close' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
})

test('Settings lists the skipped release, and Undo offers it again', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.goto('/')
  await card(page).getByRole('button', { name: 'Skip this version' }).click()
  await expect(card(page)).toHaveCount(0)
  await page.goto('/settings')
  const skipped = page.getByTestId('updates-skipped')
  await expect(skipped).toBeVisible()
  await expect(skipped).toContainText('0.3.0')
  await skipped.getByRole('button', { name: 'Undo' }).click()
  // The card may show that release again: the memory no longer records it.
  await expect(skipped).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('update-card'))).toBeNull()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
})

test('Skip, then Download and install in Settings: the install starts once and the release is recorded as installed, not skipped', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  const asked = await answer(page, () => state, {
    install: () => (state = desktop({ status: 'downloading', newest: offer })),
  })
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).click()
  await expect(card(page)).toHaveCount(0)
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
  await page.goto('/settings')
  const section = page.locator('section#updates')
  await expect(section.getByTestId('updates-skipped')).toContainText('0.3.0')
  await section.getByRole('button', { name: 'Download and install' }).click()
  await expect(section).toContainText('Downloading 0.3.0…')
  // The install is the human's explicit choice: it replaces the Skip, as Install now on the card does.
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
  expect(asked).toEqual(['install'])
  await expect(section.getByTestId('updates-skipped')).toHaveCount(0)
})

test('no card for an agent, nor on a checkout board, nor when the updates route fails', async ({
  page,
  human,
}) => {
  // The server's HTML never carries the card (it renders in the browser, for the human only).
  expect(await (await human.get('/')).text()).not.toContain('data-testid="update-card"')

  // A checkout board has no updater to offer anything. The human's page asks for the updates once it
  // knows who it is: wait for that answer, so it cannot land on the agent's route below.
  const answered = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/updates')
  await page.goto('/')
  await answered
  await expect(card(page)).toHaveCount(0)
  // The human's own page may still be asking for updates when it has loaded: let that finish before the route is watched.
  await page.waitForLoadState('networkidle')

  // An agent is never asked about updates: the page renders no card, and the route stays untouched.
  const asked: string[] = []
  await page.route(/\/api\/updates(\/\w+)?$/, (route) => {
    asked.push(new URL(route.request().url()).pathname)
    return route.fulfill({ json: desktop({ status: 'available', newest: offer }) })
  })
  await page.setExtraHTTPHeaders({ 'X-Test-Actor': 'agent:claude' })
  await page.goto('/')
  await expect(card(page)).toHaveCount(0)
  expect(asked).toEqual([])
})

test('a board that cannot answer its updates route shows no card and takes no focus', async ({ page }) => {
  await page.route(/\/api\/updates(\/\w+)?$/, (route) =>
    route.fulfill({ status: 500, json: { error: 'no' } }),
  )
  await page.goto('/')
  await expect(card(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
  // The top bar's own link: a project named "Settings ..." on Home is a link too, so the name is exact.
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
})

test('the artwork slot follows the theme, and the light file is the dark page’s fallback', async ({
  page,
}, testInfo) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page, { '0.3.0-dark.svg': SVG('#172033'), '0.3.0-light.svg': SVG('#f5f5f5') })
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  const image = card(page).getByTestId('update-card-art')
  await expect(image).toHaveAttribute('alt', '')
  // A light page shows the light file, inside a 16:9 region with a colour of its own (no transparent gap).
  await expect(image).toHaveAttribute('src', '/release-art/0.3.0-light.svg')
  const box = (await image.boundingBox())!
  expect(box.width / box.height).toBeGreaterThan(1.6)
  expect(box.width / box.height).toBeLessThan(1.9)
  expect(await image.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  await page.screenshot({ path: testInfo.outputPath('update-card-art-light.png'), animations: 'disabled' })
  // The page's theme (the `dark` class), not the system alone, picks the variant while the card is open.
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(image).toHaveAttribute('src', '/release-art/0.3.0-dark.svg')
  await page.screenshot({ path: testInfo.outputPath('update-card-art-dark.png'), animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(image).toHaveAttribute('src', '/release-art/0.3.0-light.svg')
  // The art sits above the text, never behind it.
  const artBox = (await image.boundingBox())!
  const headingBox = (await card(page)
    .getByRole('heading', { level: 2, name: /0\.3\.0/ })
    .boundingBox())!
  const notesBox = (await card(page).getByTestId('update-card-notes').boundingBox())!
  expect(artBox.y + artBox.height).toBeLessThanOrEqual(headingBox.y + 0.5)
  expect(artBox.y + artBox.height).toBeLessThanOrEqual(notesBox.y + 0.5)
})

test('a dark page without dark artwork shows the light file', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page, { '0.3.0-light.svg': SVG('#f5f5f5') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(card(page).getByTestId('update-card-art')).toHaveAttribute(
    'src',
    '/release-art/0.3.0-light.svg',
  )
  await expect(page.getByTestId('update-card-art-placeholder')).toHaveCount(0)
})

test('a release with no artwork shows a deliberate placeholder, never a broken image', async ({
  page,
}, testInfo) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.goto('/')
  const placeholder = card(page).getByTestId('update-card-art-placeholder')
  await expect(placeholder).toBeVisible()
  await expect(placeholder).toContainText('0.3.0')
  await expect(card(page).getByTestId('update-card-art')).toHaveCount(0)
  await expect(card(page).locator('img')).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath('update-card-placeholder-light.png'),
    animations: 'disabled',
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(placeholder).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('update-card-placeholder-dark.png'),
    animations: 'disabled',
  })
})

test('the notes are the release’s markdown: a heading, bullets and a link that leaves the app', async ({
  page,
}) => {
  const notesMarkdown = "## What's new\n\n- One\n- Two\n\n[Details](https://example.com/release)"
  await answer(page, () => desktop({ status: 'available', newest: { ...offer, notesMarkdown } }))
  await artwork(page)
  await page.goto('/')
  const notes = card(page).getByTestId('update-card-notes')
  await expect(notes.getByRole('heading', { level: 2, name: "What's new" })).toBeVisible()
  await expect(notes.getByRole('listitem')).toHaveCount(2)
  const link = notes.getByRole('link', { name: 'Details' })
  await expect(link).toHaveAttribute('href', 'https://example.com/release')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noreferrer/)
})

test('the notes are drawn by the app’s shared markdown renderer: a table scrolls in its own box', async ({
  page,
}) => {
  const notesMarkdown = '## What’s new\n\n| Area | Change |\n| --- | --- |\n| Updates | Shown in the card |'
  await answer(page, () => desktop({ status: 'available', newest: { ...offer, notesMarkdown } }))
  await artwork(page)
  await page.goto('/')
  const notes = card(page).getByTestId('update-card-notes')
  await expect(notes.getByRole('cell', { name: 'Shown in the card' })).toBeVisible()
  await expect(notes.locator('[data-md-table-scroll] table')).toHaveCount(1)
})

test('the notes cannot run or draw their own HTML', async ({ page }) => {
  const notesMarkdown =
    "<script>document.title='pwned'</script>\n\n" +
    '<img src="x" onerror="document.title=\'pwned\'">\n\n' +
    "[click](javascript:document.title='pwned')"
  await answer(page, () => desktop({ status: 'available', newest: { ...offer, notesMarkdown } }))
  await artwork(page)
  await page.goto('/')
  const update = card(page)
  await expect(update).toBeVisible()
  await expect(page).toHaveTitle('CrossBoard')
  await expect(update.locator('script')).toHaveCount(0)
  await expect(update.locator('img[src="x"]')).toHaveCount(0)
  const hrefs = await update
    .locator('a')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''))
  expect(hrefs.join(' ')).not.toMatch(/javascript:/)
})

test('without markdown the card shows the plain notes; empty notes leave the region empty', async ({
  page,
}) => {
  let state = desktop({
    status: 'available',
    newest: { ...offer, notes: 'Fixes & more', notesMarkdown: '' },
  })
  await answer(page, () => state)
  await artwork(page)
  await page.goto('/')
  const notes = card(page).getByTestId('update-card-notes')
  await expect(notes).toHaveText('Fixes & more')
  // Both empty: the region is still there (empty), and the actions still work.
  await page.evaluate(() => localStorage.removeItem('update-card'))
  state = desktop({ status: 'available', newest: { ...offer, notes: '', notesMarkdown: '' } })
  await page.reload()
  await expect(card(page)).toBeVisible()
  await expect(notes).toBeVisible()
  await expect(notes).toHaveText('')
  await expect(card(page).getByRole('button', { name: 'Install now' })).toBeVisible()
})

test('a copy that cannot install offers the download on the card, and the card goes', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'Install now' })).toHaveCount(0)
  await expect(card(page).getByRole('link', { name: 'Download', exact: true })).toHaveAttribute(
    'href',
    'https://example.test/download',
  )
  await card(page).getByRole('link', { name: 'Download', exact: true }).click({ noWaitAfter: true })
  await expect(card(page)).toHaveCount(0)
})

test('a double click on the card’s Download opens the file once, and the second click stays on the card', async ({
  page,
}) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  // Where each click of the double click lands: the card, or the page behind it once the card has gone.
  await page.evaluate(() => {
    const clicks: { detail: number; onCard: boolean }[] = []
    ;(window as unknown as { clicks: typeof clicks }).clicks = clicks
    window.addEventListener('click', (e) => {
      clicks.push({
        detail: e.detail,
        onCard: (e.target as Element).closest('[data-testid="update-card"]') !== null,
      })
    })
  })
  const url = page.url()
  await card(page).getByRole('link', { name: 'Download', exact: true }).dblclick()
  await expect(card(page)).toHaveCount(0)
  expect(opened).toHaveLength(1)
  expect(page.url()).toBe(url)
  const clicks = await page.evaluate(
    () => (window as unknown as { clicks: { detail: number; onCard: boolean }[] }).clicks,
  )
  expect(clicks.filter((c) => c.detail === 2)).toEqual([{ detail: 2, onCard: true }])
})

test('Install now starts the existing install once and then closes the card', async ({ page }) => {
  // The state reads answer as usual; the install itself is held until the test lets it answer, so a card
  // waiting for it would still be on the page.
  const asked = await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    await held
    return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Install now' }).click()
  // The card holds for a second after the click (repeats are ignored in that time), then closes.
  await page.clock.runFor(999)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => posts).toBe(1)
  release()
  await page.waitForTimeout(250)
  // One install, nothing else: no check, no settings, no second press.
  expect(posts).toBe(1)
  expect(asked).toEqual([])
  await expect(card(page)).toHaveCount(0)
})

test('a newer release that arrives during the hold of Install now gets its own Install now, which installs it', async ({
  page,
}) => {
  const newer = { ...offer, version: '0.3.1', notes: 'Newer', notesMarkdown: '## Newer' }
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  // The first install's answer is held, as the server's is while the download runs. When the test lets it go, the app
  // says 0.3.1 is available: the state moved while the 0.3.0 card was still held.
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    if (posts === 1) {
      await held
      state = desktop({ status: 'available', newest: newer })
    } else {
      state = desktop({ status: 'downloading', newest: newer })
    }
    return route.fulfill({ json: state })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Install now' }).click()
  await expect.poll(() => posts).toBe(1)
  release()
  // The answer reaches the page's render through the query cache, which schedules it on the page's timers, so the
  // paused clock runs a millisecond at a time until the card shows 0.3.1 (the hold lasts a second: it does not end).
  await expect
    .poll(async () => {
      await page.clock.runFor(1)
      return card(page).textContent()
    })
    .toContain('0.3.1')
  // Not held: its Install now is not the spent press of 0.3.0.
  await card(page).getByRole('button', { name: 'Install now' }).click()
  await expect.poll(() => posts).toBe(2)
  // The 0.3.1 press has its own one-second hold, which closes the card.
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  expect(posts).toBe(2)
})

test('a held release that goes and comes back inside its hold does not leave the card open, and its next Install now is a fresh press', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  // The install's first answer is held, as the server's is while the download runs. The release goes before it, then
  // the install answers 0.3.0 again, all within the card's hold. The later install (the card shown again) is answered at once.
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    if (posts === 1) await held
    return route.fulfill({ json: desktop({ status: 'available', newest: offer }) })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Install now' }).click()
  const pressed = await page.evaluate(() => Date.now())
  await expect.poll(() => posts).toBe(1)
  // The release goes: no newer release and no newest. The page reads it on its next refetch, which the clock delivers.
  state = desktop({ status: 'none', newest: null })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await expect
    .poll(async () => {
      await page.clock.runFor(1)
      return card(page).count()
    })
    .toBe(0)
  // Back to 0.3.0 while the hold would still run: the held install's answer brings it, and the state reads say so too.
  state = desktop({ status: 'available', newest: offer })
  release()
  await expect
    .poll(async () => {
      await page.clock.runFor(1)
      return page.getByRole('link', { name: 'Update available' }).count()
    })
    .toBe(1)
  expect((await page.evaluate(() => Date.now())) - pressed).toBeLessThan(1000)
  // The hold has ended: the card is closed, not left open with no timer to close it.
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  // The release is shown again on a fresh load (its memory cleared): its Install now is a fresh press with its own hold.
  await page.evaluate(() => localStorage.removeItem('update-card'))
  await page.reload()
  // A paused clock fires no query timer, so the reloaded page draws the card only while the test runs the clock a millisecond at a time.
  await expect
    .poll(async () => {
      await page.clock.runFor(1)
      return card(page).count()
    })
    .toBe(1)
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Install now' }).click()
  await expect.poll(() => posts).toBe(2)
  await page.clock.runFor(999)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  expect(posts).toBe(2)
})

for (const [name, action] of [
  ['Install now', 'installs once'],
  ['Skip this version', 'skips once'],
  ['Close', 'closes once'],
] as const) {
  test(`a double click on ${name} ${action}, and the second click stays on the card`, async ({ page }) => {
    await answer(page, () => desktop({ status: 'available', newest: offer }))
    await artwork(page)
    let posts = 0
    await page.route(/\/api\/updates\/install$/, async (route) => {
      posts += 1
      return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
    })
    await page.goto('/')
    await expect(card(page)).toBeVisible()
    await page.evaluate(() => {
      const clicks: { detail: number; onCard: boolean }[] = []
      ;(window as unknown as { clicks: typeof clicks }).clicks = clicks
      window.addEventListener('click', (e) => {
        clicks.push({
          detail: e.detail,
          onCard: (e.target as Element).closest('[data-testid="update-card"]') !== null,
        })
      })
    })
    await card(page).getByRole('button', { name, exact: true }).dblclick()
    await expect(card(page)).toHaveCount(0)
    const clicks = await page.evaluate(
      () => (window as unknown as { clicks: { detail: number; onCard: boolean }[] }).clicks,
    )
    expect(clicks.filter((c) => c.detail === 2)).toEqual([{ detail: 2, onCard: true }])
    expect(posts).toBe(name === 'Install now' ? 1 : 0)
  })
}

/** The corner radius a control draws with: the buttons of one row should share it. */
const radiusOf = (control: Locator) => control.evaluate((el) => getComputedStyle(el).borderRadius)

test('the card’s Download has the corner radius of Install now', async ({ page }) => {
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  await page.goto('/')
  const install = await radiusOf(card(page).getByRole('button', { name: 'Install now' }))
  // An unpacked copy has Download in the place of Install now: the same card, seen again in a fresh read.
  state = desktop({ status: 'available', packageType: null, canInstall: false, newest: offer })
  await page.evaluate(() => localStorage.removeItem('update-card'))
  await page.reload()
  const download = card(page).getByRole('link', { name: 'Download', exact: true })
  await expect(download).toBeVisible()
  expect(install).not.toBe('')
  expect(await radiusOf(download)).toBe(install)
})

test('Settings’ Download has the corner radius of Check now beside it', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.goto('/settings')
  const section = page.locator('section#updates')
  const download = section.getByRole('link', { name: 'Download', exact: true })
  await expect(download).toBeVisible()
  expect(await radiusOf(download)).toBe(await radiusOf(section.getByRole('button', { name: 'Check now' })))
})

test('a double click on Skip whose second click comes 700 ms later still lands on the card', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await page.evaluate(() => {
    const clicks: { detail: number; onCard: boolean }[] = []
    ;(window as unknown as { clicks: typeof clicks }).clicks = clicks
    window.addEventListener('click', (e) => {
      clicks.push({
        detail: e.detail,
        onCard: (e.target as Element).closest('[data-testid="update-card"]') !== null,
      })
    })
  })
  // A slow double click, as a Windows user may set it: two presses with a 700 ms gap, the second counted as a double click.
  const skip = card(page).getByRole('button', { name: 'Skip this version', exact: true })
  const box = await skip.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width / 2
  const y = box!.y + box!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down({ clickCount: 1 })
  await page.mouse.up({ clickCount: 1 })
  await page.clock.runFor(700)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  // The second click lands while the card is still there, so no click reaches the page behind it.
  await expect(card(page)).toBeVisible()
  // Closed once, a second after the first click: still there just before it, gone at it (the second click restarts nothing).
  await page.clock.runFor(299)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  const clicks = await page.evaluate(
    () => (window as unknown as { clicks: { detail: number; onCard: boolean }[] }).clicks,
  )
  expect(clicks.filter((c) => c.detail === 2)).toEqual([{ detail: 2, onCard: true }])
  expect(clicks.filter((c) => !c.onCard)).toEqual([])
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
})

test('Install now, then Skip 300 ms later: the release is recorded as skipped and the card goes', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  // The install answers at once: only the card's own controls are under test here.
  await page.route(/\/api\/updates\/install$/, (route) =>
    route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) }),
  )
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Install now' }).click()
  await page.clock.runFor(300)
  // Skip is another control: its press is not a repeat of Install now, so it is remembered and closes the card.
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).click()
  // The Skip's hold runs a second from its own press, 300 ms after the Install now's.
  await page.clock.runFor(999)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
})

test('Skip, then Install now 300 ms later: the install starts once and the release is recorded as installed, not skipped', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  let posts = 0
  await page.route(/\/api\/updates\/install$/, (route) => {
    posts += 1
    return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).click()
  await page.clock.runFor(300)
  // Install now is the later explicit choice: it replaces the Skip, so Settings has no skipped release to list.
  await card(page).getByRole('button', { name: 'Install now' }).click()
  // The hold runs a second from the Install now, 300 ms after the Skip: the card is there until then.
  await page.clock.runFor(999)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => posts).toBe(1)
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: null })
})

test('a status flap shows the card again on a page that read it before the Skip, and the Skip still stands', async ({
  page,
  context,
}) => {
  // Two pages each load the whole app: under two workers the flow took 19 to 31 s of the default 30 s, with no step
  // stalled. The budget is sized to that flow; a wait that hangs still fails at its own expect timeout.
  test.setTimeout(60_000)
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  // The clock runs on (no pause): fastForward moves it past the 5 s staleTime without the real wait, and the page's
  // own queries keep their timers.
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  // The Skip is pressed on another page of this browser. The first page still holds the card it read before it.
  await page.evaluate(() => localStorage.removeItem('update-card'))
  const other = await context.newPage()
  await answer(other, () => state)
  await artwork(other)
  await other.goto('/')
  await expect(card(other)).toBeVisible()
  await card(other).getByRole('button', { name: 'Skip this version', exact: true }).click()
  await expect(card(other)).toHaveCount(0)
  await expect.poll(() => memory(other)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
  // The other page has done its part. Closing it ends its requests, which would otherwise still share the browser's
  // connections with the first page's Settings, and the Skip is in the browser's storage, not in that page.
  await other.close()
  // The first page's check runs (checking) and then answers the release again: its card is shown again.
  await page.clock.fastForward(5_100)
  state = desktop({ status: 'checking', newest: offer })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await expect(card(page)).toHaveCount(0)
  await page.clock.fastForward(5_100)
  state = desktop({ status: 'available', newest: offer })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await expect(card(page)).toBeVisible()
  // The show is not a choice: the release stays skipped, and Settings still lists it.
  await expect.poll(() => memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
  // Settings is opened from the badge, in the same page: a reload would load the whole app again, and under load
  // that takes longer than the rest of this test has left.
  await page.getByRole('link', { name: 'Update available' }).click()
  await expect(page).toHaveURL(/\/settings#updates$/)
  await expect(page.getByTestId('updates-skipped')).toContainText('0.3.0')
})

for (const name of ['Skip this version', 'Close', 'Install now']) {
  test(`Enter on ${name} closes the card and leaves focus in the page, not on the body`, async ({ page }) => {
    await answer(page, () => desktop({ status: 'available', newest: offer }))
    await artwork(page)
    await page.route(/\/api\/updates\/install$/, (route) =>
      route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) }),
    )
    await page.clock.install()
    await page.goto('/')
    await expect(card(page)).toBeVisible()
    await pauseClock(page)
    await card(page).getByRole('button', { name, exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.clock.runFor(1000)
    await expect(card(page)).toHaveCount(0)
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
    expect(await page.evaluate(() => document.activeElement?.closest('main') !== null)).toBe(true)
  })
}

test('Enter on Download closes the card and leaves focus in the page, not on the body', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('link', { name: 'Download', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  expect(await page.evaluate(() => document.activeElement?.closest('main') !== null)).toBe(true)
})

test('Esc closes the card at once and leaves focus in the page, not on the body', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  // Focus starts in the card, as it does for a keyboard user who has tabbed to it: from the body, Esc leaves it there.
  await card(page).getByRole('button', { name: 'Close', exact: true }).focus()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0, { timeout: 600 })
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  expect(await page.evaluate(() => document.activeElement?.closest('main') !== null)).toBe(true)
})

test('a card that goes away under keyboard focus (a check starts) leaves focus on the page, not on the body', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).focus()
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Skip this version')
  // The app's next read is a check: the card has nothing to show while it runs. The page reads the state again
  // when the browser comes back online, but only once its read is stale (the app's staleTime is 5 s).
  await page.waitForTimeout(5_100)
  state = desktop({ status: 'checking', newest: offer })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await expect(card(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('MAIN')
})

test('a card that goes away with focus on the body leaves focus on the body, and main shows no ring', async ({
  page,
}) => {
  let state = desktop({ status: 'available', newest: offer })
  await answer(page, () => state)
  await artwork(page)
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
  // The same status change as the test above, with nothing focused in the card: the hand-off is not for the body.
  await page.waitForTimeout(5_100)
  state = desktop({ status: 'checking', newest: offer })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await expect(card(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
  expect(await page.locator('main').evaluate((el) => el.matches(':focus-visible'))).toBe(false)
})

test('a click on blank content leaves focus on the body and draws no ring on main; a keyboard Skip hands focus to main with a ring', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  // The left padding of main, near its top and in the window: a click there lands on main itself, the page's blank content.
  const main = page.locator('main')
  const box = (await main.boundingBox())!
  const blank = { x: box.x + 4, y: box.y + 100 }
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, blank)).toBe('MAIN')
  await page.mouse.click(blank.x, blank.y)
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  expect(await main.evaluate((el) => el.matches(':focus-visible'))).toBe(false)
  // main is not focusable by Tab or click at rest: no tabindex on it until the hand-off gives one.
  expect(await main.getAttribute('tabindex')).toBeNull()

  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement === document.querySelector('main'))).toBe(true)
  expect(await main.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
  expect(await main.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
  // Once main blurs, the hand-off's tabindex is gone again.
  await page.keyboard.press('Tab')
  expect(await main.getAttribute('tabindex')).toBeNull()
})

test('a second Enter on Skip within the hold is ignored: the card closes once, about a second after the first press', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  // The times of the Skip clicks and of the card's removal, on the page's own clock (the presses are 200 ms apart).
  await page.evaluate(() => {
    const times = { presses: [] as number[], gone: null as number | null }
    ;(window as unknown as { times: typeof times }).times = times
    document.addEventListener(
      'click',
      (e) => {
        if ((e.target as Element).closest('button')?.textContent === 'Skip this version') {
          times.presses.push(performance.now())
        }
      },
      true,
    )
    new MutationObserver(() => {
      if (times.gone === null && !document.querySelector('[data-testid="update-card"]')) {
        times.gone = performance.now()
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(200)
  await page.keyboard.press('Enter')
  await page.clock.runFor(799)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  const times = await page.evaluate(
    () => (window as unknown as { times: { presses: number[]; gone: number | null } }).times,
  )
  expect(times.presses).toHaveLength(2)
  // Closed once the hold (1 s) ran from the first press. A restart by the second press would close it about 1.2 s after.
  const held = times.gone! - times.presses[0]
  expect(held).toBeGreaterThanOrEqual(900)
  expect(held).toBeLessThan(1150)
  expect(await memory(page)).toEqual({ seenVersion: '0.3.0', skippedVersion: '0.3.0' })
})

test('under the aero look, main shows a visible focus ring after a keyboard Skip', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('look', 'aero'))
  await page.setViewportSize({ width: 1280, height: 800 })
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'aero')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  const main = page.locator('main')
  expect(await main.evaluate((el) => document.activeElement === el && el.matches(':focus-visible'))).toBe(
    true,
  )
  expect(await main.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
})

test('after a keyboard Skip, main shows a visible focus ring at 1280 px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  await card(page).getByRole('button', { name: 'Skip this version', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(1000)
  await expect(card(page)).toHaveCount(0)
  const main = page.locator('main')
  expect(await main.evaluate((el) => document.activeElement === el && el.matches(':focus-visible'))).toBe(
    true,
  )
  expect(await main.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
})

test('a mouse click on blank page content draws no focus ring on main', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const box = await page.locator('main').boundingBox()
  // The left padding of main: blank content, not a child of it.
  await page.mouse.click(box!.x + 4, box!.y + 100)
  // A click on blank content leaves focus on the body: main is not focused, so it draws no ring.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  expect(await page.locator('main').evaluate((el) => el.matches(':focus-visible'))).toBe(false)
  expect(await page.locator('main').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
})

test('Enter pressed twice on Install now starts the install once', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  // The install's answer is held, as the server's is while the download runs: the card is still there for a
  // second Enter, which on the old card posted again (and the server answers that with a conflict).
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    await held
    return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
  })
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Install now' }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect.poll(() => posts).toBeGreaterThan(0)
  await page.waitForTimeout(1200)
  release()
  expect(posts).toBe(1)
})

test('Enter pressed twice on Download opens the file once', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  await card(page).getByRole('link', { name: 'Download', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  // The first press opens the file in a new window (a real event, not the clock's): wait for it, then run the hold out.
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  await page.clock.runFor(999)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  expect(opened).toHaveLength(1)
})

test('a double click on Install now posts once, and the card closes within a second', async ({ page }) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  // The install's answer is held until the test lets it go, as the server's is while the download runs: the card is
  // still on the page for the second click whatever the machine's speed.
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    await held
    return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  // A person's double click: the second click 400 ms after the first, inside the system's double-click time.
  const install = card(page).getByRole('button', { name: 'Install now' })
  await install.click()
  await expect.poll(() => posts).toBe(1)
  await page.clock.runFor(400)
  await install.click()
  // The hold is one second from the first click: the card is there until then, and gone at it.
  await page.clock.runFor(599)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  release()
  await page.waitForTimeout(250)
  // The second click posted nothing: one install, however long the card was there.
  expect(posts).toBe(1)
})

test('a repeat of Install now after the one-second window, while the card’s close timer has not fired, posts nothing', async ({
  page,
}) => {
  await answer(page, () => desktop({ status: 'available', newest: offer }))
  await artwork(page)
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/updates\/install$/, async (route) => {
    posts += 1
    await held
    return route.fulfill({ json: desktop({ status: 'downloading', newest: offer }) })
  })
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  const install = card(page).getByRole('button', { name: 'Install now' })
  await install.click()
  await expect.poll(() => posts).toBe(1)
  // The guard's time has passed the one-second window while the card's close timer has not fired (the fake clock runs no
  // timer until the test runs it): what a loaded page does when its timer lags. performance.now is moved two seconds ahead.
  await page.evaluate(() => {
    const real = performance.now.bind(performance)
    performance.now = () => real() + 2_000
  })
  await expect(card(page)).toBeVisible()
  await install.click()
  await page.clock.runFor(1_000)
  await expect(card(page)).toHaveCount(0)
  release()
  await page.waitForTimeout(250)
  // The late repeat was ignored: one install.
  expect(posts).toBe(1)
})

test('a double click on the card’s Download opens the file once, and the card closes', async ({ page }) => {
  await answer(page, () =>
    desktop({ status: 'available', packageType: null, canInstall: false, newest: offer }),
  )
  await page.context().route('https://example.test/**', (route) => route.fulfill({ body: 'the file' }))
  await artwork(page)
  await page.clock.install()
  await page.goto('/')
  await expect(card(page)).toBeVisible()
  await pauseClock(page)
  const opened: Page[] = []
  page.context().on('page', (tab) => opened.push(tab))
  // A person's double click: the second click 400 ms after the first.
  const download = card(page).getByRole('link', { name: 'Download', exact: true })
  await download.click()
  // The first click opens the file in a new window (a real event, not the clock's): wait for it before the second.
  await expect.poll(() => opened.length).toBeGreaterThan(0)
  await page.clock.runFor(400)
  await download.click()
  await page.clock.runFor(599)
  await expect(card(page)).toBeVisible()
  await page.clock.runFor(1)
  await expect(card(page)).toHaveCount(0)
  expect(opened).toHaveLength(1)
})

for (const [width, height] of [
  [720, 800],
  [1280, 800],
] as const) {
  test(`the card fits the viewport and scrolls its own notes at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const items = Array.from({ length: 60 }, (_, i) => `- Item ${i + 1} of a long release`).join('\n')
    await answer(page, () =>
      desktop({ status: 'available', newest: { ...offer, notesMarkdown: `## What's new\n\n${items}` } }),
    )
    await artwork(page)
    await page.goto('/')
    const update = card(page)
    await expect(update).toBeVisible()
    const box = (await update.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(48) // below the sticky top bar
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y + box.height).toBeLessThanOrEqual(height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const notes = update.getByTestId('update-card-notes')
    expect(await notes.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await notes.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
}
