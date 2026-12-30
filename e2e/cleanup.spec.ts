import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import type { APIRequestContext, Page } from '@playwright/test'

import type { CleanupReport, DailyPayload, DeleteItem, JobState, TicketFull } from '#/lib/api'
import { AGENT, e2eEnv } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'

/** The local day of `d`, as `/api/daily` takes it. */
const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * A repository of a test's own at `dir`, with a bare origin beside it: a worktree it adds or removes
 * races no other test's listing of the run's repo, nor does one of theirs its listings (git fails to
 * list a repository's worktrees while another process adds one).
 */
function ownRepo(dir: string) {
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
    }).trim()
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', `${dir}.git`])
  fs.mkdirSync(dir)
  run('init', '-q', '-b', 'main')
  run('commit', '-q', '--allow-empty', '-m', 'init')
  run('remote', 'add', 'origin', `${dir}.git`)
  run('push', '-q', '-u', 'origin', 'main')
  const has = (ref: string) => {
    try {
      run('show-ref', '--verify', '--quiet', ref)
      return true
    } catch {
      return false
    }
  }
  return { git: run, hasRef: has }
}

/** A project of a test's own on a repository of its own (`ownRepo`), and what it is filled with. */
async function ownProject(human: APIRequestContext, name: string) {
  const { id } = await ok<{ id: number }>(human.post('/api/projects', { data: { name } }))
  const dir = path.join(e2eEnv().root, `cleanup-${id}`)
  const repo = ownRepo(dir)
  const row = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: id, repoPath: dir, name: 'repo' } }),
  )
  /** A branch with a file of its own, merged nowhere. */
  const work = (branch: string, opts: { pushed?: boolean } = {}) => {
    const file = path.join(dir, 'work.txt')
    fs.writeFileSync(file, branch)
    const blob = repo.git('hash-object', '-w', file)
    fs.rmSync(file)
    const tree = execFileSync('git', ['mktree'], {
      cwd: dir,
      encoding: 'utf8',
      input: `100644 blob ${blob}\t${branch}.txt\n`,
    }).trim()
    const sha = repo.git('commit-tree', tree, '-p', 'main', '-m', `${branch} work`)
    repo.git('update-ref', `refs/heads/${branch}`, sha)
    if (opts.pushed) repo.git('push', '-q', 'origin', branch)
    return sha
  }
  const ticket = (title: string, status: string, branch = '') =>
    ok<TicketFull>(
      human.post(`/api/projects/${id}/tickets`, { data: { title, status, branch, baseBranch: 'main' } }),
    )
  const workspace = (t: TicketFull, name: string, branch: string, at: string) =>
    ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name, branch, path: at } }))
  const worktree = async (t: TicketFull, branch: string) => {
    const at = path.join(e2eEnv().root, `wt-${id}-${branch}`)
    repo.git('worktree', 'add', '-q', at, branch)
    await workspace(t, `wt-${branch}`, branch, at)
    return at
  }
  const onOrigin = (branch: string) => repo.git('ls-remote', 'origin', `refs/heads/${branch}`) !== ''
  return { id, dir, repoId: row.id, repo, work, ticket, workspace, worktree, onOrigin }
}

/** What each request to delete asked for. */
function requests(page: Page) {
  const sent: DeleteItem[][] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/cleanup/delete'))
      sent.push((r.postDataJSON() as { items: DeleteItem[] }).items)
  })
  return sent
}
const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const deleteAll = (page: Page, name: string) => card(page, name).getByRole('button', { name: /^Delete all/ })
const confirm = (page: Page) =>
  page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()

