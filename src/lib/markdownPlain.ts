import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

/**
 * Nodes whose children are separate blocks or rows: a space goes between them. A paragraph, a heading or a cell
 * holds inline children, which join with no space (`x**d**y` reads `xdy`).
 */
const SPACED = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'fold'])

const parser = unified().use(remarkParse).use(remarkGfm)

interface Node {
  type: string
  value?: string
  alt?: string | null
  open?: boolean
  /** The how-manieth fold of its text it is. */
  place?: number
  children?: Node[]
}

/**
 * A parsed text with each `<br>` in a table cell made the line break it stands for. A cell is one line of markdown, so
 * that tag is how the editor and agents write a second line in one. Any other HTML stays the words it is.
 */
function cellBreaks<T extends Node>(tree: T, inCell = tree.type === 'tableCell'): T {
  if (inCell && tree.type === 'html' && /^<br\s*\/?>$/i.test(tree.value ?? '')) {
    tree.type = 'break'
    delete tree.value
  }
  for (const child of tree.children ?? []) cellBreaks(child, inCell || child.type === 'tableCell')
  return tree
}

const FOLD_TAG = /<\/?(?:details|summary)\b/i
const FOLD_TAGS =
  /(<details(?:\s+open(?:=(?:"[^"]*"|'[^']*'|\w+))?)?\s*>|<\/details\s*>|<summary\s*>[\s\S]*?<\/summary\s*>)/i

/**
 * A parsed text with each `<details><summary>…</summary> … </details>`, the fold agents know from GitHub, made a `fold`
 * of a `foldTitle` and the blocks it holds. One that is not whole (no title, never closed) stays the words it is.
 */
function folds(tree: Node, count = { folds: 0 }): void {
  const children = tree.children
  if (!children) return
  for (const child of children) folds(child, count)
  if (!children.some((c) => c.type === 'html' && FOLD_TAG.test(c.value ?? ''))) return
  const root: Node[] = []
  const inside: Node[][] = [root]
  const closeIfTitled = () => inside.length > 1 && inside.pop()![0]?.type === 'foldTitle'
  for (const child of children) {
    // A tag and what touches it are one piece of HTML: its parts are taken apart, and the words between read as markdown.
    const parts =
      child.type === 'html' && FOLD_TAG.test(child.value ?? '') ? child.value!.split(FOLD_TAGS) : [child]
    for (const part of parts) {
      const here = inside.at(-1)!
      if (typeof part !== 'string') here.push(part)
      else if (/^<details/i.test(part)) {
        const fold: Node = { type: 'fold', open: /\sopen/i.test(part), place: count.folds++, children: [] }
        here.push(fold)
        inside.push(fold.children!)
      } else if (/^<\/details/i.test(part)) {
        if (!closeIfTitled()) return
      } else if (/^<summary/i.test(part)) {
        if (inside.length === 1 || here.length) return
        // The words of the title: bold or a heading in it is how GitHub's are made to stand out, which a title here does.
        const words = part.replace(/<[^>]+>/g, '').trim()
        if (!words) return
        const [line] = (parser.parse(words) as Node).children ?? []
        here.push({
          type: 'foldTitle',
          children: line?.type === 'paragraph' ? line.children : [{ type: 'text', value: words }],
        })
      } else if (part.trim()) {
        const inner = parser.parse(part.trim()) as Node
        if (FOLD_TAG.test(part)) return
        here.push(...(inner.children ?? []))
      }
    }
  }
  if (inside.length === 1) tree.children = root
}

const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i

/** GitHub's marked quotes: a quote that opens with `[!WARNING]` opens with the word, in bold, and not with its mark. */
function alerts(tree: Node): void {
  for (const child of tree.children ?? []) alerts(child)
  const first = tree.type === 'blockquote' && tree.children?.[0]
  const mark = first && first.type === 'paragraph' && first.children?.[0]
  const kind = mark && mark.type === 'text' && ALERT.exec(mark.value ?? '')
  if (!kind) return
  const word = kind[1]!
  const title = { type: 'text', value: `${word[0]!.toUpperCase()}${word.slice(1).toLowerCase()}:` }
  const rest = mark.value!.slice(kind[0].length)
  first.children!.splice(0, 1, { type: 'strong', children: [title] }, { type: 'text', value: ` ${rest}` })
}

/** A parsed text as it is shown: the breaks in its table cells, its folds and its marked quotes. */
export function asShown<T extends Node>(tree: T): T {
  cellBreaks(tree)
  folds(tree)
  alerts(tree)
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
  const tree = asShown(parser.parse(md) as Node)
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
