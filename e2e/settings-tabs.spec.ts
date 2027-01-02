import type { Page } from '@playwright/test'

import { AGENT } from './env'
import { expect, ok, seedProject, test } from './fixtures'

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Settings' })
const tab = (page: Page, name: string | RegExp) =>
  tabs(page).getByRole('tab', { name, exact: typeof name === 'string' })
const region = (page: Page, name: string) => page.getByRole('region', { name })
const projectTab = (page: Page, name: string) => tab(page, `This project: ${name}`)
/** The project the browser remembers is written after the page mounts: wait for it before leaving. */
const remembered = (page: Page, id: number) =>
  expect.poll(() => page.evaluate(() => localStorage.getItem('current-project'))).toBe(String(id))
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const BOARD_IDS = ['default-agent', 'theme', 'language', 'previews']
const PROJECT_IDS = [
  'kinds',
  'default-phases',
  'tag-suggestions',
  'stalled-tickets',
  'waiting-too-long',
  'notifications',
  'stages',
  'runs',
  'resume',
  'layout',
]

test('the Board tab is the default; there is no project tab until a project is current', async ({
  page,
  project,
}) => {
  // A fresh browser remembers no project.
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toHaveCount(1)
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, /This project/)).toHaveCount(0)
  for (const id of BOARD_IDS) await expect(page.locator(`#${id}`)).toHaveCount(1)
  for (const id of PROJECT_IDS) await expect(page.locator(`#${id}`)).toHaveCount(0)

  // Once the browser has been in a project, its tab is there.
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toHaveCount(1)
})

test('a tab click writes the tab to the address without a reload, and a reload keeps it', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
  await page.evaluate(() => Object.assign(window, { stillHere: true }))

  await projectTab(page, project.name).click()
  await expect(page).toHaveURL(new RegExp(`/settings\\?tab=project&project=${project.id}$`))
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  for (const id of PROJECT_IDS) await expect(page.locator(`#${id}`)).toHaveCount(1)
  for (const id of BOARD_IDS) await expect(page.locator(`#${id}`)).toHaveCount(0)
  expect(await page.evaluate(() => 'stillHere' in window)).toBe(true)

  await page.reload()
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  await expect(region(page, 'Stages')).toBeVisible()

  await tab(page, 'Board').click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.locator('#theme')).toBeVisible()
  await page.reload()
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')

  // Back and forward move between the tabs visited.
  await page.goBack()
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
})

test('the arrow keys switch tabs', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  await tab(page, 'Board').focus()
  await page.keyboard.press('ArrowRight')
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
})

test('a project address that spells its id 1.0 opens that project', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}.0`)
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
})

test('the project tab without a usable project falls back to the Board tab', async ({ page, project }) => {
  await page.goto('/settings?tab=project')
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(page).not.toHaveURL(/tab=project/)
  await expect(page.locator('#theme')).toBeVisible()

  await page.goto(`/projects/${project.id}`)
  await remembered(page, project.id)
  await page.goto('/settings?tab=project&project=999999')
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(page).not.toHaveURL(/project=/)
  await expect(page.locator('#theme')).toBeVisible()

  await page.goto('/settings?tab=nonsense')
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#theme')).toBeVisible()
})

test('an address naming a project that is gone lands on the Board tab, even with a project section', async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, `Other ${project.name}`)
  // The browser's remembered project is the second one.
  await page.goto(`/settings?tab=project&project=${other.id}`)
  await expect(projectTab(page, other.name)).toHaveAttribute('aria-selected', 'true')
  await remembered(page, other.id)
  // One that was there and is not any more: a made-up number may be another test's project by now.
  const gone = await seedProject(human, `Gone ${project.name}`)
  await ok(human.delete(`/api/projects/${gone.id}`))
  for (const address of [
    `/projects/${gone.id}/settings#stages`,
    `/settings?tab=project&project=${gone.id}#stages`,
  ]) {
    await page.goto(address)
    await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(/\/settings$/)
    await expect(page.locator('#theme')).toBeVisible()
    for (const id of PROJECT_IDS) await expect(page.locator(`#${id}`)).toHaveCount(0)
  }
})

test('an old project settings address opens the project tab, keeping its section', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/settings#stages`)
  await expect(page).toHaveURL(new RegExp(`/settings\\?tab=project&project=${project.id}#stages$`))
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  await expect(region(page, 'Stages')).toBeInViewport()
})

test('a section of the other tab in the address opens the tab that has it', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}`)
  await remembered(page, project.id)
  await page.goto('/settings#stages')
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  await expect(region(page, 'Stages')).toBeInViewport()

  await page.goto(`/settings?tab=project&project=${project.id}#theme`)
  await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#theme')).toBeInViewport()

  // With no project, a project section's address stays on the Board tab.
  const fresh = await page.context().browser()!.newContext()
  const bare = await fresh.newPage()
  await bare.goto(`${new URL(page.url()).origin}/settings#stages`)
  await expect(tab(bare, 'Board')).toHaveAttribute('aria-selected', 'true')
  await fresh.close()
})

