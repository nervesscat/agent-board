import type { Page } from '@playwright/test'

import type { ProjectAgent, ProjectNote } from '#/lib/api'

import { canvasOf, png } from './files'
import { expect, ok, section, test } from './fixtures'

/*
 * Every form that holds a text asks before that text is thrown away: by its Cancel, by Escape, and by a link to
 * another page. One that nobody has changed closes at once.
 */

const question = (page: Page) => page.getByRole('alertdialog')
const keepEditing = (page: Page) => question(page).getByRole('button', { name: 'Keep editing' }).click()
const discard = (page: Page) => question(page).getByRole('button', { name: 'Discard' }).click()
const roadmap = (page: Page) => page.getByRole('link', { name: 'Roadmap', exact: true }).first()

test('an agent of the team being written is not lost to Cancel or to another page; an unchanged one asks nothing', async ({
  page,
  project,
  human,
}) => {
  await ok(human.post(`/api/projects/${project.id}/agents/defaults`, { data: {} }))
  const [first] = await ok<ProjectAgent[]>(human.get(`/api/projects/${project.id}/agents`))
  await page.goto(`/projects/${project.id}/agents`)
  // Its instructions are a long text with lists and code: opening them in the editor is no change.
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `Remove ${first!.name}`, exact: true }) })
  await card.getByRole('button', { name: `Edit ${first!.name}`, exact: true }).click()
  const name = page.getByLabel('Name', { exact: true })
  await expect(name).toHaveValue(first!.name)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(name).toHaveCount(0)
  await expect(question(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'New agent' }).click()
  const instructions = page.getByRole('textbox', { name: 'Instructions' })
  await name.fill('packer')
  await instructions.click()
  await page.keyboard.type('Weigh the box before you close it.')
  await roadmap(page).click()
  await expect(question(page)).toContainText('What you filled in is not saved yet.')
  await keepEditing(page)
  await expect(page).toHaveURL(/\/agents$/)
  await expect(instructions).toHaveText('Weigh the box before you close it.')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await discard(page)
  await expect(name).toHaveCount(0)
  await roadmap(page).click()
  await expect(page).toHaveURL(/\/roadmap$/)
})

test('Settings asks once, naming its changed sections, before a link or another tab drops them', async ({
  page,
  project,
}) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const phases = page.locator('#default-phases')
  const tag = page.getByPlaceholder('Add a tag')
  const back = page.getByRole('link', { name: 'Back to Overview' })
  await page.getByPlaceholder('Add a phase').fill('Release notes')
  await page.keyboard.press('Enter')
  await tag.fill('Performance')
  await back.click()
  await expect(question(page)).toContainText('Not saved yet: Default phases and Tag suggestions.')
  await keepEditing(page)
  await expect(question(page)).toHaveCount(0)
  await expect(phases.getByRole('listitem').filter({ hasText: 'Release notes' })).toBeVisible()
  await expect(tag).toHaveValue('Performance')

  // The board's own settings are another page at the same address; a section of this one is not.
  // Its tab opens as it takes the focus, so the focus goes back to the tab still open: it does not ask again.
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  await keepEditing(page)
  await expect(page.getByRole('tab', { name: /^This project/ })).toBeFocused()
  await expect(question(page)).toHaveCount(0)
  await expect(tag).toHaveValue('Performance')
  await page.getByRole('link', { name: 'Tag suggestions' }).click()
  await expect(page).toHaveURL(/#tag-suggestions$/)
  await expect(question(page)).toHaveCount(0)

  // One saved, the other put back: nothing is lost, so nothing is asked.
  await phases.getByRole('button', { name: 'Save' }).click()
  await expect(phases.getByText('Unsaved changes.')).toHaveCount(0)
  await tag.fill('')
  await page.getByRole('tab', { name: 'Board', exact: true }).click()
  const limit = page.getByLabel('Preview limit', { exact: true })
  await expect(limit).toBeVisible()
  await expect(question(page)).toHaveCount(0)

  await limit.fill('12')
  await back.click()
  await expect(question(page)).toContainText('Not saved yet: Preview limit.')
  await discard(page)
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
})

test('a report half written is open again after another page, and asks before Escape drops it', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  const card = page.getByRole('region', { name: 'Report', exact: true })
  const text = card.getByRole('textbox')
  await card.getByRole('button', { name: 'Post the report' }).click()
  await expect(text).toBeFocused()
  await page.keyboard.type('Two boxes were lost.')
  await roadmap(page).click()
  await expect(page).toHaveURL(/\/roadmap$/)
  await page.goBack()
  await expect(text).toHaveText('Two boxes were lost.')

  await text.click()
  await page.keyboard.press('Escape')
  await expect(question(page)).toContainText('What you wrote is not posted yet.')
  await keepEditing(page)
  await expect(text).toBeFocused()
  await page.keyboard.press('Escape')
  await discard(page)
  await expect(text).toHaveCount(0)
  await page.reload()
  await expect(card.getByRole('button', { name: 'Post the report' })).toBeVisible()
  await expect(text).toHaveCount(0)
})

