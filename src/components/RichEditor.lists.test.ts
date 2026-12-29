import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { Node } from '@tiptap/pm/model'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Markdown } from './Markdown'
import { markdownReader, richExtensions, tidy } from './RichEditor'

const extensions = richExtensions()
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions, marked: markdownReader })

/** What the editor stores for `md` once it has loaded it. */
const saved = (md: string) => tidy(markdown.serialize(Node.fromJSON(schema, markdown.parse(md)).toJSON()))

/** What the page shows for a text. A line break in a text is a space there, but not in code. */
const page = (md: string) =>
  renderToStaticMarkup(createElement(Markdown, null, md))
    .split(/(<pre[^]*?<\/pre>)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\s+/g, ' ').replace(/ (?=<\/(?:p|li|h\d)>)/g, '')))
    .join('')

/** Each text shows the same on the page once it is saved, and stays as it is on the next save. */
function keeps(cases: [name: string, md: string][]) {
  it.each(cases)('keeps %s', (_name, md) => {
    const once = saved(md)
    expect(page(once), once).toBe(page(md))
    expect(page(saved(once)), once).toBe(page(md))
  })
}

/** What marked and the editor's library read otherwise than the page, found by saving many texts and comparing their pages. */
describe('RichEditor numbered lists read as the page reads them', () => {
  keeps([
    ['a step with no text and no space after its number', '1. a\n2.'],
    ['a step with no text, with its number and bracket, as a list of its own', '1. a\n2)'],
    ['two lists side by side with another mark after the numbers', '1. a\n1) b\n2) c'],
    ['an empty bullet with spaces after it, under a step', '9. a\n -  '],
    ['a step indented by less than the text of the step above', '2. a\n  3. b'],
    ['the dashes of a table right under a step', '1. a\n:-:\n2. b'],
    ['a line of dashes with a pipe right under a step', '1. a | b\n---|---'],
    ['a step that starts on the line under its number', '3.\n   a\n   1. b   >'],
    ['a line right under a step with an empty bullet', '1. -\na'],
    ['a line that starts with a # and no space', '1. a\n#12\n2. b'],
    ['a line that starts with a tag in the text', '1. a\n<b>x</b> y\n2. b'],
    ['a line of code signs with a deep indent, as text', '2. a\n       ~~~\n3. b'],
    ['tabs in the code of a step', '1. a\n   ```\n   \tb\n   ```'],
    ['a full-width space at the end of a step', '1. a 　\n2. b'],
    ['a heading of two lines in a step', '1. a\n   b\n   ---'],
    ['the text of a step with a deep indent after a list', '5. 1. a\n\n      b'],
    ['a quote with a list from another number', '- a\n\n  > 7. b'],
    ['a number under a step that is text', '0. a\n   1. 2) b'],
    ['a list with a number alone in a bullet', '- a\n\n  1.'],
    ['a step and lines of a bullet that is under a number in a bullet', '- 1. a\n     - b\n     - c\n  2. d'],
  ])

  it('keeps a line that starts with a tag under the text of a step, and the step after it', () => {
    expect(saved(saved('1. a\n<title> is b\n2. c'))).toBe('1. a\n&lt;title&gt; is b\n2. c')
  })

  it('writes no space before the text of a step with a list under it, which would leave the step', () => {
    const doc = markdown.parse('4. a\n   - b')
    const [step] = doc.content?.[0].content ?? []
    step.content![0].content = [{ type: 'text', text: ' a' }]
    expect(tidy(markdown.serialize(doc))).toBe('4. a\n   - b')
  })

  // The time doubled with each level: it never ended.
  it('writes steps in bullets in steps, many levels deep', () => {
    const nested = Array.from({ length: 24 }, (_, i) => `${' '.repeat(i * 5)}1. - a\n`).join('\n')
    expect(saved(nested).match(/a/g)).toHaveLength(24)
  })
})

