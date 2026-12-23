import { expect, section, test } from './fixtures'

test('when a refetch of a ticket fails, the page stays and the text typed in its post box stays', async ({
  page,
  project,
  api,
}) => {
  test.setTimeout(120_000)
  const ticket = await api.ticket({ title: 'Typing ticket' })
  // The first load gets the ticket; the refetches (every 10 s, and a retry after a failure) fail while the outage lasts.
  let down = false
  await page.route(/\/api\/tickets\/\d+(\?[^/]*)?$/, (route) =>
    down
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
      : route.continue(),
  )
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page.getByRole('heading', { name: /Typing ticket/ })).toBeVisible()
  const post = page.getByRole('textbox', { name: 'New post' })
  await post.fill('A long answer still being written')

  down = true
  const alert = page.getByRole('alert').filter({ hasText: 'down' })
  await expect(alert).toBeVisible({ timeout: 20_000 })
  // The ticket it had stays on screen, and so does the text typed in it.
  await expect(page.getByRole('heading', { name: /Typing ticket/ })).toBeVisible()
  await expect(post).toHaveText('A long answer still being written')

  // The next refetch works: the error goes, and the text is still there.
  down = false
  await expect(alert).toBeHidden({ timeout: 20_000 })
  await expect(post).toHaveText('A long answer still being written')
})

test('when a refetch of the Overview fails, the note form stays open with its text', async ({
  page,
  project,
}) => {
  test.setTimeout(120_000)
  // The Overview reads its summary every 30 s; the refetches fail while the outage lasts.
  let down = false
  await page.route(/\/api\/summary(\?[^/]*)?$/, (route) =>
    down
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"down"}' })
      : route.continue(),
  )
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  await card.getByRole('button', { name: 'Add note' }).click()
  await card.getByLabel('Note body').fill('A long brief I wrote for ten minutes.')

  down = true
  await expect(page.getByRole('alert').filter({ hasText: 'down' })).toBeVisible({ timeout: 60_000 })
  await expect(card.getByLabel('Note body')).toHaveValue('A long brief I wrote for ten minutes.')
  down = false
})
