import { expect, ok, test } from './fixtures'

// The forms that open in the page, in the place of a row or under a list. They close as a window does.
const forms = [
  { name: 'a note', path: '', open: 'Add note', first: 'Note label' },
  { name: 'an agent', path: '/agents', open: 'New agent', first: 'Name' },
  { name: 'a run', path: '/settings', open: 'Add run', first: 'Name' },
] as const

for (const { name, path, open, first } of forms)
  test(`the form of ${name} opens on its first field; Escape closes it, asks once something is typed, and gives the focus back`, async ({
    page,
    project,
  }) => {
    await page.goto(`/projects/${project.id}${path}`)
    const opener = page.getByRole('button', { name: open, exact: true })
    const field = page.getByRole('textbox', { name: first, exact: true })
    await expect(async () => {
      // Before the page answers, a click does nothing; once it did, the button may be gone or off.
      if (!(await field.count())) await opener.click({ timeout: 1000 })
      await expect(field).toBeFocused({ timeout: 2000 })
    }).toPass()
    await page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)
    await expect(opener).toBeFocused()

    await page.keyboard.press('Enter')
    await field.fill('kept')
    await page.keyboard.press('Escape')
    const question = page.getByRole('alertdialog')
    await expect(question).toContainText('Discard your changes?')
    await question.getByRole('button', { name: 'Keep editing' }).click()
    await expect(field).toHaveValue('kept')
    await field.press('Escape')
    await question.getByRole('button', { name: 'Discard' }).click()
    await expect(field).toHaveCount(0)
    await expect(opener).toBeFocused()
  })

test('an editor gives the focus back to its own Edit button, by Escape and by Save', async ({
  page,
  project,
  human,
}) => {
  const ticket = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Edited', body: 'As it was.' } }),
  )
  await ok(
    human.post(`/api/tickets/${ticket.id}/updates`, { data: { body: 'A post with an Edit of its own' } }),
  )
  for (const [path, region, editor] of [
    ['/instructions', page.getByRole('main'), 'Instructions'],
    [`/features/${ticket.id}`, page.getByRole('region', { name: 'Instructions' }), 'Instructions'],
    [`/features/${ticket.id}`, page.getByRole('article').filter({ hasText: 'of its own' }), 'Edit text'],
  ] as const) {
    await page.goto(`/projects/${project.id}${path}`)
    const edit = region.getByRole('button', { name: 'Edit', exact: true })
    const box = region.getByRole('textbox', { name: editor })
    await expect(async () => {
      if (!(await box.count())) await edit.click({ timeout: 1000 })
      await expect(box).toBeFocused({ timeout: 2000 })
    }).toPass()
    await page.keyboard.press('Escape')
    await expect(edit).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(box).toBeFocused()
    await page.keyboard.type('More. ')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(box).toHaveCount(0)
    await expect(edit).toBeFocused()
  }
})
