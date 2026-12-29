import { expect, ok, section, test } from './fixtures'

test('when saving ticket instructions fails, the editor stays open with the text, so Save can be pressed again', async ({
  page,
  project,
  api,
}) => {
  test.setTimeout(120_000)
  const ticket = await api.ticket({ title: 'Saving ticket', body: 'Old instructions.' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const card = page.locator('#instructions')
  await expect(card).toContainText('Old instructions.')
  await card.getByText('edit', { exact: true }).click()
  await card.getByRole('textbox', { name: 'Instructions' }).fill('A new brief I wrote for ten minutes.')

  // The save does not reach the board, as while it restarts.
  let down = true
  await page.route(`**/api/tickets/${ticket.id}`, (route) =>
    down && route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  )
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]').getByText('CrossBoard does not answer')).toBeVisible()
  // The editor is still open, with what was typed.
  await expect(card.getByRole('textbox', { name: 'Instructions' })).toContainText(
    'A new brief I wrote for ten minutes.',
  )

  // The board answers again: Save goes through and the editor closes.
  down = false
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(card.getByRole('textbox', { name: 'Instructions' })).toHaveCount(0)
  await expect(card).toContainText('A new brief I wrote for ten minutes.')
})

test('when saving a note fails, its form stays open with the text, so Save can be pressed again', async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(120_000)
  await ok(human.post(`/api/projects/${project.id}/notes`, { data: { label: 'Brief', body: 'old note' } }))
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Edit Brief' }).click()
  await card.getByLabel('Note body').fill('A long new brief I wrote for ten minutes.')

  let down = true
  await page.route(`**/api/projects/${project.id}/notes/*`, (route) =>
    down && route.request().method() === 'PATCH' ? route.abort() : route.continue(),
  )
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(page.locator('[data-sonner-toast]').getByText('CrossBoard does not answer')).toBeVisible()
  await expect(card.getByLabel('Note body')).toHaveValue('A long new brief I wrote for ten minutes.')

  down = false
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(card.getByLabel('Note body')).toHaveCount(0)
  await expect(card.getByRole('listitem').filter({ hasText: 'Brief' })).toContainText(
    'A long new brief I wrote for ten minutes.',
  )
})

test('while an instructions save is on its way the editor is locked, so text typed meanwhile is not lost when it closes', async ({
  page,
  project,
  api,
}) => {
  test.setTimeout(120_000)
  const ticket = await api.ticket({ title: 'Saving ticket', body: 'Old instructions.' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const card = page.locator('#instructions')
  await card.getByText('edit', { exact: true }).click()
  const editor = card.getByRole('textbox', { name: 'Instructions' })
  await editor.fill('Old. First part.')

  // The save is held on its way to the board.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/tickets/${ticket.id}`, async (route) => {
    if (route.request().method() === 'PATCH') await held
    await route.continue()
  })
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled()

  // The editor does not take text while the save is on its way; it closes once the save is answered.
  await editor.pressSequentially(' Second part typed while saving.')
  await expect(editor).not.toContainText('Second part')
  release()
  await expect(editor).toHaveCount(0)
  await expect(card).toContainText('Old. First part.')
  await expect(card).not.toContainText('Second part')
})

test('while a note save is on its way its form is locked, so text typed meanwhile is not lost when it closes', async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(120_000)
  await ok(human.post(`/api/projects/${project.id}/notes`, { data: { label: 'Brief', body: 'old note' } }))
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Edit Brief' }).click()
  const body = card.getByLabel('Note body')
  await body.fill('first')

  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/projects/${project.id}/notes/*`, async (route) => {
    if (route.request().method() === 'PATCH') await held
    await route.continue()
  })
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(card.getByRole('button', { name: 'Save note' })).toBeDisabled()

  // The form does not take text while the save is on its way; it closes once the save is answered.
  await body.pressSequentially(' and more')
  await expect(body).toHaveValue('first')
  release()
  await expect(body).toHaveCount(0)
  await expect(card.getByRole('listitem').filter({ hasText: 'Brief' })).toContainText('first')
})

test('while a new note is being saved its form is locked, so text typed meanwhile is not lost when it closes', async ({
  page,
  project,
}) => {
  test.setTimeout(120_000)
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Add note' }).click()
  const label = card.getByLabel('Note label')
  const body = card.getByLabel('Note body')
  await label.fill('Brief')
  await body.fill('first')

  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/projects/${project.id}/notes`, async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await card.getByRole('button', { name: 'Save note' }).click()
  await expect(card.getByRole('button', { name: 'Save note' })).toBeDisabled()

  // The form does not take text while the note is on its way; it closes once the note is saved.
  await body.pressSequentially(' and more')
  await expect(body).toHaveValue('first')
  release()
  await expect(body).toHaveCount(0)
  await expect(card.getByRole('listitem').filter({ hasText: 'Brief' })).toContainText('first')
})
