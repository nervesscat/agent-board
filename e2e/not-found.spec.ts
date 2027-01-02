import { expect, ok, test } from './fixtures'

test('an address that names no page says so and leads back to the project, or Home', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/no-such-page`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page does not exist')
  await page.getByRole('main').getByRole('link', { name: 'Ongoing features' }).last().click()
  await expect(page).toHaveURL(`/projects/${project.id}/features`)

  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page does not exist')
  await page.getByRole('main').getByRole('link', { name: 'Home', exact: true }).click()
  // Home opens on the project it was last on.
  await expect(page).toHaveURL(`/?project=${project.id}`)
})

test('a project that is gone says so, with no menu of its pages', async ({ page }) => {
  await page.goto('/projects/999999/features')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This project does not exist')
  await expect(page.getByRole('main').getByRole('link')).toHaveText(['Home'])
  // The list of projects is not left without a word: nothing is picked.
  await expect(page.getByRole('banner').getByRole('button', { name: 'Project', exact: true })).toContainText(
    'Select a project',
  )
  // Not a number: no project either, and never another project's Overview.
  await page.goto('/projects/abc')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This project does not exist')
})

test('a ticket deleted while its page is open says so, and leads back to the board', async ({
  page,
  project,
  human,
  api,
}) => {
  const t = await api.ticket({ title: 'Deleted from another window' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByText('Deleted from another window').first()).toBeVisible()
  await ok(human.delete(`/api/tickets/${t.id}`))
  // The page reads its ticket every ten seconds.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This ticket does not exist', {
    timeout: 15_000,
  })
  await page.getByRole('main').getByRole('link', { name: 'Ongoing features' }).last().click()
  await expect(page).toHaveURL(`/projects/${project.id}/features`)
})
