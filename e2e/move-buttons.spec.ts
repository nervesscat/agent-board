import { expect, ok, test } from './fixtures'

test('a stage moves as often as the key is pressed, and the focus goes with it', async ({
  page,
  project,
  human,
}) => {
  const names = async () =>
    (await ok<{ name: string }[]>(human.get(`/api/projects/${project.id}/stages`))).map((s) => s.name)
  const before = await names()
  const third = before[2]!
  await page.goto(`/projects/${project.id}/settings`)
  const stages = page.getByRole('region', { name: 'Stages' })
  const up = stages.getByRole('button', { name: `Move ${third} up`, exact: true })
  await up.focus()
  await page.keyboard.press('Enter')
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  const moved = [third, before[0]!, before[1]!, ...before.slice(3)]
  await expect.poll(names).toEqual(moved)
  await expect(stages.getByRole('textbox', { name: 'Stage name' }).first()).toHaveValue(third)
  // At the top there is no further up: the other button of the same row has the focus.
  await expect(stages.getByRole('button', { name: `Move ${third} down`, exact: true })).toBeFocused()
})

test('a stage the server does not move goes back, with the reason', async ({ page, project }) => {
  await page.route('**/stages/order', (route) =>
    route.fulfill({ status: 500, json: { error: 'The disk is full' } }),
  )
  await page.goto(`/projects/${project.id}/settings`)
  const stages = page.getByRole('region', { name: 'Stages' })
  const first = stages.getByRole('textbox', { name: 'Stage name' }).first()
  const name = await first.inputValue()
  await stages.getByRole('button', { name: `Move ${name} down`, exact: true }).click()
  await expect(page.getByText('The disk is full')).toBeVisible()
  await expect(first).toHaveValue(name)
})
