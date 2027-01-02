import type { Locator } from '@playwright/test'

import { startedAt, yesterdayNoon } from './db'
import { expect, expectTooltip, ok, section, seedProject, test } from './fixtures'

test('Home and Overview sum up the work: what needs you, in progress, done today, lost contact, carrying over', async ({
  page,
  project,
  api,
  human,
  agent,
}) => {
  const next = await api.ticket({ title: 'Next up', status: 'todo' })
  const today = await api.ticket({ title: 'Started today', status: 'in_progress' })
  const yesterday = await api.ticket({ title: 'Started yesterday', status: 'in_progress' })
  startedAt(yesterday.id, yesterdayNoon())
  const review = await api.ticket({ title: 'Ready for a look', status: 'review' })
  startedAt(review.id, yesterdayNoon())
  const shipped = await api.ticket({ title: 'Shipped', status: 'todo' })
  await ok(human.patch(`/api/tickets/${shipped.id}`, { data: { status: 'done' } }))
  const asking = await api.ticket({ title: 'Pick a storage', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${asking.id}/decisions`, {
      data: { body: 'Where should uploads live?', options: [{ label: 'Disk' }, { label: 'MinIO' }] },
    }),
  )
  // An agent asks the human something on a ticket the human wrote, while it is worked.
  await ok(
    agent.post('/api/comments', {
      data: { parentType: 'ticket', parentId: today.id, body: 'Should the parser keep comments?' },
    }),
  )
  // A project with nothing in it, and another's work, which this project's Overview leaves out.
  const quiet = await seedProject(human, `Quiet project ${project.id}`)
  const other = await seedProject(human, `Second project ${project.id}`)
  await ok(
    human.post(`/api/projects/${other.id}/tickets`, { data: { title: 'Elsewhere', status: 'in_progress' } }),
  )

  const link = (scope: Locator, t: { id: number; title: string }) =>
    scope.getByRole('link', { name: `#${t.id} ${t.title}` })

  await page.goto(`/projects/${project.id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()

  const needsYou = section(page, 'Needs you')
  await expect(needsYou.getByRole('link', { name: 'Decide: Where should uploads live?' })).toBeVisible()
  await expect(needsYou).toContainText(`#${asking.id} Pick a storage`)
  await expect(link(needsYou, review)).toBeVisible()
  await expect(needsYou).toContainText('In review')
  const thread = needsYou.getByRole('listitem').filter({ hasText: 'Should the parser keep comments?' })
  await expect(thread.getByRole('link', { name: `#${today.id} Started today` })).toBeVisible()
  await expect(thread).toContainText('claude: Should the parser keep comments?')
  await expect(needsYou.locator('[data-slot="card-title"]')).toContainText('3')

  const inProgress = section(page, 'In progress')
  await expect(link(inProgress, today)).toBeVisible()
  await expect(link(inProgress, yesterday)).toBeVisible()
  // Blocked on its decision, it is still in progress, marked with what it waits for.
  await expect(link(inProgress, asking)).toBeVisible()
  await expect(inProgress.getByRole('listitem').filter({ hasText: 'Pick a storage' })).toContainText(
    'decision needed',
  )
  // In review waits on the human: it is under Needs you, not here.
  await expect(link(inProgress, review)).toHaveCount(0)
  await expect(link(inProgress, next)).toHaveCount(0)

  const doneToday = section(page, 'Done today')
  await expect(link(doneToday, shipped)).toBeVisible()
  await expect(link(doneToday, today)).toHaveCount(0)

  // Nobody has lost contact here: the card is calm.
  await expect(section(page, 'Lost contact')).toContainText('No lost contact')

  // Only what was already in progress before today carries over, and of that only what is blocked or in
  // review: a ticket that started yesterday and is still being worked stays out.
  const carrying = section(page, 'Carrying over')
  await expect(link(carrying, review)).toBeVisible()
  await expect(link(carrying, yesterday)).toHaveCount(0)
  await expect(link(carrying, today)).toHaveCount(0)
  const carried = carrying.getByRole('listitem').filter({ hasText: 'Ready for a look' })
  // How old the work is stands behind its state, with the rest of it.
  await expectTooltip(carried.getByTestId('work-line'), /^Your turn · waiting .+\nWork on it started .+$/)

  // Once the human answers, it no longer waits on them.
  await ok(human.post('/api/comments', { data: { parentType: 'ticket', parentId: today.id, body: 'Yes.' } }))
  await page.reload()
  await expect(needsYou.getByRole('link', { name: 'Decide: Where should uploads live?' })).toBeVisible()
  await expect(thread).toHaveCount(0)

  // The Overview is this project's alone.
  await expect(page.getByText('Elsewhere')).toHaveCount(0)
  // No project's name over the cards: with several, the cards are one level further down.
  await expect(page.getByRole('heading', { level: 2, name: 'Needs you' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0)

  // The project menu starts with Overview, the page this is.
  const menu = page.locator('aside nav').getByRole('link')
  await expect(menu.first()).toHaveText('Overview')
  await expect(menu.first()).toHaveAttribute('href', `/projects/${project.id}`)
  await expect(menu.first()).toHaveClass(/(^|\s)active(\s|$)/)

  // Switching projects from the Overview stays on the Overview.
  await page.getByRole('button', { name: 'Project' }).click()
  await page.getByRole('button', { name: other.name }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${other.id}$`))
  await expect(section(page, 'In progress').getByRole('link', { name: /Elsewhere/ })).toBeVisible()

  // Home: every project, one block each, its name linking to its Overview. The project last visited is
  // remembered, so Home opens on it; All projects is the choice that shows every block.
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: 'All projects', exact: true }).click()
  await expect(page).toHaveURL(/\?project=all$/)
  const block = (name: string) =>
    page.getByRole('heading', { level: 2, name, exact: true }).locator('xpath=ancestor::section[1]')
  const mine = block(project.name)
  await expect(link(section(mine, 'In progress'), yesterday)).toBeVisible()
  await expect(link(section(mine, 'Done today'), shipped)).toBeVisible()
  for (const [card, count] of [
    ['Needs you', 2],
    ['In progress', 3],
    ['Done today', 1],
  ] as const)
    await expect(section(mine, card)).toContainText(new RegExp(`${card}\\s*${count}(?!\\d)`))
  await expect(mine.getByText('Elsewhere')).toHaveCount(0)
  // Among every project a card stands only where it has something in it: nobody lost contact, so nothing says so, and
  // a project where nothing goes on is its name and one line.
  await expect(section(mine, 'Carrying over')).toBeVisible()
  await expect(section(mine, 'Lost contact')).toHaveCount(0)
  await expect(section(mine, 'Notes')).toHaveCount(0)
  await expect(block(quiet.name)).toHaveText(`${quiet.name}Nothing waiting on you.`)
  await expect(
    section(block(other.name), 'In progress').getByRole('link', { name: /Elsewhere/ }),
  ).toBeVisible()
  await mine.getByRole('link', { name: project.name }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))

  // The project's repositories have a page in its menu.
  await page.locator('aside nav').getByRole('link', { name: 'Repositories' }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/repositories$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Repositories' })).toBeVisible()
  const repo = page.getByRole('button').filter({ hasText: project.repos[0]!.repoPath })
  await expect(repo).toBeVisible()
  await expect(repo).toContainText(project.repos[0]!.repoPath)
})
