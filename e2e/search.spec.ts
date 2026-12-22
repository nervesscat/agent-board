import type { TicketRow } from '#/lib/api'
import { expect, ok, test } from './fixtures'

test('the List and the Archived tickets search by name first, then the thread, with the query in the URL', async ({
  page,
  api,
  human,
  project,
}) => {
  // Without a search the List shows the done ticket last (the latest stage), the archive the one
  // archived first last: the search puts the ones found by name first all the same.
  await api.ticket({ title: 'Alpha release', status: 'done' })
  const posted = await api.ticket({ title: 'Beta', status: 'todo' })
  await ok(human.post(`/api/tickets/${posted.id}/updates`, { data: { body: 'tried it on the alpha build' } }))
  const replied = await api.ticket({ title: 'Gamma', status: 'todo' })
  const post = await ok<{ id: number }>(
    human.post(`/api/tickets/${replied.id}/updates`, { data: { body: 'nothing to see' } }),
  )
  await ok(
    human.post('/api/comments', {
      data: { parentType: 'update', parentId: post.id, body: 'the ALPHA flag is still on' },
    }),
  )
  await api.ticket({ title: 'Unrelated', status: 'todo' })
  const oldAlpha = await api.ticket({ title: 'Alpha archived', status: 'done' })
  const lateDelta = await api.ticket({ title: 'Delta', status: 'done' })
  await ok(human.post(`/api/tickets/${lateDelta.id}/updates`, { data: { body: 'alpha leftovers' } }))
  await ok(human.post(`/api/tickets/${oldAlpha.id}/archive`))
  await ok(human.post(`/api/tickets/${lateDelta.id}/archive`))
  await api
    .ticket({ title: 'Epsilon', status: 'done' })
    .then((t) => ok(human.post(`/api/tickets/${t.id}/archive`)))

  const field = page.getByRole('searchbox', { name: 'Search tickets' })
  // The ticket rows: each links to its ticket.
  const rows = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.locator('a[href*="/features/"]') })

  // The Board shows every ticket, with no search.
  await page.goto(`/projects/${project.id}/features?view=board&q=alpha`)
  await expect(page.locator('[data-column="todo"]').getByRole('link', { name: /Unrelated/ })).toBeVisible()
  await expect(field).toHaveCount(0)

  await page.goto(`/projects/${project.id}/features?view=list`)
  await expect(rows).toHaveCount(4)
  await expect(rows.last()).toContainText('Alpha release')

  // Typing sends one search once it pauses, not one per key.
  const searches: string[] = []
  page.on('request', (r) => {
    if (r.url().includes(`/api/projects/${project.id}/tickets`) && r.url().includes('q='))
      searches.push(r.url())
  })
  await field.pressSequentially('ALPHA', { delay: 60 })
  await expect(page).toHaveURL(/[?&]q=ALPHA(&|$)/)
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('Alpha release')
  expect(searches).toHaveLength(1)
  await expect(rows.filter({ hasText: 'Beta' })).toContainText('Post: tried it on the alpha build')
  await expect(rows.filter({ hasText: 'Gamma' })).toContainText('Reply: the ALPHA flag is still on')

  // The query goes with the view: the archive is searched on its own. The Archived tab shows no count.
  await page.getByRole('tab', { name: /Archived/ }).click()
  await expect(page).toHaveURL(/view=archived/)
  await expect(field).toHaveValue('ALPHA')
  await expect(rows).toHaveText([/Alpha archived/, /Delta/])
  await expect(page.getByRole('tab', { name: /Archived/ })).toHaveText('Archived')

  // Nothing found says so, and clearing brings the whole archive back, last archived first.
  await field.fill('nomatchxyz')
  await expect(page.getByText('No tickets match “nomatchxyz”.')).toBeVisible()
  await expect(rows).toHaveCount(0)
  await field.press('Escape')
  await expect(field).toHaveValue('')
  await expect(rows).toHaveText([/Epsilon/, /Delta/, /Alpha archived/])
  await expect(page).not.toHaveURL(/[?&]q=/)

  // A link with the query shows it found, in the field too; the clear button empties it.
  await page.goto(`/projects/${project.id}/features?view=list&q=gamma`)
  await expect(field).toHaveValue('gamma')
  await expect(rows).toHaveText([/Gamma/])
  await page.reload()
  await expect(field).toHaveValue('gamma')
  await expect(rows).toHaveText([/Gamma/])
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(rows).toHaveCount(4)

  // A ticket's number finds it; a query no list can read leaves the list whole.
  await page.goto(`/projects/${project.id}/features?view=list&q=${posted.id}`)
  await expect(field).toHaveValue(String(posted.id))
  await expect(rows.first()).toContainText('Beta')
  await page.goto(`/projects/${project.id}/features?view=list&q=%7B%22a%22%3A1%7D`)
  await expect(rows).toHaveCount(4)

  // The same over REST: the reply's ticket is found without the thread in the rows.
  const found = await ok<TicketRow[]>(
    human.get(`/api/projects/${project.id}/tickets?parent=root&q=${encodeURIComponent('flag is still')}`),
  )
  expect(found.map((t) => [t.id, t.match])).toEqual([[replied.id, 'reply']])
  expect(found[0]).not.toHaveProperty('updates')
})