/** The page has no lettered lists: `a. text` is text there, and the lines under it are read as those of any text. */
describe('RichEditor lettered lists read as the page reads them', () => {
  keeps([
    ['a star or a plus after the letter', 'a. * b\nb. + c'],
    ['a # after the letter', 'a.   # b\nc'],
    ['a number after the letter', 'a. 2) b'],
    ['a list that starts at c, right after another one', 'b. a\n ```\n ```\nc. a\nd. a'],
    ['a line of dashes under the text, as a heading', 'c. 10.\n ---'],
    ['a dash under the text, as a heading', 'x. a\n-'],
    ['a code block under the text', 'a. a\n ~~~\nb\n~~~\nb. c'],
    ['code with a numbered line under the text', 'a. a\n   ```\n   1. b\n   ```\nb. c'],
    ['a code block under a long marker', 'II. a\n   ```\n   b\n   ```'],
    ['a table under the text', 'a. a\nb | c\n-|-\nd | e'],
    ['a note mark at the start of a line, as text', 'a. a\n    [^1]: b'],
    ['a line with a deep indent, as text', 'II. a\n    - b'],
    ['a word at the start of a bullet and the line under it', '* K. a\nz. b'],
    ['a word at the start of a bullet with a paragraph under it', '- vs. a\n\n  b'],
  ])

  it('keeps a line that starts with a tag under a lettered text', () => {
    expect(saved(saved('a. one\n<title> is b\nb. two'))).toBe('a. one\n&lt;title&gt; is b\nb. two')
  })

  it('does not move the lines under a lettered item to the right on each save', () => {
    const md = 'a. one\n\n   two\n   three\n   - b\n   - c'
    const once = saved(md)
    expect(saved(saved(once))).toBe(once)
  })
})

