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
    await box.getByRole('button', { name: 'edit', exact: true }).click()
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
