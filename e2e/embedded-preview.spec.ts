import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

import type { Page } from '@playwright/test'

import type { RunConfig, TicketFull, TicketRuns, Workspace } from '#/lib/api'
import { e2eEnv, git } from './env'
import { BOARD_RUNS, expect, ok, test } from './fixtures'
import { addRun } from './runs'

/*
 * A running preview shown inside CrossBoard (the embedded window): from a ticket's Runs card and from the
 * Previews page, with its title, reload, URL, Copy link and Open in browser, over the board while it is
 * navigated, full screen on a phone. The desktop app frames it in a real embedded browser view; the web
 * build, as here, in an iframe of the preview's path on the board's own origin.
 */

const FAKE_PREVIEW = `node -e "require('http').createServer((q, r) => r.end('fake preview')).listen(process.env.PORT, '127.0.0.1')"`

/** A server on this machine that answers, as an agent's preview would; closed when the test ends. */
async function answering() {
  const server = http.createServer((_req, res) => res.end('a preview'))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

/** A git worktree of the run's repo, next to it, on a branch of its own. */
function worktreeOf(name: string) {
  const branch = `e2e-${name}`
  const worktree = path.join(e2eEnv().root, `wt-${name}`)
  git('worktree', 'add', '-q', '-b', branch, worktree, 'main')
  return { worktree, branch }
}

const windowOf = (page: Page) => page.getByRole('region', { name: 'Preview window' })

test(
  'a running preview opens inside the board from its Runs card, stays as the board moves, and opens in a browser too',
  BOARD_RUNS,
  async ({ page, human, project, baseURL }) => {
    test.setTimeout(120_000)
    const repo = project.repos[0]!
    const { worktree, branch } = worktreeOf(`${project.id}-embedded`)
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: 'Try it inside', status: 'in_progress', branch },
      }),
    )
    const ws = await ok<Workspace>(
      human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'wt', branch, path: worktree } }),
    )
    const run: RunConfig = await addRun(human, repo.id, { name: 'Fake preview', start: FAKE_PREVIEW })
    const state = async () =>
      (await ok<TicketRuns>(human.get(`/api/tickets/${t.id}/runs`))).repos[0]!.runs.find(
        (r) => r.name === 'Fake preview',
      )!.state
    try {
      expect((await human.post(`/api/workspaces/${ws.id}/runs/${run.id}/start`)).status()).toBe(202)
      await expect.poll(async () => (await state())?.status, { timeout: 40_000 }).toBe('running')
      const url = (await state())!.url!

      await page.goto(`/projects/${project.id}/features/${t.id}`)
      const card = page.getByRole('region', { name: 'Runs' })
      const row = card.getByRole('listitem', { name: 'Fake preview' })
      await expect(row.getByTestId('run-status')).toHaveText('Running')

      // Open: the preview in the window, over the board, on its own URL.
      await row.getByRole('button', { name: 'Open', exact: true }).click()
      const win = windowOf(page)
      await expect(win).toBeVisible()
      await expect(win.getByTestId('preview-title')).toHaveText(`#${t.id} Try it inside`)
      const frame = win.getByTestId('preview-frame')
      await expect(frame).toHaveAttribute('src', url)
      // The preview itself answers in the frame, inside the board.
      await expect(page.frameLocator('[data-testid="preview-frame"]').getByText('fake preview')).toBeVisible()
      // Open in browser, for a tab (or another device); the URL the window shows.
      const browser = win.getByTestId('preview-open-browser')
      await expect(browser).toHaveAttribute('href', url)
      await expect(browser).toHaveAttribute('target', '_blank')
      await expect(win.getByTestId('preview-url')).toHaveValue(url)

      // It stays while the board moves on, and the run keeps going: the window starts and stops nothing.
      await page.getByRole('navigation').getByRole('link', { name: 'Previews', exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/previews`))
      await expect(windowOf(page)).toBeVisible()
      await expect(page.getByTestId('preview-frame')).toHaveAttribute('src', url)

      // Reload loads it again; close takes the window away, not the run.
      await page.getByTestId('preview-reload').click()
      await expect(page.frameLocator('[data-testid="preview-frame"]').getByText('fake preview')).toBeVisible()
      await page.getByTestId('preview-close').click()
      await expect(windowOf(page)).toHaveCount(0)
      expect((await state())?.status).toBe('running')

      // With sign-in on the run is also proxied on the board's own origin. The test board has sign-in
      // off (so it proxies nothing): the proxy URL is put on the run's state, the shape a signed-in
      // board gives it, and the window loads and opens that path.
      const proxiedPath = `/p/${ws.id}/${run.id}/`
      await page.route('**/api/tickets/*/runs', async (route) => {
        const res = await route.fetch()
        const body = (await res.json()) as TicketRuns
        for (const r of body.repos.flatMap((x) => x.runs))
          if (r.state?.status === 'running') r.state.proxyUrl = `http://localhost:47100${proxiedPath}`
        await route.fulfill({ response: res, json: body })
      })
      await page.goto(`/projects/${project.id}/features/${t.id}`)
      await row.getByRole('button', { name: 'Open', exact: true }).click()
      await expect(windowOf(page).getByTestId('preview-frame')).toHaveAttribute('src', proxiedPath)
      // The link follows the origin the board is opened at, never the server's own `localhost` (F1).
      const proxied = new URL(proxiedPath, page.url()).href
      expect(proxied.startsWith(baseURL!)).toBe(true)
      await expect(windowOf(page).getByTestId('preview-open-browser')).toHaveAttribute('href', proxied)
      await expect(windowOf(page).getByTestId('preview-url')).toHaveValue(proxied)
    } finally {
      await human.post(`/api/tickets/${t.id}/runs/stop`)
    }
  },
)