test("the top bar's Settings opens the project tab; the sidebar has no Settings", async ({
  page,
  project,
  human,
}) => {
  const other = await seedProject(human, `Other ${project.name}`)
  for (const p of [project, other]) {
    await page.goto(`/projects/${p.id}`)
    // The project's sidebar has no Settings entry: the top bar's opens the page, and the tab is the project's.
    await expect(page.locator('aside nav').getByRole('link', { name: 'Settings', exact: true })).toHaveCount(
      0,
    )
    await remembered(page, p.id)
    await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
    await projectTab(page, p.name).click()
    await expect(page).toHaveURL(new RegExp(`/settings\\?tab=project&project=${p.id}$`))
    await expect(projectTab(page, p.name)).toHaveAttribute('aria-selected', 'true')
    await expect(region(page, 'Stages')).toBeVisible()
  }

  // The project switcher on the project tab goes to the other project's.
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: new RegExp(`^${escaped(project.name)}`) }).click()
  await expect(page).toHaveURL(new RegExp(`/settings\\?tab=project&project=${project.id}$`))
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
})

test('an agent sees no human-only section on the Board tab', async ({ browser, baseURL, project }) => {
  const context = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { 'X-Test-Actor': `agent:${AGENT}` },
  })
  const page = await context.newPage()
  await page.goto(`/settings?tab=project&project=${project.id}`)
  await expect(region(page, 'Stages')).toBeVisible()
  await tab(page, 'Board').click()
  for (const id of BOARD_IDS) await expect(page.locator(`#${id}`)).toBeVisible()
  for (const id of ['updates', 'agent-roles', 'tailnet', 'reports', 'devices'])
    await expect(page.locator(`#${id}`)).toHaveCount(0)
  await context.close()
})

test('a fresh load of a section link hydrates cleanly, with or without a remembered project', async ({
  browser,
  baseURL,
  project,
}) => {
  for (const remembered of [false, true]) {
    for (const [hash, open] of [
      ['stages', 'Stages'],
      ['theme', null],
    ] as const) {
      const context = await browser.newContext({ baseURL })
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
      if (remembered) {
        await page.goto(`/settings?tab=project&project=${project.id}`)
        await expect(region(page, 'Stages')).toBeVisible()
      }
      errors.length = 0
      await page.goto(`/settings#${hash}`)
      if (open && !remembered) {
        // No project is current: the section's tab is not there, the Board tab shows.
        await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
        await expect(tab(page, /This project/)).toHaveCount(0)
      } else if (open) {
        await expect(region(page, open)).toBeVisible()
        await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
      } else {
        await expect(page.locator('#theme')).toBeVisible()
        await expect(tab(page, 'Board')).toHaveAttribute('aria-selected', 'true')
      }
      expect(errors, `#${hash}, remembered ${remembered}`).toEqual([])
      await context.close()
    }
  }
})

test('a project made from the switcher on the project tab becomes its tab', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  await expect(projectTab(page, project.name)).toHaveAttribute('aria-selected', 'true')
  const urls: string[] = []
  page.on('framenavigated', (f) => f === page.mainFrame() && urls.push(f.url()))
  const name = `Made ${project.name}`
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: /New project/ }).click()
  await page.getByLabel('Name', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(projectTab(page, name)).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/\/settings\?tab=project&project=\d+$/)
  expect(new URL(page.url()).searchParams.get('project')).not.toBe(String(project.id))
  expect(urls.filter((u) => /\/settings(#.*)?$/.test(u))).toEqual([])
})

test('a project list that fails to load leaves the address as it is', async ({ page, project }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let attempts = 0
  await page.route('**/api/projects', (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    attempts++
    // A failure the board answers with. One that gets no answer is asked again until it gets one.
    return route.fulfill({ status: 500, json: { error: 'the list could not be read' } })
  })
  const address = `/settings?tab=project&project=${project.id}#stages`
  await page.goto(address)
  await expect(tab(page, 'Board')).toBeVisible()
  // Past the query's retry, so the failure is what the page has to go by: the list was asked for twice,
  // and the page has painted since.
  await expect.poll(() => attempts).toBeGreaterThanOrEqual(2)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(page.locator('#theme')).toBeVisible()
  expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe(address)
  expect(errors).toEqual([])
})

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 800 },
]) {
  test(`the project tab shows its whole label at ${size.width}px, and a long name stays inside the page`, async ({
    page,
    human,
  }) => {
    await page.setViewportSize(size)
    const project = await seedProject(human, `Shorty ${size.width}`)
    await page.goto(`/settings?tab=project&project=${project.id}`)
    const trigger = projectTab(page, project.name)
    await expect(trigger).toBeVisible()
    const short = await trigger.evaluate((el) => {
      const name = el.querySelector('span')!
      const box = el.getBoundingClientRect()
      return {
        nameFits: name.scrollWidth <= name.clientWidth,
        triggerFits: el.scrollWidth <= el.clientWidth,
        right: box.right,
        left: box.left,
      }
    })
    expect(short.nameFits).toBe(true)
    expect(short.triggerFits).toBe(true)
    expect(short.left).toBeGreaterThanOrEqual(0)
    expect(short.right).toBeLessThanOrEqual(size.width)

    const long = await seedProject(human, `Long ${'very-long-project-name '.repeat(4)}`.trim())
    await page.goto(`/settings?tab=project&project=${long.id}`)
    await expect(projectTab(page, long.name)).toBeVisible()
    const widths = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }))
    expect(widths.page).toBeLessThanOrEqual(widths.view)
    const box = await projectTab(page, long.name).boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width)
  })
}

