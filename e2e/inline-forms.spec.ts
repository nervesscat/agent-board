import { expect, test } from './fixtures'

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
