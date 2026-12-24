import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import type { Repo, TicketFull } from '#/lib/api'
import { e2eEnv } from './env'
import { expect, ok, test } from './fixtures'

/*
 * A ticket over three repos: each repo's branch is picked in Details, and a repo can be taken off. Picks
 * that come close together, or a pick and then a take-off, must all hold on the ticket.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'core.autocrlf=false', ...args],
    { cwd, encoding: 'utf8' },
  )

/** A repo of its own with main and `branch` (one commit on top of it). */
function scratchRepo(name: string, branch: string) {
  const dir = fs.mkdtempSync(path.join(e2eEnv().root, `${name}-`))
  const repoPath = path.join(dir, name)
  fs.mkdirSync(repoPath)
  git(repoPath, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repoPath, 'readme.txt'), `${name}\n`)
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-q', '-m', 'base')
  git(repoPath, 'branch', branch)
  return repoPath
}

/** The ticket's repos as the board holds them now, by name and branch. */
const reposOf = async (human: import('@playwright/test').APIRequestContext, ticketId: number) =>
  (await ok<TicketFull>(human.get(`/api/tickets/${ticketId}`))).repos.map((r) => [r.name, r.branch])

test('picks in two other repos close together both stay on the ticket', async ({ page, human }) => {
  test.setTimeout(240_000)
  const created = await ok<{ id: number }>(
    human.post('/api/projects', { data: { name: `Repo picks ${Date.now()}` } }),
  )
  const repos = await Promise.all(
    [
      ['shop-api', 'feat/api'],
      ['shop-web', 'feat/web'],
      ['shop-docs', 'feat/docs'],
    ].map(([name, branch]) =>
      ok<Repo>(
        human.post('/api/repos', {
          data: { projectId: created.id, repoPath: scratchRepo(name!, branch!), name: name! },
        }),
      ),
    ),
  )
  const [api, web, docs] = repos as [Repo, Repo, Repo]
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${created.id}/tickets`, {
      data: { title: 'Three repos', status: 'in_progress', repoId: api.id, branch: 'feat/api' },
    }),
  )
  await ok(
    human.patch(`/api/tickets/${t.id}`, {
      data: {
        repos: [
          { repoId: api.id, branch: 'feat/api' },
          { repoId: web.id, branch: '' },
          { repoId: docs.id, branch: '' },
        ],
      },
    }),
  )
  // Each save reaches the board 1.5 s late, so the next pick is made while the first one is still on its way.
  await page.route(`**/api/tickets/${t.id}`, async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 1500))
    await route.continue()
  })
  await page.goto(`/projects/${created.id}/features/${t.id}`)
  const details = page.getByRole('region', { name: 'Details' })

  await details.getByRole('group', { name: 'Repository shop-web' }).getByRole('combobox').click()
  await page.getByRole('option', { name: 'feat/web' }).click()
  await details.getByRole('group', { name: 'Repository shop-docs' }).getByRole('combobox').click()
  await page.getByRole('option', { name: 'feat/docs' }).click()

  await expect
    .poll(() => reposOf(human, t.id), { timeout: 60_000 })
    .toEqual([
      ['shop-api', 'feat/api'],
      ['shop-web', 'feat/web'],
      ['shop-docs', 'feat/docs'],
    ])
})

test('a repo taken off right after a branch was picked for it stays off', async ({ page, human }) => {
  test.setTimeout(240_000)
  const created = await ok<{ id: number }>(
    human.post('/api/projects', { data: { name: `Repo takeoff ${Date.now()}` } }),
  )
  const api = await ok<Repo>(
    human.post('/api/repos', {
      data: { projectId: created.id, repoPath: scratchRepo('shop-api', 'feat/api'), name: 'shop-api' },
    }),
  )
  const web = await ok<Repo>(
    human.post('/api/repos', {
      data: { projectId: created.id, repoPath: scratchRepo('shop-web', 'feat/web'), name: 'shop-web' },
    }),
  )
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${created.id}/tickets`, {
      data: { title: 'Taken off', status: 'in_progress', repoId: api.id, branch: 'feat/api' },
    }),
  )
  await ok(
    human.patch(`/api/tickets/${t.id}`, {
      data: {
        repos: [
          { repoId: api.id, branch: 'feat/api' },
          { repoId: web.id, branch: '' },
        ],
      },
    }),
  )
  // A pick's save waits 700 ms on the page's timer. Here that one wait takes 20 times as long, so the take-off
  // that follows the pick always comes before the save, on any machine. The page's other waits keep their length.
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window) as unknown as (...args: unknown[]) => number
    window.setTimeout = ((handler: unknown, ms?: number, ...args: unknown[]) =>
      real(handler, ms === 700 ? 14_000 : ms, ...args)) as unknown as typeof window.setTimeout
  })
  await page.goto(`/projects/${created.id}/features/${t.id}`)
  const details = page.getByRole('region', { name: 'Details' })
  const webField = details.getByRole('group', { name: 'Repository shop-web' })
  await expect(webField).toBeVisible()

  await webField.getByRole('combobox').click()
  await page.getByRole('option', { name: 'feat/web' }).click()
  await expect(webField.getByRole('combobox')).toContainText('feat/web')
  await details.getByRole('button', { name: 'Remove shop-web' }).click()
  // The pick's save would be sent 14 s after the pick, if it was still waiting: give it time to land.
  await new Promise((r) => setTimeout(r, 18_000))

  await expect.poll(() => reposOf(human, t.id), { timeout: 30_000 }).toEqual([['shop-api', 'feat/api']])
  expect(await reposOf(human, t.id)).toEqual([['shop-api', 'feat/api']])
})
