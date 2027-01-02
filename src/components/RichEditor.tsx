import {
  type AnyExtension,
  type ChainedCommands,
  type Editor,
  Extension,
  InputRule,
  type JSONContent,
  Mark,
  Node as EditorNode,
  type MarkdownLexerConfiguration,
  type MarkdownParseHelpers,
  type MarkdownRendererHelpers,
  type MarkdownToken,
  PasteRule,
  type RenderContext,
} from '@tiptap/core'
import Blockquote from '@tiptap/extension-blockquote'
import CodeBlock from '@tiptap/extension-code-block'
import Image from '@tiptap/extension-image'
import {
  detectMarkerType,
  getListMarker,
  ListItem,
  markerToStart,
  OrderedList,
  TaskItem,
  TaskList,
} from '@tiptap/extension-list'
import { Lexer, Marked, type MarkedOptions, Tokenizer, type Tokens, type marked } from 'marked'
import { Table, TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import { closeHistory } from '@tiptap/pm/history'
import { DOMParser, Fragment, type Node, type ResolvedPos, type Schema, Slice } from '@tiptap/pm/model'
import { AllSelection, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import { findWrapping, liftTarget } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import {
  Bold,
  Code,
  Heading2,
  Italic,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  Paperclip,
  Quote,
  SquareCode,
  Strikethrough,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

import { LinkButton } from '#/components/LinkButton'
import { Tip } from '#/components/ui/tooltip'
import {
  breaksAbove,
  columnsOf,
  expandTabs,
  fenceLines,
  isUnderline,
  joined,
  joinDeepLines,
  type LineOnPage,
  linesOnPage,
  withoutIndent,
} from '#/lib/markdownLines'
import { editorLanguage, hasFormatting, kindOfPaste, withAddresses, withWordLists } from '#/lib/pasted'
import { findPlace, type TextPlace } from '#/lib/textPlace'
import { cn } from '#/lib/utils'

/**
 * A fenced code block: its opening fence, then its lines, then a closing fence of the same kind and length. Only the
 * markers of the lists and quotes it sits in (the first group) come before the opening fence on its line, and a backtick
 * fence has no other backtick after it there: a fence named in inline code (` ``` `) opens nothing. A closing fence may
 * carry the quote markers too, and a longer or shorter fence inside the block does not close it.
 */
const FENCED_CODE =
  /^((?:[ \t>]|(?:[-+*]|\d+[.)]|\[[ xX]\])[ \t])*)(`{3,}(?=[^`\n]*\n)|~{3,})[^\n]*\n(?:[\s\S]*?\n)?[ \t>]*\2[ \t]*$/gm

/**
 * The serializer leaves extra blank lines around tables and at the end. Collapse them, outside code
 * blocks, where blank lines are part of the code. It also writes an empty list item as a marker and a
 * space; a marker alone reads back as a list, one with a space after it does not, so the space goes. A heading of
 * spaces alone is written with its spaces as entities: a heading with nothing in it does not read back, and a line of
 * spaces does not either.
 */
export function tidy(markdown: string): string {
  // The text at the even indexes, the code blocks (fences included) at the odd ones.
  const parts: string[] = []
  let last = 0
  for (const block of markdown.matchAll(FENCED_CODE)) {
    const at = (block.index ?? 0) + block[1].length
    const end = (block.index ?? 0) + block[0].length
    parts.push(markdown.slice(last, at), markdown.slice(at, end))
    last = end
  }
  parts.push(markdown.slice(last))
  return parts
    .map((part, i) => {
      if (i % 2) return part
      // A line that ends where a code block starts is not an empty item: its marker is followed by the block.
      const lineEnd = i === parts.length - 1 ? '$' : '(?=\\n)'
      return part
        .replace(/\n{3,}/g, '\n\n')
        .replace(new RegExp(`^([ \\t]*[-+*])[ \\t]+${lineEnd}`, 'gm'), '$1')
        .replace(
          /^(#{1,6}) ( +)$/gm,
          (_line, hashes: string, spaces: string) => `${hashes} ${'&#32;'.repeat(spaces.length)}`,
        )
    })
    .join('')
    .trimEnd()
}

/** The character of an HTML code (`&rarr;`), as the page reads it: the same parser says. A name it does not know stays as it is. */
const codeParser = unified().use(remarkParse)
const codes = new Map<string, string>()
function decodeCode(code: string): string {
  let char = codes.get(code)
  if (char === undefined) {
    const [block] = codeParser.parse(code).children
    const text = block?.type === 'paragraph' ? block.children[0] : undefined
    codes.set(code, (char = text?.type === 'text' ? text.value : code))
  }
  return char
}

/** A link or a picture with the codes in its address and its title decoded, as the page has them. */
function decodeTarget<T>(token: T): T {
  const target = token as { href?: string; title?: string | null } | undefined
  const decode = (text: string) => text.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]*);/gi, decodeCode)
  if (target?.href) target.href = decode(target.href)
  if (target?.title) target.title = decode(target.title)
  return token
}

/** A tag, by the reader's own rule for one. */
const TAG = Lexer.rules.inline.gfm.tag.source.replace(/(^|\|)\^/g, '$1')
/** Whether a line starts a block of HTML: the page shows every line of it as written, up to the next blank one. */
const opensHtmlBlock = (line: string) => Lexer.rules.block.gfm.html.test(`${line}\n`)

/**
 * What the reader skips when it looks for the end of a style. Marked skips everything between a `<` and a `>`, also where
 * there is no tag but words (`i<b and **j**>k`), and would leave the marks in them as text: here only a tag or an address is.
 */
const styleSkip = new RegExp(
  Lexer.rules.inline.gfm.blockSkip.source.replace(
    '<(?! )[^<>]*?>',
    () => `${TAG}|${Lexer.rules.inline.gfm.autolink.source.slice(1)}`,
  ),
  'g',
)
class ReaderLexer extends Lexer {
  constructor(options?: MarkedOptions) {
    super(options)
    const { rules } = this.options.tokenizer!
    rules.inline = { ...rules.inline, blockSkip: styleSkip }
  }
}

/**
 * The markdown reader of the editor: marked, on an instance of its own, so that what is read differently here stays here.
 * The tokenizer calls are the library's own, so the lexer's state for links stays as it is. The reader is typed as
 * marked's default instance, which the markdown package takes.
 */
export const markdownReader = new Marked().use({
  tokenizer: {
    inlineText(src) {
      const token = Tokenizer.prototype.inlineText.call(this as Tokenizer, src)
      // The library decodes only a few codes (`&lt;`, `&amp;`, …); any other would stay as its letters.
      if (token)
        token.text = token.text.replace(/&[a-z][a-z\d]*;/gi, (code) =>
          decodeCode(code).replace(/&/g, '&amp;'),
        )
      // The space the editor writes before a tag at the start of a line (see `escapeLineStart`).
      if (token && /(?:^|\n)&#32; *$/.test(token.raw) && opensHtmlBlock(src.slice(token.raw.length)))
        token.text = token.text.replace(/&#32;( *)$/, '$1')
      return token
    },
    tag(src) {
      // The page shows a tag as written, so it is the text it is (see `TagAsText`).
      const raw = (this as Tokenizer).rules.inline.tag.exec(src)?.[0]
      return raw ? ({ type: 'tag', raw, text: raw } as unknown as Tokens.Tag) : undefined
    },
    url(src) {
      // The page does not link one of these, nor a version (`vite@7.1.2`): an e-mail address ends in a letter there.
      if (/^ftp:/i.test(src)) return undefined
      const link = Tokenizer.prototype.url.call(this as Tokenizer, src)
      return link?.href.startsWith('mailto:') && !/[a-z]$/i.test(link.raw) ? undefined : link
    },
    reflink(src, links) {
      return decodeTarget(Tokenizer.prototype.reflink.call(this as Tokenizer, src, links))
    },
    def(src) {
      const token = Tokenizer.prototype.def.call(this as Tokenizer, src)
      // The lexer drops an address line whose label it has seen, and a list's lines can be lexed twice (see
      // `readFirstList`). Such a line gets a label no text can have, so it stays and the first address still counts.
      const { links } = (this as Tokenizer).lexer.tokens
      while (token && links[token.tag]) token.tag += '\n'
      return token
    },
    blockquote(src) {
      if (!/^ {0,3}>/.test(src)) return undefined
      // Without its `>`, a line is in the quote only if it is more of a text in it. Marked also takes one after an empty line
      // of the quote, one that starts a numbered list, and one with a deep indent as code.
      const lines = src.slice(0, /\n[ \t]*\n/.exec(src)?.index).split('\n')
      const onPage = linesOnPage(lines)
      const end = lines.findIndex((line, i) => i > 0 && !/^ {0,3}>/.test(line) && !onPage[i].moreText)
      const quoted = lines.slice(0, end < 0 ? undefined : end)
      const read = joinDeepLines(quoted, (line, { inCode }) => {
        if (/^ {0,3}>/.test(line)) return inCode ? line : expandTabs(line)
        return `> ${isUnderline(line) ? '\\' : ''}${line.trimStart()}`
      })
      const token = Tokenizer.prototype.blockquote.call(this as Tokenizer, `${read.lines.join('\n')}\n`)
      if (!token) return undefined
      const count = token.raw.replace(/\n$/, '').split('\n').length
      return { ...token, raw: quoted.slice(0, read.from[count] ?? quoted.length).join('\n') }
    },
    table(src) {
      // A numbered list ends a table on the page, from any number.
      const end = /\n {0,3}\d{1,9}[.)](?:\s|$)/.exec(src)?.index
      return Tokenizer.prototype.table.call(this as Tokenizer, src.slice(0, end))
    },
    lheading(src) {
      const heading = Tokenizer.prototype.lheading.call(this as Tokenizer, src)
      if (heading || !/^ {0,3}#[^\s#]/.test(src)) return heading
      // Marked misses one that starts with a `#` that is text, so it reads another letter there.
      const other = Tokenizer.prototype.lheading.call(this as Tokenizer, src.replace('#', 'a'))
      if (!other) return undefined
      const text = `#${other.text.slice(1)}`
      return {
        ...other,
        raw: src.slice(0, other.raw.length),
        text,
        tokens: (this as Tokenizer).lexer.inline(text),
      }
    },
    list(src) {
      return numberedList(this as Tokenizer, src) ?? bulletList(this as Tokenizer, src)
    },
    link(src) {
      const token = decodeTarget(Tokenizer.prototype.link.call(this as Tokenizer, src))
      // A picture that links somewhere is one picture with its address, not a link around text.
      const [picture] = token?.tokens ?? []
      if (!token || token.tokens?.length !== 1 || picture?.type !== 'image') return token
      return { ...picture, type: 'image', raw: token.raw, link: token.href } as unknown as Tokens.Image
    },
  },
}) as unknown as typeof marked
markdownReader.Lexer = ReaderLexer as typeof markdownReader.Lexer

/**
 * The address of a link or a picture, and its title, as markdown reads them between `(` and `)`. A space ends an address
 * there, so it is written as `%20`; a parenthesis without its pair, a backslash and a code (`&amp;`) are escaped, and so
 * are the quotes in a title.
 */
function linkTarget(href?: string | null, title?: string | null): string {
  const escapeCodes = (text: string) => text.replace(/\\/g, '\\\\').replace(/&(?=#?\w+;)/g, '&amp;')
  let address = escapeCodes(href ?? '')
    .replace(/\s/g, encodeURIComponent)
    .replace(/^</, '%3C')
  if (!hasPairedParentheses(address)) address = address.replace(/[()]/g, '\\$&')
  return title ? `${address} "${escapeCodes(title).replace(/"/g, '\\"')}"` : address
}

function hasPairedParentheses(text: string): boolean {
  let open = 0
  for (const char of text) {
    if (char === '(') open++
    if (char === ')' && --open < 0) return false
  }
  return open === 0
}

/**
 * A picture, with the address it links to (`[![CI](/icon.svg)](https://ci.example.com/run/1)`) as its `href`. The link
 * is one thing with the picture: it is written around the picture as it was read.
 */
const ImageWithLink = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), href: { default: null } }
  },
  parseMarkdown: (token, helpers) => {
    const link = (token as { link?: string }).link
    return helpers.createNode('image', {
      src: token.href,
      title: token.title,
      alt: token.text,
      href: link ?? null,
    })
  },
  renderMarkdown(node) {
    const { src, alt, title, href } = node.attrs ?? {}
    const picture = `![${alt ?? ''}](${linkTarget(src, title)})`
    return href ? `[${picture}](${linkTarget(href)})` : picture
  },
})

/** The markdown of an empty paragraph, and of a non-breaking space: a line the markdown parser keeps. */
const EMPTY_PARAGRAPH_MARKDOWN = '&nbsp;'
const NBSP_CHAR = '\xA0'

/** The characters the serializer escapes in plain text, and the stand-ins (Unicode noncharacters) it leaves as they are. */
const ESCAPED_CHARS = '\\`*_[]~&<>'
const STAND_IN = 0xfdd0
/** Text the serializer writes as it is: `renderInline` puts the characters back once the rest is escaped. */
const bare = (text: string) =>
  text.replace(/[\\`*_[\]~&<>]/g, (char) => String.fromCharCode(STAND_IN + ESCAPED_CHARS.indexOf(char)))
const unbare = (text: string) =>
  text.replace(/[﷐-﷙]/g, (char) => ESCAPED_CHARS[char.charCodeAt(0) - STAND_IN])

/** Whether a tag holds an address, which the page links in an escaped tag. */
const holdsAddress = (tag: string) => /:\/\/|www\.|@/i.test(tag)
/** A tag, or where a web or an e-mail address may start: not inside a word, and no e-mail address after a `/`. */
const TAG_OR_ADDRESS = new RegExp(
  String.raw`${TAG}|(?<![a-z])https?:\/\/|(?<![\p{L}\p{N}])www\.|(?<![\p{L}\p{N}._+\-\/])[a-z\d._+\-]+@`,
  'giu',
)

/** The address at the start of a text, by the reader's own rule for where it ends (a full stop after it is not part of it). */
function addressAt(text: string): { raw: string; href: string } | undefined {
  const [word] = text.split(/[\s<>]/, 1)
  // The rule alone, not a read of the whole word: that would take seconds for a long one with many `@` in it.
  const link = new markdownReader.Lexer(markdownReader.defaults).options.tokenizer?.url(word)
  return link ? { raw: link.raw, href: link.href } : undefined
}

/**
 * A text with the addresses in it written as the page shows them. A tag that holds one (`<a href="https://…">`) stays as it
 * is: the page shows it as written. Any other is the link it is on the page, also one that is no link in the editor yet, as
 * nothing was typed after it: as text its `_` and `&` would be escaped, and an address keeps the escapes as a part of it.
 */
function writeAddresses(node: JSONContent): JSONContent[] {
  if (!node.text || hasMark(node, 'code') || hasMark(node, 'footnote')) return [node]
  const { text } = node
  const parts: JSONContent[] = []
  let at = 0
  const add = (end: number, part: JSONContent) => {
    if (part.text) parts.push(part)
    at = end
  }
  for (const { 0: found, index } of text.matchAll(TAG_OR_ADDRESS)) {
    if (index < at) continue
    const isTag = found.startsWith('<')
    const link = isTag || linkOf(node) !== undefined ? undefined : addressAt(text.slice(index))
    if (!link && !(isTag && holdsAddress(found))) continue
    add(index, { ...node, text: text.slice(at, index) })
    if (link) {
      const marks = [...(node.marks ?? []), { type: 'link', attrs: { href: link.href } }]
      add(index + link.raw.length, { ...node, text: link.raw, marks })
    } else add(index + found.length, { ...node, text: bare(found) })
  }
  add(text.length, { ...node, text: text.slice(at) })
  return parts
}

/** A block's marker alone on a line, which the reader keeps as text in a numbered item (see `orderedItemTokens`). */
const bareMarker = /^(?:\d{1,9}[.)]|#{1,6}|\+)$/
/** Whether the text being written is in a numbered item. */
let inNumberedItem = false

/**
 * The lines of a paragraph, so that each reads back as the text it is and not as a block. A heading, a list item or a divider
 * gets a backslash; under another line only a 1 with text after it starts a numbered list. An indent that would make code of
 * the first line, or that a list item would take a part of after a line break, has its first character written as its code.
 * The serializer escapes the other marks a block starts with wherever they are, and `renderInline` a line that would
 * underline the one above it.
 *
 * A tag that is written as it is would start a block of HTML, so a space goes before it, which the reader takes off.
 */
function escapeLineStarts(text: string, afterBox: boolean): string {
  return text
    .split('\n')
    .map((line, i, lines) => {
      const isFirst = !lines[i - 1]?.trim()
      const afterBreak = / {2}$/.test(lines[i - 1] ?? '')
      if ((isFirst || afterBreak) && /^[ \t]+\S/.test(line) && columnsOf(line) >= 4)
        return `&#${line.charCodeAt(0)};${line.slice(1)}`
      // The first line of a checkbox's text comes after its box.
      if ((afterBox && !i) || (inNumberedItem && bareMarker.test(line))) return line
      if (opensHtmlBlock(line)) return `&#32;${line}`
      const number = isFirst ? /^ {0,3}\d{1,9}(?=[.)](?:\s|$))/ : /^ {0,3}1(?=[.)][ \t]+\S)/
      return line.replace(/^ {0,3}(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|-{3,}\s*$)/, '$&\\').replace(number, '$&\\')
    })
    .join('\n')
}

