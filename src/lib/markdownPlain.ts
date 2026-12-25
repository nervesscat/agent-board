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

/**
 * A parsed text with each `<br>` in a table cell made the line break it stands for. A cell is one line of markdown, so
 * that tag is how the editor and agents write a second line in one. Any other HTML stays the words it is.
 */
export function cellBreaks<T extends Node>(tree: T, inCell = tree.type === 'tableCell'): T {
  if (inCell && tree.type === 'html' && /^<br\s*\/?>$/i.test(tree.value ?? '')) {
    tree.type = 'break'
    delete tree.value
  }
  for (const child of tree.children ?? []) cellBreaks(child, inCell || child.type === 'tableCell')
  return tree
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
  const tree = cellBreaks(parser.parse(md) as Node)
  return textOf(tree).replace(/\s+/g, ' ').trim()
}

/** The spans of `plain` that the parser reads as a bare URL: a link whose source is its own text (no brackets). */
function bareUrlSpans(plain: string): [number, number][] {
  const spans: [number, number][] = []
  const walk = (node: Node & { position?: { start: { offset?: number }; end: { offset?: number } } }) => {
    if (node.type === 'link' && node.position) {
      const start = node.position.start.offset ?? 0
      const end = node.position.end.offset ?? 0
      if (plain.slice(start, end) === textOf(node)) spans.push([start, end])
    }
    for (const child of node.children ?? []) walk(child as typeof node)
  }
  walk(parser.parse(plain) as typeof parserNodeShape)
  return spans.sort((a, b) => a[0] - b[0])
}

// Shape of a parsed root with positions, for the walk above.
const parserNodeShape = null as unknown as Node & {
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** The marks that get a backslash in escaped text (an underscore only at a word's edge, an ampersand only before an entity). */
const ESCAPED = /[\\`*~[\]<>]|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu

/** A URL with a backslash in it: a link reads the backslash as text, so such a URL cannot be escaped in place. */
const URL_WITH_BACKSLASH = /(https?:\/\/|www\.)\S*\\/

/**
 * Plain text written as markdown that `plainText` reads back as the same text: the marks that could start
 * emphasis, code, a link or an entity get a backslash. An underscore inside a word and an ampersand that is not
 * an entity stay as they are. A bare URL that the parser reads as a link stays as written when nothing in it needs
 * a backslash. When the escaped text would still not read back as it was, or would put a backslash into a URL (a
 * link keeps it), the words go in a code span, whose text is literal. One parse for the URLs, one for the check.
 */
export function escapeMarkdown(input: string): string {
  // A name is one line: every line terminator inside it (CRLF, CR, LF, U+2028, U+2029) becomes a space, so it cannot
  // split a list item or a paragraph. Tabs and form feeds are not line ends and stay as they are.
  const plain = input.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ')
  const words = plain.replace(/\s+/g, ' ').trim()
  const spans = bareUrlSpans(plain).filter(([start, end]) => !/[\\`*~[\]<>&]/.test(plain.slice(start, end)))
  let out = ''
  let at = 0
  for (const [start, end] of spans) {
    out += plain.slice(at, start).replace(ESCAPED, '\\$&') + plain.slice(start, end)
    at = end
  }
  out += plain.slice(at).replace(ESCAPED, '\\$&')
  if (plainText(out) !== words || URL_WITH_BACKSLASH.test(out)) return codeSpan(words)
  return out
}

/** The words in a code span: a fence longer than any backtick run in them, padded when they start or end with one. */
function codeSpan(words: string): string {
  const longest = Math.max(0, ...(words.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = /^`|`$/.test(words) ? ' ' : ''
  return `${fence}${pad}${words}${pad}${fence}`
}
