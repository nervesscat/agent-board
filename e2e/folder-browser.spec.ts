import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'

import type { DirListing, Project, Repo } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** A project with no software kind, whose Folders page the folder picker is opened from. */
async function createMusicProject(human: APIRequestContext, name: string) {
  return ok<Project>(human.post('/api/projects', { data: { name, kinds: ['music'] } }))
}

/** The project's Folders page, by its address (the sidebar is not shown on a phone). */
async function openFolders(page: Page, projectId: number) {
  await page.goto(`/projects/${projectId}/folders`)
  await expect(page.getByRole('heading', { level: 1, name: 'Folders' })).toBeVisible()
}

/** A real folder under the test's output folder, made with its parents. */
function folderOn(testInfo: TestInfo, name: string) {
  const dir = testInfo.outputPath(name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * A folder with the listing the tests walk: `album`, `Drafts`, `Masters` (and a hidden `.cache`) and a
 * file, which the picker never lists.
 */
function library(testInfo: TestInfo) {
  const root = folderOn(testInfo, 'library')
  for (const name of ['Masters', 'Drafts', 'album', '.cache']) fs.mkdirSync(path.join(root, name))
  fs.writeFileSync(path.join(root, 'notes.txt'), 'not a folder\n')
  return root
}

const section = (page: Page) => page.getByRole('region', { name: 'Folders' })
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose a folder' })
const entries = (dialog: Locator) => dialog.getByRole('list', { name: 'Folders' }).getByRole('button')

test('Browse opens the folder browser at the path in the field and walks it by breadcrumb, keyboard, filter and hidden folders', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser walk')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  const browse = section(page).getByRole('button', { name: 'Browse…' })
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(path.join(root, 'album'))
  await browse.click()

  // Opens at the folder the field names, with the hidden folders off.
  const dialog = picker(page)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(path.join(root, 'album'))
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'album' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(entries(dialog)).toHaveCount(0)
  await expect(dialog.getByRole('checkbox', { name: 'Show hidden folders' })).not.toBeChecked()

  // Breadcrumbs open the folder they name.
  await dialog
    .getByRole('navigation', { name: 'Current folder path' })
    .getByRole('button', { name: 'library' })
    .click()
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])

  // The hidden folders appear behind the toggle, and only then.
  await dialog.getByRole('checkbox', { name: 'Show hidden folders' }).click()
  await expect(entries(dialog)).toHaveText(['.cache', 'album', 'Drafts', 'Masters'])
  await dialog.getByRole('checkbox', { name: 'Show hidden folders' }).click()
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])

  // The filter narrows by name in any casing, and says when nothing matches.
  const filter = dialog.getByRole('searchbox', { name: 'Filter folders by name' })
  await filter.fill('MAS')
  await expect(entries(dialog)).toHaveText(['Masters'])
  await filter.fill('zzz')
  await expect(dialog.getByText('No folders match this filter.')).toBeVisible()
  await filter.fill('')

  // Keyboard: Down moves from the filter into the list, Up and Down step between folders, Enter opens the
  // highlighted one, and Escape closes and gives the focus back to Browse.
  await filter.focus()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(path.join(root, 'album'))
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(browse).toBeFocused()
})

test('New folder creates a folder in the browser, and the chosen folder fills the path and an empty name', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser create')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)

  // A name that exists is refused with the reason, and nothing is made.
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await dialog.getByRole('textbox', { name: 'New folder name' }).fill('Masters')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('A folder with that name is already here.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // Created on disk, and the browser is now inside it.
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await dialog.getByRole('textbox', { name: 'New folder name' }).fill('Finals')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(path.join(root, 'Finals'))
  expect(fs.statSync(path.join(root, 'Finals')).isDirectory()).toBe(true)

  // Chosen: the path fills the field and the empty name takes the folder's name.
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(
    path.join(root, 'Finals'),
  )
  await expect(section(page).getByRole('textbox', { name: 'Name' })).toHaveValue('Finals')
})

test('a name typed by the human stays when a folder is chosen', async ({ page, human }, testInfo) => {
  const music = await createMusicProject(human, 'Browser keeps name')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('textbox', { name: 'Name' }).fill('Final')
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await entries(dialog)
    .filter({ hasText: /^Masters$/ })
    .click()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(
    path.join(root, 'Masters'),
  )
  await expect(section(page).getByRole('textbox', { name: 'Name' })).toHaveValue('Final')
})

test('a path that does not exist, or is not a folder, is refused in the browser', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser refusals')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(path.join(root, 'no-such-folder'))
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()

  await address.fill(path.join(root, 'notes.txt'))
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText(
    'This is not a folder on this machine. Give an absolute path to a folder.',
  )
})

