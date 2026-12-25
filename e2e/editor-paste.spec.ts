import type { Locator, Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

const TRACE = `Error: cannot read properties of undefined (reading 'id')
    at renderRow (/srv/app/list.js:42:13)
    at Array.map (<anonymous>)
    at List (/srv/app/list.js:51:9)`
const PROGRAM = `def __init__(self, *args, **kwargs):
    self.a_b = 1
    if a < b and c > d:
        return None`

/** The post editor of a ticket's page, with the caret in it. */
async function editorOf(page: Page, t: { projectId: number; id: number }) {
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const editor = page.getByRole('textbox', { name: 'New post' })
  await editor.click()
  return editor
}

/** Pastes what the clipboard would hold, by type. */
const paste = (editor: Locator, types: Record<string, string>) =>
  editor.evaluate((el, types) => {
    const data = new DataTransfer()
    for (const [type, value] of Object.entries(types)) data.setData(type, value)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, types)

test('a stack trace and a program are pasted as code, and an agent reads them as they were copied', async ({
  page,
  api,
}) => {
  const t = await api.ticket({ title: 'It breaks' })
  const editor = await editorOf(page, t)
  await page.keyboard.type('It says:')
  await page.keyboard.press('Enter')
  await paste(editor, { 'text/plain': TRACE })
  await expect(editor.locator('pre')).toHaveText(TRACE)
  // The caret is under it, to go on writing.
  await page.keyboard.type('in this method:')
  await page.keyboard.press('Enter')
  await paste(editor, { 'text/plain': PROGRAM })
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.getByRole('article').locator('pre')).toHaveCount(2)

  const [post] = (await api.getTicket(t.id)).updates
  expect(post!.body).toBe(
    `It says:\n\n\`\`\`\n${TRACE}\n\`\`\`\n\nin this method:\n\n\`\`\`\n${PROGRAM}\n\`\`\``,
  )
})

test('code copied from an editor keeps its shape and its language', async ({ page, api }) => {
  const editor = await editorOf(page, await api.ticket({ title: 'From the editor' }))
  const code = 'const a = 1\nrun(a)'
  await paste(editor, {
    'text/plain': code,
    'text/html': `<meta charset='utf-8'><div style="font-family: Menlo, monospace;white-space: pre;"><div>const a = 1</div><div>run(a)</div></div>`,
    'vscode-editor-data': JSON.stringify({ version: 1, mode: 'typescript' }),
  })
  await expect(editor.locator('pre code.language-typescript')).toHaveText(code)
  // One name out of a program goes into the sentence.
  await page.keyboard.type('Rename ')
  await paste(editor, {
    'text/plain': '__init__',
    'text/html': `<meta charset='utf-8'><div style="font-family: Menlo;white-space: pre;"><span>__init__</span></div>`,
    'vscode-editor-data': JSON.stringify({ version: 1, mode: 'python' }),
  })
  await expect(editor.locator('p').last()).toHaveText('Rename __init__')
  await expect(editor.locator('strong')).toHaveCount(0)
})

test('markdown is pasted formatted, and a document keeps its own formatting', async ({ page, api }) => {
  const t = await api.ticket({ title: 'The plan' })
  const editor = await editorOf(page, t)
  const plan = '## Steps\n\n1. Open the page\n2. Press **Pay**\n\n```js\nconst a = 1 < 2\n```\n\n- [ ] check'
  await paste(editor, { 'text/plain': plan })
  await expect(editor.locator('h2')).toHaveText('Steps')
  await expect(editor.locator('ol > li')).toHaveCount(2)
  await expect(editor.locator('pre')).toHaveText('const a = 1 < 2')
  await expect(editor.locator('ul[data-type="taskList"] > li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.getByRole('article').locator('h2')).toHaveText('Steps')
  expect((await api.getTicket(t.id)).updates[0]!.body).toBe(plan)

  await editor.click()
  await paste(editor, {
    'text/plain': 'Monday: record\nTuesday: mix',
    'text/html':
      '<ul><li><p><span style="font-weight:700">Monday</span>: record</p></li><li><p>Tuesday: mix</p></li></ul>',
  })
  await expect(editor.locator('ul > li')).toHaveCount(2)
  await expect(editor.locator('strong')).toHaveText('Monday')
})

test('any other text goes in letter by letter, its lines kept together', async ({ page, api }) => {
  const t = await api.ticket({ title: 'A letter' })
  const editor = await editorOf(page, t)
  await page.keyboard.type('She writes: ')
  await paste(editor, {
    'text/plain':
      'Dear all,\r\nthe song is at https://example.org/a_b.\r\n\r\nAna, __init__ and README.md\r\n',
  })
  // The first line goes on from the caret, and a line is not a paragraph of its own.
  await expect(editor.locator('p')).toHaveCount(2)
  await expect(editor.locator('br:not(.ProseMirror-trailingBreak)')).toHaveCount(1)
  await expect(editor.locator('p').first()).toContainText('She writes: Dear all,')
  await expect(editor.locator('p').last()).toHaveText('Ana, __init__ and README.md')
  await expect(editor.locator('strong')).toHaveCount(0)
  await expect(editor.locator('a')).toHaveText(['https://example.org/a_b'])

  // One step back takes the paste away, and only it.
  await page.keyboard.press('Control+z')
  await expect(editor).toHaveText('She writes: ')
})

test('Ctrl+Shift+V pastes the letters, and a paste into a code block stays in it', async ({ page, api }) => {
  const editor = await editorOf(page, await api.ticket({ title: 'As letters' }))
  await page.keyboard.down('Shift')
  await paste(editor, { 'text/plain': '## not a heading\n- not a list\n- either' })
  await page.keyboard.up('Shift')
  await expect(editor.locator('h2, ul, pre')).toHaveCount(0)
  await expect(editor.locator('p')).toHaveCount(1)

  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.getByRole('toolbar').getByRole('button', { name: 'Code block' }).click()
  await paste(editor, { 'text/plain': '# install\n\nnpm ci' })
  await expect(editor.locator('pre')).toHaveText('# install\n\nnpm ci')
  await expect(editor.locator('h1')).toHaveCount(0)
})

/** An item of a list as Word copies it: a paragraph with its bullet or number in letters, and a note of its level. */
const wordItem = (sign: string, text: string, level = 1, list = 0) =>
  `<p class=MsoListParagraphCxSpMiddle style='text-indent:-18.0pt;mso-list:l${list} level${level} lfo1'>` +
  `<![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${sign}` +
  `<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`

test('a list copied from Word stays a list, with its levels and its numbers', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'The flyer' })
  const editor = await editorOf(page, t)
  await paste(editor, {
    'text/html':
      `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><!--StartFragment-->` +
      `<p class=MsoNormal>It <b>needs</b>:<o:p></o:p></p>` +
      wordItem('·', 'The date') +
      wordItem('·', 'The band') +
      wordItem('o', 'a photo', 2) +
      wordItem('o', 'the names', 2) +
      wordItem('·', 'The price') +
      `<p class=MsoNormal>By then:<o:p></o:p></p>` +
      wordItem('1.', 'draw it', 1, 1) +
      wordItem('2.', 'print it', 1, 1) +
      `<!--EndFragment--></body></html>`,
    'text/plain': 'It needs:\r\n·\tThe date\r\n',
  })
  await expect(editor.locator(':scope > ul > li')).toHaveCount(3)
  await expect(editor.locator('ul ul > li')).toHaveText(['a photo', 'the names'])
  await expect(editor.locator('ol > li')).toHaveText(['draw it', 'print it'])
  await expect(editor).not.toContainText('·')

  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.getByRole('article').locator('ul ul > li')).toHaveCount(2)
  const posts = await ok<TicketFull>(human.get(`/api/tickets/${t.id}`))
  expect(posts.updates[0]!.body).toBe(
    'It **needs**:\n\n- The date\n- The band\n  - a photo\n  - the names\n- The price\n\nBy then:\n\n1. draw it\n2. print it',
  )
})
