import { expect, test } from './fixtures'

/** Two presses with nothing between them: a worn mouse button, or a machine too busy to draw after the first. */
test('a ticket and a post are sent once, however fast their button is pressed twice', async ({
  page,
  project,
  api,
}) => {
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST') sent.push(new URL(r.url()).pathname)
  })
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Once')
  await dialog.getByRole('button', { name: 'Create' }).dblclick()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Once/ })).toHaveCount(1)
  expect(sent.filter((path) => path.endsWith('/tickets'))).toHaveLength(1)

  const { id } = await api.ticket({ title: 'Posted on' })
  await page.goto(`/projects/${project.id}/features/${id}`)
  await page.getByRole('textbox', { name: 'New post' }).fill('Said once')
  await page.getByRole('button', { name: 'Post', exact: true }).dblclick()
  await expect(page.getByRole('article').filter({ hasText: 'Said once' })).toHaveCount(1)
  expect(sent.filter((path) => path.endsWith('/updates'))).toHaveLength(1)
})
