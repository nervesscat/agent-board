import type { Locator, Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * Text the editor could take for more than it is, or for less: tags, web addresses, lines that start like a block, code with
 * other marks. An edit elsewhere keeps it as the page showed it. In a page the editor has the browser's own HTML reader,
 * which the unit tests do not have.
 */

/** The instructions of a ticket open for an edit, and what saves them. */
async function editing(page: Page, ticket: { projectId: number; id: number }) {
  await page.goto(`/projects/${ticket.projectId}/features/${ticket.id}`)
  const box = page.getByRole('region', { name: 'Instructions' })
  const text = box.getByRole('textbox', { name: 'Instructions' })
  const open = async () => {
    await box.getByRole('button', { name: 'Edit', exact: true }).click()
    // Not a click: the editor can hear of the place it was at after the key moved the caret.
    await text.focus()
    await page.keyboard.press('ControlOrMeta+End')
  }
  const save = async () => {
    await box.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(text).toBeHidden()
  }
  await open()
  return { box, text, open, save }
}

/** The editor hears of a selection made with the keys a moment later; a paste before that goes where the caret was. */
const selectionHeard = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

/** What the page shows, by the lines a person sees. */
const shown = (box: Locator) => box.locator('.prose').first().innerText()

test('an edit keeps the words in angle brackets of a text', async ({ page, api, human }) => {
  const lines = [
    'The <button> next to the <textarea> stays grey.',
    'Stop when i<b and j>k.',
    'Replace every <br> with <b>bold</b>, see <a href="https://x.example/a_b">docs</a>.',
  ]
  const t = await api.ticket({ title: 'Angle brackets', body: `${lines.join('\n\n')}\n\nEnd` })
  const { box, open, save } = await editing(page, t)
  await page.keyboard.type(' x')
  await save()
  for (const line of lines) await expect(box.getByText(line, { exact: true })).toBeVisible()
  await expect(box.getByText('End x', { exact: true })).toBeVisible()
  const { body } = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))

  // A second edit changes nothing more.
  await open()
  await page.keyboard.type('y')
  await save()
  expect((await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).body).toBe(`${body}y`)
  expect((await shown(box)).split(/\n+/)).toEqual([...lines, 'End xy'])
})

test('an edit keeps the lines under a tag with a web address in their list item, and a line break in a cell', async ({
  page,
  api,
}) => {
  const list = '- <a href="https://x.example/docs">docs</a> first\n  and the line under it\n- next'
  const table = '| a | b |\n| --- | --- |\n| one<br>two | c |'
  const t = await api.ticket({ title: 'Tag in a list', body: `${list}\n\n${table}\n\nEnd` })
  const { box, save } = await editing(page, t)
  await page.keyboard.type(' x')
  await save()
  await expect(box.getByText('End x', { exact: true })).toBeVisible()
  await expect(box.locator('li')).toHaveCount(2)
  await expect(box.locator('li').first()).toHaveText(/first\s+and the line under it$/)
  await expect(box.locator('li').last()).toHaveText('next')
  await expect(box.locator('td').first().locator('br')).toHaveCount(1)
})

test('a web address typed at the end of a text is saved as the link it is', async ({ page, api }) => {
  const address = 'https://shop.example/order_items?from_day=1&to_day=2'
  const t = await api.ticket({
    title: 'Address at the end',
    body: 'Read <https://x.example/a_b?c=1&d=2> first.',
  })
  const { box, open, save } = await editing(page, t)
  await page.keyboard.press('Enter')
  await page.keyboard.type(`See ${address}`)
  await save()
  const link = box.getByRole('link', { name: address, exact: true })
  await expect(link).toHaveAttribute('href', address)
  // An address in angle brackets keeps its own.
  const inBrackets = box.getByRole('link', { name: 'https://x.example/a_b?c=1&d=2', exact: true })
  await expect(inBrackets).toHaveAttribute('href', 'https://x.example/a_b?c=1&d=2')

  await open()
  await page.keyboard.press('Enter')
  await page.keyboard.type(`Or ${address.replace('items', 'lines')}.`)
  await save()
  await expect(link).toHaveAttribute('href', address)
  const other = box.getByRole('link', { name: address.replace('items', 'lines'), exact: true })
  await expect(other).toHaveAttribute('href', address.replace('items', 'lines'))
})

