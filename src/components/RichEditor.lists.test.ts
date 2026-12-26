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

describe('RichEditor quotes, tables and headings read as the page reads them', () => {
  keeps([
    ['a numbered list right under a quote', '> a\n11. b'],
    ['a line right under a list in a quote', '> 1. a\nb\n>    - c'],
    ['a line with a deep indent under a quote, as text', '> - a\n    b'],
    ['a line of equals signs right under a quote, as text', '> a\n==='],
    ['a numbered list right under a table', '| a |\n|---|\n| b |\n2. c'],
  ])
})