/** Bold and italic, whose marks run into one another, and strikethrough. */
const STARS = ['bold', 'italic']
const STYLES = [...STARS, 'strike']
/** Whether markdown takes a character for punctuation, and for a letter. The two readers disagree on an emoji: both. */
const isPunctuation = (char: string) => /[\p{P}\p{S}]/u.test(char)
const isLetter = (char: string) => char.length > 1 || !(/\s/.test(char) || isPunctuation(char))
const asCode = (char: string) => `${bare('&')}#x${char.codePointAt(0)!.toString(16)};`

const linkOf = (node?: JSONContent): string | undefined =>
  node?.marks?.find((mark) => mark.type === 'link')?.attrs?.href

/**
 * Texts side by side, with the character next to a style's mark written as its code (`**Warning!**&#x64;o`) where the
 * mark would not count: markdown does not end a style between punctuation and a letter, nor start one between a letter
 * and punctuation. A code starts and ends with punctuation, so the mark counts, and the text reads the same.
 */
function encodeNeighbours(nodes: JSONContent[]): JSONContent[] {
  const starts = new Set<number>()
  const ends = new Set<number>()
  for (let i = 1; i < nodes.length; i++) {
    const [left, right] = [nodes[i - 1], nodes[i]]
    if (!left.text || !right.text) continue
    const ending = STYLES.filter((style) => hasMark(left, style) && !hasMark(right, style))
    const starting = STYLES.filter((style) => hasMark(right, style) && !hasMark(left, style))
    // The marks that end on the left stand between the text and those that start on the right, unless they are one run.
    const oneRun = STARS.some((s) => ending.includes(s)) && STARS.some((s) => starting.includes(s))
    const last = [...unbare(left.text)].at(-1)!
    const first = [...unbare(right.text)][0]
    const endFails =
      ending.length > 0 &&
      (oneRun || !starting.length) &&
      markStandsByPunctuation(nodes, i - 1, -1, last, ending)
    const startFails =
      starting.length > 0 &&
      (oneRun || !ending.length) &&
      markStandsByPunctuation(nodes, i, 1, first, starting)
    const underscoreEnds = !starting.length && goesOn(nodes, i - 1)
    if (endFails || underscoreEnds || (oneRun && first.length > 1))
      if (canEncode(right, left, first)) starts.add(i)
    if (startFails || (oneRun && last.length > 1)) if (canEncode(left, right, last)) ends.add(i - 1)
  }
  return nodes.map((node, i) => {
    if (!node.text) return node
    const chars = [...node.text]
    if (starts.has(i)) chars[0] = asCode(chars[0])
    if (ends.has(i) && !(starts.has(i) && chars.length === 1)) chars.push(asCode(chars.pop()!))
    return { ...node, text: chars.join('') }
  })
}

/** Whether the character of `node` next to `other` is one to encode: a letter, with no mark of code or a link before it. */
const canEncode = (node: JSONContent, other: JSONContent, char: string) =>
  isLetter(char) && !hasMark(node, 'code') && (!linkOf(node) || linkOf(node) === linkOf(other))

/**
 * Whether the marks of `styles`, which end (`step` -1) or start (1) with the text at `index`, have punctuation on their
 * inner side: that of the text, of code, of a link inside the style, or another mark. A style inside a link stands next
 * to the link's own bracket, so its outer side is never a letter.
 */
function markStandsByPunctuation(
  nodes: JSONContent[],
  index: number,
  step: 1 | -1,
  char: string,
  styles: string[],
): boolean {
  const link = linkOf(nodes[index])
  if (link !== undefined && link !== linkOf(nodes[index - step])) {
    let beyond = index
    while (nodes[beyond] && linkOf(nodes[beyond]) === link) beyond += step
    return styles.some((style) => nodes[beyond] && hasMark(nodes[beyond], style))
  }
  return (
    isPunctuation(char) || hasMark(nodes[index], 'code') || (styles.includes('strike') && styles.length > 1)
  )
}

/**
 * Whether italic or bold at `index` goes on after the style around it ended (see `REOPENED`), so it is written with
 * underscores: one never ends before a letter.
 */
function goesOn(nodes: JSONContent[], index: number): boolean {
  return STARS.some((style) => {
    if (!hasMark(nodes[index], style) || (nodes[index + 1] && hasMark(nodes[index + 1], style))) return false
    let start = index
    while (start > 0 && hasMark(nodes[start - 1], style)) start--
    if (start === index || start === 0) return false
    const around = (at: number, other: string) => hasMark(nodes[at], other)
    return STYLES.some(
      (other) => around(start - 1, other) && around(start, other) && !around(start + 1, other),
    )
  })
}

/**
 * The inline text of a paragraph or a heading. In a table cell a non-breaking space is written as its code: the table
 * extension makes one space of any other whitespace.
 */
function renderInline(content: JSONContent[], h: MarkdownRendererHelpers, inCell = false): string {
  const children = splitCode(content.flatMap(writeAddresses)).map((node, i, nodes) => {
    if (!node.text || hasMark(node, 'code')) return node
    let { text } = node
    if (inCell) text = text.replaceAll(NBSP_CHAR, bare(EMPTY_PARAGRAPH_MARKDOWN))
    // A `!` right before a link would make a picture of it.
    if (text.endsWith('!') && linkOf(nodes[i + 1]) && linkOf(nodes[i + 1]) !== linkOf(node))
      text = `${text.slice(0, -1)}${bare('\\')}!`
    // A line of `=` or `-` alone would make a heading of the line above it, and one of `-` and `|` a table. (A cell has no lines.)
    if (!inCell) {
      const startsLine = nodes[i - 1]?.type === 'hardBreak'
      const endsLine = !nodes[i + 1] || nodes[i + 1].type === 'hardBreak'
      text = text.replace(
        /(^|\n)([ \t]*)(?=(?:=+|-+|(?=[^\n]*[|:])[ \t|:-]*-[ \t|:-]*)[ \t]*(\n|$))/g,
        (start, before: string, indent: string, after: string) =>
          (before || startsLine) && (after || endsLine) ? `${before}${indent}${bare('\\')}` : start,
      )
    }
    return { ...node, text }
  })
  return unbare(h.renderChildren(encodeNeighbours(children)))
}

const hasMark = (node: JSONContent, type: string) => Boolean(node.marks?.some((mark) => mark.type === type))

/**
 * The paragraph, read and written as the markdown library does, with one difference: a paragraph that follows a checklist
 * and starts with a space is written with `&#32;` in front. Read back, `- [ ] a` and then a line of ` b` loses the first
 * letters of ` b`; the entity keeps the space and the text.
 */
const Paragraph = EditorNode.create({
  name: 'paragraph',
  priority: 1000,
  group: 'block',
  content: 'inline*',
  parseHTML: () => [{ tag: 'p' }],
  renderHTML: ({ HTMLAttributes }) => ['p', HTMLAttributes, 0],
  parseMarkdown: (token, helpers) => {
    const tokens = token.tokens || []
    if (tokens.length === 1 && tokens[0].type === 'image') return helpers.parseChildren([tokens[0]])
    const content = helpers.parseInline(tokens)
    const isEmptyMarker = (s?: string) => s === EMPTY_PARAGRAPH_MARKDOWN || s === NBSP_CHAR
    if (
      tokens.length === 1 &&
      tokens[0].type === 'text' &&
      (isEmptyMarker(tokens[0].raw) || isEmptyMarker(tokens[0].text)) &&
      content.length === 1 &&
      content[0].type === 'text' &&
      isEmptyMarker(content[0].text)
    )
      return helpers.createNode('paragraph', undefined, [])
    return helpers.createNode('paragraph', undefined, content)
  },
  renderMarkdown: (node, h, ctx) => {
    const content = Array.isArray(node.content) ? node.content : []
    if (content.length === 0) {
      // An empty paragraph after an empty paragraph would vanish: it is written as a non-breaking space.
      // (An empty paragraph's JSON has no content at all.)
      const previous = ctx?.previousNode
      const previousEmpty = !(Array.isArray(previous?.content) && previous.content.length)
      return previous?.type === 'paragraph' && previousEmpty ? EMPTY_PARAGRAPH_MARKDOWN : ''
    }
    // The table writes its cells itself, so a paragraph in one has the table for its parent.
    const inCell = ctx?.parentType === 'table'
    const written = renderInline(content, h, inCell)
    // A cell has no lines, and a footnote's note is kept as it is written.
    const isNote = content.length === 1 && hasMark(content[0], 'footnote')
    const afterBox = ctx?.parentType === 'taskItem' && ctx.index === 0
    const text = inCell || isNote ? written : escapeLineStarts(written, afterBox)
    // A paragraph of spaces alone reads back as nothing, so its spaces are written as entities (not in a task item,
    // where the reader drops the entity's `&`, see below).
    if (/^ +$/.test(text) && ctx?.parentType !== 'taskItem') return text.replace(/ /g, '&#32;')
    // After a numbered or checklist list, a paragraph that starts with a space reads back inside the item unless the
    // space is written as an entity.
    // Inside a task item the reader drops the entity's `&` (the nested paragraph reads back as `#32;`), so there the space is written bare.
    const afterList =
      ctx?.parentType !== 'taskItem' &&
      (ctx?.previousNode?.type === 'taskList' || ctx?.previousNode?.type === 'orderedList')
    return afterList && text.startsWith(' ') ? `&#32;${text.slice(1)}` : text
  },
  addKeyboardShortcuts() {
    return { 'Mod-Alt-0': () => this.editor.commands.setNode(this.name) }
  },
})

/**
 * A line end inside a paragraph, as agents write who wrap their lines, is a space once the text is read. The editor keeps
 * it in the text, so that only what was edited changes, and draws it as that space (`soft-break` in styles.css): with the
 * line broken there, a wrapped text stood ragged while it was edited.
 */
function softBreaks(doc: Node): DecorationSet {
  const found: Decoration[] = []
  doc.descendants((node, pos, parent) => {
    if (!node.isText || parent?.type.spec.code) return
    for (let i = node.text!.indexOf('\n'); i >= 0; i = node.text!.indexOf('\n', i + 1))
      found.push(Decoration.inline(pos + i, pos + i + 1, { class: 'soft-break' }))
  })
  return DecorationSet.create(doc, found)
}
/**
 * After a key press the editor reads the paragraph back from the page, and its parser takes each line end in it for a
 * break somebody put there: one letter typed in a wrapped text broke all its lines for good. What is read from the
 * editor itself (a paragraph typed in, a piece of it copied) keeps its line ends as they are; a paste from elsewhere is
 * read as before.
 */
class OwnTextParser extends DOMParser {
  parse(...[dom, options]: Parameters<DOMParser['parse']>) {
    return super.parse(dom, asItIs(options))
  }
  parseSlice(...[dom, options]: Parameters<DOMParser['parseSlice']>) {
    return super.parseSlice(dom, asItIs(options))
  }
}
const asItIs = (options: Parameters<DOMParser['parse']>[1]): typeof options =>
  options?.preserveWhitespace === true ? { ...options, preserveWhitespace: 'full' } : options
const ownTextParser = (schema: Schema) => new OwnTextParser(schema, DOMParser.fromSchema(schema).rules)

const SoftBreaks = Extension.create({
  name: 'softBreaks',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        state: {
          init: (_, { doc }) => softBreaks(doc),
          apply: (tr, drawn) => (tr.docChanged ? softBreaks(tr.doc) : drawn),
        },
        props: {
          decorations(state) {
            return this.getState(state)
          },
          domParser: ownTextParser(this.editor.schema),
        },
      }),
    ]
  },
})

/**
 * HTML, as the text it is: the page shows it as written. The library would hand it to the schema, which drops every tag it
 * has no use for (`<button>`, `i<b and j>k`), but only in a browser.
 */
const TagAsText = Extension.create({
  name: 'tagAsText',
  markdownTokenName: 'tag',
  parseMarkdown: (token, helpers) => helpers.createTextNode(token.raw ?? ''),
})
const HtmlAsText = Extension.create({
  name: 'htmlAsText',
  markdownTokenName: 'html',
  parseMarkdown: (token, helpers) =>
    helpers.createNode('paragraph', undefined, [helpers.createTextNode((token.raw ?? '').trimEnd())]),
})

/** Inline nodes that can sit in a list item without a paragraph around them. */
const looseInline = ['text', 'hardBreak']

/**
 * The text a list item carries outside any paragraph (after a nested list, a checklist or a quote) comes from the markdown
 * reader as loose text, with its entities and escapes still in it. It is read as a paragraph of its own, its inline text
 * lexed like any paragraph's, so `&amp;`, `\_` and `&#32;` read back as the text they stand for.
 */
function looseTextAsParagraph(
  token: MarkdownToken,
  lexer: Pick<ItemLexer, 'inlineTokens'> = new markdownReader.Lexer(markdownReader.defaults),
): MarkdownToken {
  if (token.type !== 'text' || !token.raw) return token
  return {
    type: 'paragraph',
    raw: token.raw,
    text: token.text,
    tokens: lexer.inlineTokens(token.raw.replace(/\n$/, '')) as MarkdownToken[],
  }
}

