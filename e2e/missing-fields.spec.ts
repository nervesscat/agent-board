import { expect, test, tooltip } from './fixtures'

/** Every form with a field it cannot go without: how it opens, its submit and that field. */
const forms = [
  { name: 'New ticket', open: 'New ticket', at: 'features', submit: 'Create', field: 'Title' },
  {
    name: 'New repository',
    open: 'New repository',
    at: 'repositories',
    submit: 'Add repository',
    field: 'Repository path',
  },
]

for (const form of forms)
  test(`${form.name} says which field is missing, and a press goes to it`, async ({ page, project }) => {
    await page.goto(`/projects/${project.id}/${form.at}`)
    await page.getByRole('button', { name: form.open }).first().click()
    const dialog = page.getByRole('dialog')
    const submit = dialog.getByRole('button', { name: form.submit, exact: true })
    const field = dialog.getByRole('textbox', { name: form.field, exact: true })
    await expect(submit).toBeDisabled()
    await submit.hover({ force: true })
    await expect(tooltip(page)).toContainText(`Fill in first: ${form.field}`)
    await submit.focus()
    await page.keyboard.press('Enter')
    await expect(field).toBeFocused()
    await expect(dialog).toBeVisible()
    // The browser's own bubble never comes: an empty field is not submitted at all.
    await field.fill('   ')
    await expect(submit).toBeDisabled()
    await field.fill('Something')
    await expect(submit).toBeEnabled()
  })
