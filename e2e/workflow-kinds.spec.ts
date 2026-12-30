import type { APIRequestContext } from '@playwright/test'

import type { Project, WorkflowOverview } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * A project with kinds other than software: its Workflow page is shown and offers its own kind's presets, and the
 * principal kind is the lead chosen among its kinds in the project's settings.
 */

/** A project with the given kinds and no repository (a project with no software kind has none to point at). */
async function createWith(human: APIRequestContext, name: string, kinds: string[]) {
  return ok<Project>(human.post('/api/projects', { data: { name, kinds } }))
}

const overview = (human: APIRequestContext, projectId: number) =>
  ok<WorkflowOverview>(human.get(`/api/projects/${projectId}/workflow`))

test('a project with only music keeps the Workflow page, which offers the four levels of its kind (criterion 1)', async ({
  page,
  human,
}) => {
  const created = await createWith(human, `Music ${Date.now()}`, ['music'])
  const offered = await overview(human, created.id)
  expect(offered.presets.map((p) => p.id)).toEqual(['light', 'standard', 'thorough', 'maximum'])

  await page.goto(`/projects/${created.id}/workflow`)
  const cards = page.getByRole('group', { name: 'Workflow presets' })
  // The four level cards carry their preset id; "New workflow" sits in the same group but is no preset.
  await expect(cards.locator('[data-preset]')).toHaveCount(4)
  for (const id of ['light', 'standard', 'thorough', 'maximum'])
    await expect(cards.locator(`[data-preset="${id}"]`)).toHaveCount(1)
  // Content is software's: no software-only card is offered for it.
  await expect(cards.getByRole('button', { name: /Content/ })).toHaveCount(0)
  // The page offers a new workflow of its own, as every project does.
  await expect(page.locator('[data-new-workflow]')).toBeVisible()
})

test('the principal kind is a radio among the kinds checked in the settings (criterion 24)', async ({
  page,
  human,
}) => {
  const created = await createWith(human, `Lead ${Date.now()}`, ['music', 'writing'])
  expect(created.principalKind).toBe('music')

  await page.goto(`/projects/${created.id}/settings#kinds`)
  const lead = page.getByRole('radiogroup', { name: 'Principal kind' })
  await expect(lead.getByRole('radio')).toHaveCount(2)
  await lead.getByRole('radio', { name: 'Writing' }).check()
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect
    .poll(async () => (await ok<Project>(human.get(`/api/projects/${created.id}`))).principalKind)
    .toBe('writing')

  // Taking the lead's kind away hands the lead to the first kind left.
  await page.getByRole('checkbox', { name: 'Writing' }).uncheck()
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect
    .poll(async () => (await ok<Project>(human.get(`/api/projects/${created.id}`))).principalKind)
    .toBe('music')
  // One kind left leads by itself: there is nothing to pick.
  await expect(lead).toHaveCount(0)
})

test('the New project dialog asks for the principal kind only once there are two kinds', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByText('New project…').click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused()
  const lead = dialog.getByRole('radiogroup', { name: 'Principal kind' })
  await expect(lead).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: 'Music' }).check()
  await expect(lead.getByRole('radio')).toHaveCount(2)
  await expect(lead.getByRole('radio', { name: 'Software' })).toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Software' }).uncheck()
  await expect(lead).toHaveCount(0)
})

test('a software project that followed Content, then turned to music, keeps its notice on Standard, and keeping it saves Standard', async ({
  page,
  human,
}) => {
  const created = await createWith(human, `Fell ${Date.now()}`, ['software'])
  await ok(human.put(`/api/projects/${created.id}/workflow`, { data: { preset: 'content' } }))
  await ok(human.patch(`/api/projects/${created.id}`, { data: { kinds: ['music'] } }))
  const before = await overview(human, created.id)
  expect([before.active, before.fellBack]).toEqual(['standard', { id: 'content' }])

  await page.goto(`/projects/${created.id}/workflow`)
  const notice = page.locator('[data-workflow-notice]')
  await expect(notice).toContainText('Standard')
  await expect(page.locator('[data-keep-standard]')).toHaveText('Keep Standard')
  await page.locator('[data-keep-standard]').click()
  await expect(notice).toHaveCount(0)
  const after = await overview(human, created.id)
  expect([after.active, after.fellBack]).toEqual(['standard', null])
})