test('the report template asks before Escape drops a change, and folding the settings keeps it', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/daily`)
  const settings = page.getByRole('region', { name: 'Report settings' })
  const fold = settings.getByRole('button', { name: /^Report settings/ })
  await fold.click()
  const template = settings.getByRole('group', { name: 'Template' })
  const text = template.getByRole('textbox')
  await template.getByRole('button', { name: 'Edit' }).click()
  await page.keyboard.press('Escape')
  await expect(text).toHaveCount(0)

  await template.getByRole('button', { name: 'Edit' }).click()
  await text.fill('## Lost boxes')
  await fold.click()
  await expect(text).toBeHidden()
  await fold.click()
  await expect(text).toHaveValue('## Lost boxes')
  await text.press('Escape')
  await expect(question(page)).toContainText('This text has unsaved changes.')
  await keepEditing(page)
  await expect(text).toBeFocused()
  await expect(text).toHaveValue('## Lost boxes')
})

test('a note being written outlives its window and a save the board refuses, and Cancel asks first', async ({
  page,
  project,
  human,
}) => {
  for (const n of [1, 2, 3, 4, 5])
    await ok(
      human.post(`/api/projects/${project.id}/notes`, { data: { label: `Note ${n}`, body: `Fact ${n}` } }),
    )
  await page.goto(`/projects/${project.id}`)
  const card = section(page, 'Notes')
  const dialog = page.getByRole('dialog')
  await card.getByRole('button', { name: /^Manage all/ }).click()
  await dialog.getByRole('button', { name: 'Edit Note 5' }).click()
  await dialog.getByLabel('Note body').fill('Ring the depot first')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // The fifth note is not among the four the card shows; being written, it is.
  const body = card.getByLabel('Note body')
  await expect(body).toHaveValue('Ring the depot first')
  await page.route('**/notes/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: 'the disk is full' } })
      : route.fallback(),
  )
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('[data-sonner-toast]')).toHaveText('the disk is full')
  await expect(body).toHaveValue('Ring the depot first')

  await card.getByRole('button', { name: 'Cancel' }).click()
  await keepEditing(page)
  await roadmap(page).click()
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await page.unroute('**/notes/*')
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(body).toHaveCount(0)
  const saved = await ok<ProjectNote[]>(human.get(`/api/projects/${project.id}/notes`))
  expect(saved.map((n) => n.body)).toContain('Ring the depot first')
})

test('a run being set up asks before Cancel drops it', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/settings`)
  const runs = page.getByRole('region', { name: 'Runs' })
  await runs.getByRole('button', { name: 'Add run' }).first().click()
  const form = runs.getByRole('form', { name: 'New run' })
  await form.getByLabel('Start', { exact: true }).fill('node server.js')
  await form.getByRole('button', { name: 'Cancel' }).click()
  await expect(question(page)).toContainText('What you filled in is not saved yet.')
  await keepEditing(page)
  await expect(form.getByLabel('Start', { exact: true })).toHaveValue('node server.js')
  await form.getByRole('button', { name: 'Cancel' }).click()
  await discard(page)
  await expect(form).toHaveCount(0)
})

test('a picture drawn on asks before Escape drops it, and a post with files before its page is left', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'The old price', status: 'in_progress' })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const form = page.locator('form', { has: page.getByRole('textbox', { name: 'New post' }) })
  const canvas = canvasOf(page)
  const pick = async () => {
    await form
      .locator('input[type=file]')
      .setInputFiles({ name: 'shop.png', mimeType: 'image/png', buffer: png(240, [200, 200, 240]) })
    await expect(canvas).toBeVisible()
  }
  // With nothing drawn on it, a picture picked by mistake goes at once.
  await pick()
  await page.keyboard.press('Escape')
  await expect(canvas).toHaveCount(0)

  await pick()
  await canvas.getByRole('button', { name: 'Box', exact: true }).click()
  const picture = canvas.getByRole('img', { name: 'Picture to annotate' })
  const box = (await picture.boundingBox())!
  await page.mouse.move(box.x + 30, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + 120, { steps: 6 })
  await page.mouse.up()
  await canvas.getByLabel('Note').fill('the old price')
  await canvas.getByRole('button', { name: 'Close' }).click()
  await expect(question(page)).toContainText('What you drew and wrote on the picture is not attached yet.')
  // The question has the keys: Delete does not reach the marks behind it.
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await expect(question(page)).toHaveCount(0)
  await expect(canvas).toContainText('the old price')
  await canvas.getByRole('button', { name: 'Attach', exact: true }).click()
  await expect(canvas).toHaveCount(0)

  await roadmap(page).click()
  await expect(question(page)).toContainText('The files you added are not sent yet.')
  await keepEditing(page)
  await expect(form.getByRole('button', { name: 'Preview shop.png' })).toBeVisible()
  await roadmap(page).click()
  await discard(page)
  await expect(page).toHaveURL(/\/roadmap$/)
})
