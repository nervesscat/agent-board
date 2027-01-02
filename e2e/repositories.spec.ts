import type { Project, Repo } from '#/lib/api'
import { e2eEnv } from './env'
import { expect, ok, seedProject, seededProject, test } from './fixtures'
import { backslashCheckout } from './repos'

/** The repositories page's card for the repo of that name. */
const card = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('button').filter({ has: page.locator('[data-slot="card-title"]', { hasText: name }) })

// A hydration mismatch: error #418 in production, "Hydration failed" or "did not match" in development.
const MISMATCH = /#418|Hydration failed|did not match the client/

// One load per test: two throttled loads in one test can use up its 30 s budget on a loaded machine.
for (let load = 1; load <= 3; load++) {
  test(`a project's repositories page hydrates without a mismatch, and its button works, when projects arrive during hydration, load ${load}`, async ({
    page,
  }) => {
    // A slow CPU stretches hydration across the header's projects request: the order that mismatched.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 })
    const mismatches: string[] = []
    page.on('pageerror', (error) => {
      if (MISMATCH.test(error.message)) mismatches.push(error.message)
    })
    page.on('console', (message) => {
      if (message.type() === 'error' && MISMATCH.test(message.text())) mismatches.push(message.text())
    })
    // Registered before the navigation: the header's request can start, and be answered, before goto returns.
    const projectsAnswered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/projects',
    )
    await page.goto(`/projects/${seededProject().id}/repositories`)
    // Only hydrated elements carry React's props. The test's own budget bounds this wait, not a fixed 10 s.
    await page.waitForFunction(() => {
      const heading = Array.from(document.querySelectorAll('h1')).find(
        (h) => h.textContent?.trim() === 'Repositories',
      )
      return heading !== undefined && Object.keys(heading).some((key) => key.startsWith('__reactProps$'))
    })
    // The mismatch, if any, happened while hydrating under the throttle. From here the page runs at full speed.
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await projectsAnswered
    // The skeleton goes once the content is drawn: a click before that is lost, as the content is replaced.
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Add repository' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add repository' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(mismatches).toEqual([])
  })
}

test('a repository says that it opens: a pencil on its card, and an edge that answers the pointer', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/repositories`)
  const repo = card(page, 'repo')
  await expect(repo.locator('svg.lucide-pencil')).toBeVisible()
  const edge = () => repo.locator('[data-slot="card"]').evaluate((el) => getComputedStyle(el).boxShadow)
  const resting = await edge()
  await repo.hover()
  await expect.poll(edge).not.toBe(resting)
  await repo.click()
  await expect(page.getByRole('dialog', { name: 'Edit repo' })).toBeVisible()
})

test("a project's repositories page lists and manages only that project's repos", async ({
  page,
  human,
  project,
}, info) => {
  const other = await seedProject(human, `Other repos ${info.workerIndex}.${Date.now()}`)
  const theirs = `theirs-${info.workerIndex}-${Date.now()}`
  await ok<Repo>(
    human.post('/api/repos', {
      data: { projectId: other.id, repoPath: backslashCheckout('theirs'), name: theirs },
    }),
  )
  const mine = `mine-${info.workerIndex}-${Date.now()}`

  // Reached from the project's menu; the top bar has no Repositories link.
  await page.goto(`/projects/${project.id}`)
  await expect(page.getByRole('banner').getByRole('link', { name: 'Repositories' })).toHaveCount(0)
  await page.locator('aside nav').getByRole('link', { name: 'Repositories' }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/repositories$`))
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)
  await expect(card(page, 'repo')).toHaveCount(1)
  await expect(card(page, theirs)).toHaveCount(0)

  // Added here, it goes to this project.
  await page.getByRole('button', { name: 'Add repository' }).click()
  const add = page.getByRole('dialog', { name: 'Add repository' })
  await expect(add.getByLabel('Project').locator('[data-slot="select-value"]')).toHaveText(project.name)
  await add.getByLabel('Repository path', { exact: true }).fill(backslashCheckout('mine'))
  await add.getByLabel('Name').fill(mine)
  await add.getByRole('button', { name: 'Add repository' }).click()
  await expect(add).toHaveCount(0)
  await expect(card(page, mine)).toBeVisible()
  const added = await ok<Project>(human.get(`/api/projects/${project.id}`))
  expect(added.repos.map((r) => r.name).sort()).toEqual([mine, 'repo'].sort())

  // Moved to the other project from its edit dialog, it leaves this page and shows on that one's.
  await card(page, mine).click()
  const edit = page.getByRole('dialog', { name: `Edit ${mine}` })
  await edit.getByLabel('Project').click()
  await page.getByRole('option', { name: other.name }).click()
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toHaveCount(0)
  await expect(card(page, mine)).toHaveCount(0)
  await expect(card(page, 'repo')).toHaveCount(1)
  await page.goto(`/projects/${other.id}/repositories`)
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)
  await expect(card(page, mine)).toBeVisible()
  await expect(card(page, theirs)).toBeVisible()
  const moved = await ok<Project>(human.get(`/api/projects/${other.id}`))
  expect(moved.repos.map((r) => r.name).sort()).toEqual([mine, 'repo', theirs].sort())

  // Removed from its edit dialog, it leaves the page and the project.
  await card(page, theirs).click()
  await page
    .getByRole('dialog', { name: `Edit ${theirs}` })
    .getByRole('button', { name: 'Remove repository' })
    .click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await expect(card(page, theirs)).toHaveCount(0)
  const left = await ok<Project>(human.get(`/api/projects/${other.id}`))
  expect(left.repos.map((r) => r.name).sort()).toEqual([mine, 'repo'].sort())
})