/**
 * The blocks of an item as the page has them where a quote or a list is right under a text: a number at its start is text
 * there (`> 2. b`), as only a list from 1 with text can start right under a text.
 */
function numbersUnderTextAsText(tokens: MarkdownToken[] = [], lexer?: ItemLexer): MarkdownToken[] {
  const read: MarkdownToken[] = []
  for (const token of tokens) {
    const above = read.at(-1)
    const underText = /^(?:text|paragraph)$/.test(above?.type ?? '') && !/\n\s*\n$/.test(above?.raw ?? '')
    // A list from 0 stays a list, as the editor has long read it. The page has text for it.
    const isList = token.type === 'list' && /^ *0[.)][ \t]+\S/.test(token.raw ?? '')
    const blocks = underText && !isList ? [numberAsText(token, lexer)].flat() : [token]
    if (blocks[0] !== token && token.type === 'list' && blocks[0]?.type === 'paragraph' && above?.raw) {
      const raw = `${read.pop()?.raw?.replace(/\n$/, '')}\n${blocks.shift()?.raw}`
      read.push(looseTextAsParagraph({ type: 'text', raw }, lexer))
    }
    read.push(...blocks)
  }
  return read
}

function numberAsText(token: MarkdownToken, lexer?: ItemLexer): MarkdownToken | MarkdownToken[] {
  const startOf = (tokens?: MarkdownToken[]) =>
    tokens?.flatMap((child, i) => (i ? child : numberAsText(child, lexer)))
  if (token.type === 'blockquote') return { ...token, tokens: startOf(token.tokens) }
  if (token.type !== 'list' || token.typeMarker) return token
  if (token.ordered && !/^ *1[.)]\s+\S/.test(token.raw ?? '')) {
    const lines = (token.raw ?? '').split('\n')
    const { width } = stepMarker(lines[0])
    const text = lines
      .map((line, i) =>
        i ? withoutIndent(line, width, true) : line.trimStart().replace(/^\d+/, (number) => `${number}\\`),
      )
      .join('\n')
    return lexer
      ? lexer.blockTokens(text)
      : (new markdownReader.Lexer(markdownReader.defaults).lex(text) as MarkdownToken[])
  }
  return {
    ...token,
    items: token.items?.map((item, i) => (i ? item : { ...item, tokens: startOf(item.tokens) })),
  }
}

/**
 * A list item with each of its pictures in a paragraph, to be written as one: after a blank line. A picture is a block of
 * its own, and the library writes such a block on the next line, where markdown reads it as more of the bullet, quote or
 * text above it.
 */
function picturesAsParagraphs(item: JSONContent): JSONContent {
  const content = item.content?.map((child) =>
    child.type === 'image' ? { type: 'paragraph', content: [child] } : child,
  )
  return { ...item, content }
}

/**
 * The helpers an item's children are written with, where a divider that follows text gets a blank line in front: `---`
 * right under a line reads back as a heading, so the divider is written as a block of its own. So is a quote or a list that
 * starts with a number, which would be more of the text.
 */
function itemHelpers(node: JSONContent, h: MarkdownRendererHelpers): MarkdownRendererHelpers {
  const renderChild = (child: JSONContent, index: number) => {
    const text = h.renderChild?.(child, index) ?? h.renderChildren([child])
    const above = node.content?.[index - 1]
    // A checkbox with no text is the text `[ ]` on the page.
    const isBox = node.type === 'taskItem' && index === 1
    const underText = above?.type === 'paragraph' && (isBox || Boolean(above.content?.length))
    return underText &&
      !text.startsWith('\n') &&
      (child.type === 'horizontalRule' || startsWithNumber(child, true))
      ? `\n${text}`
      : text
  }
  // The first block is asked for again by `indentFirstBlock`: it is written once, or each level of a list doubles the work.
  const [first] = node.content ?? []
  let written: string | undefined
  const renderChildren: typeof h.renderChildren = (nodes, separator) =>
    Array.isArray(nodes) && nodes.length === 1 && nodes[0] === first
      ? (written ??= h.renderChildren(nodes, separator))
      : h.renderChildren(nodes, separator)
  return { ...h, renderChild, renderChildren }
}

/** Whether a quote or a list starts with a numbered list that is text right under a text (see `numbersUnderTextAsText`). */
function startsWithNumber(node?: JSONContent, outer = false): boolean {
  const first = node?.content?.[0]
  if (!outer && node?.type === 'orderedList' && !node.attrs?.type)
    return (node.attrs?.start ?? 1) !== 1 || !first?.content?.[0]?.content?.length || startsWithNumber(first)
  return /^(?:blockquote|bulletList|orderedList|listItem)$/.test(node?.type ?? '') && startsWithNumber(first)
}

/**
 * A list item whose first block is not a paragraph (a code block, say) has that block right after its marker. The library
 * writes the lines of that block after the first with no indent, so the item ends at the block's second line. Those lines
 * go under the marker, as the item's other blocks are written: under a numbered item's text, two spaces under a bullet.
 */
function indentFirstBlock(
  node: JSONContent,
  output: string,
  h: MarkdownRendererHelpers,
  ctx?: RenderContext,
): string {
  const first = node.content?.[0]
  if (!first || first.type === 'paragraph') return output
  const block = h.renderChildren([first])
  const at = output.indexOf(block)
  if (at < 0 || !block.includes('\n')) return output
  const marker = output.slice(0, at)
  const configured = h.indent('')
  // A numbered item's lines are aligned to its text, as the library does for its other blocks.
  const under =
    ctx?.parentType === 'orderedList' && configured.length < marker.length
      ? ' '.repeat(marker.length)
      : configured
  const lines = block.split('\n').map((line, i) => (i && line ? under + line : line))
  return marker + lines.join('\n') + output.slice(at + block.length)
}

/**
 * A list item's text after a block (a heading, say) is read as loose inline content, with no paragraph around it, so
 * the item does not read back as the editor has it. Those runs go in paragraphs of their own.
 */
const ListItemWithParagraphs = ListItem.extend({
  parseMarkdown(token, helpers) {
    const tokens = numbersUnderTextAsText(token.tokens).map((child) => looseTextAsParagraph(child))
    // Without its text, as the library would read one that starts with a number as text alone.
    const parsed = this.parent?.({ ...token, text: undefined, tokens }, helpers)
    if (!parsed || Array.isArray(parsed) || !parsed.content) return parsed ?? []
    const content: JSONContent[] = []
    let run: JSONContent[] = []
    const endRun = () => {
      if (run.length) content.push({ type: 'paragraph', content: run })
      run = []
    }
    for (const child of parsed.content) {
      if (looseInline.includes(child.type ?? '')) run.push(child)
      else {
        endRun()
        content.push(child)
      }
    }
    endRun()
    return { ...parsed, content }
  },
  renderMarkdown(item, h, ctx) {
    const node = picturesAsParagraphs(item)
    const helpers = itemHelpers(node, h)
    let output = indentFirstBlock(node, this.parent?.(node, helpers, ctx) ?? '', helpers, ctx)
    // A space at the start of the text would move the column the other blocks are read from.
    if (node.content?.[0]?.type === 'paragraph' && node.content.length > 1)
      output = output.replace(/^(\S+ ) +(?=\S)/, '$1')
    // A numbered list from 0: the library writes its items from 1 (it reads a start of 0 as 1), so the item's number is written here.
    if (ctx?.parentType === 'orderedList' && ctx.meta?.parentAttrs?.start === 0)
      output = output.replace(/^\d+/, String(ctx.index))
    // The library does not indent the lines of an item's first paragraph after the first, so one that starts like a
    // numbered step, or with a letter or a short word and a full stop (`No. `), would read back as the next step. It goes
    // under the step's text, as the item's other lines do. So does a line under an empty one, which would read back as text
    // after the list.
    if (ctx?.parentType === 'orderedList') {
      const width = /^\S+\s/.exec(output)?.[0].length ?? 0
      // Those lines are not indented, so one of `=` or `--` underlines nothing and needs no escape (see `renderInline`).
      output = output.replace(/^\\(?==+[ \t]*$|--[ \t]*$)/gm, '')
      const lines = output.split('\n')
      const leavesItem = (line: string, above: string) =>
        (columnsOf(line) < width && orderedItemLine.test(line)) ||
        /^\d+[.)]$/.test(line) ||
        (/^\S/.test(line) && /^(?:\d+[.)])?\s*$/.test(above))
      output = lines
        .map((line, i) => (i && leavesItem(line, lines[i - 1]) ? ' '.repeat(width) + line.trimStart() : line))
        .join('\n')
    }
    // In a bullet, a number at the start of a later line would leave the bullet as a step of its own.
    if (ctx?.parentType === 'bulletList') output = output.replace(/\n ?(?=\d{1,9}[.)](?:\s|$))/g, '\n  ')
    // A numbered step that starts with a checkbox keeps its brackets as written: the page draws the box from them.
    const [first] = node.content ?? []
    const text = first?.type === 'paragraph' ? (first.content?.[0]?.text ?? '') : ''
    if (ctx?.parentType !== 'orderedList' || !/^\[[ xX]\] /.test(text)) return output
    return output.replace(/^(\d+[.)] )\\\[([ xX])\\\]/, '$1[$2]')
  },
})

/**
 * A checklist, whose lines the library cuts by the marker's two columns whatever their indent is: a line of text that is
 * indented less would lose letters. Such a line gets the two columns first, and a list that is indented as a whole starts
 * at the first column.
 */
const TaskListAsOnPage = TaskList.extend({
  markdownTokenizer: {
    name: 'taskList',
    level: 'block',
    start: () => -1,
    tokenize(src, tokens, lexer) {
      const [blank] = /^(?:[ \t]*\n)*/.exec(src) ?? ['']
      if (!checkbox.test(src.slice(blank.length))) return undefined
      const list = readFirstList(src.slice(blank.length), (source) => taskListOf(source, tokens, lexer))
      return list && { ...list, raw: `${blank}${list.raw}` }
    },
  },
})

function taskListOf(
  source: string[],
  tokens: MarkdownToken[],
  lexer: MarkdownLexerConfiguration,
): MarkdownToken | undefined {
  let indent = columnsOf(source[0])
  // Whether the text above a line is the one right after a box.
  let inBoxText = false
  const { lines, from } = joinDeepLines(
    source,
    (raw, onPage) => {
      const { moreText, inCode, width } = onPage
      // The library takes a box with no text for one only if a space is after it.
      const line = inCode ? raw : expandTabs(raw).replace(/^(\s*[-+*][ \t]+\[[ xX]\])$/, '$1 ')
      if (!moreText) inBoxText = !inCode && /^\s*[-+*][ \t]+\[[ xX]\][ \t]/.test(line)
      if (isBoxText(line, onPage)) return keptBreak + ' '.repeat(width - indent) + line.trimStart()
      if (moreText && columnsOf(line) < width) return ' '.repeat(width - indent) + line.trimStart()
      if (!moreText && !inCode && columnsOf(line) < indent && line.trim()) indent = columnsOf(line)
      return columnsOf(line) - indent < 2 ? line.trimStart() : withoutIndent(line, indent, inCode)
    },
    // A line that would underline the text above it joins that.
    (line, onPage, breaks) => {
      const joins = isUnderline(line)
      if (isBoxText(line, onPage)) return joins
      return columnsOf(line) < onPage.width && (inBoxText || joins || (onPage.inHead && !breaks))
    },
  )
  /** A line of the text of a box, which the library would read as a text of its own. A tag there is read as HTML. */
  function isBoxText(line: string, { moreText, inHead }: LineOnPage) {
    return inBoxText && moreText && !inHead && !/^\s*<[a-z!/]/i.test(line)
  }
  const sourceOf = (count: number) => source.slice(0, from[count] ?? source.length).join('\n')
  const withBreaks = (text: string) => text.replaceAll(keptBreak, '\n')
  const inlineWithBreaks = (text: string) => text.replace(/\0 */g, '\n').trimStart()
  const list = TaskList.config.markdownTokenizer?.tokenize(
    lines.join('\n').replaceAll(`\n${keptBreak}`, keptBreak),
    tokens,
    {
      ...lexer,
      inlineTokens: (src) => lexer.inlineTokens(inlineWithBreaks(src)),
      blockTokens: (src) => lexer.blockTokens(withBreaks(src)),
    },
  )
  if (!list) return undefined
  const count = withBreaks(list.raw ?? '').split('\n').length - 1
  return { ...list, raw: count < source.length ? `${sourceOf(count)}\n` : sourceOf(count) }
}

/** A line break in the text of a box, which the library reads from one line only. No text has this character. */
const keptBreak = '\0'

const checkbox = /^ {0,3}[-+*][ \t]+\[[ xX]\]\s/

/**
 * Two blocks that depend on the text right above them, which marked's own readers are not told. A quote there can start with a
 * number that is text (see `numbersUnderTextAsText`). A line that starts with a tag under one with a letter (`a. text`)
 * is more of that text, as it is in a numbered step: as HTML it would be lost on the next save.
 */
const BlocksUnderText = Extension.create({
  name: 'blocksUnderText',
  markdownTokenizer: {
    name: 'blocksUnderText',
    level: 'block',
    start: () => -1,
    tokenize(src, tokens, lexer) {
      const above = tokens.at(-1)
      if (!/^(?:paragraph|text)$/.test(above?.type ?? '') || /\n[ \t]*\n$/.test(above?.raw ?? ''))
        return undefined
      if (/^ *<[a-z!/]/i.test(src) && above?.raw?.split('\n').some((line) => letteredLine.test(line))) {
        const lines = src.split('\n')
        const end = lines.findIndex((line, i) => !line.trim() || (i > 0 && startsBlockInHtml(line)))
        const raw = lines.slice(0, end < 0 ? undefined : end).join('\n')
        above.raw = above.text = `${above.raw.trimEnd()}\n${raw}`
        above.tokens = lexer.inlineTokens(above.text)
        return { type: 'space', raw }
      }
      if (!/^ {0,3}> *\d+[.)]/.test(src)) return undefined
      const [quote] = lexer.blockTokens(src.slice(0, /\n[ \t]*\n/.exec(src)?.index))
      return [numberAsText(quote, lexer)].flat()[0]
    },
  },
})

/** A task item's text after a nested list or a paragraph is loose text too: it reads the same way. */
const TaskItemWithParagraphs = TaskItem.extend({
  parseMarkdown(token, helpers) {
    // The box's own text is right above them.
    const [, ...nested] = numbersUnderTextAsText([{ type: 'text', raw: '' }, ...(token.nestedTokens ?? [])])
    const nestedTokens = nested.map((child) => looseTextAsParagraph(child))
    return this.parent?.({ ...token, nestedTokens }, helpers) ?? []
  },
  renderMarkdown(item, h, ctx) {
    const node = picturesAsParagraphs(item)
    const helpers = itemHelpers(node, h)
    const output = indentFirstBlock(node, this.parent?.(node, helpers, ctx) ?? '', helpers, ctx)
    const [first] = node.content ?? []
    if (first?.type !== 'paragraph') return output
    // The library writes the lines of the box's text with no indent. They go under it, as the item's other blocks do.
    const box = output.length - output.replace(/^- \[[ x]\] /, '').length
    const end = box + helpers.renderChildren([first]).length
    return output.slice(0, end).replace(/\n(?=[^\n])/g, `\n${h.indent('')}`) + output.slice(end)
  },
})

