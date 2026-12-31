import type { APIRequestContext, Page } from '@playwright/test'

import type { ProjectNote, TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** The notice over a text that someone else changed while it was being edited. */
const notice = (page: Page) =>
  page.getByRole('alert').filter({ hasText: 'This text was changed while you were editing it' })
const bodyOf = async (human: APIRequestContext, id: number) =>
  (await ok<TicketFull>(human.get(`/api/tickets/${id}`))).body
const editor = (page: Page) => page.getByRole('textbox', { name: 'Instructions' })

test('an agent that rewrites a ticket while a person edits it is not overwritten in silence', async ({
  page,
  api,
  human,
  agent,
}) => {
  const t = await api.ticket({ title: 'Edited from two sides', body: 'First line.' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Instructions' })
  await card.getByText('First line.').click()
  await editor(page).press('End')
  await editor(page).pressSequentially(' Mine.')

  // Changed before the page has read it again: the board refuses, the text stays, and the notice says why.
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { body: 'First line. And the browsers to test.' } }))
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(notice(page)).toBeVisible()
  await expect(editor(page)).toHaveText('First line. Mine.')
  expect(await bodyOf(human, t.id)).toBe('First line. And the browsers to test.')
  await notice(page).getByRole('button', { name: 'Show the change' }).click()
  await expect(notice(page).locator('ins')).toContainText('And the browsers to test.')
  await expect(notice(page).locator('del')).toContainText('First line.')

  // Told, a second save is the person's own choice.
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(editor(page)).toHaveCount(0)
  expect(await bodyOf(human, t.id)).toBe('First line. Mine.')
})

test('an editor nobody typed in follows the text, has nothing to save, and closing it writes nothing back', async ({
  page,
  api,
  human,
  agent,
}) => {
  const t = await api.ticket({ title: 'Only opened', body: 'Old words.' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Instructions' })
  await card.getByText('Old words.').click()
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { body: 'New words.' } }))
  // The page reads its ticket again every ten seconds.
  await expect(editor(page)).toHaveText('New words.', { timeout: 20_000 })
  await expect(notice(page)).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Save' })).toBeDisabled()
  await card.getByRole('button', { name: 'Cancel' }).click()
  await expect(editor(page)).toHaveCount(0)
  expect(await bodyOf(human, t.id)).toBe('New words.')
})

test('the project’s instructions and a note say so too', async ({ page, project, human }) => {
  const url = `/api/projects/${project.id}`
  await ok(human.put(`${url}/instructions`, { data: { instructions: 'Run the checks.' } }))
  await page.goto(`/projects/${project.id}/instructions`)
  await page.getByRole('button', { name: 'Run the checks.' }).click()
  const text = page.getByRole('textbox', { name: 'Project instructions' })
  await text.press('End')
  await text.pressSequentially(' Twice.')
  await ok(human.put(`${url}/instructions`, { data: { instructions: 'Run the checks and the tests.' } }))
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(notice(page)).toBeVisible()
  await expect(text).toHaveText('Run the checks. Twice.')
  expect((await ok<{ instructions: string }>(human.get(url))).instructions).toBe(
    'Run the checks and the tests.',
  )
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(text).toHaveCount(0)

  const note = await ok<ProjectNote>(
    human.post(`${url}/notes`, { data: { label: 'Release', body: 'On Tuesdays' } }),
  )
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Edit Release' }).click()
  const body = page.getByRole('textbox', { name: 'Note body' })
  await body.fill('On Tuesdays, never on a Friday')
  await ok(human.patch(`${url}/notes/${note.id}`, { data: { body: 'On Wednesdays' } }))
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(notice(page)).toBeVisible()
  await expect(body).toHaveValue('On Tuesdays, never on a Friday')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(notice(page)).toHaveCount(0)
  const notes = await ok<ProjectNote[]>(human.get(`${url}/notes`))
  expect(notes.find((n) => n.id === note.id)?.body).toBe('On Tuesdays, never on a Friday')
})
