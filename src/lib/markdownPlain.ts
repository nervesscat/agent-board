import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

/** Nodes whose children are separate blocks or cells: a space goes between them. */
const SPACED = new Set([
  'root',
  'paragraph',
  'heading',
  'blockquote',
  'list',
  'listItem',
  'table',
  'tableRow',
  'tableCell',
])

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
      return node.alt ?? ''
    case 'break':
      return ' '
    case 'html':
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
 * cells, HTML is dropped, and every run of whitespace (newlines included) becomes one space.
 */
export function plainText(md: string): string {
  if (typeof md !== 'string' || !md) return ''
  const tree = parser.parse(md) as Node
  return textOf(tree).replace(/\s+/g, ' ').trim()
}