test('the first search shows a skeleton, not the whole list, and the next keeps the last results dimmed, if it found any', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({ title: 'Kiwi one', status: 'todo' })
  await api.ticket({ title: 'Kiwi two', status: 'todo' })
  await api.ticket({ title: 'Lemon', status: 'todo' })
  await api.ticket({ title: 'Unrelated', status: 'todo' })
  const rows = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.locator('a[href*="/features/"]') })
  const skeleton = page.getByRole('main').getByRole('status', { name: 'Loading tickets…' })
  const field = page.getByRole('searchbox', { name: 'Search tickets' })
  await page.goto(`/projects/${project.id}/features?view=list`)
  await expect(rows).toHaveCount(4)

  // Each search waits until released, to see the page while it is on its way.
  const isSearch = (url: URL) =>
    url.pathname === `/api/projects/${project.id}/tickets` && url.searchParams.has('q')
  let release = () => {}
  let held = Promise.resolve()
  const hold = () => (held = new Promise<void>((r) => (release = r)))
  await page.route(isSearch, async (route) => {
    await held
    await route.continue()
  })

  // The first search: no rows until it answers, the unsearched ones neither.
  hold()
  let sent = page.waitForRequest((r) => isSearch(new URL(r.url())))
  await field.fill('kiwi')
  await sent
  await expect(skeleton).toBeVisible()
  await expect(rows).toHaveCount(0)
  release()
  await expect(rows).toHaveText([/Kiwi/, /Kiwi/])
  await expect(skeleton).toHaveCount(0)

  // The next search keeps the last one's rows, dimmed, until it answers.
  hold()
  sent = page.waitForRequest((r) => isSearch(new URL(r.url())) && r.url().includes('two'))
  await field.fill('kiwi two')
  await sent
  await expect(page.getByRole('main').locator('.opacity-60').getByRole('listitem')).toHaveCount(2)
  await expect(skeleton).toHaveCount(0)
  release()
  await expect(rows).toHaveText([/Kiwi two/])
  await expect(page.getByRole('main').locator('.opacity-60')).toHaveCount(0)

  // After a search that found nothing, the next one has no rows to keep: the skeleton shows until it
  // answers, not a "no match" naming a query not answered yet.
  const noMatch = page.getByText(/No tickets match/)
  await field.fill('zzqq')
  await expect(page.getByText('No tickets match “zzqq”.')).toBeVisible()
  hold()
  sent = page.waitForRequest((r) => isSearch(new URL(r.url())) && r.url().includes('lemon'))
  await field.fill('lemon')
  await sent
  await expect(skeleton).toBeVisible()
  await expect(noMatch).toHaveCount(0)
  await expect(rows).toHaveCount(0)
  release()
  await expect(rows).toHaveText([/Lemon/])
  await expect(skeleton).toHaveCount(0)
  await expect(noMatch).toHaveCount(0)
})