/**
 * A numbered list, read by marked's own rules, which are those of the page: which lines are steps, which are more of the
 * text of a step, and where the list ends. Marked needs a little help with the lines first, and each item's text is taken
 * from them, as marked's has its tabs turned into spaces, and is lexed once, here (see `orderedItemTokens`).
 */
function numberedList(tokenizer: Tokenizer, src: string): Tokens.List | undefined {
  if (!numberedStart.test(src)) return undefined
  return readFirstList(src, (source) => numberedListOf(tokenizer, source))
}

function numberedListOf(tokenizer: Tokenizer, source: string[]): Tokens.List | undefined {
  const { lexer } = tokenizer
  const lines = numberedLines(source)
  const onPage = stepLinesOnPage(lines)
  // Marked ends a step's text at any `#` or tag under it, and at a line under one with a deep indent. The page does not, so
  // marked gets another letter for such a line. The text itself comes from `lines`.
  const read = lines.map((line, i) => {
    if (onPage[i].moreText) return `${' '.repeat(onPage[i].width)}a`
    return tagAsText(line).replace(/^( *\d+[.)][ \t]+)(?:#(?!#{0,5}(?:\s|$))|[^\S \t]+$)/, '$1a')
  })
  let list: Tokens.List | undefined
  lexer.blockTokens = (() => []) as unknown as typeof lexer.blockTokens
  try {
    list = Tokenizer.prototype.list.call(tokenizer, read.join('\n'))
  } finally {
    delete (lexer as Partial<typeof lexer>).blockTokens
    lexer.state.top = true
  }
  if (!list?.items.length) return undefined
  // An item indented less than the first one starts a list of its own, so each keeps the number it was given.
  const lower = list.items.findIndex((item) => item.text && columnsOf(item.raw) < columnsOf(lines[0]))
  if (lower > 0) list.items.length = lower
  let at = 0
  for (const [i, item] of list.items.entries()) {
    let end = at + item.raw.replace(/\n$/, '').split('\n').length
    // A line that is not indented is in the item only if it is more of a text: right under `1. -`, say, it is not.
    const { width } = stepMarker(lines[at])
    const after = lines.slice(at, end).findIndex((line, j) => {
      const { moreText, inFence } = onPage[at + j]
      return j > 0 && line.trim() && !moreText && !inFence && columnsOf(line) < width
    })
    if (after > 0) {
      end = at + after
      list.items.length = i + 1
    }
    const text = orderedItemText(lines.slice(at, end))
    item.tokens = orderedItemTokens(text, lexer) as Tokens.Generic[]
    at = end
  }
  if (/^ *\d+\)/.test(lines[0])) Object.assign(list, { bracket: true })
  list.raw = source
    .slice(0, at)
    .join('\n')
    .replace(/(?:\n[ \t]*)+$/, '')
  return list
}

/**
 * A line that starts with a tag, as a line of text: in a numbered list it is more of the text above it (see
 * `orderedItemTokens`).
 */
const tagAsText = (line: string) => line.replace(/^(\s*)<(?=[a-z!/])/i, '$1a')
const stepLinesOnPage = (lines: string[]) => linesOnPage(lines.map(tagAsText))

/**
 * A bullet list, as marked reads it, from lines it reads as the page does. A bullet with nothing but a space after it is a
 * bullet, not text. A line of dashes or equals signs that is indented less than the text above it is more of that text, as
 * in `orderedItemText`, and so is a line under a text that starts with a `#` or a tag that opens no block, or that is
 * indented by four columns more.
 */
function bulletList(tokenizer: Tokenizer, src: string): Tokens.List | undefined {
  if (!/^ {0,3}[-+*](?:\s|$)/.test(src)) return undefined
  return readFirstList(src, (source) => bulletListOf(tokenizer, source))
}

function bulletListOf(tokenizer: Tokenizer, source: string[]): Tokens.List | undefined {
  const { lines, from } = joinDeepLines(source, (line, { moreText, inCode, width }) => {
    if (moreText && columnsOf(line) < width)
      return `${' '.repeat(width)}${isUnderline(line) ? '\\' : ''}${line.trimStart()}`
    // Marked takes a bullet with nothing but a space after it for text.
    return inCode ? line : expandTabs(line).replace(/^(\s*[-+*])[ \t]+$/, '$1')
  })
  const list = Tokenizer.prototype.list.call(tokenizer, lines.join('\n'))
  // The checkboxes after a bullet are a list of their own (see `TaskListAsOnPage`). The library splits a list of both too,
  // but it leaves out the blank line under a checkbox's text, so a number after it would be more of that text.
  const box = list?.items.findIndex((item, i) => i > 0 && checkbox.test(item.raw)) ?? -1
  if (list && box > 0) {
    list.items.length = box
    list.raw = list.items
      .map((item) => item.raw)
      .join('')
      .replace(/\n$/, '')
  }
  // The whole last line: marked leaves a non-breaking space at its end for the next block.
  if (list) list.raw = source.slice(0, from[list.raw.split('\n').length] ?? source.length).join('\n')
  return list
}

/** The first lines of a text that a list at its start can have: none goes on after a blank line and a line of other text. */
function listSource(src: string, count: number): { source: string[]; isWhole: boolean } {
  let end = -1
  for (let i = 0; i < count && (i === 0 || end >= 0); i++) end = src.indexOf('\n', end + 1)
  const lines = end < 0 ? src : src.slice(0, end)
  const other = /\n[ \t]*\n(?=[^\s\d*+-])/.exec(lines)
  return { source: lines.slice(0, other?.index).split('\n'), isWhole: end < 0 || other !== null }
}

/**
 * The list `read` finds at the start of the text. It gets the first lines only, and more of them while the list goes on to
 * the last one, so that a long text with many lists is not read to its end for each of them.
 */
function readFirstList<T extends { raw?: string }>(
  src: string,
  read: (source: string[]) => T | undefined,
): T | undefined {
  const inOther = inList
  inList = true
  try {
    for (let count = 25; ; count *= 4) {
      const { source, isWhole } = listSource(src, count)
      const list = read(source)
      const end = (list?.raw ?? '').trimEnd().split('\n').length
      if (isWhole || (end < source.length - 1 && !fenceLines(source).at(-1))) return list
    }
  } finally {
    inList = inOther
  }
}

/** The start of a numbered list: up to nine digits and a full stop or a bracket. The space after it can be any space. */
const numberedStart = /^ {0,3}\d{1,9}[.)](?:\s|$)/
const otherSpace = /^\s*\d+[.)][^\S \t\n]/

/**
 * The lines of a numbered list as marked reads them as the page does: a number alone has no space after it, and a line of
 * code in a step's fence is not indented less than the fence. A list whose first number is followed by another space than
 * the plain one (a non-breaking one, or the full-width one of Japanese text) gets plain ones.
 */
function numberedLines(source: string[]): string[] {
  const plainSpaces = otherSpace.test(source[0])
  const lines = source.map((line) => {
    const plain = plainSpaces ? line.replace(/^(\s*\d+[.)])[^\S \t]/, '$1 ') : line
    return plain.replace(/^(\s*\d+[.)])[ \t]+$/, '$1')
  })
  const inFence = linesOnPage(lines).map((line) => line.inFence)
  let fence = ''
  return lines.map((line, i) => {
    if (!inFence[i]) return expandTabs(line)
    if (!inFence[i - 1]) {
      // A fence with no end stops where the step does, and so does one with the next step before its end.
      const last = lines.findIndex((_, k) => k > i && !inFence[k])
      const code = lines.slice(i, last < 0 ? undefined : last)
      const [opening = ''] = /`{3,}|~{3,}/.exec(lines[i - 1]) ?? []
      const closed =
        code.at(-1)?.trim().startsWith(opening) && !code.some((line) => /^ ?\d+[.)]\s/.test(line))
      fence = closed ? (/^ */.exec(lines[i - 1])?.[0] ?? '') : ''
    }
    return line.trim() && columnsOf(line) < fence.length ? fence + line.trimStart() : line
  })
}

/**
 * The text of a numbered item without its marker, and the lines under it without the indent they have in the item.
 *
 * A line of `=`, one or two `-`, or the dashes of a table, right under a text, makes a heading or a table of it only from
 * inside the item. One that is indented less than the item's text is more of that text, so it is escaped here.
 */
function orderedItemText(lines: string[]): string {
  const { text, width } = stepMarker(lines[0])
  const onPage = stepLinesOnPage(lines)
  const read = [text]
  for (const [i, line] of lines.entries()) {
    const { deep, moreText, inCode } = onPage[i]
    if (!i) continue
    // A line with a deep indent is text whatever it starts with, so it joins the line above it (see `joinDeepLines`).
    if (deep && !breaksAbove(read.at(-1), line)) read.push(joined(read.pop(), line))
    else if (moreText && columnsOf(line) < onPage[i].width)
      // A line that is indented less than the text above it is more of that text also where it would underline it.
      read.push(`${' '.repeat(onPage[i].width - width)}${isUnderline(line) ? '\\' : ''}${line.trimStart()}`)
    else read.push(withoutIndent(line, width, inCode))
  }
  return read.join('\n')
}

/** The text after the number of a step's first line, and the column it starts at: the lines under it with that indent are in the step. */
function stepMarker(line: string): { text: string; width: number } {
  const [, number, space] = /^( *\d+[.)])([ \t]*)/.exec(line) ?? ['', '', '']
  const text = line.slice(number.length + space.length)
  const gap = columnsOf(' '.repeat(number.length) + space) - number.length
  // More than four columns are the start of indented code, and only one of them is the space after the number.
  if (text && gap > 4) return { text: ' '.repeat(gap - 1) + text, width: number.length + 1 }
  return { text, width: number.length + (text ? gap : 1) }
}

/**
 * A line of an HTML block that starts a block of its own (see `startsBlock`), so it is not more of the HTML. A number is a
 * step with any space after it, as the library reads it.
 */
const startsBlockInHtml = (line: string) =>
  (startsBlock.test(line) && !/^ *</.test(line)) || /^ {0,3}\d+[.)]\s/.test(line)

/**
 * The lines of an HTML block in a numbered item, and the index of the first that starts a block of its own (-1 if none
 * does). A closed `<pre>` has none: its lines are its code.
 */
function htmlLines(raw: string): { lines: string[]; end: number } {
  const lines = raw.split('\n')
  const closedPre = /^ *<pre[\s>][^]*<\/pre>/i.test(raw)
  return { lines, end: closedPre ? -1 : lines.findIndex((line, i) => i > 0 && startsBlockInHtml(line)) }
}

/** What reads the text in an item: its blocks, and the marks in a text. */
interface ItemLexer {
  blockTokens: (src: string) => MarkdownToken[]
  inlineTokens: (src: string) => MarkdownToken[]
}

/** A list item, or a quote, with nothing in it: the page draws only its marker. */
const isEmptyBlock = (token?: MarkdownToken) =>
  !token?.tokens?.some((child) => child.type !== 'space' && child.raw !== '')

/**
 * How many lines at the start of a list are a marker alone, which the editor has no text for: numbers (`10.`), or a list
 * that is all `*` or `+` where an item starts (`first`), since the editor writes any bullet as `-`.
 */
function bareMarkerLines(token: MarkdownToken, first: boolean): number {
  if (token.type !== 'list' || !isEmptyBlock(token.items?.[0])) return 0
  const lines = (token.raw ?? '').trimEnd().split('\n')
  if (!token.ordered) return first && lines.every((line) => /^\s*[*+]?\s*$/.test(line)) ? lines.length : 0
  const end = lines.findIndex((line) => !/^\s*(?:\d+[.)])?\s*$/.test(line))
  return end < 0 ? lines.length : end
}

/**
 * A block with no text in the editor, though its line has some: a link's address line, a `#` alone, or a `>` alone where
 * an item starts.
 */
const isBareBlock = (token: MarkdownToken, first: boolean) =>
  token.type === 'def' ||
  (token.type === 'heading' && !token.text?.trim()) ||
  (first && token.type === 'blockquote' && isEmptyBlock(token))

/** The line of a bare block. A label's bracket is escaped, or the label would be read as a link to its own address. */
const bareBlockText = (token: MarkdownToken) =>
  (token.raw ?? '').trim().replace(/^\[/, token.type === 'def' ? '\\[' : '[')

/**
 * The blocks in a bullet, a checklist or a quote of a numbered item, those without text in the editor as paragraphs. An
 * HTML block among them ends at the first line that starts a block of its own (see `orderedItemTokens`): the list under a
 * tag line is a list, with its marks and links. `atStart`: the first of the blocks starts an item.
 */
function bareBlocksAsText(tokens: MarkdownToken[], lexer: ItemLexer, atStart = true): MarkdownToken[] {
  const paragraph = (text: string) => ({
    type: 'paragraph',
    raw: text,
    text,
    tokens: lexer.inlineTokens(text),
  })
  return tokens.flatMap((token, i): MarkdownToken | MarkdownToken[] => {
    const first = atStart && i === 0
    if (isBareBlock(token, first)) return paragraph(bareBlockText(token))
    if (token.type === 'blockquote') return { ...token, tokens: bareBlocksAsText(token.tokens ?? [], lexer) }
    if (token.type === 'html') {
      const { lines, end } = htmlLines(token.raw ?? '')
      if (end < 0) return token
      const html = `${lines.slice(0, end).join('\n')}\n`
      const rest = lexer.blockTokens(lines.slice(end).join('\n'))
      return [{ ...token, raw: html, text: html }, ...bareBlocksAsText(rest, lexer, false)]
    }
    if (token.type === 'taskList') {
      const items = token.items?.map((item) => ({
        ...item,
        // The box's own text comes before these, so none of them starts the item.
        nestedTokens: item.nestedTokens && bareBlocksAsText(item.nestedTokens, lexer, false),
      }))
      return { ...token, items }
    }
    if (token.type !== 'list') return token
    const bare = bareMarkerLines(token, first)
    if (bare) {
      const lines = (token.raw ?? '').trimEnd().split('\n')
      const rest = lexer.blockTokens(lines.slice(bare).join('\n'))
      return [paragraph(lines.slice(0, bare).join('\n').trim()), ...bareBlocksAsText(rest, lexer)]
    }
    // A numbered list has read its own items this way.
    if (token.ordered) return token
    const items = token.items?.map((item) => ({
      ...item,
      tokens: bareBlocksAsText(item.tokens ?? [], lexer),
    }))
    return { ...token, items }
  })
}

/**
 * The blocks of a numbered item's text (see `orderedItemText`). A line that starts with a tag (`<title>`) opens an HTML
 * block, which takes every line up to a blank one: the bullets, quotes and text under it would be read as HTML and lost
 * on the next save. In an item such a block ends at the first line that starts a block of its own, and its lines are
 * text, more of the paragraph right above it if there is one. An HTML block after a blank line that holds no such line
 * is read as HTML, and so is a closed `<pre>`, whose lines are its code.
 *
 * A step's text can also be a block's marker alone (`10.`, `#`) or a link's address line (`[label]: address`). Those
 * blocks have no text in the editor, so the next save would drop what the person wrote: they are read as text.
 */
function orderedItemTokens(text: string, lexer: ItemLexer): MarkdownToken[] {
  const tokens: MarkdownToken[] = []
  let at = 0
  // The kind of lines the last token holds when the next line can be more of its paragraph. `kept` lines (HTML and bare
  // markers) take the text right under them into their paragraph.
  let open: 'text' | 'kept' | null = null
  const addText = (raw: string) => {
    const above = open ? `${tokens.pop()?.raw?.trimEnd()}\n` : ''
    const lines = `${above}${raw}`.trimEnd()
    tokens.push({ type: 'paragraph', raw: lines, text: lines, tokens: lexer.inlineTokens(lines) })
  }
  const blocks = lexer.blockTokens(text.replace(/((?:^|\n) *[-+*]|\[[ xX]\]) +$/, '$1'))
  for (const token of numbersUnderTextAsText(blocks, lexer) ?? []) {
    const raw = token.raw ?? ''
    // A token's text may leave out the blank lines after it, so they are looked up in the item's text.
    const start = Math.max(at, text.indexOf(raw, at))
    const afterBlank = /\n[ \t]*\n$/.test(text.slice(0, start))
    at = start + raw.length
    if (token.type === 'space') continue
    if (afterBlank) open = null
    if (token.type === 'html' && !/^ *<pre[\s>][^]*<\/pre>/i.test(raw)) {
      const { lines, end } = htmlLines(raw)
      if (end > 0 || !afterBlank) {
        addText(lines.slice(0, end > 0 ? end : undefined).join('\n'))
        open = end > 0 ? null : 'kept'
        if (end > 0) tokens.push(...orderedItemTokens(lines.slice(end).join('\n'), lexer))
        continue
      }
    }
    const first = !tokens.length && !text.startsWith('\n')
    const bare = bareMarkerLines(token, first)
    if (bare) {
      const lines = raw.trimEnd().split('\n')
      for (const line of lines.slice(0, bare)) {
        if (line.trim()) addText(line.trim())
        open = line.trim() ? 'kept' : null
      }
      if (bare < lines.length) {
        tokens.push(...orderedItemTokens(lines.slice(bare).join('\n'), lexer))
        open = null
      }
      continue
    }
    if (isBareBlock(token, first)) {
      // A `#` right under a line of text would leave the item when it is written, so it gets a paragraph of its own.
      if (token.type !== 'def') open = null
      addText(bareBlockText(token))
      open = 'kept'
      continue
    }
    // The lines are lexed as text or as a paragraph depending on the lexer's state, which differs from one item to the
    // next. Text is read by the editor as plain text, so each line of text is a paragraph, as a loose item's lines are.
    const isText = token.type === 'paragraph' || (token.type === 'text' && 'tokens' in token)
    // A line of non-breaking spaces alone: the page shows nothing.
    if (isText && !raw.trim()) continue
    if (isText && open === 'kept') addText(raw)
    else if (isText && /^[ \t]/.test(raw)) addText(raw.trimStart())
    else if (isText) tokens.push({ ...token, type: 'paragraph' })
    else tokens.push(...bareBlocksAsText([token], lexer, first))
    if (!isText) open = null
    else open ??= 'text'
  }
  // An item needs a paragraph, also when it has no text.
  return tokens.length ? tokens : [{ type: 'paragraph', raw: '', text: '', tokens: [] }]
}

/** A line the library reads as an item of a numbered list: a number, a Roman number or a letter, and any space. */
const orderedItemLine = /^\s*(?:\d+|[ivxlcdm]+|[a-z]{1,2})[.)]\s/i

/** A line that starts as an item of a list with letters or Roman numbers does. */
const letteredLine = /^\s*(?:[ivxlcdm]+|[a-z]{1,2})[.)]\s/i

/** Whether the text being read is in a list: it has no lettered list, which the page has nowhere. */
let inList = false

/**
 * The lettered list at the start of the text. The page has none and shows it as text, so the editor shows only the plainest
 * as a list: its lines are right after each other, each with the next letter and one line of text. Any other one, with
 * something under an item or in another list, stays text: as a list, a save would number a word (`No. Not yet`) as an
 * item, or move the lines under it.
 */
function letteredList(src: string, lexer: ItemLexer): MarkdownToken | undefined {
  const [, letters] = /^([a-z]+)[.)] /i.exec(src) ?? []
  if (inList || !letters) return undefined
  // One letter is a letter, but for `i`: the library takes `c`, `d` and others for Roman numbers.
  const isLetter = letters.length === 1 && !/i/i.test(letters)
  const type = isLetter ? (letters < 'a' ? 'A' : 'a') : detectMarkerType(letters)
  const start = isLetter ? letters.toLowerCase().charCodeAt(0) - 96 : markerToStart(letters)
  const items: MarkdownToken[] = []
  for (const line of src.slice(0, /\n[ \t]*(?:\n|$)/.exec(src)?.index).split('\n')) {
    const marker = getListMarker(type, start - 1 + items.length)
    const text = line.slice(marker.length)
    if (line.startsWith(marker) && /^\S/.test(text))
      items.push({
        type: 'list_item',
        raw: line,
        tokens: [{ type: 'paragraph', tokens: lexer.inlineTokens(text) }],
      })
    else if (/^\S/.test(line) && letteredLine.test(line)) break
    else return undefined
  }
  if (!items.length) return undefined
  const raw = items.map((item) => item.raw).join('\n')
  return { type: 'list', ordered: true, start, typeMarker: type, items, raw }
}

/**
 * A numbered list in a list item that does not start at 1 cannot follow a paragraph or a quote on the next line: the
 * reader takes its first line for more of that text. It goes after a blank line.
 */
const OrderedListWithBlankLine = OrderedList.extend({
  addAttributes() {
    // Whether the numbers were written with a bracket (`1)`), which keeps the list apart from one right above it.
    return { ...this.parent?.(), bracket: { default: false, rendered: false } }
  },
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    // The lists with letters (`a. text`). `numberedList` reads those with numbers.
    tokenize: (src, _tokens, lexer) => letteredList(src, lexer),
  },
  parseMarkdown(token, helpers) {
    const parsed = this.parent?.(token, helpers) ?? []
    // The library's reader turns a start of 0 into 1 (see the tokenizer above), so the list keeps its 0 here.
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.type !== 'orderedList') return parsed
    const attrs = { ...(token.start === 0 && { start: 0 }), ...(token.bracket && { bracket: true }) }
    return { ...parsed, ...(Object.keys(attrs).length && { attrs: { ...parsed.attrs, ...attrs } }) }
  },
  renderMarkdown(node, h, ctx) {
    const inOther = inNumberedItem
    inNumberedItem = true
    let list = ''
    try {
      list = this.parent?.(node, h, ctx) ?? ''
    } finally {
      inNumberedItem = inOther
    }
    const above = ctx?.previousNode
    if (above?.type === 'orderedList' && !node.attrs?.type && above.attrs?.bracket !== node.attrs?.bracket)
      list = list.replace(/^(\d+)\.(?=\s|$)/gm, '$1)')
    const inItem = ctx?.parentType === 'listItem' || ctx?.parentType === 'taskItem'
    if (!inItem || !ctx.previousNode) return list
    const [first] = node.content?.[0]?.content ?? []
    const startsAtOne = (node.attrs?.start ?? 1) === 1 && !node.attrs?.type
    const startsList = startsAtOne && (first?.type !== 'paragraph' || first.content?.length)
    return !startsList ? `\n${list}` : list
  },
})