test('the list of a tab’s sections goes straight to one, says which is being read, and is a picker on a phone', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const list = page.getByRole('navigation', { name: 'On this page' })
  const headings = page.getByRole('main').getByRole('heading', { level: 2 })
  await expect(page.getByRole('heading', { level: 2, name: 'Layout' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Stages' })).toBeVisible()
  // Every section of the page and no other, in its order.
  await expect(list.getByRole('link')).toHaveText(await headings.allInnerTexts())
  await expect(list.locator('[aria-current]')).toHaveText('What the project is for')
  await list.getByRole('link', { name: 'Layout' }).click()
  await expect(page).toHaveURL(new RegExp(`tab=project&project=${project.id}#layout$`))
  await expect(page.getByRole('heading', { level: 2, name: 'Layout' })).toBeInViewport()
  await expect(list.locator('[aria-current]')).toHaveText('Layout')
  // Scrolled away, the same link goes back to it.
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(list.locator('[aria-current]')).toHaveText('What the project is for')
  await list.getByRole('link', { name: 'Layout' }).click()
  await expect(page.getByRole('heading', { level: 2, name: 'Layout' })).toBeInViewport()

  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/settings')
  await expect(list).toBeHidden()
  await page.getByRole('combobox', { name: 'On this page' }).click()
  await page.getByRole('option', { name: 'Language' }).click()
  await expect(page).toHaveURL(/\/settings#language$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Language' })).toBeInViewport()
})

test('a link to a section lands on it when a section above it gets its content late, and leaves the reader alone after that', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  // Updates, above the section the link names, is long and comes after the page has landed.
  let answer = () => {}
  const late = new Promise<void>((resolve) => (answer = resolve))
  await page.route(/\/api\/updates$/, async (route) => {
    await late
    await route.fulfill({
      json: {
        mode: 'desktop',
        installed: '0.2.9',
        packageType: 'deb',
        canInstall: true,
        status: 'available',
        newest: {
          version: '0.3.0',
          notes: 'New',
          notesMarkdown: 'New',
          date: null,
          download: 'https://example.test/d',
        },
        progress: null,
        error: null,
        checkFailed: false,
        manual: null,
        checkedAt: new Date().toISOString(),
        settings: { autoCheck: true, prereleases: false },
      },
    })
  })
  await page.addInitScript(() => localStorage.setItem('update-card', '{"seen":"0.3.0"}'))
  await page.goto('/settings#tailnet')
  const target = page.locator('#tailnet')
  const top = () => target.evaluate((el) => Math.round(el.getBoundingClientRect().top))
  await expect(target).toHaveAttribute('data-revealed')
  // Past the moment a landing is held for when nothing is loading.
  await page.waitForTimeout(2_500)
  answer()
  await expect(page.getByTestId('updates-newest')).toContainText('0.3.0')
  await expect.poll(top).toBeLessThan(80)
  // The reader's own scroll is not taken back.
  await page.mouse.wheel(0, -300)
  await expect.poll(top).toBeGreaterThan(200)
  await page.waitForTimeout(500)
  expect(await top()).toBeGreaterThan(200)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the settings keep their place while the list of them over the page comes', async ({
    page,
    project,
  }) => {
    await page.addInitScript(() => {
      const tops = new Set<number>()
      Object.assign(window, { tops })
      const look = () => {
        const tabs = document.querySelector('main [role="tablist"]')
        const first = document.querySelector('main [role="tabpanel"] h2')
        if (tabs && first)
          tops.add(Math.round(first.getBoundingClientRect().top - tabs.getBoundingClientRect().top))
        requestAnimationFrame(look)
      }
      look()
    })
    await page.goto(`/settings?tab=project&project=${project.id}`)
    await expect(page.getByRole('combobox', { name: 'On this page' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Tag suggestions' })).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { tops: Set<number> }).tops.size)).toBe(1)
  })
})
