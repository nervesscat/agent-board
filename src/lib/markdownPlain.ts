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

/**
 * Plain text written as markdown that `plainText` reads back as the same text: the marks that could start
 * emphasis, code, a link or an entity get a backslash. An underscore inside a word and an ampersand that is not
 * an entity stay as they are. A bare URL that the parser reads as a link stays as written, so no backslash shows
 * in it, but only where the whole text then reads back as it was: a URL the escaping of its neighbours would
 * change is escaped like the rest.
 */
export function escapeMarkdown(plain: string): string {
  const escape = (text: string) =>
    text.replace(/[\\`*~[\]<>]|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
  const build = (spans: [number, number][]) => {
    let out = ''
    let at = 0
    for (const [start, end] of spans) {
      out += escape(plain.slice(at, start)) + plain.slice(start, end)
      at = end
    }
    return out + escape(plain.slice(at))
  }
  const words = plain.replace(/\s+/g, ' ').trim()
  let spans = bareUrlSpans(plain)
  for (;;) {
    const out = build(spans)
    if (plainText(out) === words) return out
    // A URL that the escaping of its neighbours turns into an autolink keeps the backslashes: when nothing reads
    // back, the words go in a code span, whose text is literal.
    if (!spans.length) return codeSpan(words)
    spans = spans.slice(0, -1)
  }
}

/** The words in a code span: a fence longer than any backtick run in them, padded when they start or end with one. */
function codeSpan(words: string): string {
  const longest = Math.max(0, ...(words.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = /^`|`$/.test(words) ? ' ' : ''
  return `${fence}${pad}${words}${pad}${fence}`
}