test('a closed ticket is one row that goes whole, after a dialog that says what; warned rows wait for a tick', async ({
  page,
  human,
}) => {
  const p = await ownProject(human, 'Three cards')
  // Given up: never merged, with a worktree, its copy on origin and an old workspace.
  const sha = p.work('given-up', { pushed: true })
  const gaveUp = await p.ticket('Given up', 'cancelled', 'given-up')
  const tree = await p.worktree(gaveUp, 'given-up')
  await p.workspace(gaveUp, 'long gone', '', path.join(e2eEnv().root, `none-${p.id}`))
  // Done, but never merged: something may have been forgotten.
  p.work('forgotten')
  const forgot = await p.ticket('Forgotten', 'done', 'forgotten')
  // Only on origin, and a base branch a closed ticket names.
  p.work('only-there', { pushed: true })
  p.repo.git('update-ref', '-d', 'refs/heads/only-there')
  await p.ticket('Only there', 'cancelled', 'only-there')
  await p.ticket('Names main', 'done', 'main')

  const sent = requests(page)
  await page.goto(`/projects/${p.id}/cleanup`)
  const pending = card(page, 'Pending to delete')
  await expect(pending.getByRole('listitem')).toHaveCount(2)
  const row = pending.getByRole('listitem').filter({ hasText: 'Given up' })
  await expect(row).toContainText('given-up+ origin')
  await expect(row).toContainText('1 old workspace')
  await expect(row.getByRole('checkbox')).toHaveCount(0)
  await expect(pending.getByRole('listitem').filter({ hasText: 'Forgotten' })).toContainText(
    'Never merged: 1 commit',
  )
  // The remote is no GitHub here, so the page does not say so.
  await expect(card(page, 'Left on origin').getByRole('listitem')).toContainText('only-there')
  await expect(card(page, 'Not deleted').getByRole('listitem')).toContainText('a base branch')
  await expect(card(page, 'Not deleted').getByRole('button', { name: /Delete|Retry/ })).toHaveCount(0)

  // Escape and Keep send nothing, and the focus goes back to the row's button.
  const remove = row.getByRole('button', { name: `Delete what #${gaveUp.id} left` })
  const dialog = page.getByRole('alertdialog')
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText(`Delete what #${gaveUp.id} left?`)
  await expect(dialog).toContainText('On origin it goes for everyone.')
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(remove).toBeFocused()
  await remove.click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(sent).toEqual([])

  // Delete all leaves the warned row out, and says so.
  await expect(deleteAll(page, 'Pending to delete')).toHaveText('Delete all (1)')
  await deleteAll(page, 'Pending to delete').click()
  await expect(dialog).toContainText('1 with a warning is left out')
  await expect(dialog).not.toContainText('Forgotten')
  await confirm(page)
  const results = page.getByRole('region', { name: 'Deletion results' })
  await expect(results.getByRole('status')).toHaveText('1 deleted')
  for (const command of [`git branch given-up ${sha}`, `git push origin ${sha}:refs/heads/given-up`])
    await expect(results.getByRole('button', { name: `Copy: ${command}` })).toBeVisible()
  await expect(row).toHaveCount(0)
  expect(sent).toHaveLength(1)
  expect(sent[0]!.map((i) => [i.ticketId, i.kind])).toEqual([[gaveUp.id, 'ticket']])
  expect([fs.existsSync(tree), p.repo.hasRef('refs/heads/given-up'), p.onOrigin('given-up')]).toEqual([
    false,
    false,
    false,
  ])
  const left = await ok<TicketFull>(human.get(`/api/tickets/${gaveUp.id}`))
  expect(left.workspaces).toEqual([])

  // Ticked with the keyboard, it goes with Delete all too.
  await expect(deleteAll(page, 'Pending to delete')).toHaveCount(0)
  await pending.getByRole('checkbox', { name: `Include #${forgot.id} in Delete all` }).focus()
  await page.keyboard.press('Space')
  await deleteAll(page, 'Pending to delete').click()
  await expect(dialog).toContainText('Never merged: 1 commit')
  await confirm(page)
  await expect(pending).toHaveCount(0)
  expect(p.repo.hasRef('refs/heads/forgotten')).toBe(false)

  // The second card, then the empty state, with what stays still said.
  await deleteAll(page, 'Left on origin').click()
  await expect(dialog).toContainText('Delete 1 branch on origin?')
  await confirm(page)
  await expect(page.getByText('Nothing to delete. Every closed ticket is cleaned up.')).toBeVisible()
  await expect(card(page, 'Not deleted')).toBeVisible()
  expect(p.onOrigin('only-there')).toBe(false)
  expect(p.repo.hasRef('refs/heads/main')).toBe(true)
})

