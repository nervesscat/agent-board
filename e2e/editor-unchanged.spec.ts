import { expect, ok, test } from './fixtures'

test('instructions the editor would write another way are not changed by opening them', async ({
  page,
  project,
  human,
}) => {
  const instructions = '# Working here\n## Before\n* read the ticket\n* then its posts'
  await ok(human.patch(`/api/projects/${project.id}`, { data: { instructions } }))
  await page.goto(`/projects/${project.id}/instructions`)
  const editor = page.getByRole('textbox', { name: 'Project instructions' })
  await expect(async () => {
    if (!(await editor.count()))
      await page.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 1000 })
    await expect(editor).toBeFocused({ timeout: 2000 })
  }).toPass()
  await expect(page.getByText('Unsaved changes')).toHaveCount(0)
  await editor.pressSequentially('!')
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await editor.press('Backspace')
  await expect(page.getByText('Unsaved changes')).toHaveCount(0)
  await editor.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
})