/**
 * A quote in a list item that follows a numbered list reads back into the list's last item unless a blank line comes
 * before it, so it gets one.
 */
const BlockquoteWithBlankLine = Blockquote.extend({
  renderMarkdown(node, h, ctx) {
    const quote = this.parent?.(node, h, ctx) ?? ''
    const inItem = ctx?.parentType === 'listItem' || ctx?.parentType === 'taskItem'
    const after = ctx.previousNode?.type
    return inItem && (after === 'orderedList' || after === 'blockquote') ? `\n${quote}` : quote
  },
})

/**
 * A fenced code block may be indented by up to three spaces, and a list item leaves one space in front of a fence that is
 * indented under it by more than its marker. The library reads only a fence that starts its line and drops any other code
 * block, so the reader takes an indented fence too. The lexer takes the fence's indentation off the lines of a backtick
 * fence only, so a tilde fence's lines lose it here. An indented code block keeps the library's reading, also when its
 * code starts with a tilde fence.
 */
const CodeBlockWithIndentedFence = CodeBlock.extend({
  parseMarkdown: (token, helpers) => {
    const raw = token.raw
    if (raw !== undefined && !/^ {0,3}(```|~~~)/.test(raw) && token.codeBlockStyle !== 'indented') return []
    let text = token.text ?? ''
    const indent = /^ */.exec(raw ?? '')?.[0].length ?? 0
    if (indent && token.codeBlockStyle !== 'indented' && /^ *~~~/.test(raw ?? ''))
      text = text
        .split('\n')
        .map((line) => line.slice(Math.min(indent, /^ */.exec(line)?.[0].length ?? 0)))
        .join('\n')
    return helpers.createNode(
      'codeBlock',
      { language: token.lang || null },
      text ? [helpers.createTextNode(text)] : [],
    )
  },
  renderMarkdown: (node, h) => {
    const language = node.attrs?.language || ''
    if (!node.content) return `\`\`\`${language}\n\n\`\`\``
    // The fence is longer than any run of backticks in the code, so a sample with fence lines of its own stays whole.
    const text = h.renderChildren(node.content)
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return [`${fence}${language}`, text, fence].join('\n')
  },
})

/**
 * Which text the editor makes a link while it is typed or pasted: a web address, with its scheme or a `www.` start, or
 * an e-mail address, as the page links them. A bare name such as `AGENTS.md` or `main.py` has a country domain at its end, which
 * the default would link (to a website), so it stays text.
 */
export const shouldAutoLinkAddress = (url: string) =>
  /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$)/i.test(url)

/**
 * Whether a paste is files for the attach window: a paste that also carries text is left to the editor. A spreadsheet
 * copies its cells as text, an HTML table and a picture of them, and the cells are what the person pasted.
 */
export const takesPastedFiles = (clipboard: { types: readonly string[]; files: ArrayLike<File> }) =>
  clipboard.files.length > 0 && !clipboard.types.includes('text/plain')

/** A footnote's label in brackets: `[^1]`. A label has no spaces, and brackets in it are escaped. */
const FOOTNOTE_LABEL = String.raw`\[\^(?:\\[[\]\\]|\\(?![[\]\\])|[^\s[\]\\])+\]`
/** A reference in the text. `[^1](address)` and `[^1][name]` are links, as they are without a note of that label. */
const footnoteReference = new RegExp(
  String.raw`^${FOOTNOTE_LABEL}(?!\([^\s()]*(?:\s+["'(][^\n]*)?\)|\[(?!\^))`,
)
/** The first line of a note: `[^1]: ` and its text. */
const footnoteNote = new RegExp(String.raw`^ {0,3}${FOOTNOTE_LABEL}:[ \t]*(.*)$`)
const footnoteNoteBelow = new RegExp(String.raw`\n {0,3}${FOOTNOTE_LABEL}:`)
/** A line that starts a block of its own right under a line of text, so it is not more of that text. */
const startsBlock =
  /^ {0,3}(?:[-+*][ \t]|\d+[.)][ \t]|>|#{1,6}(?:[ \t]|$)|`{3}|~{3}|<|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/

/**
 * A footnote, kept as it is written: the page draws it, the editor shows its markdown. Its text is saved as it stands (it
 * is code to the serializer, which escapes brackets in other text), and what is typed after it is plain text. This mark
 * reads the references; `FootnoteNote` reads the notes.
 */
const Footnote = Mark.create({
  name: 'footnote',
  code: true,
  inclusive: false,
  parseHTML: () => [{ tag: 'span[data-footnote]' }],
  renderHTML: () => ['span', { 'data-footnote': '' }, 0],
  markdownTokenizer: {
    name: 'footnote',
    level: 'inline',
    start: (src: string) => src.indexOf('[^'),
    tokenize(src) {
      const raw = footnoteReference.exec(src)?.[0]
      return raw ? { type: 'footnote', raw } : undefined
    },
  },
  parseMarkdown: (token, helpers) => helpers.applyMark('footnote', [helpers.createTextNode(token.raw ?? '')]),
  renderMarkdown: (node, h) => h.renderChildren(node.content ?? []),
})

/**
 * A footnote's note, read as a paragraph that holds the note as it is written. The note goes on over the lines indented by
 * four columns, and over a line right under its text that starts no block of its own.
 */
const FootnoteNote = Extension.create({
  name: 'footnoteNote',
  markdownTokenizer: {
    name: 'footnoteNote',
    level: 'block',
    start: (src: string) => {
      // Only the paragraph's own lines: this is asked for each paragraph, with the whole text after it.
      const at = footnoteNoteBelow.exec(src.slice(0, /\n[ \t]*\n/.exec(src)?.index))?.index
      return at === undefined ? -1 : at + 1
    },
    tokenize(src) {
      const first = footnoteNote.exec(/^.*/.exec(src)?.[0] ?? '')
      if (!first) return
      const lines = src.split('\n')
      let end = 1
      let underText = first[1].trim() !== ''
      for (let i = 1; i < lines.length; i++) {
        const blank = lines[i].trim() === ''
        const indented = columnsOf(lines[i]) >= 4
        const more = underText && !startsBlock.test(lines[i]) && !footnoteNote.test(lines[i])
        if (!blank && !indented && !more) break
        underText = !blank
        if (!blank) end = i + 1
      }
      return { type: 'footnoteNote', raw: lines.slice(0, end).join('\n') }
    },
  },
  parseMarkdown: (token, helpers) => {
    const text = helpers.createTextNode((token.raw ?? '').trim())
    return helpers.createNode('paragraph', undefined, [{ ...text, marks: [{ type: 'footnote' }] }])
  },
})

/**
 * The library's reader of a table with a `|` in code, given what it needs only. It asks `start` for each paragraph, and
 * splits the whole text after it to read its first two lines. A list right under the table lost its first line to it.
 */
const libraryTable = Table.config.markdownTokenizer
const tableTokenizer = libraryTable && {
  ...libraryTable,
  start: (src: string) =>
    typeof libraryTable.start === 'function' ? libraryTable.start(src.split('\n', 2).join('\n')) : -1,
  tokenize: (src: string, tokens: MarkdownToken[], lexer: MarkdownLexerConfiguration) => {
    const lines = src.slice(0, /\n[ \t]*\n/.exec(src)?.index).split('\n')
    const end = lines.findIndex((line, i) => i > 1 && /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]/.test(line))
    return libraryTable.tokenize(lines.slice(0, end < 0 ? undefined : end).join('\n'), tokens, lexer)
  },
}

/**
 * The table, with the lines of a cell (Enter in it makes a paragraph) written as one text with line breaks: the library
 * joins such paragraphs itself, without the paragraph's own writer. A break in a cell is saved as `<br>`, the one way
 * markdown has for it, and the page draws it.
 */
const Tables = TableKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) =>
      extension.name === 'table'
        ? extension.extend({ markdownTokenizer: tableTokenizer }).extend({
            parseMarkdown(token: MarkdownToken, h: MarkdownParseHelpers) {
              const cells = [token.header, ...(token.rows ?? [])].flat() as { tokens: MarkdownToken[] }[]
              for (const cell of cells) cell.tokens = cell.tokens.map(breakTags)
              return this.parent?.(token, h) ?? []
            },
            renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
              const rows = node.content?.map((row) => ({ ...row, content: row.content?.map(cellAsOneText) }))
              return this.parent?.({ ...node, content: rows }, h, ctx) ?? ''
            },
          })
        : extension,
    )
  },
})

