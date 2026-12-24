import fs from 'node:fs'
import path from 'node:path'

import type { TicketFull } from '#/lib/api'
import { e2eEnv, git } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'
import { boardPreview } from './runs'

interface WorkspacePreview {
  running: boolean
  managed: unknown
  cannotStart: string | null
}

/*
 * Only what needs no real build: whether the Preview card offers Start, and what the board refuses.
 * Starting one would install and build a whole board in the worktree, which this suite does not do.
 */
test('the Runs card offers Start for a worktree of the repo, and the board refuses a path that is not one', async ({
  page,
  project,
  human,
}) => {
  const { root } = e2eEnv()
  // A worktree of the run's repo, next to it, that reads as a checkout of the board.
  const worktree = path.join(root, `wt-${project.id}`)
  git('worktree', 'add', '-q', '-b', `e2e-${project.id}-preview`, worktree, 'main')
  fs.writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ name: 'agent-board' }))
  // A folder next to it that is not a worktree.
  const plain = path.join(root, `plain-${project.id}`)
  fs.mkdirSync(plain)
  fs.writeFileSync(path.join(plain, 'package.json'), JSON.stringify({ name: 'agent-board' }))
  // The repo runs the board's own preview, as a checkout of the board does.
  await boardPreview(human, project)

  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Try it out', status: 'in_progress', branch: `e2e-${project.id}-preview` },
    }),
  )
  const workspace = (name: string, at: string, branch = '') =>
    ok<{ id: number }>(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name, path: at, branch } }))
  const good = await workspace('worktree', worktree, `e2e-${project.id}-preview`)
  const bad = await workspace('plain folder', plain)
  const relative = await workspace('relative', 'wt-somewhere')

  const preview = (id: number) => ok<WorkspacePreview>(human.get(`/api/workspaces/${id}/preview`))
  expect(await preview(good.id)).toMatchObject({ running: false, managed: null, cannotStart: null })
  expect((await preview(bad.id)).cannotStart).toBe(
    `${plain} is not a git worktree of ${project.repos[0]!.repoPath}`,
  )
  expect((await preview(relative.id)).cannotStart).toBe('wt-somewhere is not an absolute path')
  const refused = await human.post(`/api/workspaces/${bad.id}/preview/start`)
  expect(refused.status()).toBe(400)
  expect(await refused.text()).toContain('is not a git worktree of')

  // The card lists the repo's run from the worktree the board could run it from, with Start, and
  // leaves the others out.
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Runs' })
  await expect(card.getByRole('listitem')).toHaveCount(1)
  await expect(card.getByRole('button', { name: 'Start', exact: true })).toBeEnabled()
  // The repo and the branch are the ticket's own, named in its details: the card does not say them again, nor how
  // many run on the board while there is room for more.
  const branch = card.locator('span[data-slot="tooltip-trigger"]', {
    has: page.locator('svg.lucide-git-branch'),
  })
  await expect(branch).toHaveCount(0)
  await expect(card).not.toContainText(project.repos[0]!.name)
  await expect(card).not.toContainText('running on this board')
  // From a worktree of another branch than the ticket's, it says which.
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { branch: `e2e-${project.id}-other` } }))
  await page.reload()
  await expect(branch).toContainText(`e2e-${project.id}-preview`)
  await expectTooltip(branch, `workspace worktree in ${worktree}`)
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { branch: `e2e-${project.id}-preview` } }))

  // Nothing starts on a finished ticket: the run stays listed, its Start off, and the reason is said once.
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'done' } }))
  expect((await preview(good.id)).cannotStart).toBe('the ticket is done')
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Try it out')
  await expect(card.getByRole('button', { name: 'Start', exact: true })).toBeDisabled()
  await expect(card.getByText('Cannot start: the ticket is done')).toHaveCount(1)
})

test('with no worktree yet the Runs card says so in plain words, with nothing to press', async ({
  page,
  project,
  human,
}) => {
  await boardPreview(human, project)
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Not begun', status: 'todo' } }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Runs' })
  await expect(card.getByText('Nothing to start yet')).toBeVisible()
  // Why is behind its icon; there is no run to name, no state to tell and nothing to press.
  await expectTooltip(
    card.getByRole('button', { name: 'About Runs', exact: true }),
    'No agent has added a worktree, its copy of the code, to this ticket.',
  )
  await expect(card.getByRole('listitem')).toHaveCount(0)
  await expect(card.getByRole('button')).toHaveCount(1)
  await expect(card.getByTestId('run-status')).toHaveCount(0)
  await expect(card).not.toContainText('add_workspace')

  // A worktree the board cannot use says why.
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'gone', path: '/nowhere/at-all' } }))
  await page.reload()
  await expect(card).toContainText(
    'The worktree cannot be used: /nowhere/at-all does not exist on this machine.',
  )
})
