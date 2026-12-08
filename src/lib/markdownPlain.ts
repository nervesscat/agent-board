import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

/**
 * Nodes whose children are separate blocks or rows: a space goes between them. A paragraph, a heading or a cell
 * holds inline children, which join with no space (`x**d**y` reads `xdy`).
 */
const SPACED = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow'])

const parser = unified().use(remarkParse).use(remarkGfm)

interface Node {
  type: string
  value?: string
  alt?: string | null
  children?: Node[]
}

/** The text of a parsed node, without any markdown syntax. */
function textOf(node: Node): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'code':
      return node.value ?? ''
    case 'image':
    case 'imageReference':
      return node.alt ?? ''
    case 'break':
      return ' '
    // Raw HTML is escaped by the renderer, so it is shown as written: `Vec<String>` stays whole.
    case 'html':
      return node.value ?? ''
    case 'thematicBreak':
    case 'definition':
      return ''
  }
  const parts = (node.children ?? []).map(textOf)
  return parts.join(SPACED.has(node.type) ? ' ' : '')
}

/**
 * Markdown as one line of plain text: what a preview, a list row, a tooltip or a toast shows. Links keep their
 * text, images their alt text, emphasis and headings lose their marks, code keeps its text, tables read as their
 * cells, HTML is kept as written (the renderer escapes it, so `Vec<String>` shows whole), and every run of whitespace (newlines included) becomes one space.
 */
export function plainText(md: string): string {
  if (typeof md !== 'string' || !md) return ''
  const tree = parser.parse(md) as Node
  return textOf(tree).replace(/\s+/g, ' ').trim()
}

/**
 * Plain text written as markdown that `plainText` reads back as the same text: the marks that could start
 * emphasis, code, a link or an entity get a backslash. An underscore inside a word and an ampersand that is not
 * an entity stay as they are. A URL, and the target of a link, stay as written (a backslash in them would show
 * in the link), so the text reads back with its links whole.
 */
export function escapeMarkdown(plain: string): string {
  // Odd parts are a URL or a link target: kept as written.
  return plain
    .split(/(https?:\/\/\S+|www\.\S+|\]\([^)\n]*\))/)
    .map((part, i) =>
      i % 2 ? part : part.replace(/[\\`*~[\]<>]|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&'),
    )
    .join('')
}