/** The text of a cell with each `<br>` in it as the line break it is there. */
const breakTags = (token: MarkdownToken): MarkdownToken =>
  token.type === 'tag' && /^<br\s*\/?>$/i.test(token.raw ?? '')
    ? { type: 'br', raw: token.raw }
    : { ...token, ...(token.tokens && { tokens: token.tokens.map(breakTags) }) }

function cellAsOneText(cell: JSONContent): JSONContent {
  const blocks = cell.content ?? []
  if (blocks.length < 2 || blocks.some((block) => block.type !== 'paragraph')) return cell
  const content = blocks.flatMap((block, i) => [
    ...(i ? [{ type: 'hardBreak' }] : []),
    ...(block.content ?? []),
  ])
  return { ...cell, content: [{ type: 'paragraph', content }] }
}

/**
 * Italic or bold that goes on after the style around it ended (`**one *two*** _three_`) is written with underscores: the
 * asterisks would run into the ones that end the other style, and the library's own way out is an HTML tag, which the
 * page shows as text.
 */
const REOPENED: Record<string, { open: string; close: string }> = {
  italic: { open: '_', close: '_' },
  bold: { open: '__', close: '__' },
}

/**
 * Text with each piece of code that has other marks than the one before it numbered as a piece of its own. The serializer
 * keeps code open while the next text is code too, and would write the marks of a bold part inside it, as text.
 */
function splitCode(nodes: JSONContent[]): JSONContent[] {
  let piece = 0
  return nodes.map((node, i) => {
    if (!hasMark(node, 'code')) return node
    const others = (of?: JSONContent) => JSON.stringify(of?.marks?.filter((mark) => mark.type !== 'code'))
    if (others(node) !== others(nodes[i - 1])) piece++
    return {
      ...node,
      marks: node.marks?.map((mark) => (mark.type === 'code' ? { ...mark, attrs: { piece } } : mark)),
    }
  })
}

/** The marks whose signs (`*`, `~~`, an address) are read in a paste. */
const PASTED = [...STYLES, 'code', 'link']

/**
 * A mark that leaves code alone in a paste: what is pasted into code is part of the code as it is, and an address pasted over
 * a part of it takes that part's place. Typed around code, its signs end the code too: the words after them are no code. And
 * what is typed between backticks is one piece of code, so an address in it is no link and no part of it is bold.
 */
const outsideCode = (extension: AnyExtension): AnyExtension =>
  (extension as Mark).extend({
    addInputRules() {
      return (this.parent?.() ?? []).map(
        (rule) =>
          new InputRule({
            find: rule.find,
            undoable: rule.undoable,
            handler: (typed) => {
              const { tr, schema } = typed.state
              const answer = rule.handler(typed)
              if (!tr.docChanged) return answer
              if (extension.name === 'code') {
                const { from } = typed.range
                const to = tr.mapping.map(typed.range.to)
                tr.removeMark(from, to, schema.marks.link)
                for (const style of STYLES)
                  if (!isAll(style, tr.doc, from, to)) tr.removeMark(from, to, schema.marks[style])
              }
              tr.removeStoredMark(schema.marks.code)
              return answer
            },
          }),
      )
    },
    addPasteRules() {
      return (this.parent?.() ?? []).map(
        ({ find, handler }) =>
          new PasteRule({
            find,
            handler: (paste) =>
              hasCode(paste.state.doc, paste.range.from, paste.range.to) ? undefined : handler(paste),
          }),
      )
    },
    addProseMirrorPlugins() {
      return (this.parent?.() ?? []).map((plugin) => {
        const { handlePaste } = plugin.props
        if (!handlePaste) return plugin
        const props: typeof plugin.props = {
          ...plugin.props,
          handlePaste(view, event, slice) {
            const { from, to } = view.state.selection
            // Over words with code among them it is the link of them all.
            return !isCode(view.state.doc, from, to) && handlePaste.call(plugin, view, event, slice)
          },
        }
        return new Plugin({ ...plugin.spec, props })
      })
    },
  })
const hasCode = (doc: Node, from: number, to: number) =>
  doc.rangeHasMark(from, to, doc.type.schema.marks.code)
/** Whether all the text of a range has a mark. */
const isAll = (name: string, doc: Node, from: number, to: number) => {
  let all = doc.rangeHasMark(from, to, doc.type.schema.marks[name])
  doc.nodesBetween(from, to, (node) => {
    if (node.isText && !node.marks.some((mark) => mark.type.name === name)) all = false
  })
  return all
}
const isCode = (doc: Node, from: number, to: number) => isAll('code', doc, from, to)

/** The starter kit, with the styles written as above, and the text of a heading written as the text of a paragraph is. */
const Kit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((kitExtension) => {
      const extension = PASTED.includes(kitExtension.name) ? outsideCode(kitExtension) : kitExtension
      const htmlReopen = REOPENED[extension.name]
      if (htmlReopen) return extension.extend({ markdownOptions: { htmlReopen } })
      // Marks are written from the highest priority in: code goes innermost, or `*` around it would be part of it. The
      // library's code refuses every other mark, so an edit on the line of struck out code would drop the strike.
      if (extension.name === 'code')
        return (extension as Mark).extend({ priority: 10, excludes: 'code footnote' })
      if (extension.name === 'link')
        return extension.extend({
          renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
            `[${h.renderChildren(node.content ?? [])}](${linkTarget(node.attrs?.href, node.attrs?.title)})`,
        })
      if (extension.name !== 'heading') return extension
      return extension.extend({
        renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) => {
          if (!node.content) return ''
          const level: number = node.attrs?.level ?? 1
          const text = renderInline(node.content, h)
          // A heading of more than one line has a line under it, which markdown has for the first two levels only.
          const startsBlockInText = text.split('\n').some((line) => startsBlock.test(line))
          if (level < 3 && text.includes('\n') && !startsBlockInText)
            return `${text}\n${level === 1 ? '===' : '---'}`
          // A `#` at the end is the end mark of a heading, and markdown drops it.
          const line = text.replace(/\s*\n\s*/g, ' ').replace(/(^|\s)(#+\s*)$/, '$1\\$2')
          return `${'#'.repeat(level)} ${line}`
        },
      })
    })
  },
})

/** What the editor understands; each one reads and writes its own markdown. */
export function richExtensions(placeholder = '') {
  return [
    Kit.configure({
      link: { openOnClick: false, autolink: true, shouldAutoLink: shouldAutoLinkAddress },
      paragraph: false,
      listItem: false,
      orderedList: false,
      blockquote: false,
      codeBlock: false,
      // Underline writes ++text++, which the page and the agents do not read as underline: the editor has none.
      underline: false,
    }),
    CodeBlockWithIndentedFence,
    ListItemWithParagraphs,
    OrderedListWithBlankLine,
    BlockquoteWithBlankLine,
    Paragraph,
    Markdown.configure({ marked: markdownReader }),
    ImageWithLink,
    Tables,
    TaskListAsOnPage,
    TaskItemWithParagraphs.configure({ nested: true }),
    Footnote,
    FootnoteNote,
    BlocksUnderText,
    TagAsText,
    HtmlAsText,
    SoftBreaks,
    Placeholder.configure({ placeholder }),
  ]
}

/** The editor's text as markdown, as a page keeps it. */
const writtenBy = (editor: Editor) => (editor.isEmpty ? '' : tidy(editor.getMarkdown()))

/**
 * The row with Save under an editor on a page: it stays at the bottom of the screen while the text above it is longer
 * than the screen, so a change at the top of a long text is saved from there. The editor takes `SAVE_BAR_ROOM` as its
 * `caretRoom`, so what is typed is never under the row.
 */
// Its sides cover the ring the editor has while it is typed in.
export const SAVE_BAR =
  'sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-2 pinned-surface px-1 py-2'
export const SAVE_BAR_ROOM = { bottom: 60 }

/**
 * The formatting buttons stay in sight while a long text is written: under what is pinned at the top of the page (the
 * top bar, a ticket's header), or under the heading of a window, which says so with `--editor-top`. The lines
 * pass under them, so they are drawn closed, in the colours of the frame (`pinned-surface`).
 */
const FRAME =
  'bg-[var(--surface)] dark:bg-linear-to-b dark:from-(--surface-tint) dark:to-(--surface-tint) dark:[--surface-tint:color-mix(in_oklab,var(--input)_30%,transparent)]'
const PINNED =
  'pinned-surface sticky top-[var(--editor-top,var(--ticket-header,var(--top-bar)))] z-[5] rounded-t-[inherit]'

/** Room between the caret and what is pinned over the text, in pixels: a line, as a caret where a line wraps counts as on
 * the next one and may be drawn on the one above. */
const CARET_GAP = 32

const MOVES_CARET = /^(Arrow|Home|End|Page)/

/** How far down the pinned formatting buttons reach, from the top of what scrolls the text. */
function pinnedRoom(frame: HTMLElement | null): number {
  const bar = frame?.querySelector<HTMLElement>(':scope > [role=toolbar]')
  return bar ? (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight + CARET_GAP : 0
}

/**
 * Where an opened editor begins. At the word that was clicked, which stays where it was on the screen. Else at the end,
 * to write on, as long as the end is in sight; in a longer text at the first line that is, so the page never leaves what
 * was being read.
 */
function begin(editor: Editor, frame: HTMLElement | null, place: TextPlace | null) {
  const { view } = editor
  const found = place && findPlace(view.dom, place)
  const top = pinnedRoom(frame)
  const box = view.dom.getBoundingClientRect()
  let pos = view.state.doc.content.size
  if (found) pos = view.posAtDOM(found.node, found.offset)
  else if (box.bottom > window.innerHeight)
    pos = box.top >= top ? 0 : (view.posAtCoords({ left: box.left + 16, top: top + 4 })?.pos ?? 0)
  const { doc, tr } = view.state
  view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(pos), found || pos === 0 ? 1 : -1)))
  // The editor's own focus, which leaves the page where it is.
  view.focus()
  if (found && place) window.scrollBy(0, view.coordsAtPos(pos).top - place.y + LINE_MIDDLE)
}
/** A click falls in the middle of a line, a caret is measured from its top. */
const LINE_MIDDLE = 10

/**
 * Rich text in, markdown out: what agents write and read stays markdown, people get formatting
 * buttons instead of syntax. Tables, task lists, code and images round-trip. Files pasted or dropped
 * go to `onFiles` (the caller attaches them) instead of into the text. With `onAttach` the toolbar starts
 * with an attach button that calls it (the caller opens its file picker; `attaching` while it works);
 * forms without files leave it out. Ctrl/⌘+Enter calls `onSubmit`, Esc `onCancel`.
 */