test('the List and the archive search find a lane and say whose lane it is, while the unsearched List stays top level', async ({
  page,
  api,
  human,
  project,
}) => {
  // Done, so it can be archived (its lanes are archived with it).
  const parent = await api.ticket({ title: 'Parent for lanes', status: 'done' })
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane quince step', parentId: parent.id },
    }),
  )
  const rows = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.locator('a[href*="/features/"]') })

  // Searched, the lane is a row, under its parent's number and title.
  await page.goto(`/projects/${project.id}/features?view=list&q=quince`)
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Lane quince step')
  await expect(rows.first().getByTestId('row-parent')).toContainText(`lane of #${parent.id} Parent for lanes`)
  await rows.first().click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/features/${lane.id}$`))

  // Unsearched, the List shows the top level only: the lane is not a row of its own.
  await page.goto(`/projects/${project.id}/features?view=list`)
  await expect(page.getByText('Lane quince step')).toHaveCount(0)
  await expect(page.getByRole('main').getByText('Parent for lanes').first()).toBeVisible()

  // The List's Tags filter reaches the lanes too, unsearched: the tagged lane is a row with its parent line.
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['quincetag'] } }))
  await page.goto(`/projects/${project.id}/features?view=list&tag=quincetag`)
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Lane quince step')
  await expect(rows.first().getByTestId('row-parent')).toContainText(`lane of #${parent.id} Parent for lanes`)
  // Without the tag the List is top level again: the lane is not a row.
  await page.goto(`/projects/${project.id}/features?view=list`)
  await expect(page.getByText('Lane quince step')).toHaveCount(0)

  // The archive's search covers archived lanes too, each with its parent line: lanes are archived with
  // their ticket. The archive without a search stays top level.
  await ok(human.post(`/api/tickets/${parent.id}/archive`))
  await page.goto(`/projects/${project.id}/features?view=archived&q=quince`)
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Lane quince step')
  await expect(rows.first().getByTestId('row-parent')).toContainText(`lane of #${parent.id} Parent for lanes`)
  // A lane is restored with its ticket, so its row offers no Restore (the server would refuse it).
  await expect(rows.first().getByRole('button', { name: 'Restore' })).toHaveCount(0)
  await page.goto(`/projects/${project.id}/features?view=archived`)
  await expect(page.getByText('Lane quince step')).toHaveCount(0)
})

test('a lane-only tag stays when the every-ticket list fails to load, so a failed request does not drop the filter', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Parent for a failed list', status: 'todo' })
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane under a failed list', parentId: parent.id },
    }),
  )
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['failtag'] } }))
  // The every-ticket list (no query string) fails every time, retries included: until it has failed for
  // good, the lane's tag is not known to be gone, so the filter stays.
  let failures = 0
  await page.route(/\/api\/projects\/\d+\/tickets$/, (route) => {
    failures += 1
    return route.fulfill({ status: 500, body: 'failed' })
  })
  await page.goto(`/projects/${project.id}/features?view=list&tag=failtag`)
  await expect.poll(() => failures, { timeout: 25_000 }).toBeGreaterThanOrEqual(4)
  await page.waitForLoadState('networkidle')
  expect(new URL(page.url()).searchParams.get('tag')).toBe('failtag')
})

test('a tag filter still lists the top-level tickets it matches when the every-ticket list fails', async ({
  page,
  api,
  human,
  project,
}) => {
  const top = await api.ticket({ title: 'Top tagged for a failed list', status: 'todo' })
  await ok(human.patch(`/api/tickets/${top.id}`, { data: { tags: ['toptag'] } }))
  await page.route(/\/api\/projects\/\d+\/tickets$/, (route) =>
    route.fulfill({ status: 500, body: 'failed' }),
  )
  await page.goto(`/projects/${project.id}/features?view=list&tag=toptag`)
  // The every-ticket list fails for good (its retries included): the top-level ticket is still listed.
  await expect(page.getByRole('main').getByText('Top tagged for a failed list')).toBeVisible({
    timeout: 25_000,
  })
})

test('a tag set on a lane after the lane-wide list was cached is kept when picked, not dropped as unknown', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Parent for a cached list', status: 'todo' })
  const top = await api.ticket({ title: 'Cached top ticket', status: 'todo' })
  await ok(human.patch(`/api/tickets/${top.id}`, { data: { tags: ['cachefirst'] } }))
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane for a cached list', parentId: parent.id },
    }),
  )
  await page.goto(`/projects/${project.id}/features?view=list&tag=cachefirst`)
  await expect(page.getByRole('main').getByText('Cached top ticket')).toBeVisible()
  // Reset clears the filter, so the lane-wide list is no longer watched and goes stale in the cache.
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await page.waitForTimeout(6_000)
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['latetag'] } }))
  // Picking the tag inside the app (no reload, so the cached list stays): the lane is listed under it.
  await page.evaluate((path) => {
    window.history.pushState({}, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, `/projects/${project.id}/features?view=list&tag=latetag`)
  await expect(page.getByRole('main').getByText('Lane for a cached list')).toBeVisible({ timeout: 20_000 })
  expect(new URL(page.url()).searchParams.get('tag')).toBe('latetag')
})

