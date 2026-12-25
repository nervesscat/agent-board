import type { Project } from '#/lib/api'
import { expect, ok, test } from './fixtures'

test('Escape puts a stage’s name back; Enter, or leaving the field, saves it', async ({
  page,
  project,
  human,
}) => {
  const first = async () => (await ok<Project>(human.get(`/api/projects/${project.id}`))).stages[0]!.name
  const was = await first()
  const saved: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes('/stages/')) saved.push(r.postData() ?? '')
  })
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const name = page.getByRole('textbox', { name: 'Stage name' }).first()
  await expect(name).toHaveValue(was)

  await name.fill('Typed by mistake')
  await page.keyboard.press('Escape')
  await expect(name).toHaveValue(was)
  await expect(name).not.toBeFocused()

  // The next name is saved again, by either way out.
  await name.fill('Ideas')
  await page.keyboard.press('Enter')
  await expect.poll(first).toBe('Ideas')
  await name.fill('Someday')
  await page.keyboard.press('Tab')
  await expect.poll(first).toBe('Someday')
  expect(saved).toEqual(['{"name":"Ideas"}', '{"name":"Someday"}'])
})
