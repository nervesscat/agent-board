import type { APIRequestContext, Page } from '@playwright/test'

import type { WorkflowOverview } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/*
 * The Workflow page saves one switch over the whole tweak of its preset: the tweak as it is now. A change
 * another client made after the page was opened is kept.
 */

const node = (page: Page, id: string) => page.locator(`[data-step="${id}"]`)
const panel = (page: Page) => page.locator('[data-panel="side"]')
const saved = (page: Page) => expect(page.getByText('Saved', { exact: true }).first()).toBeVisible()
const presetOf = async (human: APIRequestContext, projectId: number, id: string) =>
  (await ok<WorkflowOverview>(human.get(`/api/projects/${projectId}/workflow`))).presets.find(
    (p) => p.id === id,
  )!

test('a switch turned on a Workflow page that was open keeps an effort another client set meanwhile', async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(240_000)
  await page.goto(`/projects/${project.id}/workflow`)
  await expect(page.locator('[data-graph]')).toBeVisible()
  await node(page, 'preview').click()
  await expect(node(page, 'preview')).toHaveAttribute('aria-pressed', 'true')
  await expect(panel(page)).toBeVisible()

  // Another client sets the Spec step's effort while this page stays open.
  await ok(
    human.put(`/api/projects/${project.id}/workflow/standard`, {
      data: { steps: { spec: { effort: 'high' } } },
    }),
  )
  await panel(page).getByRole('switch', { name: 'Run Preview' }).click()
  await saved(page)

  expect((await presetOf(human, project.id, 'standard')).tweaks).toEqual({
    steps: { spec: { effort: 'high' }, preview: { enabled: false } },
  })
})