export function RichEditor({
  value,
  onChange,
  placeholder,
  onFiles,
  onAttach,
  attaching = false,
  onSubmit,
  onCancel,
  autoFocus = false,
  minHeight = 'min-h-20',
  label,
  className,
  caretRoom,
  startAt = null,
}: {
  value: string
  onChange: (markdown: string) => void
  placeholder?: string
  onFiles?: (files: File[]) => void
  /** Puts an attach button at the start of the toolbar, before Bold. */
  onAttach?: () => void
  /** The attach button spins while the files it picked are on their way. */
  attaching?: boolean
  onSubmit?: () => void
  onCancel?: () => void
  autoFocus?: boolean
  minHeight?: string
  /** Accessible name of the editing area. */
  label?: string
  className?: string
  /**
   * Pixels to keep between the caret and the top and the bottom of what scrolls the text, for a
   * heading or a footer pinned over them. The editor scrolls the caret itself after Enter, Backspace,
   * paste or undo, and goes by this, not by CSS `scroll-padding` (which the browser keeps when it
   * moves the caret, so set both). The pinned formatting buttons are always kept clear; `top` is for more than that.
   */
  caretRoom?: { top?: number; bottom: number }
  /** Where in the text it was clicked to be edited (`EditableText`): the caret starts there. With `autoFocus`. */
  startAt?: TextPlace | null
}) {
  const { t } = useTranslation()
  // The latest callbacks, for handlers the editor captured when it was created.
  const handlers = useRef({ onChange, onFiles, onSubmit, onCancel })
  handlers.current = { onChange, onFiles, onSubmit, onCancel }
  const lastEmitted = useRef(value)
  // The text the editor was given, and how it writes that text itself: until something is changed the two are the same
  // text, so a page never hears of a change nobody made ("* one" written as "- one").
  const given = useRef<{ text: string; written: string | null }>({ text: value, written: null })

  const frame = useRef<HTMLDivElement>(null)
  // Whether the last key moved the caret.
  const byKey = useRef(false)
  // Read as the caret is scrolled to: what is pinned over the text grows and shrinks with the window.
  const room = (side: number) => ({
    get top() {
      return Math.max(caretRoom?.top ?? 0, pinnedRoom(frame.current))
    },
    bottom: caretRoom?.bottom ?? 5,
    left: side,
    right: side,
  })

  const editor = useEditor({
    extensions: richExtensions(placeholder),
    content: value,
    contentType: 'markdown',
    // They read `__init__` in a pasted text as a bold "init". What a paste is, `takeText` decides.
    enablePasteRules: false,
    // The server render has no editor; it appears once the page is live.
    immediatelyRender: false,
    // Scrolls when the caret is closer than the room, to the room.
    editorProps: {
      scrollThreshold: room(0),
      scrollMargin: room(5),
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label ?? t('editor.text'),
        class: cn(
          // 16 px on a phone, as every field: an iPhone zooms the page into a smaller one.
          'prose prose-sm max-md:text-base dark:prose-invert max-w-none break-words px-3 py-2 focus:outline-none focus-visible:ring-0',
          // The editor keeps a paragraph in every list item: without its margins the items stand as close as they are read.
          '[&_li>p:first-child]:mt-0 [&_li>p:last-child]:mb-0',
          minHeight,
        ),
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && handlers.current.onSubmit) {
          handlers.current.onSubmit()
          return true
        }
        if (event.key === 'Escape' && handlers.current.onCancel) {
          // Taken here: `onCancel` may open a dialog ("Discard your changes?"), which listens for Esc
          // on the document as soon as it opens, and would close again on this same keypress.
          event.stopPropagation()
          handlers.current.onCancel()
          return true
        }
        return false
      },
      handlePaste: (view, event) => {
        // A step of its own to take back, not part of the words typed just before it.
        view.dispatch(closeHistory(view.state.tr))
        return (
          (takesPastedFiles(event.clipboardData ?? { types: [], files: [] }) &&
            takeFiles(event, event.clipboardData?.files)) ||
          takeText(view, event.clipboardData)
        )
      },
      handleDOMEvents: {
        keydown: (_view, event) => {
          byKey.current = MOVES_CARET.test(event.key)
          return false
        },
        mousedown: () => {
          byKey.current = false
          return false
        },
      },
      transformPastedHTML: withWordLists,
      handleDrop: (_view, event) => takeFiles(event, (event as DragEvent).dataTransfer?.files),
    },
    onCreate: ({ editor }) => {
      given.current.written = writtenBy(editor)
    },
    // The browser scrolls to a caret that a key moved, and knows nothing of what is pinned over the text.
    onSelectionUpdate: ({ editor }) => {
      if (!byKey.current) return
      requestAnimationFrame(() => {
        if (!editor.isDestroyed) editor.view.dispatch(editor.view.state.tr.scrollIntoView())
      })
    },
    onUpdate: ({ editor }) => {
      const written = writtenBy(editor)
      // The editor's own first pass over the text it was given.
      if (given.current.written === null) return
      const md = written === given.current.written ? given.current.text : written
      if (md === lastEmitted.current) return
      lastEmitted.current = md
      handlers.current.onChange(md)
    },
  })

  function takeFiles(event: Event, list: FileList | null | undefined) {
    const files = Array.from(list ?? [])
    if (!files.length) return false
    if (!handlers.current.onFiles) {
      // Said for a paste, which would do nothing at all. A file dragged here has the pointer's "no" already.
      if (event.type !== 'paste') return false
      toast.error(t('files.notHere'))
      return true
    }
    // Taken here: a drop zone around the editor must not add them a second time.
    event.preventDefault()
    event.stopPropagation()
    handlers.current.onFiles(files)
    return true
  }

  /**
   * A pasted text goes in as it was copied: markdown formatted, a trace or a program as a code block, the rest letter
   * by letter. What a document or a page says about its own formatting is kept by the editor itself (false here).
   */
  function takeText(view: EditorView, data: DataTransfer | null): boolean {
    const text = (data?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    const { selection, schema, tr } = view.state
    if (!editor || !text.trim() || selection.$from.parent.type.spec.code) return false
    // Into inline code it is part of that code, letter by letter: the editor's own paste does that.
    const { from, to, empty } = selection
    if (
      empty
        ? selection.$from.marks().some((mark) => mark.type.name === 'code')
        : isCode(view.state.doc, from, to)
    )
      return false
    const html = data!.getData('text/html')
    const language = editorLanguage(html, data!.getData('vscode-editor-data'))
    if (language === null && hasFormatting(html)) return false
    // An address over selected words makes them a link: the link's own paste does that.
    if (!selection.empty && /^https?:\/\/\S+$/.test(text)) return false
    // Ctrl+Shift+V (the browser's "paste as plain text") is the way to say: letters, whatever they look like.
    const plain = (view as unknown as { input: { shiftKey: boolean } }).input.shiftKey
    const several = text.includes('\n')
    const kind = plain ? 'text' : language && several && language !== 'markdown' ? 'code' : kindOfPaste(text)
    if (kind === 'markdown') return editor.commands.insertContent(text, { contentType: 'markdown' })
    if (kind === 'code') {
      const last = selection.$to.after(1) === view.state.doc.content.size
      return editor.commands.insertContent([
        { type: 'codeBlock', attrs: { language: language || null }, content: [{ type: 'text', text }] },
        // Somewhere to go on writing, when the code ends the text.
        ...(last ? [{ type: 'paragraph' }] : []),
      ])
    }
    const line = (words: string) =>
      withAddresses(words).map((part) =>
        schema.text(part.text, part.href ? [schema.marks.link!.create({ href: part.href })] : []),
      )
    const paragraphs = text.split(/\n{2,}/).map((block) =>
      schema.nodes.paragraph!.create(
        null,
        block
          .split('\n')
          .flatMap((words, i) => [...(i ? [schema.nodes.hardBreak!.create()] : []), ...line(words)]),
      ),
    )
    // Open at both ends: the first line goes on from the caret, and what follows the caret goes on after the last.
    view.dispatch(
      tr
        .replaceSelection(new Slice(Fragment.from(paragraphs), 1, 1))
        .setMeta('preventAutolink', true)
        .scrollIntoView(),
    )
    return true
  }

  // A value set from outside (cleared after posting, another ticket loaded) replaces the content.
  useEffect(() => {
    if (!editor || value === lastEmitted.current) return
    lastEmitted.current = value
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    given.current = { text: value, written: writtenBy(editor) }
  }, [editor, value])

  // Once, as the editor is drawn: where it starts is a matter of how it was opened.
  const start = useRef({ autoFocus, startAt })
  useEffect(() => {
    if (!editor) return
    const { autoFocus: focus, startAt: place } = start.current
    if (!focus) return
    // After the elements around it are drawn: the buttons pinned over the text take their room.
    const frameId = requestAnimationFrame(() => {
      if (!editor.isDestroyed) begin(editor, frame.current, place)
    })
    return () => cancelAnimationFrame(frameId)
  }, [editor])

  // The text comes before the toolbar in the page, so Tab reaches the text first and the buttons after
  // it, attach first (Shift+Tab the reverse); `flex-col-reverse` still draws the toolbar above the text.
  return (
    <div
      ref={frame}
      className={cn(
        'flex flex-col-reverse rounded-md border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50',
        FRAME,
        className,
      )}
    >
      <EditorContent editor={editor} />
      {editor && <Toolbar editor={editor} onAttach={onAttach} attaching={attaching} />}
    </div>
  )
}

/** The list items a block can sit in. */
const listItemTypes = ['listItem', 'taskItem']
/** The lists a list item can hold, in any kind. */
const listTypes = ['bulletList', 'orderedList', 'taskList']
/** What can follow a paragraph in a list item and go with it when it moves: the lists, a quote, a code block. */
const restTypes = [...listTypes, 'blockquote', 'codeBlock']

/**
 * The block styles of the toolbar. The list kinds are lists: a selection in a list of the kind is toggled off, otherwise
 * the selected blocks become items of it. The others are blocks of their own.
 */
export type BlockStyle = 'heading' | 'quote' | 'code' | 'bulletList' | 'orderedList' | 'taskList'
type ListKind = 'bulletList' | 'orderedList' | 'taskList'

const isListKind = (style: BlockStyle): style is ListKind => style.endsWith('List')

/** The kind of the list a block sits in, when the block is the text of a list item. */
function listOf(doc: Node, pos: number): string | undefined {
  const $pos = doc.resolve(pos)
  if (!listItemTypes.includes($pos.parent.type.name) || $pos.depth < 1) return undefined
  return $pos.node($pos.depth - 1).type.name
}

/**
 * The position the selection starts at, inside a textblock. A whole-document selection (Ctrl+A) starts before the first
 * block, so it starts in the first textblock, as a text selection starts in the block it begins in.
 */
function startPos(editor: Editor): ResolvedPos {
  const { selection, doc } = editor.state
  if (!(selection instanceof AllSelection)) return selection.$from
  let first = -1
  doc.descendants((node, pos) => {
    if (first >= 0) return false
    if (node.isTextblock) first = pos
    return first < 0
  })
  return first < 0 ? selection.$from : doc.resolve(first + 1)
}

/** The list kind the selection starts in, innermost first: a bullet item in a numbered item is a bullet item here. */
function innermostList($from: ResolvedPos): string | undefined {
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') return name
  }
  return undefined
}

/** Whether the position is inside a quote, at any depth. */
function inQuote($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'blockquote') return true
  }
  return false
}

/** Whether the selection, where it starts, is already in `style` (a toggle then turns it off). */
function styleActive(editor: Editor, style: BlockStyle): boolean {
  const $from = startPos(editor)
  if (isListKind(style)) return innermostList($from) === style
  if (style === 'quote') return inQuote($from)
  if (style === 'code') return $from.parent.type.name === 'codeBlock'
  return $from.parent.type.name === 'heading' && $from.parent.attrs.level === 2
}

/**
 * Splits the textblocks the selection touches at its ends, so the selection covers whole textblocks, and returns the
 * positions of those blocks (none for a selection that covers no character). A selection that is not text (the whole
 * document, Ctrl+A, or a node) has no ends inside a textblock to split, so it covers the blocks it touches as they are.
 * A split beside a line break would leave the break in a block of its own, so there the break stays where it is. With
 * `splitBreaks`, the blocks are split at the breaks the selection covers too, and the breaks go: a heading or checklist
 * item cannot hold a line break once it is saved.
 */
function splitSelection(tr: Transaction, splitBreaks = false): number[] {
  if (tr.selection.empty) return []
  const { from, to } = tr.selection
  const splittable = (pos: number) => {
    const $pos = tr.doc.resolve(pos)
    if (!$pos.parent.isTextblock || $pos.parentOffset <= 0 || $pos.parentOffset >= $pos.parent.content.size)
      return false
    const { nodeBefore, nodeAfter } = $pos
    if (nodeBefore?.type.name === 'hardBreak' || nodeAfter?.type.name === 'hardBreak') return false
    return !(nodeBefore?.text?.endsWith('\n') || nodeAfter?.text?.startsWith('\n'))
  }
  // A start right after a break splits there, and the break goes: the text before it keeps its own block.
  const afterBreak = (pos: number) => {
    const $pos = tr.doc.resolve(pos)
    if (!$pos.parent.isTextblock || $pos.parentOffset <= 1 || $pos.parentOffset >= $pos.parent.content.size)
      return false
    const { nodeBefore, nodeAfter } = $pos
    if (nodeAfter?.type.name === 'hardBreak') return false
    return nodeBefore?.type.name === 'hardBreak' || !!nodeBefore?.text?.endsWith('\n')
  }
  // A selection that starts or ends right before a break (a line break, or a newline inside the text): the split goes
  // there, and the break goes, as at a start after one.
  const beforeBreak = (pos: number) => {
    const $pos = tr.doc.resolve(pos)
    const { nodeAfter } = $pos
    if (!$pos.parent.isTextblock || $pos.parentOffset <= 0) return false
    return nodeAfter?.type.name === 'hardBreak' || !!nodeAfter?.text?.startsWith('\n')
  }
  const splitTo = splittable(to)
  const splitFrom = splittable(from)
  const breakFrom = !splitFrom && afterBreak(from)
  const breakBeforeFrom = !splitFrom && !breakFrom && beforeBreak(from)
  // A selection that starts in a paragraph that opens with a break (before it or right after it): there is no text in
  // front of the break to split off, so the break alone goes.
  const $from = tr.doc.resolve(from)
  const leadingBreak =
    !splitFrom &&
    !breakFrom &&
    !breakBeforeFrom &&
    $from.parent.isTextblock &&
    $from.parentOffset <= 1 &&
    $from.parent.firstChild?.type.name === 'hardBreak'
  // A selection that ends right after a break: the same split as at a start after one, and the break goes.
  const breakEnd = !splitTo && afterBreak(to)
  const breakTo = !splitTo && !breakEnd && beforeBreak(to)
  // The end first: the start is before it, so its position does not move.
  if (splitTo) tr.split(to)
  if (breakEnd) {
    tr.split(to)
    tr.delete(to - 1, to) // the break ends the block before the split
  }
  if (breakTo) {
    tr.split(to)
    tr.delete(to + 2, to + 3) // the break now starts the block after the split
  }
  if (splitFrom) tr.split(from)
  if (breakFrom) {
    tr.split(from)
    tr.delete(from - 1, from)
  }
  if (breakBeforeFrom) {
    tr.split(from)
    tr.delete(from + 2, from + 3) // the break now starts the block after the split
  }
  if (leadingBreak) {
    const opening = from - $from.parentOffset // where the paragraph's content starts: the break is its first child
    tr.delete(opening, opening + 1)
  }
  if (splitBreaks) {
    // The breaks the selection covers, last first, so the positions of the earlier ones do not move.
    const breaks: number[] = []
    const first = tr.mapping.map(from, 1)
    const last = tr.mapping.map(to, -1)
    tr.doc.nodesBetween(first, last, (node, pos) => {
      if (node.type.name === 'hardBreak' && pos >= first && pos < last) breaks.push(pos)
      return true
    })
    for (const pos of breaks.reverse()) {
      // A break that opens its block has no text in front of it to split off: it just goes.
      if (tr.doc.resolve(pos).parentOffset === 0) {
        tr.delete(pos, pos + 1)
        continue
      }
      tr.split(pos)
      tr.delete(pos + 2, pos + 3) // the break now starts the block after the split
    }
  }
  const start = tr.mapping.map(from, 1)
  const end = tr.mapping.map(to, -1)
  const found: number[] = []
  tr.doc.nodesBetween(start, end, (node, pos) => {
    if (!node.isTextblock) return true
    const contentStart = pos + 1
    const contentEnd = contentStart + node.content.size
    if (contentStart < end && contentEnd > start) found.push(pos)
    return false
  })
  return found
}

/**
 * The size of the rest of the list item that follows the block at `pos`: its nested lists, quotes and code blocks, which
 * go with the block when it moves (a list item cannot start with them, so they cannot stay behind it without a paragraph).
 */
function nestedSize(doc: Node, pos: number): number {
  const $pos = doc.resolve(pos)
  if (!listItemTypes.includes($pos.parent.type.name)) return 0
  let size = 0
  for (
    let i = $pos.index() + 1;
    i < $pos.parent.childCount && restTypes.includes($pos.parent.child(i).type.name);
    i++
  ) {
    size += $pos.parent.child(i).nodeSize
  }
  return size
}

/**
 * Lifts the block at `pos` out of the list it sits in, one level (the library's `lift`, which splits the item and its
 * list around the block). With `withNested`, the nested lists that follow it in its item go with it. Returns where the
 * block is now, and the size of the nested lists that came with it, or null when it cannot be lifted.
 */
function liftBlock(tr: Transaction, pos: number, withNested = true): { pos: number; nested: number } | null {
  const nested = withNested ? nestedSize(tr.doc, pos) : 0
  const size = tr.doc.nodeAt(pos)!.nodeSize
  const range = tr.doc.resolve(pos).blockRange(tr.doc.resolve(pos + size + nested))
  const target = range && liftTarget(range)
  if (!range || target == null) return null
  const mark = tr.mapping.maps.length
  tr.lift(range, target)
  return { pos: tr.mapping.slice(mark).map(pos, 1), nested }
}

/**
 * Makes the block at `pos` an item of `list`. A block in a list item first leaves the list it sits in (one lift, so it
 * stays in the item that list is in, at the same level as its neighbours); the new list is put there. Its nested lists
 * stay with it, in its new item. The new list joins an adjacent list of its kind.
 */
function makeListItem(tr: Transaction, pos: number, list: ListKind) {
  let at = pos
  let nested = nestedSize(tr.doc, at)
  if (listOf(tr.doc, at) !== undefined) {
    const moved = liftBlock(tr, at)
    if (moved) {
      at = moved.pos
      nested = moved.nested
    }
  }
  const schema = tr.doc.type.schema
  const size = tr.doc.nodeAt(at)!.nodeSize
  const range = tr.doc.resolve(at).blockRange(tr.doc.resolve(at + size + nested))
  const wrapping = range && findWrapping(range, schema.nodes[list])
  if (!range || !wrapping) return
  tr.wrap(range, wrapping)
  // A new list next to a list of its kind is the same list: they join. Two ordered lists written next to each other read
  // back as one list, so the joined list numbers on from the item before it (keepNumbers keeps the first item's number).
  const made = tr.doc.nodeAt(at)!
  const before = tr.doc.resolve(at).nodeBefore
  const after = tr.doc.resolve(at + made.nodeSize).nodeAfter
  if (after?.type === schema.nodes[list]) tr.join(at + made.nodeSize)
  if (before?.type === schema.nodes[list]) tr.join(at)
}

