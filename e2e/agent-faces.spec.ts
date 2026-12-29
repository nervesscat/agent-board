import type { Page } from '@playwright/test'

import { expect, ok, test } from './fixtures'
import { png } from './files'

/** An agent's face on the Team page: the 20 characters to pick from, or a picture of one's own. */

interface Agent {
  id: number
  name: string
  character: string
  avatarUrl: string | null
}

const face = (page: Page, name: string) => page.getByRole('button', { name: `Change the face of ${name}` })
const shown = (page: Page, name: string) => face(page, name).locator('img')

test('every agent has its own character; another is one press away, by keyboard too, and shows on its ticket', async ({
  page,
  project,
  human,
}) => {
  const scripts: string[] = []
  page.on('request', (r) => r.resourceType() === 'script' && scripts.push(new URL(r.url()).pathname))
  const add = (name: string) =>
    ok<Agent>(human.post(`/api/projects/${project.id}/agents`, { data: { name } }))
  const [painter, tester] = [await add('painter'), await add('tester')]
  expect([painter.character, tester.character]).toEqual(['die', 'ball'])
  const ticket = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Paint it', assignee: 'painter' } }),
  )

  await page.goto(`/projects/${project.id}/agents`)
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'die')
  await expect(shown(page, 'tester')).toHaveAttribute('data-character', 'ball')
  // The 3D does not come with the page: only once one is pointed at.
  const stage = () => scripts.filter((s) => /\/stage-[^/]*\.js$/.test(s)).length
  expect(stage()).toBe(0)
  await face(page, 'tester').hover()
  await expect.poll(stage).toBe(1)

  await face(page, 'painter').click()
  const list = page.getByRole('listbox', { name: 'Characters' })
  await expect(list.getByRole('option')).toHaveCount(20)
  await expect(list.getByRole('option', { name: 'Die' })).toHaveAttribute('aria-selected', 'true')
  await expect(list.getByRole('option', { name: 'Ball (used by tester)' })).toBeVisible()
  await list.getByRole('option', { name: 'Cat' }).click()
  await expect(list).toBeHidden()
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'cat')

  // By keyboard: it opens on the current one, the arrows move, Enter picks.
  await face(page, 'painter').focus()
  await page.keyboard.press('Enter')
  await expect(list.getByRole('option', { name: 'Cat' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(list.getByRole('option', { name: 'House' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'house')

  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page.locator('#assignee img')).toHaveAttribute('data-character', 'house')
})

test('a picture of your own takes the place of the character, and Undo brings it back', async ({
  page,
  project,
  human,
}) => {
  await ok(human.post(`/api/projects/${project.id}/agents`, { data: { name: 'painter' } }))
  await page.goto(`/projects/${project.id}/agents`)
  await face(page, 'painter').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose a picture' }).click()
  await (await chooser).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(8, [220, 40, 40]) })
  await expect(shown(page, 'painter')).toHaveAttribute('src', /\/api\/uploads\/\d+/)
  const own = await shown(page, 'painter').getAttribute('src')

  // On a phone the 20 fit, and the picture is marked as the one in use.
  await page.setViewportSize({ width: 390, height: 844 })
  await face(page, 'painter').click()
  const list = page.getByRole('listbox', { name: 'Characters' })
  await expect(page.getByRole('img', { name: 'Your picture' })).toBeVisible()
  await expect(list.locator('[aria-selected="true"]')).toHaveCount(0)
  for (const option of await list.getByRole('option').all()) await expect(option).toBeInViewport({ ratio: 1 })
  await list.getByRole('option', { name: 'Star' }).click()
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'star')

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(shown(page, 'painter')).toHaveAttribute('src', own!)
})