test('the old Repositories address lands on Home', async ({ page }) => {
  await page.goto('/repositories')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()
})

test('a folder that is not a checkout is refused under its path, with what to choose instead', async ({
  page,
  project,
  human,
}) => {
  await page.goto(`/projects/${project.id}/repositories`)
  await page.getByRole('button', { name: 'Add repository' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add repository' })
  const path = dialog.getByLabel('Repository path', { exact: true })
  await path.fill('/')
  await dialog.getByLabel('Name').fill('kept')
  await dialog.getByRole('button', { name: 'Add repository' }).click()

  const refused = dialog.getByRole('alert')
  await expect(refused).toContainText('/ is not a git checkout')
  await expect(refused).toContainText('.git folder inside')
  await expect(path).toHaveAttribute('aria-invalid', 'true')
  await expect(path).toHaveAccessibleDescription(/is not a git checkout/)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  // What was typed stays, and changing the path takes the refusal away.
  await expect(dialog.getByLabel('Name')).toHaveValue('kept')
  await path.fill(e2eEnv().repoPath)
  await expect(refused).toHaveCount(0)
  await expect(path).not.toHaveAttribute('aria-invalid')

  await dialog.getByRole('button', { name: 'Add repository' }).click()
  await expect(dialog).toBeHidden()
  const { repos } = await ok<Project>(human.get(`/api/projects/${project.id}`))
  expect(repos.map((r) => r.name).sort()).toEqual(['kept', 'repo'])
})

test('a second repository of the same name is refused, added or renamed, and the first stays', async ({
  page,
  project,
  human,
}) => {
  await page.goto(`/projects/${project.id}/repositories`)
  const names = async () =>
    (await ok<Project>(human.get(`/api/projects/${project.id}`))).repos.map((r) => r.name).sort()
  await page.getByRole('button', { name: 'Add repository' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Repository path', { exact: true }).fill(e2eEnv().repoPath)
  await dialog.getByLabel('Name').fill('Repo')
  await dialog.getByRole('button', { name: 'Add repository' }).click()
  // It is not about the path: said above the buttons, and the path is not marked.
  await expect(dialog.getByRole('alert')).toContainText('already has a repo named repo')
  await expect(dialog.getByLabel('Repository path', { exact: true })).not.toHaveAttribute('aria-invalid')
  expect(await names()).toEqual(['repo'])
  await dialog.getByLabel('Name').fill('second')
  await dialog.getByRole('button', { name: 'Add repository' }).click()
  await expect(dialog).toBeHidden()

  await card(page, 'second').click()
  await dialog.getByLabel('Name').fill('repo')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('alert')).toContainText('already has a repo named repo')
  expect(await names()).toEqual(['repo', 'second'])
})

test('a repository with no GitHub shows its path once, and whole', async ({ page, project }) => {
  const { repoPath } = project.repos[0]!
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto(`/projects/${project.id}/repositories`)
  const card = page.getByRole('button', { name: new RegExp(repoPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
  await expect(card).toBeVisible()
  expect((await card.innerText()).split(repoPath)).toHaveLength(2)
  const cut = await card.evaluate((el) =>
    [el, ...el.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth && e.clientWidth > 0),
  )
  expect(cut, 'some of the card is cut').toBe(false)
})