test(
  'the window reads the run it shows, not the workspace’s first preview run (F2)',
  BOARD_RUNS,
  async ({ page, human, project }) => {
    test.setTimeout(120_000)
    const repo = project.repos[0]!
    const { worktree, branch } = worktreeOf(`${project.id}-two-runs`)
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: 'Two preview runs', status: 'in_progress', branch },
      }),
    )
    const ws = await ok<Workspace>(
      human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'wt', branch, path: worktree } }),
    )
    await addRun(human, repo.id, { name: 'First preview', start: FAKE_PREVIEW })
    const second = await addRun(human, repo.id, { name: 'Second preview', start: FAKE_PREVIEW })
    const state = async (name: string) =>
      (await ok<TicketRuns>(human.get(`/api/tickets/${t.id}/runs`))).repos[0]!.runs.find(
        (r) => r.name === name,
      )!.state
    try {
      // Only the repo's second preview run runs: the workspace's `managed` (its first preview run) is
      // empty, which is what the window used to read as "This preview is stopped".
      expect((await human.post(`/api/workspaces/${ws.id}/runs/${second.id}/start`)).status()).toBe(202)
      await expect
        .poll(async () => (await state('Second preview'))?.status, { timeout: 40_000 })
        .toBe('running')
      const url = (await state('Second preview'))!.url!
      expect(await state('First preview')).toBeNull()

      // On a signed-in board the run is proxied and the tab loads through the proxy; its health then comes
      // from the run's own id. The test board proxies nothing, so that one field is put on the state.
      const proxiedPath = `/p/${ws.id}/${second.id}/`
      await page.route('**/api/tickets/*/runs', async (route) => {
        const res = await route.fetch()
        const body = (await res.json()) as TicketRuns
        for (const r of body.repos.flatMap((x) => x.runs))
          if (r.state?.status === 'running') r.state.proxyUrl = `http://localhost:47100${proxiedPath}`
        await route.fulfill({ response: res, json: body })
      })

      await page.goto(`/projects/${project.id}/features/${t.id}`)
      const row = page.getByRole('region', { name: 'Runs' }).getByRole('listitem', { name: 'Second preview' })
      await expect(row.getByTestId('run-status')).toHaveText('Running')
      await row.getByRole('button', { name: 'Open', exact: true }).click()

      const win = windowOf(page)
      await expect(win.getByTestId('preview-frame')).toHaveAttribute('src', proxiedPath)
      // The second run runs: not the "stopped" notice its workspace's first preview run would give.
      await expect(win.getByTestId('preview-notice')).toHaveCount(0)
      await expect(win.getByText('This preview is stopped')).toHaveCount(0)
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:/)
    } finally {
      await human.post(`/api/tickets/${t.id}/runs/stop`)
    }
  },
)

