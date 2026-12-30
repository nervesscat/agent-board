import fs from 'node:fs'
import path from 'node:path'

import type { APIRequestContext, Page, TestInfo } from '@playwright/test'

import type { Project, TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** A project with no software kind, and the folders it lists. */
async function createMusicProject(human: APIRequestContext, name: string) {
  return ok<Project>(human.post('/api/projects', { data: { name, kinds: ['music'] } }))
}

/** A project with a software kind (the default), and nothing else of its own. */
async function createSoftwareProject(human: APIRequestContext, name: string) {
  return ok<Project>(human.post('/api/projects', { data: { name } }))
}

/** The project's Folders page, opened from its sidebar the way the human opens it. */
async function openFolders(page: Page, projectId: number) {
  await page.goto(`/projects/${projectId}`)
  await page.locator('aside nav').getByRole('link', { name: 'Folders', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/folders$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Folders' })).toBeVisible()
}

/** A real folder on this machine, under the test's output folder, for the test to point at. */
function folderOn(testInfo: TestInfo, name: string) {
  const dir = testInfo.outputPath(name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

test('the human adds, changes and removes the folders of a project with no software kind', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Studio folders')
  const first = folderOn(testInfo, 'masters')
  const moved = folderOn(testInfo, 'final')
  const folders = async () => (await ok<Project>(human.get(`/api/projects/${music.id}`))).folders

  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })
  await expect(section.getByText('No folders yet')).toBeVisible()

  // Added with a name and an absolute path.
  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill('Masters')
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(first)
  await section.getByRole('button', { name: 'Add folder' }).click()
  const row = section.getByRole('listitem', { name: 'Masters' })
  await expect(row).toContainText(first)
  expect((await folders()).map((f) => [f.name, f.path])).toEqual([['Masters', first]])

  // Changed: renamed and moved to another folder, and the list shows it after a reload.
  await section.getByRole('button', { name: 'Edit Masters' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill('Final masters')
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(moved)
  await section.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Saved' }).first()).toBeVisible()
  await page.reload()
  await expect(section.getByRole('listitem', { name: 'Final masters' })).toContainText(moved)
  expect((await folders()).map((f) => [f.name, f.path])).toEqual([['Final masters', moved]])

  // A path that is not a folder is refused, and the list stays as it was.
  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill('Relative')
  await section.getByRole('textbox', { name: 'Absolute path' }).fill('music/relative')
  await section.getByRole('button', { name: 'Add folder' }).click()
  // Said in the form, under its fields, and gone once the path is changed.
  await expect(section.getByRole('alert')).toContainText('absolute path')
  await section.getByRole('button', { name: 'Cancel' }).click()
  // What was typed is not lost to a press: it asks.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  expect(await folders()).toHaveLength(1)

  // Removed: it leaves the list and the project stays.
  await section.getByRole('button', { name: 'Remove Final masters' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(section.getByRole('listitem', { name: 'Final masters' })).toHaveCount(0)
  await expect(section.getByText('No folders yet')).toBeVisible()
  expect(await folders()).toEqual([])
  expect((await ok<Project>(human.get(`/api/projects/${music.id}`))).name).toBe('Studio folders')
})

test('with no folder yet, the page says where the agents keep the files, and copies the path', async ({
  page,
  context,
  human,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const project = await ok<{ id: number; workFolder: string }>(
    human.post('/api/projects', { data: { name: `Cover ${Date.now()}`, kinds: ['art'] } }),
  ).then((p) => ok<{ id: number; workFolder: string }>(human.get(`/api/projects/${p.id}`)))
  expect(fs.existsSync(project.workFolder)).toBe(true)
  await page.goto(`/projects/${project.id}/folders`)
  const folders = page.getByRole('region', { name: 'Folders' })
  await expect(folders).toContainText('No folders yet')
  await expect(folders.getByText(project.workFolder, { exact: true })).toBeVisible()
  await folders.getByRole('button', { name: 'Copy the path' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(project.workFolder)
  await human.delete(`/api/projects/${project.id}`)
})

test('Settings no longer has a Folders section for a project with no software kind', async ({
  page,
  human,
}) => {
  const music = await createMusicProject(human, 'Settings without folders')
  await page.goto(`/projects/${music.id}/settings`)
  await expect(page.getByRole('region', { name: 'Default phases' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Folders' })).toHaveCount(0)
})

test('a project with no software kind lists Folders in its sidebar where Repositories is, and no Repositories', async ({
  page,
  human,
}) => {
  const music = await createMusicProject(human, 'Sidebar folders')
  await page.goto(`/projects/${music.id}`)
  await expect(page.locator('aside nav').getByRole('link')).toHaveText([
    'Overview',
    'Ongoing tracks',
    'Roadmap',
    'Gallery',
    'Team',
    'Workflow',
    'Daily',
    'Folders',
    'Instructions',
  ])
})

test('a software project lists Repositories and no Folders in its sidebar, and its Folders page points to Repositories', async ({
  page,
  human,
}) => {
  const software = await createSoftwareProject(human, 'Software sidebar')
  await page.goto(`/projects/${software.id}`)
  const menu = page.locator('aside nav').getByRole('link')
  await expect(menu).toHaveText([
    'Overview',
    'PR queue',
    'Ongoing features',
    'Roadmap',
    'Previews',
    'Gallery',
    'Team',
    'Workflow',
    'Daily',
    'Cleanup',
    'Repositories',
    'Instructions',
  ])
  await expect(page.locator('aside nav').getByRole('link', { name: 'Folders', exact: true })).toHaveCount(0)

  // The page still opens by its address (a hidden page does), and offers no folder list: the repositories instead.
  await page.goto(`/projects/${software.id}/folders`)
  await expect(page.getByRole('heading', { level: 1, name: 'Folders' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Folders' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add folder' })).toHaveCount(0)
  // The sidebar has a Repositories link too: the pointer is the button-styled one on the page.
  await expect(
    page.getByRole('link', { name: 'Repositories', exact: true }).and(page.locator('[data-slot="button"]')),
  ).toHaveAttribute('href', `/projects/${software.id}/repositories`)
})

test('a long unbroken folder name wraps in its row and does not widen the page at 390 px', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Narrow folders')
  const name = 'N'.repeat(80)
  await ok(
    human.post(`/api/projects/${music.id}/folders`, { data: { name, path: folderOn(testInfo, 'narrow') } }),
  )

  await page.setViewportSize({ width: 390, height: 844 })
  // At phone width the sidebar is a picker, so the page is opened by its address.
  await page.goto(`/projects/${music.id}/folders`)
  const row = page.getByRole('region', { name: 'Folders' }).getByRole('listitem', { name })
  await expect(row).toBeVisible()

  // The page does not scroll sideways, and the name stops before the Edit button.
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(widths.scroll).toBeLessThanOrEqual(widths.client)
  const nameBox = await row.getByText(name, { exact: true }).boundingBox()
  const editBox = await row.getByRole('button', { name: `Edit ${name}` }).boundingBox()
  expect(nameBox && editBox && nameBox.x + nameBox.width).toBeLessThanOrEqual(editBox!.x)
})

test('Add folder opens its form with the name field focused, for the keyboard', async ({ page, human }) => {
  const music = await createMusicProject(human, 'Keyboard folders')
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })
  await section.getByRole('button', { name: 'Add folder' }).focus()
  await page.keyboard.press('Enter')
  await expect(section.getByRole('textbox', { name: 'Name' })).toBeFocused()
})

test('the Add and Edit folder forms show Browse beside the path field, and a chosen folder fills the path', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browse beside the path')
  const masters = folderOn(testInfo, 'masters')
  const drafts = folderOn(testInfo, 'drafts')
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })

  // Add: Browse sits in the same row as the path field.
  await section.getByRole('button', { name: 'Add folder' }).click()
  const field = section.getByRole('textbox', { name: 'Absolute path' })
  const browse = section.getByRole('button', { name: 'Browse…' })
  await expect(browse).toBeVisible()
  const [fieldBox, browseBox] = [await field.boundingBox(), await browse.boundingBox()]
  expect(Math.abs((fieldBox?.y ?? 0) - (browseBox?.y ?? 0))).toBeLessThan(12)
  await field.fill(masters)
  await section.getByRole('button', { name: 'Cancel' }).click()
  // What was typed is not lost to a press: it asks.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()

  // Edit: the same button; the picker opens at the folder the field names, and a chosen folder fills it.
  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill('Masters')
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(masters)
  await section.getByRole('button', { name: 'Add folder' }).click()
  await expect(section.getByRole('listitem', { name: 'Masters' })).toContainText(masters)
  await section.getByRole('button', { name: 'Edit Masters' }).click()
  await section.getByRole('button', { name: 'Browse…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose a folder' })
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(masters)
  await dialog.getByRole('button', { name: 'Up one folder' }).click()
  await dialog.getByRole('button', { name: 'drafts', exact: true }).click()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(section.getByRole('textbox', { name: 'Absolute path' })).toHaveValue(drafts)
  await expect(section.getByRole('textbox', { name: 'Name' })).toHaveValue('Masters')
})

test('a ticket of a project with no software kind names its folder from its page, and the agent reads it', async ({
  page,
  human,
  agent,
}, testInfo) => {
  const music = await createMusicProject(human, 'Picked folders')
  const beta = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/folders`, {
      data: { name: 'Beta', path: folderOn(testInfo, 'beta') },
    }),
  )
  const t = await ok<TicketFull>(
    human.post(`/api/projects/${music.id}/tickets`, {
      data: { title: 'Mix the album', defaultPhases: false },
    }),
  )
  const read = () => ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  expect((await read()).folderId).toBeNull()

  await page.goto(`/projects/${music.id}/features/${t.id}`)
  await page.getByLabel('Folder', { exact: true }).click()
  await page.getByRole('option', { name: 'Beta' }).click()
  await expect.poll(async () => (await read()).folderId).toBe(beta.id)

  // What get_ticket answers to the agent shows the folder it works in.
  const answer = await ok<{ result: { content: { text: string }[] } }>(
    agent.post('/api/mcp', {
      headers: { accept: 'application/json, text/event-stream' },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_ticket', arguments: { ticketId: t.id } },
      },
    }),
  )
  expect(JSON.parse(answer.result.content[0]!.text).folder).toMatchObject({ id: beta.id, name: 'Beta' })

  await page.getByLabel('Folder', { exact: true }).click()
  await page.getByRole('option', { name: 'No folder' }).click()
  await expect.poll(async () => (await read()).folderId).toBeNull()
})

test('a folder name is up to 80 characters as the server counts them: 80 emoji are saved, 81 are refused', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Emoji folders')
  const folders = async () => (await ok<Project>(human.get(`/api/projects/${music.id}`))).folders
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })

  const eighty = '\u{1F3B5}'.repeat(80)
  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill(eighty)
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(folderOn(testInfo, 'emoji-80'))
  await section.getByRole('button', { name: 'Add folder' }).click()
  await expect(section.getByRole('listitem', { name: eighty })).toBeVisible()
  expect((await folders()).map((f) => f.name)).toEqual([eighty])

  // One more code point is over the limit: the form is not cut short, and the server's own message shows.
  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('textbox', { name: 'Name' }).fill(`${eighty}\u{1F3B5}`)
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(folderOn(testInfo, 'emoji-81'))
  await section.getByRole('button', { name: 'Add folder' }).click()
  await expect(
    section.getByRole('alert').filter({ hasText: 'give the folder a name: 1 to 80 characters' }),
  ).toBeVisible()
  await section.getByRole('button', { name: 'Cancel' }).click()
  // What was typed is not lost to a press: it asks.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  expect(await folders()).toHaveLength(1)
})

test('a project that cannot be read says so on its Folders page, instead of an empty page', async ({
  page,
  human,
}) => {
  const music = await createMusicProject(human, 'Unreadable folders')
  await page.route(`**/api/projects/${music.id}`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, json: { error: 'the project could not be read' } })
      : route.fallback(),
  )
  await page.goto(`/projects/${music.id}/folders`)
  await expect(page.getByRole('heading', { level: 1, name: 'Folders' })).toBeVisible()
  await expect(page.getByText('the project could not be read')).toBeVisible()
})

test('after the add form closes, by Cancel or by a saved folder, keyboard focus returns to Add folder', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Focus folders')
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })
  const addButton = section.getByRole('button', { name: 'Add folder' })

  // Tab from the top of the page until Add folder has focus, then open the form with Enter.
  for (let i = 0; i < 80 && !(await addButton.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(addButton).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section.getByRole('textbox', { name: 'Name' })).toBeFocused()

  // Cancel, reached by Tab from the form, closes it and gives focus back to Add folder.
  const cancel = section.getByRole('button', { name: 'Cancel' })
  for (let i = 0; i < 10 && !(await cancel.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  await expect(addButton).toBeFocused()

  // A saved folder closes the form the same way.
  await page.keyboard.press('Enter')
  await section.getByRole('textbox', { name: 'Name' }).fill('Focused')
  await section.getByRole('textbox', { name: 'Absolute path' }).fill(folderOn(testInfo, 'focused'))
  await section.getByRole('textbox', { name: 'Absolute path' }).press('Enter')
  await expect(section.getByRole('listitem', { name: 'Focused' })).toBeVisible()
  await expect(addButton).toBeFocused()
})

test('after the edit form closes, by Cancel or by a saved change, keyboard focus returns to that folder Edit button', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Focus edit folders')
  const masters = folderOn(testInfo, 'masters')
  await ok(human.post(`/api/projects/${music.id}/folders`, { data: { name: 'Masters', path: masters } }))
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })
  const editButton = section.getByRole('button', { name: 'Edit Masters' })

  // Tab from the top of the page until the Edit button of Masters has focus, then open the form with Enter.
  for (let i = 0; i < 80 && !(await editButton.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(editButton).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section.getByRole('textbox', { name: 'Name' })).toBeFocused()

  // Cancel, reached by Tab from the form, closes it and gives focus back to the Edit button of Masters.
  const cancel = section.getByRole('button', { name: 'Cancel' })
  for (let i = 0; i < 10 && !(await cancel.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(section.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  await expect(editButton).toBeFocused()

  // A saved change closes the form the same way: the focus lands on the same folder's Edit button.
  await page.keyboard.press('Enter')
  await section.getByRole('textbox', { name: 'Name' }).fill('Renamed')
  await section.getByRole('textbox', { name: 'Name' }).press('Enter')
  await expect(section.getByRole('listitem', { name: 'Renamed' })).toBeVisible()
  await expect(section.getByRole('button', { name: 'Edit Renamed' })).toBeFocused()
})

test('a folder whose name ends in a space is picked in the browser and saved with its exact path', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Trailing space folder')
  const root = folderOn(testInfo, 'library')
  const spaced = path.join(root, 'trail-space ')
  fs.mkdirSync(spaced, { recursive: true })
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })

  await section.getByRole('button', { name: 'Add folder' }).click()
  await section.getByRole('button', { name: 'Browse…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose a folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(root)
  await address.press('Enter')
  await dialog.getByRole('button', { name: 'trail-space', exact: true }).click()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(section.getByRole('textbox', { name: 'Absolute path' })).toHaveValue(spaced)
  await section.getByRole('textbox', { name: 'Name' }).fill('Trail')
  await section.getByRole('button', { name: 'Add folder' }).click()

  await expect(section.getByRole('listitem', { name: 'Trail' })).toBeVisible()
  const saved = (await ok<Project>(human.get(`/api/projects/${music.id}`))).folders
  expect(saved.map((f) => f.path)).toEqual([spaced])
})

test('a folder removed by keyboard, with its confirmation, leaves the focus on Add folder', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Focus removed folder')
  const masters = folderOn(testInfo, 'masters')
  await ok(human.post(`/api/projects/${music.id}/folders`, { data: { name: 'Masters', path: masters } }))
  await openFolders(page, music.id)
  const section = page.getByRole('region', { name: 'Folders' })
  const addButton = section.getByRole('button', { name: 'Add folder' })
  const deleteButton = section.getByRole('button', { name: 'Remove Masters' })

  // Tab from the top of the page until the Remove button of Masters has focus, then open its confirmation with Enter.
  for (let i = 0; i < 80 && !(await deleteButton.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(deleteButton).toBeFocused()
  await page.keyboard.press('Enter')
  // Tab inside the confirmation until its Remove button has focus, then confirm with Enter.
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true })
  for (let i = 0; i < 10 && !(await confirm.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(section.getByRole('listitem', { name: 'Masters' })).toHaveCount(0)
  await expect(addButton).toBeFocused()
})