test('the Board keeps a tag only a lane carries and says where its lanes are', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Parent for a Board tag', status: 'todo' })
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane for a Board tag', parentId: parent.id },
    }),
  )
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['boardlanetag'] } }))
  await page.goto(`/projects/${project.id}/features?view=list&tag=boardlanetag`)
  await expect(page.getByRole('main').getByText('Lane for a Board tag')).toBeVisible()
  // The Board keeps the tag (no lane is lost from the filter) and says where the lanes with it are.
  await page.getByRole('tab', { name: 'Board' }).click()
  await expect(page.getByRole('main').getByText('Only lanes carry')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('tag')).toBe('boardlanetag')
  // The hint names the tag as the project spells it, whatever the case of the link.
  await page.goto(`/projects/${project.id}/features?view=board&tag=BOARDLANETAG`)
  await expect(page.getByRole('main').getByText('Only lanes carry “boardlanetag”')).toBeVisible()
  await page.getByRole('tab', { name: 'List' }).click()
  await expect(page.getByRole('main').getByText('Lane for a Board tag')).toBeVisible()
})

test('the Archived tab keeps a tag that only a lane carries, so the List keeps its filter', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Parent for an archive tag', status: 'todo' })
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane for an archive tag', parentId: parent.id },
    }),
  )
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['archivelanetag'] } }))
  await page.goto(`/projects/${project.id}/features?view=list&tag=archivelanetag`)
  await expect(page.getByRole('main').getByText('Lane for an archive tag')).toBeVisible()
  await page.getByRole('tab', { name: 'Archived' }).click()
  await expect(page).toHaveURL(/view=archived/)
  await expect(page).toHaveURL(/tag=archivelanetag/)
  await page.getByRole('tab', { name: 'List' }).click()
  await expect(page.getByRole('main').getByText('Lane for an archive tag')).toBeVisible()
})

test('a tag a lane gets within the refresh window of a filtered List is kept when picked', async ({
  page,
  api,
  human,
  project,
}) => {
  const parent = await api.ticket({ title: 'Parent for a window tag', status: 'todo' })
  const top = await api.ticket({ title: 'Window first ticket', status: 'todo' })
  await ok(human.patch(`/api/tickets/${top.id}`, { data: { tags: ['windowfirst'] } }))
  const lane = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Lane for a window tag', parentId: parent.id },
    }),
  )
  // The filter is on, so the lane-wide list is watched and cached; the lane is tagged after that fetch.
  await page.goto(`/projects/${project.id}/features?view=list&tag=windowfirst`)
  await expect(page.getByRole('main').getByText('Window first ticket')).toBeVisible()
  await ok(human.patch(`/api/tickets/${lane.id}`, { data: { tags: ['windowlate'] } }))
  // Picked at once, inside the refresh window: the cached list does not show the new tag yet.
  await page.evaluate((path) => {
    window.history.pushState({}, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, `/projects/${project.id}/features?view=list&tag=windowlate`)
  await expect(page.getByRole('main').getByText('Lane for a window tag')).toBeVisible({ timeout: 20_000 })
  expect(new URL(page.url()).searchParams.get('tag')).toBe('windowlate')
})

test('the Board hint stays off when a top-level ticket carries the tag, even if the State filter hides it', async ({
  page,
  api,
  human,
  project,
}) => {
  const top = await api.ticket({ title: 'Hint state top ticket', status: 'done' })
  await ok(human.patch(`/api/tickets/${top.id}`, { data: { tags: ['hintstate'] } }))
  await page.goto(`/projects/${project.id}/features?view=board&tag=hintstate&state=waiting`)
  await expect(page.getByRole('tab', { name: 'Board' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main').getByText('Only lanes carry')).toHaveCount(0)
})

test('a tag repeated in the address is no tag filter on the List: its tickets show', async ({
  page,
  api,
  project,
}) => {
  await api.ticket({ title: 'Repeated tag UI', status: 'todo', tags: ['UI'] })
  await api.ticket({ title: 'Repeated tag Bug', status: 'todo', tags: ['Bug'] })
  // A ticket tagged with the joined text is the only one a joined address would filter to.
  await api.ticket({ title: 'Repeated tag joined', status: 'todo', tags: ['UI,Bug'] })
  await page.goto(`/projects/${project.id}/features?view=list&tag=UI&tag=Bug`)
  await expect(page.getByText('Repeated tag UI')).toBeVisible()
  await expect(page.getByText('Repeated tag Bug')).toBeVisible()
  await expect(page.getByText('Repeated tag joined')).toBeVisible()
})
