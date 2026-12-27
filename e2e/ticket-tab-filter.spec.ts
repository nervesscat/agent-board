import { expect, ok, test } from './fixtures'

test('a filter of a ticket’s lanes keeps the activity tab that a reload shows', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  test.setTimeout(120_000)
  const parent = await api.ticket({ title: 'Parent with a filtered lane', status: 'in_progress' })
  await ok(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'A lane to filter', parentId: parent.id, status: 'todo' },
    }),
  )
  await ok(agent.post(`/api/tickets/${parent.id}/updates`, { data: { body: 'Built step one.' } }))
  // The agent's post is in the Agents tab only: seeing it means that tab is open.
  const agentPost = (page: import('@playwright/test').Page) =>
    page.locator('ol > li article').filter({ hasText: 'Built step one.' })
  const tab = (name: 'Main' | 'Agents') =>
    page.getByRole('tablist', { name: 'Feed' }).getByRole('tab', { name: new RegExp(`^${name}`) })

  await page.goto(`/projects/${project.id}/features/${parent.id}`)
  await tab('Agents').click()
  await expect(agentPost(page)).toHaveCount(1)
  // A stage of the lanes, picked in their filter: the same page, on a new history entry.
  await page
    .locator('#lanes')
    .getByRole('button', { name: /^To do/ })
    .click()
  await expect(page).toHaveURL(/stage=todo/)
  await expect(agentPost(page)).toHaveCount(1)

  await page.reload()
  await expect(page).toHaveURL(/stage=todo/)
  await expect(agentPost(page)).toHaveCount(1)
})
