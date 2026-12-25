import type { Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { inDatabase } from './db'
import { commitFile, git } from './env'
import { expect, ok, test } from './fixtures'

/**
 * The texts of the page that are see-through: small grey text already sits at the least contrast that
 * reads (4.5:1), so any transparency on it, its own or a parent's, takes it under. A control that is
 * off is faded on purpose, and one that shows only while its card is pointed at is not there yet.
 */
const seeThrough = (page: Page) =>
  page.locator('main').evaluate((main) =>
    [...main.querySelectorAll('*')]
      .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
      .filter((e) => e.checkVisibility({ opacityProperty: true }))
      .filter((e) => !e.closest('button:disabled, [aria-disabled=true]:not([role=radio])'))
      .filter((e) => {
        for (let n: Element | null = e; n; n = n.parentElement)
          if (Number(getComputedStyle(n).opacity) < 1) return true
        return false
      })
      .map((e) => e.textContent!.trim()),
  )

test('nothing a person has to read is see-through: times, branches, the options not chosen, an older verdict', async ({
  page,
  project,
  human,
  agent,
}) => {
  // A branch with work that is not in main yet, its PR, and a review of an older commit of it.
  const branch = `e2e-${project.id}-faint`
  const sha = commitFile('main', 'faint.txt', 'faint\n', 'some work')
  git('update-ref', `refs/heads/${branch}`, sha)
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Read every word', status: 'in_progress', branch },
    }),
  )
  const now = new Date().toISOString()
  inDatabase((db) =>
    db
      .prepare(
        `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
           waiting_on, review_stage, mergeable, merge_state_status, updated_at, fetched_at)
         values (?, ?, ?, 'Read every word', 'https://github.com/example/repo/pull/77', 'me', ?, 'main', ?, 'me', 'pending', 'MERGEABLE', 'CLEAN', ?, ?)`,
      )
      .run(project.id, project.repos[0]!.id, 77, branch, sha, now, now),
  )
  await ok(
    human.post(`/api/projects/${project.id}/reviews/results`, {
      data: { prNumber: 77, sha: 'abcdef1234567', verdict: 'DO NOT SHIP', summaryMd: 'An older commit.' },
    }),
  )
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: {
        body: 'How long should it stay?',
        options: [{ label: 'A month', detail: 'What most do.', recommended: true }, { label: 'A week' }],
      },
    }),
  )

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByText('1 commit not in main')).toBeVisible()
  await expect(page.getByRole('button', { name: 'DO NOT SHIP' })).toBeVisible()
  const card = page.getByRole('group', { name: 'Decision' })
  await card.getByRole('radio', { name: /A week/ }).click()
  await card.getByRole('button', { name: 'Decide' }).click()
  await expect(card).toContainText('decided by enrique')
  await expect(card.getByRole('radio', { name: /A month/ })).toHaveAttribute('aria-disabled', 'true')
  await expect.poll(() => seeThrough(page)).toEqual([])

  await page.goto(`/projects/${project.id}/prs?filter=all`)
  await expect(page.getByRole('link', { name: 'DO NOT SHIP' })).toBeVisible()
  await expect.poll(() => seeThrough(page)).toEqual([])
})