test('a symlink loop typed in the browser says it loops back, not that it is not a folder', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser loop')
  const root = library(testInfo)
  const loop = path.join(root, 'loop')
  fs.symlinkSync(loop, loop)
  try {
    await openFolders(page, music.id)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const dialog = picker(page)
    const address = dialog.getByRole('textbox', { name: 'Folder path' })
    await address.fill(loop)
    await address.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText('This folder is a link that loops back on itself.')
    await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
  } finally {
    fs.unlinkSync(loop)
  }
})

test('with no listing on screen, Create is disabled and the missing path says why', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser no listing')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await dialog.getByRole('textbox', { name: 'New folder name' }).fill('Ghost')
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled()

  // The path moves to a folder that is not there: the listing goes, and Create with it.
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(path.join(root, 'no-such-folder'))
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled()
  expect(fs.existsSync(path.join(root, 'no-such-folder'))).toBe(false)
})

test('a folder the board cannot read is refused with the reason, and cannot be chosen', async ({
  page,
  human,
}, testInfo) => {
  // Root reads every folder, so the refusal cannot be made for it.
  test.skip(process.getuid?.() === 0, 'running as root: every folder is readable')
  const music = await createMusicProject(human, 'Browser unreadable')
  const root = library(testInfo)
  const sealed = path.join(root, 'Masters')
  fs.chmodSync(sealed, 0o000)
  try {
    await openFolders(page, music.id)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const dialog = picker(page)
    const address = dialog.getByRole('textbox', { name: 'Folder path' })
    await address.fill(sealed)
    await address.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText("The board's user cannot read this folder.")
    await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
  } finally {
    fs.chmodSync(sealed, 0o755)
  }
})

test('a stored last folder that no longer exists opens the browser at home, without an error', async ({
  page,
  human,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('agent-board.folderPicker.last', '/no/such/folder/anywhere'),
  )
  const music = await createMusicProject(human, 'Browser last used')
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await expect(dialog.getByRole('navigation', { name: 'Current folder path' })).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).not.toHaveValue(
    '/no/such/folder/anywhere',
  )
})

test('the Repositories dialog keeps Browse in checkout mode: Choose waits for a git checkout, and the field path opens the browser', async ({
  page,
  project,
}, testInfo) => {
  const root = library(testInfo)
  const checkout = path.join(root, 'Masters')
  execFileSync('git', ['init', '-q', checkout])
  await page.goto(`/projects/${project.id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  const add = page.getByRole('dialog', { name: 'New repository' })
  await add.getByLabel('Repository path', { exact: true }).fill(root)
  await add.getByRole('button', { name: 'Browse…' }).click()

  // Opened at the folder the field names: a plain folder, so Choose waits.
  const dialog = page.getByRole('dialog', { name: 'Choose the checkout' })
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'library' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
  await expect(dialog.getByText('Not a git checkout.')).toBeVisible()

  // A checkout: Choose is enabled, and the picked path and the name fill the dialog.
  await entries(dialog)
    .filter({ hasText: /^Masters/ })
    .click()
  await expect(dialog.getByText('This folder is a git checkout.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(add.getByLabel('Repository path', { exact: true })).toHaveValue(checkout)
  await expect(add.getByLabel('Name')).toHaveValue('Masters')
})

test('a native folder dialog in the desktop app fills the field; a cancel changes nothing; a failure says so and opens the browser', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser native')
  const root = library(testInfo)
  const picked = path.join(root, 'Drafts')
  // The bridge the desktop app's preload offers: it answers with the picked folder, and records the start.
  await page.addInitScript((answer: string) => {
    const w = window as unknown as Record<string, unknown>
    w.lastStart = null
    w.agentBoardDesktop = {
      pickFolder: async (start: string) => {
        w.lastStart = start
        return answer
      },
    }
  }, picked)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  const form = section(page)
  const pathField = form.getByRole('textbox', { name: 'Absolute path' })
  await pathField.fill(root)

  // Picked: the field and the empty name fill, and the in-app browser does not open.
  await form.getByRole('button', { name: 'Browse…' }).click()
  await expect(pathField).toHaveValue(picked)
  await expect(form.getByRole('textbox', { name: 'Name' })).toHaveValue('Drafts')
  await expect(picker(page)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).lastStart)).toBe(root)

  // Cancelled: nothing changes and no message.
  await page.evaluate(() => {
    ;(
      window as unknown as { agentBoardDesktop: { pickFolder: () => Promise<null> } }
    ).agentBoardDesktop.pickFolder = async () => null
  })
  await pathField.fill(root)
  await form.getByRole('button', { name: 'Browse…' }).click()
  await expect(pathField).toHaveValue(root)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

  // Failed: a message says the system dialog failed, and the board's own browser opens.
  await page.evaluate(() => {
    ;(
      window as unknown as { agentBoardDesktop: { pickFolder: () => Promise<never> } }
    ).agentBoardDesktop.pickFolder = async () => {
      throw new Error('dialog crashed')
    }
  })
  await form.getByRole('button', { name: 'Browse…' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'could not open' })).toBeVisible()
  await expect(picker(page)).toBeVisible()
})

test('a folder with more than 1000 entries says so at the list, which keeps its height', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser long')
  const big = folderOn(testInfo, 'big')
  for (let i = 0; i < 1001; i++) fs.mkdirSync(path.join(big, `folder-${String(i).padStart(4, '0')}`))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(big)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await expect(dialog.getByText('Showing the first 1000 folders; type to filter.')).toBeVisible()
  await expect(entries(dialog)).toHaveCount(1000)
  const box = await dialog.getByRole('list', { name: 'Folders' }).boundingBox()
  expect(box?.height).toBeGreaterThan(280)
  expect(box?.height).toBeLessThan(296)
})

test('a double-click on a checkout in the Repositories dialog does not pick a checkout nested in it', async ({
  page,
  project,
}, testInfo) => {
  const base = folderOn(testInfo, 'nested')
  const outer = path.join(base, 'Outer')
  execFileSync('git', ['init', '-q', outer])
  execFileSync('git', ['init', '-q', path.join(outer, 'Inner')])
  await page.goto(`/projects/${project.id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  const add = page.getByRole('dialog', { name: 'New repository' })
  await add.getByLabel('Repository path', { exact: true }).fill(base)
  await add.getByRole('button', { name: 'Browse…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose the checkout' })
  // The first click opens Outer and the second lands on its child Inner: neither is picked by the double-click.
  await entries(dialog)
    .filter({ hasText: /^Outer/ })
    .dblclick()
  // A pick would close the picker: it stays open, and the form behind it keeps its path.
  await expect(dialog).toBeVisible()
  await dialog.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(add.getByLabel('Repository path', { exact: true })).toHaveValue(base)
})

test('Enter in the picker address field browses there and does not save the Add folder form behind it', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser enter address')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Name' }).fill('Enter walk')
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(path.join(root, 'Drafts'))
  await address.press('Enter')
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Drafts' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(address).toHaveValue(path.join(root, 'Drafts'))
  await expect(dialog).toBeVisible()
  // Nothing was saved, and the form behind is still open with what was typed in it.
  expect((await ok<Project>(human.get(`/api/projects/${music.id}`))).folders).toEqual([])
  // The picker is modal, so the region behind it is hidden from the accessibility tree: its field by id.
  await expect(page.locator('#folder-name')).toHaveValue('Enter walk')
})

