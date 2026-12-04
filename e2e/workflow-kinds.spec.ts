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

test('a project with only music keeps the Workflow page, which offers the music workflow (criterion 1)', async ({
  page,
  human,
}) => {
  const created = await createWith(human, `Music ${Date.now()}`, ['music'])
  const offered = await overview(human, created.id)
  expect(offered.presets.map((p) => p.id)).toEqual(['music'])

  await page.goto(`/projects/${created.id}/workflow`)
  const cards = page.getByRole('group', { name: 'Workflow presets' })
  await expect(cards.getByRole('button')).toHaveCount(1)
  await expect(cards.getByRole('button')).toContainText('Music')
  // No software preset is offered for it.
  await expect(cards.getByRole('button', { name: /Standard/ })).toHaveCount(0)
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
})

test('a music-only project whose stored workflow was software keeps its notice on music, and keeping it saves music', async ({
  page,
  human,
}) => {
  const created = await createWith(human, `Fell ${Date.now()}`, ['software'])
  await ok(human.put(`/api/projects/${created.id}/workflow`, { data: { preset: 'thorough' } }))
  await ok(human.patch(`/api/projects/${created.id}`, { data: { kinds: ['music'] } }))
  const before = await overview(human, created.id)
  expect([before.active, before.fellBack]).toEqual(['music', { id: 'thorough' }])

  await page.goto(`/projects/${created.id}/workflow`)
  const notice = page.locator('[data-workflow-notice]')
  await expect(notice).toContainText('follows Music now')
  await expect(notice).not.toContainText('Standard')
  await expect(page.locator('[data-keep-standard]')).toHaveText('Keep Music')
  await page.locator('[data-keep-standard]').click()
  await expect(notice).toHaveCount(0)
  const after = await overview(human, created.id)
  expect([after.active, after.fellBack]).toEqual(['music', null])
})