test('a preview that refuses to be framed says so, with Open in browser, instead of a blank pane (F3)', async ({
  page,
  human,
  project,
}) => {
  const refusing = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' })
    res.end('<!doctype html><html><head></head><body>no frames</body></html>')
  })
  await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}`
  try {
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: 'Refuses to be framed', status: 'in_progress' },
      }),
    )
    await ok<Workspace>(
      human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'wt', previewUrl: url } }),
    )

    await page.goto(`/projects/${project.id}/previews?stage=_all`)
    await page
      .getByRole('region', { name: /^(Running|Not running)$/ })
      .getByRole('listitem')
      .filter({ hasText: 'Refuses to be framed' })
      .getByRole('button', { name: 'Open', exact: true })
      .click()

    const win = windowOf(page)
    const notice = win.getByTestId('preview-notice')
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('X-Frame-Options: deny')
    await expect(win.getByTestId('preview-frame')).toHaveCount(0)
    await expect(win.getByTestId('preview-blocked-open')).toHaveAttribute('href', url)
    await expect(win.getByTestId('preview-blocked-open')).toContainText('Open in browser')
  } finally {
    await new Promise((resolve) => refusing.close(resolve))
  }
})

test('the Previews page opens a link preview inside the board, and a second one adds a tab', async ({
  page,
  human,
  project,
}) => {
  const first = await answering()
  const second = await answering()
  try {
    const preview = async (title: string, name: string, url: string) => {
      const t = await ok<TicketFull>(
        human.post(`/api/projects/${project.id}/tickets`, {
          data: { title, status: 'in_progress' },
        }),
      )
      await ok<Workspace>(
        human.post(`/api/tickets/${t.id}/workspaces`, {
          data: { name, previewUrl: url },
        }),
      )
    }
    await preview('First preview', 'feature-one', first.url)
    await preview('Second preview', 'feature-two', second.url)

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(`/projects/${project.id}/previews?stage=_all`)
    const rows = page.getByRole('region', { name: /^(Running|Not running)$/ }).getByRole('listitem')
    await rows.filter({ hasText: 'First preview' }).getByRole('button', { name: 'Open' }).click()

    const win = windowOf(page)
    await expect(win.getByTestId('preview-frame')).toHaveAttribute('src', first.url)
    await expect(page.frameLocator('[data-testid="preview-frame"]').getByText('a preview')).toBeVisible()
    // One preview: no tab strip over it.
    await expect(win.getByRole('tab')).toHaveCount(0)

    // A second preview: its own tab, showing.
    await rows.filter({ hasText: 'Second preview' }).getByRole('button', { name: 'Open' }).click()
    await expect(win.getByRole('tab')).toHaveCount(2)
    await expect(win.getByRole('tab', { selected: true })).toHaveText('feature-two')
    await expect(win.getByTestId('preview-frame')).toHaveAttribute('src', second.url)

    // The first tab switches back, and Copy link copies what the window shows.
    await win.getByRole('tab', { name: 'feature-one' }).click()
    await expect(win.getByTestId('preview-frame')).toHaveAttribute('src', first.url)
    await win.getByTestId('preview-copy').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Link copied' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(first.url)

    // Closing the tab showing leaves the other one, alone in the window; closing it closes the window.
    await win.getByTestId('preview-close').click()
    await expect(win).toBeVisible()
    await expect(win.getByTestId('preview-title')).toContainText('Second preview')
    await expect(win.getByTestId('preview-frame')).toHaveAttribute('src', second.url)
    await win.getByTestId('preview-close').click()
    await expect(windowOf(page)).toHaveCount(0)
  } finally {
    await first.close()
    await second.close()
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a preview opens full screen with a close button', async ({ page, human, project }) => {
    const live = await answering()
    try {
      const t = await ok<TicketFull>(
        human.post(`/api/projects/${project.id}/tickets`, {
          data: { title: 'A preview on a phone', status: 'in_progress' },
        }),
      )
      await ok<Workspace>(
        human.post(`/api/tickets/${t.id}/workspaces`, {
          data: { name: 'wt', previewUrl: live.url },
        }),
      )
      await page.goto(`/projects/${project.id}/previews?stage=_all`)
      await page.getByRole('button', { name: 'Open', exact: true }).tap()

      const win = windowOf(page)
      await expect(win).toBeVisible()
      const box = await win.boundingBox()
      expect(Math.round(box!.width)).toBe(390)
      expect(Math.round(box!.height)).toBe(844)
      await expect(win.getByRole('button', { name: 'Close preview window' })).toBeVisible()
      await win.getByRole('button', { name: 'Close preview window' }).tap()
      await expect(win).toHaveCount(0)
    } finally {
      await live.close()
    }
  })

  test('the size dropdown fits the toolbar on a phone', async ({ page, human, project }) => {
    const live = await answering()
    try {
      const t = await ok<TicketFull>(
        human.post(`/api/projects/${project.id}/tickets`, {
          data: { title: 'The size list on a phone', status: 'in_progress' },
        }),
      )
      await ok<Workspace>(
        human.post(`/api/tickets/${t.id}/workspaces`, {
          data: { name: 'wt', previewUrl: live.url },
        }),
      )
      await page.goto(`/projects/${project.id}/previews?stage=_all`)
      await page.getByRole('button', { name: 'Open', exact: true }).tap()

      const win = windowOf(page)
      await expect(win).toBeVisible()
      const trigger = win.getByTestId('preview-size')
      await expect(trigger).toBeVisible()
      const winBox = await win.boundingBox()
      const triggerBox = await trigger.boundingBox()
      expect(triggerBox!.x + triggerBox!.width).toBeLessThanOrEqual(winBox!.x + winBox!.width)
      await trigger.tap()
      await expect(page.getByTestId('preview-size-tablet')).toBeVisible()
    } finally {
      await live.close()
    }
  })
})

test('the window shows a preview at a device width from its size list, scaled to the window when wider, and keeps its own size', async ({
  page,
  human,
  project,
}) => {
  const live = await answering()
  try {
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: 'A preview at a device width', status: 'in_progress' },
      }),
    )
    await ok<Workspace>(
      human.post(`/api/tickets/${t.id}/workspaces`, {
        data: { name: 'wt', previewUrl: live.url },
      }),
    )
    await page.goto(`/projects/${project.id}/previews?stage=_all`)
    await page.getByRole('button', { name: 'Open', exact: true }).click()

    const win = windowOf(page)
    await expect(win).toBeVisible()
    const frame = win.getByTestId('preview-frame')
    // The window rises into place as it opens: its place and size are read once it has arrived.
    await expect.poll(() => win.evaluate((el) => el.getAnimations().length)).toBe(0)
    const windowBefore = await win.boundingBox()

    // A phone: the page at 390 px, centred in the window, which keeps its size.
    await win.getByTestId('preview-size').click()
    await page.getByTestId('preview-size-phone').click()
    await expect(win.getByTestId('preview-size')).toHaveAttribute('aria-label', 'Screen size')
    await expect.poll(async () => Math.round((await frame.boundingBox())!.width)).toBe(390)
    expect(await win.boundingBox()).toEqual(windowBefore)

    // A desktop (1920 px) is wider than the window: the whole page scales down to the area's width.
    await win.getByTestId('preview-size').click()
    await page.getByTestId('preview-size-desktop').click()
    const area = await win.getByTestId('preview-canvas').boundingBox()
    await expect.poll(async () => Math.abs((await frame.boundingBox())!.width - area!.width) < 1).toBe(true)
    expect(await win.boundingBox()).toEqual(windowBefore)

    // Fit goes back to filling the window.
    await win.getByTestId('preview-size').click()
    await page.getByTestId('preview-size-fit').click()
    await expect
      .poll(async () => Math.round((await frame.boundingBox())!.width))
      .toBe(Math.round(area!.width))
  } finally {
    await live.close()
  }
})
