import type { Page } from '@playwright/test'

import { inDatabase } from './db'
import { expect, ok, test } from './fixtures'

/** What makes the page itself scroll sideways, by name: nothing, at any width. */
const sticksOut = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth
    if (document.documentElement.scrollWidth <= width) return []
    return [...document.querySelectorAll('body *')]
      .filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > width)
      .map((e) => `${e.tagName.toLowerCase()} "${(e.textContent ?? '').trim().slice(0, 40)}"`)
      .slice(-3)
  })

const PR_SHA = 'f'.repeat(40)

// 320 px is a small phone, and what a laptop's window is worth at 400 % zoom. The longest words come from the
// languages with the longest ones.
for (const [language, locale] of [
  ['English', 'en-US'],
  ['German', 'de-DE'],
  ['Russian', 'ru-RU'],
] as const)
  test.describe(`at 320 px in ${language}`, () => {
    test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, locale })

    test('no page scrolls sideways', async ({ page, project, human, api }) => {
      test.slow()
      const t = await api.ticket({ title: 'Ship it on a small phone', status: 'in_progress', tags: ['High'] })
      const now = new Date().toISOString()
      inDatabase((db) =>
        db
          .prepare(
            `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
               waiting_on, review_stage, mergeable, merge_state_status, updated_at, fetched_at)
             values (?, ?, 41, 'Ship it', 'https://github.com/example/repo/pull/41', 'me', 'feat/ship', 'main', ?, 'me', 'pending', 'MERGEABLE', 'CLEAN', ?, ?)`,
          )
          .run(project.id, project.repos[0]!.id, PR_SHA, now, now),
      )
      await ok(
        human.post(`/api/projects/${project.id}/reviews/results`, {
          data: { prNumber: 41, sha: PR_SHA, verdict: 'SHIP AFTER FIXES', summaryMd: 'Two small things.' },
        }),
      )
      const at = `/projects/${project.id}`
      for (const [path, shown] of [
        [`${at}/prs?filter=all`, page.getByRole('link', { name: 'SHIP AFTER FIXES' })],
        ['/settings', page.getByRole('tab', { name: 'OpenCode' })],
        ['/agents', page.getByRole('tab', { name: 'OpenCode' })],
        [`${at}/workflow`, page.locator('[data-graph]')],
        [`${at}/features/${t.id}`, page.getByRole('heading', { name: /Ship it on a small phone/ })],
        [`${at}/cleanup`, page.locator('main h1')],
        [`${at}/roadmap`, page.locator('main h1')],
      ] as const) {
        await page.goto(path)
        await expect(shown.first()).toBeVisible()
        expect(await sticksOut(page), path).toEqual([])
      }
    })
  })
