import type { TicketFull } from '#/lib/api'
import { expect, ok, seedProject, test } from './fixtures'

test("a link to a ticket under another project goes on to the ticket's own project and its stages", async ({
  page,
  human,
  project,
}) => {
  // The ticket moved with its repo to a project whose stages the old project does not have.
  const own = await seedProject(human, 'Repo moved here')
  await ok(human.post(`/api/projects/${own.id}/stages`, { data: { name: 'Acceptance', kind: 'active' } }))
  // The old project has a stage of its own, which the moved ticket must not be offered.
  await ok(human.post(`/api/projects/${project.id}/stages`, { data: { name: 'QA', kind: 'active' } }))
  const stages = await ok<{ key: string; name: string }[]>(human.get(`/api/projects/${own.id}/stages`))
  const acceptance = stages.find((s) => s.name === 'Acceptance')!
  const ticket = await ok<TicketFull>(
    human.post(`/api/projects/${own.id}/tickets`, {
      data: { title: 'Moved ticket', status: acceptance.key },
    }),
  )

  // The old address, as a bookmark or a chat keeps it. The page goes on once the ticket has loaded, and a
  // ticket page's first load (its layout and the tools check) takes longer than the default wait on a busy
  // machine, so this wait and the test's budget are longer than the defaults.
  test.setTimeout(90_000)
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page).toHaveURL(new RegExp(`/projects/${own.id}/features/${ticket.id}$`), { timeout: 60_000 })
  // The stage picker shows the ticket's own stage's name, not its raw key.
  const picker = page
    .locator('[data-slot="select-trigger"]')
    .filter({ has: page.locator('[data-slot="select-value"]', { hasText: /^Acceptance$/ }) })
  await expect(picker).toBeVisible()
  await picker.click()
  await expect(page.getByRole('option', { name: 'Acceptance', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: 'QA', exact: true })).toHaveCount(0)
})

test("an old link to a post keeps its anchor on the way to the ticket's project", async ({
  page,
  human,
  project,
}) => {
  const own = await seedProject(human, 'Repo moved with a post')
  const ticket = await ok<TicketFull>(
    human.post(`/api/projects/${own.id}/tickets`, { data: { title: 'Moved post' } }),
  )
  const post = await ok<{ id: number }>(
    human.post(`/api/tickets/${ticket.id}/updates`, {
      data: { body: 'A post the link points at.', progress: false },
    }),
  )

  test.setTimeout(90_000)
  await page.goto(`/projects/${project.id}/features/${ticket.id}#post-${post.id}`)
  await expect(page).toHaveURL(new RegExp(`/projects/${own.id}/features/${ticket.id}#post-${post.id}$`), {
    timeout: 60_000,
  })
  await expect(page.locator(`#post-${post.id}`)).toBeInViewport()
})

test('a move in the app to a post under another project keeps its anchor and stays in that project', async ({
  page,
  human,
  project,
}) => {
  // The page is already showing a ticket of this project when the move comes: that ticket's data is the one the
  // page keeps while the other ticket loads, so it must not send the move back to this project.
  const own = await seedProject(human, 'Other project for a move')
  const here = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Here first' } }),
  )
  const there = await ok<TicketFull>(
    human.post(`/api/projects/${own.id}/tickets`, { data: { title: 'There second' } }),
  )
  const post = await ok<{ id: number }>(
    human.post(`/api/tickets/${there.id}/updates`, {
      data: { body: 'A post the move points at.', progress: false },
    }),
  )

  test.setTimeout(90_000)
  await page.goto(`/projects/${project.id}/features/${here.id}`)
  await expect(page.getByText('Here first', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  // Every address the page writes is recorded, so a move through the old project's address shows even when it is
  // replaced on the way. The move is made the way the router's history hears it: a pop of the entry. The router
  // treats a pop as Back and puts the page's old scroll back, so where the post lands is not checked here.
  await page.evaluate(() => {
    const written: string[] = []
    ;(window as unknown as { written: string[] }).written = written
    for (const name of ['pushState', 'replaceState'] as const) {
      const original = history[name].bind(history)
      history[name] = (state, unused, url) => {
        if (url) written.push(String(url))
        return original(state, unused, url)
      }
    }
  })
  await page.evaluate((url) => {
    history.pushState(history.state, '', url)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }, `/projects/${own.id}/features/${there.id}#post-${post.id}`)
  await expect(page).toHaveURL(new RegExp(`/projects/${own.id}/features/${there.id}#post-${post.id}$`), {
    timeout: 60_000,
  })
  const written = await page.evaluate(() => (window as unknown as { written: string[] }).written)
  expect(written.filter((url) => url.includes(`/projects/${project.id}/`))).toEqual([])
})

test('a link to a ticket outlives the project it names, and one to a ticket that is gone too says so', async ({
  page,
  human,
  project,
  api,
}) => {
  test.setTimeout(90_000)
  const old = await seedProject(human, 'Emptied and deleted')
  await ok(human.delete(`/api/projects/${old.id}`))
  const ticket = await api.ticket({ title: 'Went on to another project' })
  await page.goto(`/projects/${old.id}/features/${ticket.id}`)
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${ticket.id}$`), {
    timeout: 60_000,
  })
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Went on to another project')

  await page.goto(`/projects/${old.id}/features/99999999`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This project does not exist')
  await expect(page.locator('aside nav')).toHaveCount(0)
})