test('a path typed in the picker address field is not chosen until Enter opens it: Use this folder waits, and says why', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser open first')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)

  // Typed and not opened: the folder on screen is still root, so Use this folder waits and the hint shows.
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(path.join(root, 'Drafts'))
  await expect(use).toBeDisabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toBeVisible()

  // Enter opens it: Use this folder is enabled for the folder on screen, and the hint is gone.
  await address.press('Enter')
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Drafts' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
  await use.click()
  await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(
    path.join(root, 'Drafts'),
  )
})

test('a path typed with spaces around it in the picker address field is asked for exactly, so it does not exist', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser exact address')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  // The spaces are part of the path: a folder named "Drafts " is not "Drafts", so the path is not there.
  const typed = `${path.join(root, 'Drafts')}  `
  await address.fill(typed)
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(address).toHaveValue(typed)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
})

test('Enter in the New folder name field does not save the Add folder form behind the picker', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser enter create')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Name' }).fill('Enter create')
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await dialog.getByRole('textbox', { name: 'New folder name' }).fill('Enters')
  await dialog.getByRole('textbox', { name: 'New folder name' }).press('Enter')
  // Enter in the picker's own field is its Create, as the button is; the form behind is not saved.
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(path.join(root, 'Enters'))
  await expect(dialog).toBeVisible()
  expect((await ok<Project>(human.get(`/api/projects/${music.id}`))).folders).toEqual([])
  await expect(page.locator('#folder-name')).toHaveValue('Enter create')
})