test('changes never committed are a warning, read again just before the delete', async ({ page, human }) => {
  const p = await ownProject(human, 'The only copy')
  p.work('draft')
  const t = await p.ticket('A draft', 'cancelled', 'draft')
  const tree = await p.worktree(t, 'draft')
  await page.goto(`/projects/${p.id}/cleanup`)
  const row = page.locator(`[data-row="ticket:${t.id}"]`)
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('Never committed')
  // Written after the page was read: refused, with nothing touched and the reason on its row.
  fs.writeFileSync(path.join(tree, 'only-copy.txt'), 'x')
  await deleteAll(page, 'Pending to delete').click()
  await confirm(page)
  const kept = card(page, 'Not deleted')
  await expect(kept.locator('[data-outcome="refused"]')).toContainText('changes that were never committed')
  await expect(kept).toContainText('Never committed: 1 file')
  expect(fs.existsSync(path.join(tree, 'only-copy.txt'))).toBe(true)
  // Retry asks first now: it would take more than was agreed to.
  await kept.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('cannot be brought back')
  await confirm(page)
  await expect(kept).toHaveCount(0)
  expect([fs.existsSync(tree), p.repo.hasRef('refs/heads/draft')]).toEqual([false, false])
})

test('the dialog names a server linked on this machine at the worktree, which its removal stops', async ({
  page,
  human,
}) => {
  const p = await ownProject(human, 'Served from its worktree')
  p.work('linked')
  const t = await p.ticket('Served', 'cancelled', 'linked')
  const tree = path.join(path.dirname(p.dir), `${path.basename(p.dir)}-linked`)
  p.repo.git('worktree', 'add', '-q', tree, 'linked')
  const space = (name: string, previewUrl: string) =>
    ok(
      human.post(`/api/tickets/${t.id}/workspaces`, {
        data: { name, branch: 'linked', path: tree, previewUrl },
      }),
    )
  await space('dev', 'http://127.0.0.1:8360')
  // Off this machine: nothing the board could stop.
  await space('deployed', 'https://linked.example.com')

  await page.goto(`/projects/${p.id}/cleanup`)
  await page.getByRole('button', { name: `Delete what #${t.id} left` }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText(tree.replace(/\\/g, '/'))
  await expect(dialog.getByText('stops the server on :8360 if it runs from this worktree')).toHaveCount(1)
  await expect(dialog).not.toContainText('linked.example.com')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(fs.existsSync(tree)).toBe(true)
})

test('a ticket over two repos is one row, and goes from both', async ({ page, human }) => {
  const { id } = await ok<{ id: number }>(human.post('/api/projects', { data: { name: 'Two repos' } }))
  const branch = 'both-work'
  const [front, back] = await Promise.all(
    ['front', 'back'].map(async (name) => {
      const dir = path.join(e2eEnv().root, `two-${name}-${id}`)
      const repo = ownRepo(dir)
      // Its own work in each repo, all in main there.
      repo.git('commit', '-q', '--allow-empty', '-m', `${name} work`)
      repo.git('branch', branch)
      const row = await ok<{ id: number }>(
        human.post('/api/repos', { data: { projectId: id, repoPath: dir, name } }),
      )
      return { ...repo, id: row.id }
    }),
  )
  await ok<TicketFull>(
    human.post(`/api/projects/${id}/tickets`, {
      data: {
        title: 'In both repos',
        status: 'done',
        repos: [
          { repoId: front!.id, branch },
          { repoId: back!.id, branch },
        ],
      },
    }),
  )
  await page.goto(`/projects/${id}/cleanup`)
  const rows = card(page, 'Pending to delete').getByRole('listitem')
  await expect(rows).toHaveCount(1)
  await expect(rows.getByText(branch, { exact: true })).toHaveCount(2)
  await expect(rows).toContainText('back')
  await rows.getByRole('button', { name: /^Delete what/ }).click()
  await confirm(page)
  await expect(rows).toHaveCount(0)
  expect([front, back].map((r) => r!.hasRef(`refs/heads/${branch}`))).toEqual([false, false])
})

test('a delete that stops half-way keeps its row with what is left, after a reload too, and Retry goes on', async ({
  page,
  human,
}) => {
  const p = await ownProject(human, 'Stops half-way')
  const sha = p.work('half', { pushed: true })
  const t = await p.ticket('Half gone', 'cancelled', 'half')
  const tree = await p.worktree(t, 'half')
  // Git here refuses to delete the branch itself, the last step: origin's copy and the worktree are gone by then.
  const hook = path.join(p.dir, '.git', 'hooks', 'reference-transaction')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(
    hook,
    '#!/bin/sh\n[ "$1" = prepared ] || exit 0\nif grep -q " 0000000000000000000000000000000000000000 refs/heads/half$"; then exit 1; fi\nexit 0\n',
    { mode: 0o755 },
  )
  const sent = requests(page)
  await page.goto(`/projects/${p.id}/cleanup`)
  await deleteAll(page, 'Pending to delete').click()
  await confirm(page)
  const kept = card(page, 'Not deleted')
  await expect(kept.locator('[data-outcome="failed"]')).toHaveCount(1)
  await expect(card(page, 'Pending to delete')).toHaveCount(0)
  const results = page.getByRole('region', { name: 'Deletion results' })
  await expect(results.getByRole('status')).toHaveText('0 deleted, 1 kept')
  // What did go can be brought back all the same.
  await expect(
    results.getByRole('button', { name: `Copy: git push origin ${sha}:refs/heads/half` }),
  ).toBeVisible()
  await expect(results.getByRole('button', { name: /^Copy: git worktree add/ })).toBeVisible()
  expect([p.onOrigin('half'), fs.existsSync(tree), p.repo.hasRef('refs/heads/half')]).toEqual([
    false,
    false,
    true,
  ])

  // The last deletion dismissed, and its job with it, the row still says why it stopped.
  await results.getByRole('button', { name: 'Dismiss' }).click()
  await expect(results).toHaveCount(0)
  expect(await ok<JobState[]>(human.get(`/api/projects/${p.id}/jobs`))).toEqual([])
  await page.reload()
  await expect(kept.locator('[data-outcome="failed"]')).toHaveCount(1)
  await expect(kept.getByRole('button', { name: 'Copy all commands' })).toBeVisible()
  await expect(page.getByText('Nothing to delete.')).toHaveCount(0)
  fs.rmSync(hook)
  // Less than was agreed to: no second question.
  await kept.getByRole('button', { name: 'Retry' }).click()
  await expect(kept).toHaveCount(0)
  expect(sent).toHaveLength(2)
  expect(p.repo.hasRef('refs/heads/half')).toBe(false)
  // All that went can be brought back, the part of the first try too.
  await expect(results.getByRole('button', { name: /^Copy: git/ })).toHaveCount(3)
})

test('Delete all is a job: progress, the report read again by itself, and more rows than one page', async ({
  page,
  human,
}) => {
  // The wait for the job to finish is 60 s on its own, so this test's budget covers it.
  test.setTimeout(90_000)
  const p = await ownProject(human, 'A delete with progress')
  const BULK = 12
  const names = Array.from({ length: BULK }, (_, i) => `bulk-${i}`)
  for (const name of names) {
    p.work(name)
    await p.ticket(name, 'cancelled', name)
  }
  // And only old workspaces, so that the card holds more than it draws at once.
  const OLD = 45
  for (let i = 0; i < OLD; i++) {
    const t = await p.ticket(`Old ${i}`, 'done')
    await p.workspace(t, `old-${i}`, '', path.join(e2eEnv().root, `none-${p.id}-${i}`))
  }
  // Each deletion takes git a moment, so the run outlasts the page's 500 ms poll of its job.
  const hooks = path.join(p.dir, '.git', 'hooks')
  fs.mkdirSync(hooks, { recursive: true })
  fs.writeFileSync(path.join(hooks, 'reference-transaction'), '#!/bin/sh\nsleep 0.05\n', { mode: 0o755 })

  await page.goto(`/projects/${p.id}/cleanup`)
  const pending = card(page, 'Pending to delete')
  await expect(pending.getByRole('listitem')).toHaveCount(50)
  await pending.getByRole('button', { name: /^Show more/ }).click()
  await expect(pending.getByRole('listitem')).toHaveCount(BULK + OLD)
  await deleteAll(page, 'Pending to delete').click()
  await expect(page.getByRole('alertdialog')).toContainText(`Delete what ${BULK + OLD} tickets left?`)
  await confirm(page)

  const progress = page.getByRole('region', { name: 'Delete progress' })
  await expect(progress.getByRole('progressbar')).toHaveAttribute('aria-valuemax', String(BULK + OLD))
  await expect(progress).toContainText(new RegExp(`\\d+ of ${BULK + OLD}`))
  await expect(progress).toContainText(/#\d+( \S+)?: (deleted|refused|failed|gone)/)
  // Nothing else is deleted meanwhile; Refresh stays usable.
  await expect(deleteAll(page, 'Pending to delete')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled()

  const status = page.getByRole('region', { name: 'Deletion results' }).getByRole('status')
  await expect(status).toHaveText(`${BULK + OLD} deleted`, { timeout: 60_000 })
  await expect(progress).toHaveCount(0)
  // No Refresh pressed.
  await expect(pending).toHaveCount(0)
  expect((await ok<CleanupReport>(human.get(`/api/projects/${p.id}/cleanup`))).tickets).toEqual([])
  for (const name of names) expect(p.repo.hasRef(`refs/heads/${name}`)).toBe(false)
})

test('the toast and the top-bar card say the counts, and the card retries what was kept as it was asked', async ({
  page,
  human,
}) => {
  const p = await ownProject(human, 'Kept items, retried')
  p.work('goes')
  const goes = await p.ticket('One that goes', 'cancelled', 'goes')
  const seen = p.work('moves')
  const moves = await p.ticket('One that moved', 'cancelled', 'moves')
  const sent = requests(page)
  await page.goto(`/projects/${p.id}/cleanup`)
  await expect(deleteAll(page, 'Pending to delete')).toHaveText('Delete all (2)')
  // Moved after the page was read.
  const moved = p.repo.git('commit-tree', 'main^{tree}', '-p', seen, '-m', 'more work')
  p.repo.git('update-ref', 'refs/heads/moves', moved)
  await deleteAll(page, 'Pending to delete').click()
  await confirm(page)
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: '1 deleted, 1 kept' }).first(),
  ).toBeVisible()
  await expect(card(page, 'Not deleted')).toContainText('moves has new commits')
  expect(sent[0]!.map((i) => i.ticketId).sort()).toEqual([goes.id, moves.id].sort())

  const bell = page.getByRole('button', { name: 'Notifications' })
  await bell.click()
  const panel = page.getByRole('dialog')
  const entry = panel.getByRole('listitem').filter({ hasText: 'Clean up after 2 tickets' }).first()
  await expect(entry.getByRole('status')).toContainText('1 deleted, 1 kept')
  await entry.getByRole('button', { name: 'Retry kept items' }).click()
  await expect.poll(() => sent.length).toBe(2)
  // The commit it saw, not the new one: the branch stays until the page's own Retry asks about that.
  expect(sent[1]).toEqual(sent[0]!.filter((i) => i.ticketId === moves.id))
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(p.repo.git('rev-parse', 'refs/heads/moves')).toBe(moved)
  await card(page, 'Not deleted').getByRole('button', { name: 'Retry' }).click()
  await confirm(page)
  await expect(card(page, 'Not deleted')).toHaveCount(0)
  expect(p.repo.hasRef('refs/heads/moves')).toBe(false)
})

