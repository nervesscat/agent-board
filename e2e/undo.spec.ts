import type { Page } from '@playwright/test'

import type { ProjectNote, TicketFull } from '#/lib/api'

import { expect, ok, section, test } from './fixtures'

/*
 * What one click removes goes from the page at once and can be taken back for some seconds: the board is asked
 * once they have passed, or as the page is left.
 */

const removed = (page: Page, name: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: `Removed: ${name}` })
const undo = (page: Page, name: string) => removed(page, name).getByRole('button', { name: 'Undo' }).click()

test('a task removed by mistake comes back to its place, with its subtasks and its tick', async ({
  page,
  project,
  human,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'One click too many',
        tasks: ['First', { text: 'Second', subtasks: ['Half of it'] }, 'Third'],
        defaultPhases: false,
      },
    }),
  )
  const tasks = async () => (await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).tasks
  const read = async () => (await tasks()).map((task) => [task.text, task.done])
  const half = (await tasks()).find((task) => task.text === 'Half of it')!
  await ok(human.patch(`/api/tasks/${half.id}`, { data: { done: true } }))
  const all = [
    ['First', false],
    ['Second', true],
    ['Half of it', true],
    ['Third', false],
  ]
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Tasks' })
  const box = (name: string) => card.getByRole('checkbox', { name, exact: true })
  await expect(card).toContainText('2/4')

  await card.getByRole('button', { name: 'Remove Second' }).click()
  await expect(box('Second')).toHaveCount(0)
  await expect(box('Half of it')).toHaveCount(0)
  await expect(card).toContainText('0/2')
  expect(await read()).toEqual(all)
  await undo(page, 'Second')
  await expect(box('Second')).toBeChecked()
  await expect(box('Half of it')).toBeChecked()
  await expect(card).toContainText('2/4')
  await expect(removed(page, 'Second')).toHaveCount(0)

  // Left alone, it goes for good.
  await card.getByRole('button', { name: 'Remove Third' }).click()
  await expect(removed(page, 'Third')).toBeVisible()
  await expect.poll(read).toEqual(all.slice(0, 3))
  await expect(removed(page, 'Third')).toHaveCount(0)
  await expect(box('Third')).toHaveCount(0)

  // Leaving the page does not wait for the toast, and does not forget what it was asked.
  await card.getByRole('button', { name: 'Remove First' }).click()
  await expect(box('First')).toHaveCount(0)
  await page.reload()
  await expect.poll(read).toEqual(all.slice(1, 3))
})

test('of two removed one after the other, each has its own Undo within reach, on another page too', async ({
  page,
  project,
  human,
}) => {
  for (const n of [1, 2, 3])
    await ok(
      human.post(`/api/projects/${project.id}/notes`, { data: { label: `Fact ${n}`, body: `Text ${n}` } }),
    )
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Delete Fact 1' }).click()
  await card.getByRole('button', { name: 'Delete Fact 2' }).click()
  await page.getByRole('link', { name: 'Roadmap', exact: true }).first().click()
  await undo(page, 'Fact 1')
  const labels = async () =>
    (await ok<ProjectNote[]>(human.get(`/api/projects/${project.id}/notes`))).map((note) => note.label)
  await expect.poll(labels).toEqual(['Fact 1', 'Fact 3'])
  await expect(removed(page, 'Fact 2')).toHaveCount(0)
})

test('a note deleted by mistake comes back, from the card and from the window over it', async ({
  page,
  project,
  human,
}) => {
  for (const n of [1, 2, 3, 4, 5])
    await ok(
      human.post(`/api/projects/${project.id}/notes`, { data: { label: `Fact ${n}`, body: `Text ${n}` } }),
    )
  const labels = async () =>
    (await ok<ProjectNote[]>(human.get(`/api/projects/${project.id}/notes`))).map((note) => note.label)
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Delete Fact 1' }).click()
  await expect(card.getByText('Text 1')).toHaveCount(0)
  await undo(page, 'Fact 1')
  await expect(card.getByText('Text 1')).toBeVisible()

  await card.getByRole('button', { name: /^Manage all/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Delete Fact 5' }).click()
  await expect(dialog.getByText('Text 5')).toHaveCount(0)
  await undo(page, 'Fact 5')
  await expect(dialog.getByText('Text 5')).toBeVisible()
  expect(await labels()).toEqual(['Fact 1', 'Fact 2', 'Fact 3', 'Fact 4', 'Fact 5'])
})
