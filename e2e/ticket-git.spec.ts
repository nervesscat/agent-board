import path from 'node:path'

import type { Page } from '@playwright/test'

import type { TicketFull, TicketGit } from '#/lib/api'
import { commitFile, e2eEnv, git } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'

/** What the Branch and Workspaces cards said, at every change of the page from now on. */
const recordCards = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { frames_: { branch: string; workspaces: string }[] }
    w.frames_ = []
    const card = (title: string) =>
      // On the screen: the ticket just left may still be on its way out behind the one shown.
      [...document.querySelectorAll('section')].find(
        (s) => s.checkVisibility() && s.getAttribute('aria-label') === title,
      )?.textContent ?? ''
    const note = () => w.frames_.push({ branch: card('Branch'), workspaces: card('Workspaces') })
    new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true })
    note()
  })
const recorded = (page: Page) =>
  page.evaluate(() => (window as unknown as { frames_: { branch: string; workspaces: string }[] }).frames_)

test('the ticket page shows a ticket’s git state only under that ticket, and at once when it has it', async ({
  page,
  project,
  human,
}) => {
  // Two tickets of the same column, each on a branch of its own with its own commit and workspace.
  const make = async (what: string) => {
    const branch = `e2e-${project.id}-${what}`
    const sha = commitFile('main', `${what}.txt`, `${what}\n`, `${what} commit`)
    git('update-ref', `refs/heads/${branch}`, sha)
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: { title: `Ticket ${what}`, status: 'in_progress', branch },
      }),
    )
    await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: `ws-${what}`, branch } }))
    // The board reads the checkout's refs a few seconds at a time: wait until it sees the branch.
    await expect
      .poll(async () => (await ok<TicketGit>(human.get(`/api/tickets/${t.id}/git`))).info.sha)
      .toBe(sha)
    return { t, branch, sha: sha.slice(0, 7), workspace: `ws-${what}` }
  }
  const a = await make('alpha')
  const b = await make('beta')
  const step = page.getByRole('link', { name: /^(Previous|Next) ticket in / })
  const branchCard = page.getByRole('heading', { level: 2, name: /^Branch/ }).locator('..')

  await page.goto(`/projects/${project.id}/features/${a.t.id}`)
  await expect(branchCard).toContainText(a.sha)
  await expect(step).toBeVisible()

  // To B, not visited yet: its git state answers first, while A is still on screen.
  const isPath = (p: string) => (url: URL) => url.pathname === p
  const bGit = page.waitForResponse((r) => isPath(`/api/tickets/${b.t.id}/git`)(new URL(r.url())))
  await page.route(isPath(`/api/tickets/${b.t.id}`), async (route) => {
    await bGit
    await page.waitForTimeout(500)
    await route.continue()
  })
  await recordCards(page)
  await step.click()
  await expect(branchCard).toContainText(b.branch)
  await expect(branchCard).toContainText(b.sha)
  const frames = await recorded(page)
  // A stayed on screen while B's git state was already there.
  expect(frames.some((f) => f.branch.includes(a.branch))).toBe(true)
  for (const f of frames) {
    if (f.branch.includes(a.branch)) {
      expect(f.branch).not.toContain(b.sha)
      expect(f.workspaces).not.toContain(b.workspace)
    }
    if (f.branch.includes(b.branch)) {
      expect(f.branch).not.toContain(a.sha)
      expect(f.workspaces).not.toContain(a.workspace)
    }
  }

  // Back to A: what the tab has shows in the first frame, while its git state is read again.
  await page.route(isPath(`/api/tickets/${a.t.id}/git`), async (route) => {
    await page.waitForTimeout(3_000)
    await route.continue()
  })
  await recordCards(page)
  await step.click()
  await expect(branchCard).toContainText(a.sha, { timeout: 1_000 })
  // The workspaces' card comes a step after the branch's, well before the read held back above.
  await expect(page.getByRole('heading', { level: 2, name: /^Workspaces/ }).locator('..')).toContainText(
    a.workspace,
    { timeout: 1_000 },
  )
  const back = await recorded(page)
  const from = back.findIndex((f) => f.branch.includes(a.branch))
  const first = back[from]
  expect(first?.branch).toContain(a.sha)
  expect(first?.branch).toContain('ahead of main')
  expect(back.slice(from).find((f) => f.workspaces)?.workspaces).toContain(a.workspace)
  // The held request is still on its way when the test is over: let it go.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('the Branch card says once how far the branch is, and a workspace adds its folder, or its own branch', async ({
  page,
  project,
  human,
}) => {
  const branch = `e2e-${project.id}-far`
  const first = commitFile('main', 'far-1.txt', 'far\n', 'first commit')
  const sha = commitFile(first, 'far-2.txt', 'far\n', 'second commit')
  git('update-ref', `refs/heads/${branch}`, sha)
  const folder = `parcel-labels-${project.id}`
  const tree = path.join(e2eEnv().root, 'worktrees', 'of-a-project-with-a-long-name', folder)
  git('worktree', 'add', '-q', tree, branch)
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Print the labels', status: 'in_progress', branch },
    }),
  )
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'worktree', branch, path: tree } }))
  // A sub-branch of it, one commit further.
  const part = `e2e-${project.id}-part`
  const partSha = commitFile(sha, 'far-3.txt', 'far\n', 'third commit')
  git('update-ref', `refs/heads/${part}`, partSha)
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'one part', branch: part } }))
  const workspaces = async () => (await ok<TicketGit>(human.get(`/api/tickets/${t.id}/git`))).workspaces
  await expect
    .poll(async () => (await workspaces()).map((w) => w.info?.sha).sort())
    .toEqual([sha, partSha].sort())
  // It reads the worktrees a few seconds at a time too, apart from the branches: wait until it has the folder.
  await expect
    .poll(async () => (await workspaces()).some((w) => w.worktree?.path.includes(folder)))
    .toBe(true)
  // A worktree on the ticket's own branch is as far from the base as the ticket is.
  expect((await workspaces()).find((w) => w.info?.sha === sha)?.info).toMatchObject({ ahead: 2, behind: 0 })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = (title: string) => page.getByRole('region', { name: title, exact: true })
  // What the base lacks is in sight; how far it is and its last commit are behind the branch's icon.
  await expect(card('Branch').getByText('2 commits not in main')).toBeVisible()
  await expectTooltip(
    card('Branch').getByRole('button', { name: `About ${branch}`, exact: true }),
    new RegExp(`^2 ahead of main, 0 behind\\n${sha.slice(0, 7)} second commit · `),
  )
  // The worktree of that branch does not say it again; the one of another branch says what that branch lacks of it.
  const row = (name: string) => card('Workspaces').getByRole('listitem').filter({ hasText: name })
  await expect(row('one part').getByText(`1 commit not in ${branch}`)).toBeVisible()
  await expect(row('worktree')).toHaveCount(1)
  await expect(row('worktree')).not.toContainText('not in main')

  // The path is too long for the card: its start goes, the folder that names the worktree stays.
  const shown = await card('Workspaces')
    .getByText(folder)
    .evaluate((el) => {
      const text = el.firstChild!
      const box = el.parentElement!.getBoundingClientRect()
      const at = (from: number, to: number) => {
        const range = document.createRange()
        range.setStart(text, from)
        range.setEnd(text, to)
        const r = range.getBoundingClientRect()
        return r.left >= box.left - 1 && r.right <= box.right + 1
      }
      const all = text.textContent!
      return { start: at(0, 1), folder: at(all.lastIndexOf('/') + 1, all.length) }
    })
  expect(shown).toEqual({ start: false, folder: true })
})