describe('RichEditor bullets and checkboxes read as the page reads them', () => {
  keeps([
    ['a number at the start of a line of a bullet', '- a\n  2. b\n- c'],
    ['a line of dashes right under a bullet, as text', '- a\n--\n- b'],
    ['a line of equals signs right under a bullet, as text', '- a\n===\n- b'],
    ['a line with a deep indent, as text', '- a\n      ~~~\n- b'],
    ['a table under a bullet', '- a\n\n  b | c\n  ---|---'],
    ['a text right under a checkbox with no indent', '- [ ] a\nb\n- [ ] c'],
    ['a text right under a checkbox that is indented by one column', '- [ ] one\n two\n- [ ] c'],
    ['a line that starts with a letter under a checkbox', '- [ ] a\n  b. c'],
    ['a line break in the text of a checkbox', '- [ ] a\\\n  b\n- [ ] c'],
    ['a line break in the text of a checkbox, before a line with no indent', '- [ ] a  \nb\n- [ ] c'],
    ['a line break in a lettered line under a checkbox', '- [x] a\n  b. c\\\n     d\n- [ ] e'],
    ['an escaped # at the start of a line under a step under a checkbox', '- [ ] a\n  1. b\n  \\# c'],
    ['a list of checkboxes indented by one column', ' - [ ] one\n   - [x] two\n - [ ] three'],
    ['a line break in a bullet under a checkbox, before code', '- [ ] a\n  - b  \n    `c`\n  - d'],
    ['a line break in a bullet under a checkbox, before bold', '- [ ] a\n  - b  \n    **c**\n  - d'],
    [
      'a line break in a step under a checkbox, before a link',
      '- [ ] a\n  1. b  \n     [c](https://e.co)\n  2. d',
    ],
    ['a line break in a bullet under a checkbox, before a number', '- [ ] a\n  - b  \n    1.5 GB\n  - c'],
    [
      'a line break in a bullet under a checkbox, before a number that is no step',
      '- [ ] a\n  - b  \n    2. c',
    ],
    ['a line break in a bullet under a checkbox, before a word like No.', '- [ ] a\n  - b  \n    No. c'],
    ['a line break in a text under a checkbox, before a number that is no step', '- [ ] a\n\n  b  \n  2. c'],
    ['checkboxes with a tab under a step', '1. a\n\t- [ ] b\n\t  - [ ] c'],
    ['a numbered list from 2 under a checkbox after a bullet', '- a\n- [ ] b\n\n  2. c\n     - d\n  3. e'],
    [
      'code in a step of a list from 2 under a checkbox after a bullet',
      '- a\n- [ ] b\n\n  2. c\n     ```\n     d\n     ```',
    ],
    [
      'a list in a step of a list from 3 under a checkbox after a bullet',
      '- a\n- [ ] b\n\n  3. c\n  4. d\n     1. e',
    ],
    [
      'a numbered list from 2 under a checkbox after a bullet in a step',
      '1. - a\n   - [ ] b\n\n     2. c\n        - d',
    ],
    ['a quote with a number under a checkbox after a bullet', '- a\n- [ ] b\n\n  > 2. c'],
    ['a numbered list from 2 under a checkbox with no text', '- a\n- [ ]\n\n  2. c\n     - d'],
    ['a divider under a checkbox with no text', '- a\n- [ ]\n\n  ---'],
  ])

  it.each([
    ['lettered lines under a checkbox', '- [ ] a\n  a. b\n  b. c\n  c. d\n- [ ] e'],
    ['numbered lines under a checkbox that are no steps', '- [ ] a\n  2. b\n  3. c\n- [ ] d'],
    ['lines of text under a checkbox', '- [ ] a\n  b\n  c\n- [ ] d'],
    ['lettered lines under a checkbox in a checkbox', '- [ ] a\n  - [ ] b\n    a. c\n    b. d\n- [ ] e'],
    ['lettered lines under a checkbox in a step', '1. a\n   - [ ] b\n     a. c\n     b. d\n2. e'],
    ['lettered lines in a paragraph of a checkbox', '- [ ] a\n\n  b\n  a. c\n  b. d\n- [ ] e'],
  ])('leaves %s as they are written', (_name, md) => {
    expect(saved(md)).toBe(md)
  })

  it('keeps each lettered line of a bullet under a checkbox on a line of its own', () => {
    const once = saved('- [ ] a\n  - b\n    a. c\n    b. d\n- [ ] e')
    expect(once.split('\n').map((line) => line.trim())).toEqual(['- [ ] a', '- b', 'a. c', 'b. d', '- [ ] e'])
    expect(saved(once)).toBe(once)
  })

  it('joins a star alone with a deep indent to the text above it, also after a line break', () => {
    expect(saved('- a  \n      * \n- b')).toBe('- a \\* \n- b')
  })
})

describe('RichEditor quotes, tables and headings read as the page reads them', () => {
  keeps([
    ['a numbered list right under a quote', '> a\n11. b'],
    ['a line right under a list in a quote', '> 1. a\nb\n>    - c'],
    ['a line with a deep indent under a quote, as text', '> - a\n    b'],
    ['a line of equals signs right under a quote, as text', '> a\n==='],
    ['a numbered list with a pipe in code right under a table', '| a | b |\n|---|---|\n1. `c|d`\n2. e'],
    ['a numbered list right under a table', '| a |\n|---|\n| b |\n2. c'],
    ['a heading of two lines', 'a\nb\n---'],
    ['a heading that starts with a # and no space', '#12 is done\n==='],
  ])
})

