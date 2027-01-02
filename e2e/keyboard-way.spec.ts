import { expect, test } from './fixtures'

/* The keyboard's way through a page: straight to its content, and no stop that nobody sees. */

test('the first stop of a page skips the top bar and the menu, to the page’s heading', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/instructions`)
  await expect(page.getByText('No instructions yet. Click to write them.')).toBeVisible()
  const heading = page.getByRole('heading', { level: 1, name: 'Instructions' })
  const skip = page.getByRole('button', { name: 'Skip to content' })
  const size = async () => (await skip.boundingBox())!.width
  expect(await size()).toBeLessThan(2)
  await page.keyboard.press('Tab')
  await expect(skip).toBeFocused()
  expect(await size()).toBeGreaterThan(80)
  await page.keyboard.press('Enter')
  await expect(heading).toBeFocused()
  expect(await size()).toBeLessThan(2)
  // On to the page's own first controls, what it is about and Edit, not the menu's. The heading was a stop for this
  // once: a click leaves it be.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'About Instructions', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeFocused()
  await heading.click()
  await expect(heading).not.toBeFocused()
})

test('from a tab, Tab goes to the first control of what it shows', async ({ page, project }) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const first = page.getByRole('button', { name: 'About What the project is for', exact: true })
  await expect(first).toBeVisible()
  await page.getByRole('tab', { name: /^This project/ }).focus()
  await page.keyboard.press('Tab')
  await expect(first).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('checkbox', { name: 'Software' })).toBeFocused()
})

test('Ctrl+Enter in a text of several lines sends its form, and says what the form is missing', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/features?view=list`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog', { name: 'New ticket' })
  const text = dialog.getByRole('textbox', { name: 'Instructions' })
  await text.click()
  await page.keyboard.type('Keep the cart')
  await page.keyboard.press('ControlOrMeta+Enter')
  // As a press on Create does without a title: the caret goes to it, and the text got no extra line.
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeFocused()
  await expect(text.locator('br:not(.ProseMirror-trailingBreak)')).toHaveCount(0)
  await page.keyboard.type('Sent by key')
  await text.click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('main').getByText('Sent by key')).toBeVisible()

  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Add note' }).click()
  await page.keyboard.type('Test cards')
  await page.keyboard.press('Tab')
  await page.keyboard.type('Use 4242')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByRole('button', { name: 'Edit Test cards' })).toBeVisible()
})

test('the keyboard keeps its place: after a window with a field, a form in a row, and a button that saves', async ({
  page,
  project,
  request,
}) => {
  await page.goto(`/projects/${project.id}/repositories`)
  const add = page.getByRole('main').getByRole('button', { name: 'Add repository' })
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByRole('textbox').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(add).toBeFocused()

  const made = await request.post(`/api/projects/${project.id}/tickets`, {
    data: { title: 'Keep the place' },
  })
  const ticket = (await made.json()) as { id: number }
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const block = page.getByRole('button', { name: 'Mark Implementation blocked' })
  await block.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.type('The key of the shop')
  await page.keyboard.press('Enter')
  await expect(page.getByText('The key of the shop')).toBeVisible()
  await expect(page.getByRole('button', { name: /Implementation/ }).and(page.locator(':focus'))).toBeVisible()
  const subtask = page.getByRole('button', { name: 'Add a subtask to Implementation' })
  await subtask.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(subtask).toBeFocused()

  await page.goto(`/projects/${project.id}/previews`)
  await page.getByRole('spinbutton', { name: 'Preview limit' }).focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Tab')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(save).toBeDisabled()
  await expect(save).toBeFocused()
  await page.getByRole('spinbutton', { name: 'Preview limit' }).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(save).toBeDisabled()
})