test('Enter in the Repositories dialog picker does not save the repository dialog behind it', async ({
  page,
  human,
  project,
}, testInfo) => {
  const root = library(testInfo)
  const checkout = path.join(root, 'Masters')
  execFileSync('git', ['init', '-q', checkout])
  const reposOf = async () =>
    (await ok<Repo[]>(human.get('/api/repos'))).filter((r) => r.projectId === project.id).length
  const before = await reposOf()
  await page.goto(`/projects/${project.id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  const add = page.getByRole('dialog', { name: 'New repository' })
  await add.getByLabel('Repository path', { exact: true }).fill(root)
  await add.getByRole('button', { name: 'Browse…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose the checkout' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(checkout)
  await address.press('Enter')
  await expect(address).toHaveValue(checkout)
  await expect(dialog.getByText('This folder is a git checkout.')).toBeVisible()
  expect(await reposOf()).toBe(before)
  await expect(page.getByRole('dialog', { name: 'New repository', includeHidden: true })).toBeAttached()
})

test('choosing a checkout with an empty name in the Repositories dialog names the repository after the folder', async ({
  page,
  project,
}, testInfo) => {
  const root = library(testInfo)
  const checkout = path.join(root, 'Masters')
  execFileSync('git', ['init', '-q', checkout])
  await page.goto(`/projects/${project.id}/repositories`)
  await page.getByRole('button', { name: 'New repository' }).click()
  const add = page.getByRole('dialog', { name: 'New repository' })
  await add.getByLabel('Repository path', { exact: true }).fill(root)
  await add.getByRole('button', { name: 'Browse…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose the checkout' })
  await entries(dialog)
    .filter({ hasText: /^Masters/ })
    .click()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(add.getByLabel('Repository path', { exact: true })).toHaveValue(checkout)
  await expect(add.getByLabel('Name')).toHaveValue('Masters')
})

test('a relative path typed in the browser is refused with no crumbs and no Up, and an absolute one works after it', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser relative')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  const crumbs = dialog.getByRole('navigation', { name: 'Current folder path' })
  await address.fill('Code/nothere')
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Give an absolute path, from the root of this machine.')
  // No breadcrumbs for the typed path, which would send Up and the crumbs to an absolute path nobody named.
  await expect(crumbs).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Up one folder' })).toBeDisabled()

  await address.fill(root)
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])
  await expect(dialog.getByRole('button', { name: 'Up one folder' })).toBeEnabled()
})

test('a drive path typed in the browser is refused as relative on this machine, with no crumbs and no Up', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser drive path')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  // The board decides what is absolute: a drive path is relative on this (Linux) board, whatever the page thinks.
  await address.fill('C:\\Users')
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Give an absolute path, from the root of this machine.')
  await expect(dialog.getByRole('navigation', { name: 'Current folder path' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Up one folder' })).toBeDisabled()
})

test('Home and a crumb of the folder on screen put the folder back in the field, over a path typed and not submitted', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser home typed')
  const root = library(testInfo)
  // The board's home, as its own listing names it (the e2e board has its own home folder).
  const { home: homeDir } = await ok<DirListing>(human.get('/api/fs/dirs'))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  const home = dialog.getByRole('button', { name: 'Home', exact: true })
  await home.click()
  await expect(address).toHaveValue(homeDir)
  // Home is on screen: a path typed and not submitted goes, and Home puts the folder on screen back in the field.
  await address.fill(path.join(root, 'album'))
  await home.click()
  await expect(address).toHaveValue(homeDir)
  // The same for a crumb of the folder on screen (the last one).
  await address.fill(path.join(root, 'album'))
  await dialog
    .getByRole('navigation', { name: 'Current folder path' })
    .locator('[aria-current="page"]')
    .click()
  await expect(address).toHaveValue(homeDir)
})

test('a path typed in the browser and not submitted stays when the hidden folders are shown', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser typed kept')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  const typed = path.join(root, 'album')
  await address.fill(typed)
  // No Enter: the listing is the same folder, listed again with the hidden folders, so the field keeps the text.
  await dialog.getByRole('checkbox', { name: 'Show hidden folders' }).click()
  await expect(entries(dialog)).toHaveText(['.cache', 'album', 'Drafts', 'Masters'])
  await expect(address).toHaveValue(typed)
})

test('Enter on the folder already on screen opens it: a trailing slash or the same path, and a path typed after it is not reset', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser same folder')
  const musicDir = folderOn(testInfo, 'Music')
  fs.mkdirSync(path.join(musicDir, 'Trail Mix'), { recursive: true })
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(musicDir)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Music' }),
  ).toHaveAttribute('aria-current', 'page')

  // (a) The folder on screen, typed with a trailing slash, then Enter: the field takes the listed path, so Use
  // this folder is enabled and the hint is gone.
  await address.fill(`${musicDir}/`)
  await expect(use).toBeDisabled()
  await address.press('Enter')
  await expect(address).toHaveValue(musicDir)
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)

  // (b) Enter on the same folder already on screen, then a path typed after it and not opened: the field keeps
  // the typed text when the hidden folders are shown, and the hint still says it is not opened.
  await address.fill(musicDir)
  await address.press('Enter')
  await expect(address).toHaveValue(musicDir)
  const notOpened = path.join(musicDir, 'Trail Mix')
  await address.fill(notOpened)
  await expect(use).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Show hidden folders' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Show hidden folders' })).toBeChecked()
  await expect(address).toHaveValue(notOpened)
  await expect(use).toBeDisabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toBeVisible()
  // Enter opens it: the field shows the folder listed, and Use this folder is enabled.
  await address.press('Enter')
  await expect(
    dialog
      .getByRole('navigation', { name: 'Current folder path' })
      .getByRole('button', { name: 'Trail Mix' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(address).toHaveValue(notOpened)
  await expect(use).toBeEnabled()
})

test('Enter on a folder still loading, then a suffix typed before it arrives: the typed text stays, and Use waits for it to be listed', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser typed while loading')
  const root = library(testInfo)
  const drafts = path.join(root, 'Drafts')
  const typed = path.join(drafts, 'Inner')
  fs.mkdirSync(typed)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])

  // The listing of Drafts is held back until the test lets it through.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/fs/dirs**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('path') === drafts) await held
    await route.continue()
  })

  // Enter on Drafts: it is still loading, so Use waits. The human types a suffix before the listing arrives.
  await address.fill(drafts)
  await address.press('Enter')
  await expect(use).toBeDisabled()
  await address.press('End')
  await address.pressSequentially('/Inner')
  await expect(address).toHaveValue(typed)

  // Drafts arrives: it is on screen, and the field keeps what was typed. Use stays disabled, and the hint says
  // the typed path is not opened yet.
  release()
  await expect(entries(dialog)).toHaveText(['Inner'])
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Drafts' }),
  ).toHaveAttribute('aria-current', 'page')
  // The listing's effects run after it is on screen: a short settle before the field is read again.
  await page.waitForTimeout(300)
  await expect(address).toHaveValue(typed)
  await expect(use).toBeDisabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toBeVisible()

  // Enter opens the typed path: it is listed, the field shows it, and Use is enabled for it.
  await address.press('Enter')
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Inner' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(address).toHaveValue(typed)
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
  await use.click()
  await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(typed)
})

test('a folder picked while its listing loads: a suffix typed before it arrives does not stay, and the field shows the folder listed', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser picked while loading')
  const root = library(testInfo)
  const drafts = path.join(root, 'Drafts')
  fs.mkdirSync(path.join(drafts, 'Inner'))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])

  // The listing of Drafts is held back until the test lets it through.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/fs/dirs**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('path') === drafts) await held
    await route.continue()
  })

  // A click on Drafts: the field shows Drafts while it loads, and the human types a suffix before it arrives.
  await dialog
    .getByRole('list', { name: 'Folders' })
    .getByRole('button', { name: 'Drafts', exact: true })
    .click()
  await expect(address).toHaveValue(drafts)
  await address.press('End')
  await address.pressSequentially('/Inner')
  await expect(address).toHaveValue(`${drafts}/Inner`)

  // Drafts arrives: the field shows the folder listed, not the old folder with the suffix. Use is enabled for it.
  release()
  await expect(entries(dialog)).toHaveText(['Inner'])
  await expect(
    dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', { name: 'Drafts' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(address).toHaveValue(drafts)
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
  await use.click()
  await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(drafts)
})

test('Up with its listing loading, then a suffix typed before it arrives: the field shows the folder above, and Use is enabled for it', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser up while loading')
  const root = library(testInfo)
  const drafts = path.join(root, 'Drafts')
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(drafts)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await expect(address).toHaveValue(drafts)

  // The listing of the folder above, library, is held back until the test lets it through.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/fs/dirs**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('path') === root) await held
    await route.continue()
  })

  // Up: the field shows the folder above while it loads, and the human types a suffix before it arrives.
  await dialog.getByRole('button', { name: 'Up one folder' }).click()
  await expect(address).toHaveValue(root)
  await address.press('End')
  await address.pressSequentially('/Masters')
  await expect(address).toHaveValue(`${root}/Masters`)

  // The folder above arrives: the field shows it, not the suffix, and Use is enabled for it.
  release()
  await expect(entries(dialog)).toHaveText(['album', 'Drafts', 'Masters'])
  await expect(address).toHaveValue(root)
  await expect(use).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
})

test('Browse again after Escape on a field holding the home folder with a trailing slash: the field shows the folder without it, and Use is enabled', async ({
  page,
  human,
}) => {
  const music = await createMusicProject(human, 'Browser reopen slash')
  // The board's home, as its own listing names it.
  const { home: homeDir } = await ok<DirListing>(human.get('/api/fs/dirs'))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  const absolute = section(page).getByRole('textbox', { name: 'Absolute path' })
  const browse = section(page).getByRole('button', { name: 'Browse…' })
  await absolute.fill(homeDir)
  await browse.click()
  const dialog = picker(page)
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(homeDir)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(browse).toBeFocused()

  // Browse again on the same folder typed with a trailing slash: the picker lists the same folder, and the field
  // takes the path the board names, as it does on a fresh open.
  await absolute.fill(`${homeDir}/`)
  await browse.click()
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await expect(dialog).toBeVisible()
  await expect(address).toHaveValue(homeDir)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
})

test('Browse again after Escape on a field holding a folder with a trailing slash, the folder on screen: the field shows the folder without it, and Use is enabled', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser reopen same slash')
  const album = path.join(library(testInfo), 'album')
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  const absolute = section(page).getByRole('textbox', { name: 'Absolute path' })
  const browse = section(page).getByRole('button', { name: 'Browse…' })
  // Browse opens the field's folder with its trailing slash: the listing names it without the slash.
  await absolute.fill(`${album}/`)
  await browse.click()
  const dialog = picker(page)
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(album)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(browse).toBeFocused()

  // Escape does not write the field, so it still holds the slash, and the folder on screen is the same: Browse again
  // lists nothing new, and the field still takes the path the board names, as it does on a fresh open.
  await browse.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(album)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeEnabled()
  await expect(dialog.getByText('Press Enter to open this folder first')).toHaveCount(0)
})

test('Enter on a refused path asks the board again: a folder made since the refusal opens, and Use is enabled', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser retry refusal')
  const root = library(testInfo)
  const late = path.join(root, 'Made later')
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(late)
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(use).toBeDisabled()

  // The folder is made after the refusal: Enter on the same path asks the board again, and the folder opens.
  fs.mkdirSync(late)
  try {
    await address.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(
      dialog
        .getByRole('navigation', { name: 'Current folder path' })
        .getByRole('button', { name: 'Made later' }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(address).toHaveValue(late)
    await expect(use).toBeEnabled()
    await use.click()
    await expect(section(page).getByRole('textbox', { name: 'Absolute path' })).toHaveValue(late)
  } finally {
    fs.rmSync(late, { recursive: true, force: true })
  }
})

test('a crumb of a refused folder asks the board again: a folder made since the refusal opens, and Use is enabled', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser crumb retry refusal')
  const root = library(testInfo)
  const late = path.join(root, 'Made for crumb')
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const use = dialog.getByRole('button', { name: 'Use this folder' })
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  await address.fill(late)
  await address.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(use).toBeDisabled()

  // The folder is made after the refusal: the crumb of the refused folder (the last one) asks the board again, as Enter does.
  fs.mkdirSync(late)
  try {
    await dialog
      .getByRole('navigation', { name: 'Current folder path' })
      .locator('[aria-current="page"]')
      .click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(address).toHaveValue(late)
    await expect(use).toBeEnabled()
  } finally {
    fs.rmSync(late, { recursive: true, force: true })
  }
})

test('Browse again after a folder vanished: clicking it says it does not exist, and the home folder is not shown in its place', async ({
  page,
  human,
}) => {
  const music = await createMusicProject(human, 'Browser reopen vanished')
  const { home: homeDir } = await ok<DirListing>(human.get('/api/fs/dirs'))
  // A folder of the test's own under the board's home, with one folder in it that is removed between the two Browses.
  const parent = fs.mkdtempSync(path.join(homeDir, 'browse-vanished-'))
  const gone = path.join(parent, 'Vanished')
  fs.mkdirSync(gone)
  try {
    await openFolders(page, music.id)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(parent)
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const first = picker(page)
    await expect(entries(first)).toHaveText(['Vanished'])
    await page.keyboard.press('Escape')
    await expect(first).toHaveCount(0)

    fs.rmdirSync(gone)
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const dialog = picker(page)
    // The folder is clicked as listed before: the board refuses it (404), and the picker stays on it.
    await dialog.getByRole('button', { name: 'Vanished', exact: true }).click()
    await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
    await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(gone)
    await expect(
      dialog.getByRole('navigation', { name: 'Current folder path' }).getByRole('button', {
        name: 'Vanished',
        exact: true,
      }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('a missing path typed after a refused entry keeps the typed text, and the alert says it does not exist', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser typed after refusal')
  const base = folderOn(testInfo, 'typed-after-refusal')
  fs.mkdirSync(path.join(base, 'Gone'))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(base)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await expect(entries(dialog)).toHaveText(['Gone'])

  // The folder is listed, then removed: the entry is refused (404), so no listing is on screen.
  fs.rmSync(path.join(base, 'Gone'), { recursive: true })
  await dialog.getByRole('button', { name: 'Gone', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')

  // A missing path typed under it, and Enter: the field keeps the typed text, and the alert names it as missing.
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  const typed = path.join(base, 'no-such-folder')
  await address.fill(typed)
  const answered = page.waitForResponse((r) =>
    r.url().includes(`/api/fs/dirs?path=${encodeURIComponent(typed)}`),
  )
  await address.press('Enter')
  await answered
  await expect(dialog.getByRole('alert')).toHaveText('This folder does not exist on this machine.')
  await expect(address).toHaveValue(typed)
  await expect(dialog.getByRole('button', { name: 'Use this folder' })).toBeDisabled()
})

test('a POSIX folder whose name has a backslash gets its own crumbs, and the crumb above it opens its folder', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser backslash')
  const base = folderOn(testInfo, 'backslash')
  const odd = path.join(base, 'a\\b')
  fs.mkdirSync(path.join(odd, 'inside'), { recursive: true })
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(odd)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const crumbs = dialog.getByRole('navigation', { name: 'Current folder path' })
  await expect(entries(dialog)).toHaveText(['inside'])
  // The crumbs are the POSIX segments of the path: the root, then the folders down to `a\b`.
  await expect(crumbs.getByRole('button', { name: 'a\\b', exact: true })).toBeVisible()
  await expect(crumbs.getByRole('button', { name: path.basename(base), exact: true })).toBeVisible()
  await crumbs.getByRole('button', { name: path.basename(base), exact: true }).click()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(base)
  await expect(entries(dialog)).toHaveText(['a\\b'])
})

test('Browse, Escape and focus, keyboard only: Escape closes the picker and gives the focus back to Browse', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser escape')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  const browse = section(page).getByRole('button', { name: 'Browse…' })
  await browse.focus()
  await page.keyboard.press('Enter')
  const dialog = picker(page)
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(browse).toBeFocused()
})

test('keyboard only: Enter opens a folder, and Up and Down then move between the folders it shows', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser keyboard open')
  const base = folderOn(testInfo, 'keys')
  for (const name of ['A', 'B', 'C']) fs.mkdirSync(path.join(base, 'Outer', name), { recursive: true })
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(base)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  await expect(entries(dialog)).toHaveText(['Outer'])

  // Down into the list, Enter opens Outer: the first folder inside it has the focus, and Down moves on.
  // The picker opens with its own focus: the filter, where Down enters the list, is reached first.
  await dialog.getByRole('searchbox', { name: 'Filter folders by name' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(entries(dialog)).toHaveText(['A', 'B', 'C'])
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(
    path.join(base, 'Outer', 'B'),
  )
})

test('keyboard only: a folder the listing refuses keeps the focus in the picker, Up goes to its parent, and the crumbs stay', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser refused')
  const base = folderOn(testInfo, 'refused')
  for (const name of ['Gone', 'Kept']) fs.mkdirSync(path.join(base, name))
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(base)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const crumbs = dialog.getByRole('navigation', { name: 'Current folder path' })
  await expect(entries(dialog)).toHaveText(['Gone', 'Kept'])

  // The folder is listed, then removed: Enter on it is refused (404), and the focus stays in the picker.
  fs.rmSync(path.join(base, 'Gone'), { recursive: true })
  await dialog.getByRole('searchbox', { name: 'Filter folders by name' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('searchbox', { name: 'Filter folders by name' })).toBeFocused()
  // The breadcrumbs are those of the folder asked for, and Up goes to the folder above it.
  await expect(crumbs.getByRole('button', { name: 'Gone', exact: true })).toBeVisible()
  await expect(crumbs.getByRole('button', { name: path.basename(base), exact: true })).toBeVisible()
  const up = dialog.getByRole('button', { name: 'Up one folder' })
  await expect(up).toBeEnabled()
  await up.click()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(base)
  await expect(dialog.getByRole('alert')).toHaveCount(0)

  // The list works again: Down reaches a folder, and Escape closes the picker.
  await dialog.getByRole('searchbox', { name: 'Filter folders by name' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('keyboard only: Cancel in New folder gives the focus back to New folder, and Create puts it in the picker of the new folder', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser new folder focus')
  const root = library(testInfo)
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const newFolder = dialog.getByRole('button', { name: 'New folder' })

  await newFolder.focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'New folder name' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel' }).focus()
  await page.keyboard.press('Enter')
  await expect(newFolder).toBeFocused()

  await page.keyboard.press('Enter')
  await page.keyboard.type('Finals')
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(path.join(root, 'Finals'))
  // The new folder is empty, so the focus goes to the filter above its (empty) listing, inside the picker.
  await expect(dialog.getByRole('searchbox', { name: 'Filter folders by name' })).toBeFocused()
})

test('keyboard only: the crumbs stay while the next folder loads, and Enter on a crumb keeps the focus in the picker', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser crumbs')
  const base = folderOn(testInfo, 'crumbs')
  for (const name of ['A', 'B']) fs.mkdirSync(path.join(base, 'Outer', name), { recursive: true })
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(base)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const crumbs = dialog.getByRole('navigation', { name: 'Current folder path' })
  await expect(entries(dialog)).toHaveText(['Outer'])
  // Each listing answers slowly, so the crumbs of the folder on screen are seen while the next one loads.
  await page.route('**/api/fs/dirs**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    await route.continue()
  })

  await dialog.getByRole('searchbox', { name: 'Filter folders by name' }).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  expect(await crumbs.getByRole('button', { name: path.basename(base), exact: true }).isVisible()).toBe(true)
  await expect(entries(dialog)).toHaveText(['A', 'B'])

  // Enter on the crumb of the folder above: its listing opens, and the focus goes to its first folder.
  await crumbs.getByRole('button', { name: path.basename(base), exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(entries(dialog).nth(0)).toBeFocused()
  await expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveValue(base)
})

test('keyboard only: Up repeated until the top folder keeps the focus in the picker, and Escape still closes it', async ({
  page,
  human,
}, testInfo) => {
  const music = await createMusicProject(human, 'Browser up to top')
  const base = folderOn(testInfo, 'up-top')
  const deep = path.join(base, 'one', 'two')
  fs.mkdirSync(deep, { recursive: true })
  await openFolders(page, music.id)
  await section(page).getByRole('button', { name: 'Add folder' }).click()
  await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(deep)
  await section(page).getByRole('button', { name: 'Browse…' }).click()
  const dialog = picker(page)
  const address = dialog.getByRole('textbox', { name: 'Folder path' })
  const up = dialog.getByRole('button', { name: 'Up one folder' })

  // Up, from the keyboard, folder by folder: each time the focus goes back to Up, until the top folder (/).
  // The field takes the new path at once, but Up is the one of the listing on screen: each press waits for that
  // listing (its crumb names the folder), so the next Up is never pressed on the folder just left.
  const current = dialog
    .getByRole('navigation', { name: 'Current folder path' })
    .locator('[aria-current="page"]')
  for (let i = 0; i < 64 && (await up.isEnabled()); i++) {
    const before = await address.inputValue()
    await up.focus()
    await page.keyboard.press('Enter')
    await expect(address).not.toHaveValue(before)
    const now = await address.inputValue()
    // The listing on screen has caught up when its crumb names the folder the field shows, the top folder's
    // crumb included: until then its Up is still enabled, and the next press would go back to the folder just left.
    await expect(current).toHaveText(now === path.parse(now).root ? now : path.basename(now))
  }
  await expect(up).toBeDisabled()
  await expect(address).toHaveValue('/')
  // Up is disabled with nothing above, and the focus is on a control in the picker, not on the page.
  await expect(dialog.getByRole('searchbox', { name: 'Filter folders by name' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test.describe('on a phone and in the dark theme', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the picker scrolls on a phone, so Use this folder is reachable under deep breadcrumbs', async ({
    page,
    human,
  }, testInfo) => {
    const music = await createMusicProject(human, 'Browser phone deep')
    const deep = path.join(
      folderOn(testInfo, 'deep'),
      ...Array.from({ length: 8 }, (_, i) => `segment-number-${i + 1}-long`),
    )
    fs.mkdirSync(deep, { recursive: true })
    await openFolders(page, music.id)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(deep)
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const dialog = picker(page)
    await expect(
      dialog.getByRole('navigation', { name: 'Current folder path' }).locator('[aria-current="page"]'),
    ).toHaveText('segment-number-8-long')
    const use = dialog.getByRole('button', { name: 'Use this folder' })
    await use.scrollIntoViewIfNeeded()
    await expect(use).toBeEnabled()
    const box = await use.boundingBox()
    const view = page.viewportSize()
    expect(box).not.toBeNull()
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.y + box!.height).toBeLessThanOrEqual(view!.height)
    const width = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }))
    expect(width.page).toBeLessThanOrEqual(width.view)
    await use.click()
    await expect(dialog).toBeHidden()
  })

  test('the folder browser fits 390 px with no page scroll, and the dark theme reads', async ({
    page,
    human,
  }, testInfo) => {
    const music = await createMusicProject(human, 'Browser phone')
    const root = library(testInfo)
    await openFolders(page, music.id)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    const dialog = picker(page)
    await expect(entries(dialog)).toHaveCount(3)
    const width = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
      dialog: document.querySelector('[data-slot="dialog-content"]')?.scrollWidth ?? 0,
      dialogBox: document.querySelector('[data-slot="dialog-content"]')?.clientWidth ?? 0,
    }))
    expect(width.page).toBeLessThanOrEqual(width.view)
    expect(width.dialog).toBeLessThanOrEqual(width.dialogBox)
    expect(width.dialogBox).toBeLessThanOrEqual(width.view)
    await testInfo.attach('folder-browser-390px.png', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  })
})

test.describe('dark theme', () => {
  test.use({ colorScheme: 'dark' })

  test('the folder browser reads in the dark theme', async ({ page, human }, testInfo) => {
    const music = await createMusicProject(human, 'Browser dark')
    const root = library(testInfo)
    await openFolders(page, music.id)
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    await section(page).getByRole('button', { name: 'Add folder' }).click()
    await section(page).getByRole('textbox', { name: 'Absolute path' }).fill(root)
    await section(page).getByRole('button', { name: 'Browse…' }).click()
    await expect(entries(picker(page))).toHaveCount(3)
    await testInfo.attach('folder-browser-dark.png', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  })
})