/** The editor writes no blank line between the items of a list, nor in one, so their texts are closer to each other. */
describe('RichEditor items with a blank line between their blocks', () => {
  const tight = (md: string) =>
    page(md)
      .replace(/<\/?p>/g, '')
      .replace(/> | </g, (gap) => gap.trim())

  it.each([
    ['a word at the start of a bullet with a quote under it', '- A. a\n\n  > b'],
    [
      'a paragraph in a step of a list from 2 under a checkbox after a bullet',
      '- a\n- [ ] b\n\n  2. c\n\n     d',
    ],
    ['a checkbox with no text between bullets and checkboxes', '- a\n- [x] b\n- [ ]\n- [x] c\n- d'],
    ['a table right under a checkbox', '- [ ] a\n  | b |\n  |---|\n  | c |'],
    ['a bullet with nothing but a space after it', '- a\n\n- \n- b'],
    ['a bullet with nothing but a space after it, and its text under it', '- \n  a\n- b'],
  ])('keeps %s', (_name, md) => {
    const once = saved(md)
    expect(tight(once), once).toBe(tight(md))
    expect(tight(saved(once)), once).toBe(tight(md))
  })
})

/** An agent indents what is under a checkbox by its text, by a tab or by four: none of it is code or loses its box. */
describe('RichEditor lines under a checkbox, at any indent', () => {
  keeps([
    [
      'a line wrapped under the text',
      '- [ ] Move the page to the new layout\n      and keep the old address\n- [x] Test',
    ],
    ['subtasks indented with a tab', '- [ ] Backend\n\t- [ ] route\n\t- [x] schema\n- [ ] Next'],
    ['subtasks indented by four', '- [ ] Backend\n    - [ ] route\n    - [x] schema\n- [ ] Next'],
    ['a wrapped line and a subtask', '- [ ] Move\n      and keep\n  - [ ] sub\n- [ ] Write'],
    ['a wrapped line and a paragraph', '- [ ] Move\n      and keep\n\n  Then the rest.\n- [ ] Write'],
    [
      'a line wrapped under a subtask',
      '- [ ] Backend\n  - [ ] route the old\n        address too\n  - [x] schema',
    ],
    [
      'a line wrapped under a subtask indented with a tab',
      '- [ ] Backend\n\t- [x] route\n\t      too\n- [ ] Next',
    ],
    ['a wrapped line that starts with a #', '- [ ] Fix\n      #12 and #13\n- [ ] Next'],
    ['a line wrapped under a checkbox in a step', '1. a\n   - [x] b\n         c\n2. d'],
    [
      'a fence indented by four, with a blank line in it',
      '- [ ] Run:\n    ```\n    a\n\n    b\n    ```\n- [x] Next',
    ],
    [
      'a paragraph after steps indented with a tab',
      '- [ ] Backend\n\t1. route\n\n  Then the rest.\n- [ ] Next',
    ],
    // The box has an indent of its own, which the paragraph under it has too.
    [
      'a paragraph under a checkbox in a bullet, by four',
      '- Backend\n    - [ ] route\n\n        Keep the old address.',
    ],
    [
      'a paragraph under a checkbox in a bullet, by tabs',
      '- Backend\n\t- [ ] route\n\n\t\tKeep the old address.',
    ],
    [
      'a paragraph under a checkbox in a bullet, by two',
      '- Backend\n  - [ ] route\n\n    Keep the old address.',
    ],
  ])

  // The blank line above them goes, and with it the paragraphs the page has in such a list.
  it.each([
    ['subtasks two tabs deep', '- [ ] Backend\n\n\t- [ ] route\n\t\t- [x] old\n\t- [x] schema'],
    ['a wrapped line and code', '- [ ] Move\n      and keep\n\n  ```sh\n  pnpm test\n  ```\n- [ ] Write'],
    [
      'code indented by six after a blank line',
      '- [ ] Run:\n\n      pnpm install\n      pnpm dev\n- [x] Next',
    ],
  ])('keeps %s', (_name, md) => {
    // Nor are the ids of the copy button's tooltip, which come from its place among the elements.
    const text = (html: string) => html.replace(/<\/?p>| (?:id|data-tip-id)="[^"]*"/g, '').replace(/\s+/g, '')
    const once = saved(md)
    expect(text(page(once)), once).toBe(text(page(md)))
    expect(saved(once)).toBe(once)
  })
})
