import type { Page, Route } from '@playwright/test'

import type { ProjectAgent, TicketFull } from '#/lib/api'

import { expect, ok, test } from './fixtures'

/*
 * A page never makes anyone wait for the board to see what they just did, never shows the old value again while it
 * reads the new one, and never takes away what is typed meanwhile.
 */

/** Holds what `method` sends to `url` until `release`, so a test sees the page while the board has not answered. */
async function hold(page: Page, method: string, url: string | RegExp) {
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  const wait = async (route: Route) => {
    if (route.request().method() === method) await held
    await route.fallback()
  }
  await page.route(url, wait)
  return release
}

const refuse = (page: Page, method: string, url: string | RegExp, error: string) =>
  page.route(url, (route) =>
    route.request().method() === method ? route.fulfill({ status: 500, json: { error } }) : route.fallback(),
  )

test('tasks typed one after another are each kept whole, and in the list before the board has answered', async ({
  page,
  project,
  human,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: { title: 'Gift wrap', tasks: ['Choose the shop'], defaultPhases: false },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Tasks' })
  const field = card.getByPlaceholder(/^Add a phase/)
  const release = await hold(page, 'POST', `**/api/tickets/${t.id}/tasks`)
  await field.click()
  for (const text of ['Pick the paper', 'Price the ribbon', 'Print the card']) {
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  await expect(field).toHaveValue('')
  const names = ['Choose the shop', 'Pick the paper', 'Price the ribbon', 'Print the card']
  await expect(card.getByRole('listitem')).toHaveText(names)
  await expect(card).toContainText('0/4')
  // A row does not move or change its height as its answer comes.
  const height = async () => (await card.boundingBox())!.height
  const before = await height()
  release()
  await expect(card.locator('[aria-busy]')).toHaveCount(0)
  await expect(card.getByRole('listitem')).toHaveText(names)
  expect(await height()).toBe(before)
  const read = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  expect(read.tasks.map((task) => task.text)).toEqual(names)

  await refuse(page, 'POST', `**/api/tickets/${t.id}/tasks`, 'the disk is full')
  await field.fill('Buy tape')
  await field.press('Enter')
  await expect(page.locator('[data-sonner-toast]')).toContainText('the disk is full')
  await expect(page.locator('[data-sonner-toast]')).toContainText('Buy tape')
  await expect(field).toHaveValue('Buy tape')
  await expect(card.getByRole('listitem')).toHaveText(names)
})

test('a tick, a stage and a new title show before the board has answered, and a refused one goes back', async ({
  page,
  project,
  human,
}) => {
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${project.id}/tickets`, {
      data: {
        title: 'Gift wrap',
        status: 'in_progress',
        tasks: [{ text: 'Wrap', subtasks: ['Paper', 'Ribbon'] }],
        defaultPhases: false,
      },
    }),
  )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('region', { name: 'Tasks' })
  const box = (name: string) => card.getByRole('checkbox', { name, exact: true })
  const stage = page.locator('header').getByRole('combobox').first()
  await expect(stage).toContainText('In progress')

  const release = await hold(page, 'PATCH', /\/api\/(tickets|tasks)\/\d+$/)
  await box('Paper').click()
  await expect(box('Paper')).toBeChecked()
  await expect(card).toContainText('1/3')
  // The last of its subtasks ticks the task, as the board will.
  await box('Ribbon').click()
  await expect(box('Wrap')).toBeChecked()
  await expect(card).toContainText('3/3')
  await stage.click()
  await page.getByRole('option', { name: 'Blocked', exact: true }).click()
  await expect(stage).toContainText('Blocked')
  await page.getByRole('heading', { level: 1 }).getByRole('button').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Gift wrap for an order')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Gift wrap for an order')

  release()
  await expect
    .poll(async () => {
      const now = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
      return [now.status, now.title, now.progress.done]
    })
    .toEqual(['blocked', 'Gift wrap for an order', 3])
  await expect(stage).toContainText('Blocked')
  await expect(card).toContainText('3/3')

  await refuse(page, 'PATCH', /\/api\/tasks\/\d+$/, 'the disk is full')
  await box('Paper').click()
  await expect(page.locator('[data-sonner-toast]')).toContainText('the disk is full')
  await expect(box('Paper')).toBeChecked()
  await expect(box('Wrap')).toBeChecked()
})

test('a form that was saved stays until the page has the new text: the old one is not seen again', async ({
  page,
  project,
  human,
}) => {
  await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))
  const [first] = await ok<ProjectAgent[]>(human.get(`/api/projects/${project.id}/agents`))
  await page.goto(`/projects/${project.id}/agents`)
  const old = page.getByRole('button', { name: first!.name, exact: true })
  const name = page.getByLabel('Name', { exact: true })
  await page
    .getByRole('listitem')
    .filter({ has: old })
    .getByRole('button', { name: `Edit ${first!.name}`, exact: true })
    .click()
  await name.fill('packer')
  const release = await hold(page, 'GET', `**/api/projects/${project.id}`)
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok())
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await saved
  await expect(name).toHaveValue('packer')
  await expect(old).toHaveCount(0)
  release()
  await expect(page.getByText('packer', { exact: true })).toBeVisible()
  await expect(name).toHaveCount(0)
  await expect(old).toHaveCount(0)
})

test('the New ticket window takes no more text once Create is on its way', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill('Pack the teapots')
  const release = await hold(page, 'POST', `**/api/projects/${project.id}/tickets`)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await page.keyboard.type(' and the cups')
  await expect(dialog.locator('form')).toHaveAttribute('inert', '')
  release()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('Pack the teapots', { exact: false }).first()).toBeVisible()
  await page.getByRole('button', { name: 'New ticket' }).click()
  const title = dialog.getByLabel('Title')
  await expect(title).toHaveValue('')

  // Refused, it is all still there, with the focus back on it.
  await refuse(page, 'POST', `**/api/projects/${project.id}/tickets`, 'the disk is full')
  await title.fill('Pack the spoons')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]')).toContainText('the disk is full')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('Pack the spoons')
})

test('a refused task is named in the message in a colour that reads, also where the system and the board differ', async ({
  page,
  project,
  api,
}) => {
  const ticket = await api.ticket({ title: 'Ask the supplier', status: 'in_progress' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'))
  await page.route(`**/api/tickets/${ticket.id}/tasks`, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { error: 'the disk is full' } })
      : route.continue(),
  )
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const field = page.getByRole('textbox', { name: 'Add a phase' })
  await field.fill('Call the supplier')
  await field.press('Enter')
  const message = page.locator('[data-sonner-toast]', { hasText: 'the disk is full' })
  const named = message.locator('[data-description]')
  await expect(named).toHaveText('Call the supplier')
  const light = (of: typeof message, what: 'color' | 'backgroundColor') =>
    of.evaluate((el, key) => {
      const [r, g, b] = getComputedStyle(el)
        [key].match(/[\d.]+/g)!
        .map(Number)
      return (r! + g! + b!) / 3
    }, what)
  expect((await light(named, 'color')) - (await light(message, 'backgroundColor'))).toBeGreaterThan(90)
})
