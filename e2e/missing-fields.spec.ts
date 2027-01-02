import { expect, ok, test, tooltip } from './fixtures'

/** Every form with a field it cannot go without: how it opens, its submit and that field. */
const forms = [
  { name: 'New ticket', open: 'New ticket', at: 'features', submit: 'Create', field: 'Title' },
  {
    name: 'Add repository',
    open: 'Add repository',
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

test('Save is off in a form that edits something until something is changed', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.post(`/api/projects/${project.id}/notes`, { data: { label: 'Release', body: 'pnpm release' } }),
  )
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Edit Release' }).click()
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await page.getByLabel('Note body').fill('pnpm release 0.2')
  await expect(save).toBeEnabled()
  // Put back as it was, there is nothing to save again.
  await page.getByLabel('Note body').fill('pnpm release')
  await expect(save).toBeDisabled()
  // An emptied field says so, as in every form.
  await page.getByLabel('Note body').fill('')
  await save.hover({ force: true })
  await expect(tooltip(page)).toContainText('Fill in first: Note body')

  await page.goto(`/projects/${project.id}/repositories`)
  await page
    .getByRole('main')
    .getByRole('button', { name: /^repo\b/ })
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await dialog.getByLabel('Name', { exact: true }).fill('renamed')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
})

/** The windows that add something: what was typed in one is still there after it was closed by accident. */
const drafts = [
  { open: 'Add repository', at: 'repositories', field: 'Repository path' },
  { open: 'New workflow', at: 'workflow', field: 'Name' },
  { open: 'New ticket', at: 'features', field: 'Title' },
]

for (const form of drafts)
  test(`${form.open} keeps what was typed when it is closed`, async ({ page, project }) => {
    await page.goto(`/projects/${project.id}/${form.at}`)
    await page.getByRole('button', { name: form.open }).first().click()
    const dialog = page.getByRole('dialog')
    const field = dialog.getByRole('textbox', { name: form.field, exact: true })
    await expect(field).toBeFocused()
    await field.fill('Half a thought')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: form.open }).first().click()
    await expect(field).toHaveValue('Half a thought')
  })