test('an agent deletes landed local branches alone: a request with a worktree or a branch on origin is 403 whole', async ({
  agent,
  human,
  page,
}) => {
  // A project on a repository of its own (ownRepo), with its branches' work landed in their bases.
  const { id } = await ok<{ id: number }>(
    human.post('/api/projects', { data: { name: 'Cleaned up by an agent' } }),
  )
  const dir = path.join(e2eEnv().root, `agent-repo-${id}`)
  const repo = ownRepo(dir)
  await ok(human.post('/api/repos', { data: { projectId: id, repoPath: dir, name: 'repo' } }))
  const landed = (branch: string) => {
    const sha = repo.git('commit-tree', 'main^{tree}', '-p', 'main', '-m', `${branch} work`)
    repo.git('update-ref', `refs/heads/${branch}`, sha)
    repo.git('update-ref', `refs/heads/${branch}-base`, sha)
    return sha
  }
  const done = (title: string, branch: string) =>
    ok<TicketFull>(
      human.post(`/api/projects/${id}/tickets`, {
        data: { title, status: 'done', branch, baseBranch: `${branch}-base` },
      }),
    )

  const branch = 'agent-local'
  const sha = landed(branch)
  repo.git('push', '-q', 'origin', branch)
  const t = await done('Done by an agent', branch)
  // A branch with a worktree, as the report lists them.
  const withTree = 'agent-tree'
  const treeSha = landed(withTree)
  const tree = path.join(e2eEnv().root, `wt-agent-${id}`)
  repo.git('worktree', 'add', '-q', tree, withTree)
  const tt = await done('Done in a worktree', withTree)
  const report = await ok<CleanupReport>(agent.get(`/api/projects/${id}/cleanup`))
  const listed = report.tickets.find((x) => x.id === tt.id)!.branches.find((b) => b.name === withTree)!
  const local = { ticketId: t.id, branch, kind: 'local', sha }
  const remote = { ticketId: t.id, branch, kind: 'remote', sha }
  const trees = {
    ticketId: tt.id,
    branch: withTree,
    kind: 'worktrees',
    sha: listed.local,
    worktrees: listed.worktrees.map((w) => w.path),
  }
  for (const items of [[remote], [local, remote], [remote, local]]) {
    const res = await agent.post(`/api/projects/${id}/cleanup/delete`, { data: { items } })
    expect(res.status()).toBe(403)
    expect(await res.json()).toEqual({
      error: expect.stringMatching(/only the human deletes branches on origin/),
    })
  }
  for (const items of [[trees], [local, trees]]) {
    const res = await agent.post(`/api/projects/${id}/cleanup/delete`, { data: { items } })
    expect(res.status()).toBe(403)
    expect(await res.json()).toEqual({ error: 'only the human removes worktrees, from the Cleanup page' })
  }
  // Nor by the ticket's stage alone, as the page asks for the human.
  const seen = {
    branches: [{ repoId: 1, path: dir, name: branch, local: sha, remote: sha }],
    worktrees: [],
    entries: [],
    prs: [],
  }
  for (const item of [
    { ticketId: t.id, branch, kind: 'ticket', sha: null, seen, accept: ['unmerged', 'uncommitted'] },
    { ticketId: t.id, branch, kind: 'github', sha, repoId: 1, seen, accept: ['unmerged'] },
  ])
    for (const items of [[item], [local, item]]) {
      const res = await agent.post(`/api/projects/${id}/cleanup/delete`, { data: { items } })
      expect(res.status()).toBe(403)
      expect(await res.json()).toEqual({ error: expect.stringMatching(/^only the human deletes/) })
    }
  expect(repo.git('rev-parse', `refs/heads/${branch}`)).toBe(sha)
  expect(repo.git('ls-remote', 'origin', `refs/heads/${branch}`)).toContain(sha)
  expect(fs.existsSync(path.join(tree, '.git'))).toBe(true)
  expect(repo.git('rev-parse', `refs/heads/${withTree}`)).toBe(treeSha)

  const since = new Date()
  const res = await agent.post(`/api/projects/${id}/cleanup/delete`, { data: { items: [local] } })
  expect(res.status()).toBe(202)
  // The agent follows its own job, as the page does: the work is the same.
  const started = (await res.json()) as JobState
  expect(started).toMatchObject({ kind: 'cleanup-delete', actor: AGENT, total: 1, state: 'running' })
  const jobs = async () => ok<JobState[]>(agent.get(`/api/projects/${id}/jobs`))
  await expect.poll(async () => (await jobs()).find((job) => job.id === started.id)?.state).toBe('succeeded')
  const job = (await jobs()).find((job) => job.id === started.id)!
  expect(job).toMatchObject({ done: 1, total: 1, step: null, reason: null })
  expect(job.result).toEqual([
    expect.objectContaining({
      branch,
      ok: true,
      outcome: 'deleted',
      restore: [`git branch ${branch} ${sha}`],
    }),
  ])
  expect(repo.hasRef(`refs/heads/${branch}`)).toBe(false)
  expect(repo.git('ls-remote', 'origin', `refs/heads/${branch}`)).toContain(sha)

  // The deletion is logged on its ticket under the agent's name (the days the test spans).
  const days = [...new Set([since, new Date()].map(localDay))]
  const logged = (
    await Promise.all(days.map((d) => ok<DailyPayload>(human.get(`/api/daily?projectId=${id}&date=${d}`))))
  )
    .flatMap((r) => r.activity)
    .filter((a) => a.kind === 'git')
    .map((a) => [a.actor, a.text])
  expect(logged).toEqual([[AGENT, `deleted the branch ${branch} @ ${sha} of #${t.id}`]])

  // The Cleanup page says as much to the human.
  await page.goto(`/projects/${id}/cleanup`)
  await expectTooltip(
    page.getByRole('button', { name: 'About Cleanup' }),
    /^Agents may delete local branches that landed \(cleanup_delete\)\. Everything else goes only from this page, by you\.$/,
  )
})