/**
 * The number each ordered item shows, keyed by each of its blocks: a split or a lift keeps the blocks as they are, so
 * the piece of an item that a split leaves in a list of its own still knows the number of its item.
 */
function orderedNumbers(doc: Node): Map<Node, number> {
  const numbers = new Map<Node, number>()
  doc.descendants((node) => {
    if (node.type.name !== 'orderedList') return true
    node.forEach((item, _offset, index) => {
      item.forEach((block) => numbers.set(block, node.attrs.start + index))
    })
    return true
  })
  return numbers
}

/**
 * After lists were split and joined, each ordered list starts where its items were numbered before (a list with no item
 * from before keeps its number), so an item the style did not touch keeps its number.
 */
function keepNumbers(tr: Transaction, numbers: Map<Node, number>) {
  const starts: { pos: number; node: Node; start: number }[] = []
  tr.doc.descendants((node, pos) => {
    if (node.type.name !== 'orderedList') return true
    let start: number | undefined
    // A list whose first item is new keeps the number its list was made with (the item it was joined on).
    let newFirst = false
    node.forEach((item, _offset, index) => {
      if (start !== undefined || newFirst) return
      // The item's number is that of any block of it that had one (a new paragraph in front of the rest has none).
      let number: number | undefined
      item.forEach((block) => (number ??= numbers.get(block)))
      if (number !== undefined) start = number - index
      else if (index === 0) newFirst = true
    })
    if (start !== undefined && start !== node.attrs.start) starts.push({ pos, node, start })
    return true
  })
  for (const { pos, node, start } of starts) tr.setNodeMarkup(pos, undefined, { ...node.attrs, start })
}

/**
 * Whether every node around the block at `pos` holds valid content. A node that does not (a heading that leads a list
 * item, as markdown can write it) cannot be lifted out of: the lift asks that node where the block would fit, and the
 * schema refuses to answer, so the block stays where it is.
 */
function insideValid(doc: Node, pos: number): boolean {
  const $pos = doc.resolve(pos)
  for (let depth = 0; depth <= $pos.depth; depth++) {
    const node = $pos.node(depth)
    if (!node.type.validContent(node.content)) return false
  }
  return true
}

/**
 * Whether the block at `pos` is the first paragraph of a list item and is followed by a list, quote or code block there:
 * such a block keeps its place when it is restyled in place (see `applyBlockStyle`).
 */
function leadsItemWithRest(doc: Node, pos: number): boolean {
  const $pos = doc.resolve(pos)
  if (!listItemTypes.includes($pos.parent.type.name) || $pos.index() !== 0) return false
  const next = $pos.parent.maybeChild(1)
  return !!next && next.type.name !== 'paragraph'
}

/**
 * Applies a block style to the selected text only. The selection is split at its ends first, so the selected blocks
 * are whole textblocks. Then:
 * - heading, code block: each block's type changes in place, so a block in a list item stays in its item (the first
 *   paragraph of an item leaves the list first, see below);
 * - quote: the selected blocks of one parent are wrapped in one quote, or lifted out of their quote when `active`;
 * - a list: when `active` (the selection starts in that list), a selected block of that list is lifted out of it (the
 *   toggle); otherwise each selected block that is not in that list becomes an item of it (see `makeListItem`).
 * Unselected text keeps its list, and each ordered item keeps its number (`keepNumbers`).
 */
export function applyBlockStyle(tr: Transaction, style: BlockStyle, active: boolean) {
  // A heading or checklist item cannot keep a line break when it is saved, so the breaks it covers are split out.
  const blocks = splitSelection(tr, style === 'heading' || style === 'taskList')
  if (!blocks.length) return
  const { from, to } = tr.selection
  const numbers = orderedNumbers(tr.doc)
  const mark = tr.mapping.maps.length
  const at = (block: number) => tr.mapping.slice(mark).map(block, 1)
  const schema = tr.doc.type.schema
  if (!isListKind(style)) {
    // A toggle takes off only the blocks of its kind: the others keep their style and their place.
    const kind = style === 'code' ? 'codeBlock' : 'heading'
    const ofKind = (block: number) =>
      style === 'quote' ? inQuote(tr.doc.resolve(block)) : tr.doc.nodeAt(block)?.type.name === kind
    const changed = blocks.filter(
      (block) =>
        (!active || ofKind(block)) && !leadsItemWithRest(tr.doc, block) && insideValid(tr.doc, block),
    )
    // A list item starts with its paragraph, so a first paragraph that is followed by another paragraph leaves its list
    // and the next paragraph becomes the first of the item. (A first paragraph followed by a list, quote or code block
    // is left as it is above: no paragraph can stand in front of that rest, and markdown cannot write an empty one.)
    for (const block of changed) {
      const pos = at(block)
      const $pos = tr.doc.resolve(pos)
      if (!listItemTypes.includes($pos.parent.type.name) || $pos.index() !== 0) continue
      liftBlock(tr, pos, false)
    }
    if (style === 'quote') applyQuote(tr, changed, active, at)
    else
      for (const block of changed) {
        const pos = at(block)
        const node = tr.doc.nodeAt(pos)
        if (!node) continue
        const type = style === 'code' ? schema.nodes.codeBlock : schema.nodes.heading
        const target = active ? schema.nodes.paragraph : type
        tr.setBlockType(
          pos + 1,
          pos + node.nodeSize - 1,
          target,
          target === schema.nodes.heading ? { level: 2 } : undefined,
        )
      }
  } else {
    // A block inside a node with invalid content stays where it is, as in the other styles (see `insideValid`).
    for (const block of blocks.filter((b) => insideValid(tr.doc, b))) {
      const pos = at(block)
      const node = tr.doc.nodeAt(pos)
      if (!node) continue
      const inList = listOf(tr.doc, pos) === style
      const $pos = tr.doc.resolve(pos)
      const quotedInItem = $pos.parent.type.name === 'blockquote' && listOf(tr.doc, $pos.before()) === style
      if (active && inList) liftBlock(tr, pos)
      else if (active && quotedInItem) leaveListQuoted(tr, pos)
      else if (!active && !inList) {
        // A list item holds paragraphs, so a heading or code block becomes a paragraph before it is listed.
        if (node.type.name !== 'paragraph')
          tr.setBlockType(pos + 1, pos + node.nodeSize - 1, schema.nodes.paragraph)
        makeListItem(tr, pos, style)
      }
    }
  }
  keepNumbers(tr, numbers)
  const map = tr.mapping.slice(mark)
  tr.setSelection(
    tr.selection instanceof AllSelection
      ? new AllSelection(tr.doc)
      : TextSelection.create(tr.doc, map.map(from, 1), map.map(to, -1)),
  )
}

/**
 * The quote of the blocks: the selected blocks of one parent go into one quote (consecutive ones, from the first to the
 * last), or, when `active`, are lifted out of their quote.
 */
function applyQuote(tr: Transaction, blocks: number[], active: boolean, at: (block: number) => number) {
  if (active) {
    // A quoted block of a list item leaves the list first, so the quote can be lifted from around it.
    for (const block of blocks) {
      const pos = at(block)
      if (listItemTypes.includes(tr.doc.resolve(pos).parent.type.name)) liftBlock(tr, pos)
    }
  }
  const groups: number[][] = []
  // The parent of a block is the one its position is in: the document, or the start of its container.
  const parentOf = (pos: number) => (tr.doc.resolve(pos).depth ? tr.doc.resolve(pos).before() : -1)
  // The lifts above moved some blocks, so the positions are taken as they are now.
  for (const block of blocks.map((b) => at(b))) {
    const last = groups[groups.length - 1]
    if (last && parentOf(block) === parentOf(last[0])) last.push(block)
    else groups.push([block])
  }
  for (const group of groups.reverse()) {
    const first = tr.doc.resolve(group[0])
    const lastBlock = group[group.length - 1]
    const end = lastBlock + tr.doc.nodeAt(lastBlock)!.nodeSize
    const range = first.blockRange(tr.doc.resolve(end))
    if (!range) continue
    if (active) {
      const target = first.parent.type.name === 'blockquote' ? liftTarget(range) : null
      if (target !== null) tr.lift(range, target)
    } else {
      const wrapping = findWrapping(range, tr.doc.type.schema.nodes.blockquote)
      if (wrapping) tr.wrap(range, wrapping)
    }
  }
}

/** Wraps the block at `pos` in a quote of its own. */
function wrapInQuote(tr: Transaction, pos: number) {
  const node = tr.doc.nodeAt(pos)!
  const range = tr.doc.resolve(pos).blockRange(tr.doc.resolve(pos + node.nodeSize))
  const wrapping = range && findWrapping(range, tr.doc.type.schema.nodes.blockquote)
  if (range && wrapping) tr.wrap(range, wrapping)
}

/**
 * A quoted block of a list item, when its list is toggled off: the block leaves its quote and its list, and goes back
 * into a quote of its own, so only the list changes.
 */
function leaveListQuoted(tr: Transaction, pos: number) {
  const node = tr.doc.nodeAt(pos)!
  const range = tr.doc.resolve(pos).blockRange(tr.doc.resolve(pos + node.nodeSize))
  const target = range && liftTarget(range)
  if (!range || target == null) return
  const mark = tr.mapping.maps.length
  tr.lift(range, target)
  const block = tr.mapping.slice(mark).map(pos, 1)
  // A rest of the item that is not a paragraph (another quote) starts with an empty one, so the item stays valid.
  const $block = tr.doc.resolve(block)
  const next = $block.parent.maybeChild($block.index() + 1)
  if (next && next.type.name !== 'paragraph')
    tr.insert(block + tr.doc.nodeAt(block)!.nodeSize, tr.doc.type.schema.nodes.paragraph.create())
  const moved = liftBlock(tr, block)
  wrapInQuote(tr, moved ? moved.pos : block)
}

/**
 * Runs a block style on the selected text only (see `applyBlockStyle`). With no text selected (a caret, or a selection
 * that covers no character), the editor's own toggle takes the whole paragraph or item, as before; a selection of
 * empty lines takes it over the lines themselves.
 */
export function toggleBlock(editor: Editor, style: BlockStyle) {
  const { from, to, empty } = editor.state.selection
  if (empty) {
    editor.chain().focus().setTextSelection(from).run()
    // An item's own line cannot be wrapped where it is, so the editor's toggle does nothing: it leaves the list first,
    // as it does when it is selected.
    if (style === 'quote' && !editor.can().toggleBlockquote()) quoteLine(editor)
    else caretToggle(style)(editor.chain().focus()).run()
    return
  }
  const { doc } = editor.state
  if (doc.textBetween(from, to).replace(/\n/g, '').length === 0) {
    // A selection of line breaks alone has no text to restyle; one of empty lines has no break either.
    if (doc.textBetween(from, to, undefined, '\n')) return
    caretToggle(style)(editor.chain().focus()).run()
    return
  }
  const active = styleActive(editor, style)
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      applyBlockStyle(tr, style, active)
      return true
    })
    .run()
}

/** Quotes the line the caret is in, as if all of it was selected. The caret keeps its place in the text. */
function quoteLine(editor: Editor) {
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const { $from } = tr.selection
      const caret = $from.pos
      const mark = tr.mapping.maps.length
      tr.setSelection(TextSelection.create(tr.doc, $from.start(), $from.end()))
      applyBlockStyle(tr, 'quote', false)
      tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.slice(mark).map(caret))))
      return true
    })
    .run()
}

/** The editor's own toggle of a style, for a caret. */
function caretToggle(style: BlockStyle): (chain: ChainedCommands) => ChainedCommands {
  switch (style) {
    case 'heading':
      return (c) => c.toggleHeading({ level: 2 })
    case 'quote':
      return (c) => c.toggleBlockquote()
    case 'code':
      return (c) => c.toggleCodeBlock()
    case 'bulletList':
      return (c) => c.toggleBulletList()
    case 'orderedList':
      return (c) => c.toggleOrderedList()
    case 'taskList':
      return (c) => c.toggleTaskList()
  }
}

const toolClass = (on: boolean) =>
  cn(
    'rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:flex pointer-coarse:max-w-10 pointer-coarse:flex-1 pointer-coarse:justify-center pointer-coarse:px-0 pointer-coarse:py-2.5',
    on && 'bg-muted text-foreground',
  )

function Toolbar({
  editor,
  onAttach,
  attaching,
}: {
  editor: Editor
  onAttach?: () => void
  attaching: boolean
}) {
  const { t } = useTranslation()
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      heading: e.isActive('heading', { level: 2 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      link: e.isActive('link'),
    }),
  })
  const chain = () => editor.chain().focus()
  const buttons = [
    { label: t('editor.bold'), icon: Bold, on: state.bold, run: () => chain().toggleBold().run() },
    { label: t('editor.italic'), icon: Italic, on: state.italic, run: () => chain().toggleItalic().run() },
    {
      label: t('editor.strikethrough'),
      icon: Strikethrough,
      on: state.strike,
      run: () => chain().toggleStrike().run(),
    },
    { label: t('editor.inlineCode'), icon: Code, on: state.code, run: () => chain().toggleCode().run() },
    {
      label: t('editor.heading'),
      icon: Heading2,
      on: state.heading,
      run: () => toggleBlock(editor, 'heading'),
    },
    {
      label: t('editor.bulletList'),
      icon: List,
      on: state.bullet,
      run: () => toggleBlock(editor, 'bulletList'),
    },
    {
      label: t('editor.numberedList'),
      icon: ListOrdered,
      on: state.ordered,
      run: () => toggleBlock(editor, 'orderedList'),
    },
    {
      label: t('editor.checklist'),
      icon: ListChecks,
      on: state.task,
      run: () => toggleBlock(editor, 'taskList'),
    },
    {
      label: t('editor.quote'),
      icon: Quote,
      on: state.quote,
      run: () => toggleBlock(editor, 'quote'),
    },
    {
      label: t('editor.codeBlock'),
      icon: SquareCode,
      on: state.codeBlock,
      run: () => toggleBlock(editor, 'code'),
    },
  ]
  const attachLabel = attaching ? t('editor.attaching') : t('editor.attach')
  return (
    <div
      role="toolbar"
      aria-label={t('editor.formatting')}
      // On a touch screen the buttons fill the bar: as large as they can be with all of them on one line of a phone.
      className={cn(
        'flex flex-wrap gap-0.5 border-b px-1.5 py-1 pointer-coarse:flex-nowrap pointer-coarse:gap-0 pointer-coarse:py-0',
        PINNED,
      )}
    >
      {onAttach && (
        <Tip content={attachLabel}>
          <button
            type="button"
            aria-label={attachLabel}
            aria-busy={attaching}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onAttach}
            className={toolClass(false)}
          >
            {attaching ? <Loader2 className="size-3.5 animate-spin" /> : <Paperclip className="size-3.5" />}
          </button>
        </Tip>
      )}
      {buttons.map((b) => (
        <Tip key={b.label} content={b.label}>
          <button
            type="button"
            aria-label={b.label}
            aria-pressed={b.on}
            // Keep the selection in the text while clicking a button.
            onMouseDown={(e) => e.preventDefault()}
            onClick={b.run}
            className={toolClass(b.on)}
          >
            <b.icon className="size-3.5" />
          </button>
        </Tip>
      ))}
      <LinkButton editor={editor} on={state.link} className={toolClass(state.link)} />
    </div>
  )
}