test('plain lines that start like a block are shown as the lines they are once they are saved', async ({
  page,
  context,
  api,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const script = ['# install the tools', 'pnpm install', '# then run it', 'pnpm dev', '    --verbose']
  const list = '1. one\n2.\n3. three'
  const t = await api.ticket({ title: 'Plain lines', body: `${list}\n\n2026\\. was a good year` })
  const { box, open, save } = await editing(page, t)
  await page.keyboard.press('Enter')
  await page.evaluate((text) => navigator.clipboard.writeText(text), script.join('\n'))
  await page.keyboard.press('ControlOrMeta+v')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Totals')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('--------')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('42')
  await save()

  // The lines were copied together: one text, each on a line of its own.
  const lines = ['2026. was a good year', script.map((line) => line.trim()).join(' ')]
  const check = async () => {
    await expect(box.locator('.prose > p')).toHaveText([...lines, /^Totals\s*--------\s*42/])
    await expect(box.locator('.prose').locator('h1, h2, hr, pre, blockquote')).toHaveCount(0)
    // The step with no text is still there.
    await expect(box.locator('.prose li')).toHaveText(['one', '', 'three'])
  }
  await check()
  await open()
  await page.keyboard.type(' in all')
  await save()
  await check()
})

test('struck out and bold code keeps its marks when words are typed on its line and under it', async ({
  page,
  api,
  human,
}) => {
  const body = 'Never run ~~`npm start`~~, use <b> and **`npm test`** here'
  const t = await api.ticket({ title: 'Marked code', body })
  const { box, open, save } = await editing(page, t)
  const check = async (saved: string) => {
    await expect(box.locator('del code')).toHaveText('npm start')
    await expect(box.locator('strong code')).toHaveText('npm test')
    expect((await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))).body).toBe(saved)
  }
  const kept = body.replace('<b>', '&lt;b&gt;')
  await page.keyboard.type(' now')
  await save()
  await check(`${kept} now`)
  await open()
  await page.keyboard.press('Enter')
  await page.keyboard.type('Thanks')
  await save()
  await check(`${kept} now\n\nThanks`)
})

test('a paste into inline code is part of the code as it is', async ({ page, context, api, human }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const t = await api.ticket({ title: 'Paste in code', body: 'Run `npm test`' })
  const { text, save } = await editing(page, t)
  const paste = async (words: string) => {
    await page.evaluate((copied) => navigator.clipboard.writeText(copied), words)
    await selectionHeard(page)
    await page.keyboard.press('ControlOrMeta+v')
  }
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  await paste('_a_ *b* **c** ~~d~~ ')
  await expect(text.locator('code')).toHaveText('npm _a_ *b* **c** ~~d~~ test')
  // An address over a part of it takes that part's place.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
  await paste('https://x.example/a_b')
  await save()
  const { body } = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  expect(body).toBe('Run `npm _a_ *b* **c** ~~d~~ https://x.example/a_b`')
})

test('words typed after marked code are no code, and what is typed between backticks is one piece of it', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'Typed code', body: 'Start' })
  const { save } = await editing(page, t)
  const lines = [
    'Run **`npm test`** before you push',
    'Not ~~`npm start`~~ but this',
    'Try `curl https://x.example/a_b -d x` first',
  ]
  for (const line of [...lines, 'Add `git add *.ts *.tsx` too']) {
    await page.keyboard.press('Enter')
    await page.keyboard.type(line)
  }
  await save()
  const { body } = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  // The editor takes the two stars for italic and drops them before the second backtick comes.
  expect(body.split('\n\n')).toEqual(['Start', ...lines, 'Add `git add .ts .tsx` too'])
})

test('an address pasted over words with code among them links them', async ({
  page,
  context,
  api,
  human,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const t = await api.ticket({ title: 'Link over code', body: 'See the `config.ts` file' })
  const { save } = await editing(page, t)
  await page.evaluate(() => navigator.clipboard.writeText('https://x.example/a_b'))
  await page.keyboard.press('Shift+Home')
  await selectionHeard(page)
  await page.keyboard.press('ControlOrMeta+v')
  await save()
  const { body } = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  expect(body).toBe('[See the `config.ts` file](https://x.example/a_b)')
})

test('a text with wrapped lines reads on while it is edited, and a letter typed in it breaks none of them', async ({
  page,
  project,
  api,
  human,
}) => {
  const body =
    'An agent wraps its lines and\ngoes on in the next one and\nends here.\n\n- a point that is\nwrapped too\n\n```\ncode\nstays\n```'
  const ticket = await api.ticket({ title: 'Wrapped by an agent', body })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  const height = (within: Locator) =>
    within
      .locator('p')
      .first()
      .evaluate((p) => p.getBoundingClientRect().height)
  await expect(instructions.getByText('An agent wraps')).toBeVisible()
  const read = await height(instructions)
  await instructions.getByRole('button', { name: 'Edit' }).click()
  const text = instructions.getByRole('textbox', { name: 'Instructions' })
  // One line in the text, one line in the editor.
  expect(Math.abs((await height(text)) - read)).toBeLessThanOrEqual(1)

  await text.getByText('An agent wraps').click()
  await page.keyboard.press('ControlOrMeta+Home')
  for (let i = 0; i < 'An'.length; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.type('other')
  await instructions.getByRole('button', { name: 'Save' }).click()
  await expect(text).toBeHidden()
  await expect(instructions.getByText('Another agent wraps')).toBeVisible()
  const saved = (await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))).body
  expect(saved).toBe(body.replace('An ', 'Another '))
})
