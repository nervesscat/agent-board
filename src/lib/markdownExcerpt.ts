import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

import { plainText } from './markdownPlain'

const parser = unified().use(remarkParse).use(remarkGfm)

interface Node {
  type: string
  value?: string
  alt?: string | null
  url?: string
  children?: Node[]
}

type Style = 'strong' | 'em' | 'del'
type LinkInfo = { href: string }
type Piece = { text: string; styles: Style[]; link: LinkInfo | null; code: boolean }

const BLOCK = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow'])
const SKIP = new Set(['definition', 'thematicBreak', 'yaml'])

const sameStyles = (a: Style[], b: Style[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** Collects inline markdown as styled pieces of visible text, with whitespace collapsed to one space. */
class Collector {
  pieces: Piece[] = []
  private endsWithSpace = true

  push(text: string, ctx: { styles: Style[]; link: LinkInfo | null; code: boolean }) {
    if (!text) return
    const flat = text.replace(/\s+/g, ' ')
    if (!flat) return
    let pieceText = flat
    if (this.endsWithSpace && pieceText.startsWith(' ')) pieceText = pieceText.slice(1)
    if (!pieceText) return
    const last = this.pieces.at(-1)
    if (
      last &&
      last.code === ctx.code &&
      last.link?.href === ctx.link?.href &&
      sameStyles(last.styles, ctx.styles)
    )
      last.text += pieceText
    else
      this.pieces.push({
        text: pieceText,
        styles: [...ctx.styles],
        link: ctx.link ? { ...ctx.link } : null,
        code: ctx.code,
      })
    this.endsWithSpace = pieceText.endsWith(' ')
  }

  space() {
    if (this.pieces.length === 0 || this.endsWithSpace) return
    const last = this.pieces.at(-1)!
    // A space between blocks is plain text, outside any emphasis, link or code span around the last word.
    if (last.styles.length === 0 && !last.link && !last.code) last.text += ' '
    else this.pieces.push({ text: ' ', styles: [], link: null, code: false })
    this.endsWithSpace = true
  }

  finish(): Piece[] {
    const out = this.pieces.map((p) => ({ ...p }))
    while (out.length) {
      const last = out.at(-1)!
      last.text = last.text.replace(/ +$/, '')
      if (last.text) break
      out.pop()
    }
    return out.filter((p) => p.text)
  }
}

function collect(node: Node, ctx: { styles: Style[]; link: LinkInfo | null; code: boolean }, out: Collector) {
  if (SKIP.has(node.type)) return
  switch (node.type) {
    case 'text':
    case 'html':
      out.push(node.value ?? '', ctx)
      return
    case 'inlineCode':
    case 'code':
      out.push(node.value ?? '', { ...ctx, code: true })
      return
    case 'break':
      out.space()
      return
    case 'image':
    case 'imageReference':
      out.push(node.alt ?? '', ctx)
      return
    case 'strong':
    case 'heading': {
      const next: typeof ctx = ctx.styles.includes('strong')
        ? ctx
        : { ...ctx, styles: [...ctx.styles, 'strong'] }
      for (const child of node.children ?? []) collect(child, next, out)
      return
    }
    case 'emphasis': {
      const next: typeof ctx = ctx.styles.includes('em') ? ctx : { ...ctx, styles: [...ctx.styles, 'em'] }
      for (const child of node.children ?? []) collect(child, next, out)
      return
    }
    case 'delete': {
      const next: typeof ctx = ctx.styles.includes('del') ? ctx : { ...ctx, styles: [...ctx.styles, 'del'] }
      for (const child of node.children ?? []) collect(child, next, out)
      return
    }
    case 'link': {
      const link = { href: node.url ?? '' }
      for (const child of node.children ?? []) collect(child, { ...ctx, link }, out)
      return
    }
    default: {
      const children = node.children ?? []
      const spaced = BLOCK.has(node.type)
      children.forEach((child, i) => {
        if (spaced && i > 0) out.space()
        collect(child, ctx, out)
      })
    }
  }
}

/** The pieces of one node as a fresh collector would hold them. */
function piecesOf(
  node: Node,
  ctx: { styles: Style[]; link: LinkInfo | null; code: boolean } = { styles: [], link: null, code: false },
): Piece[] {
  const out = new Collector()
  collect(node, ctx, out)
  return out.finish()
}

const piecesText = (pieces: Piece[]) => pieces.map((p) => p.text).join('')

function slicePieces(pieces: Piece[], from: number, to: number): Piece[] {
  const out: Piece[] = []
  let at = 0
  for (const piece of pieces) {
    const start = at
    const end = at + piece.text.length
    at = end
    if (end <= from || start >= to) continue
    const text = piece.text.slice(Math.max(0, from - start), Math.min(piece.text.length, to - start))
    if (text) out.push({ ...piece, text })
  }
  return out
}

const ESCAPED = /[\\`*_[\]~!]|&(?=#?\w+;)/g

/** Literal text written as markdown that reads back as itself. Block markers are escaped at the very start. */
function escapeText(s: string, atStart: boolean): string {
  let out = s.replace(ESCAPED, '\\$&')
  if (atStart) {
    out = out
      .replace(/^(#{1,6})(\s)/, '\\$1$2')
      .replace(/^([-+>])(\s)/, '\\$1$2')
      .replace(/^(\d+)([.)])(\s)/, '$1\\$2$3')
  }
  return out
}

function codeSpan(words: string): string {
  const longest = Math.max(0, ...(words.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = /^`|`$/.test(words) ? ' ' : ''
  return `${fence}${pad}${words}${pad}${fence}`
}

function linkDest(href: string): string {
  if (!href) return ''
  return /[\s()<>\\]/.test(href) ? `<${href.replace(/>/g, '%3E')}>` : href
}

const MARKS: Record<Style, string[]> = { strong: ['**', '__'], em: ['*', '_'], del: ['~~'] }

/** True when `out` ends with a run of `ch` that is a delimiter, not escaped literal text. */
function endsWithMarker(out: string, ch: string): boolean {
  let i = out.length
  while (i > 0 && out[i - 1] === ch) i--
  if (i === out.length) return false
  let slashes = 0
  while (i - 1 - slashes >= 0 && out[i - 1 - slashes] === '\\') slashes++
  return slashes % 2 === 0
}

/** True when the style opened at `level` in `merged[i]` closes right before a word character, where an
 *  underscore marker cannot close. */
function closesBeforeWord(merged: Piece[], i: number, level: number): boolean {
  const path = merged[i]!.styles.slice(0, level + 1)
  let j = i + 1
  while (j < merged.length) {
    const styles = merged[j]!.styles
    if (styles.length <= level || path.some((style, k) => styles[k] !== style)) break
    j++
  }
  if (j >= merged.length) return false
  const next = merged[j]!
  const prev = merged[j - 1]!.styles
  let common = 0
  while (common < prev.length && common < next.styles.length && prev[common] === next.styles[common]) common++
  if (common < level) return false
  if (next.styles.length > level) return false
  if (next.code || (next.link && next.link.href)) return false
  return /^[\p{L}\p{N}]/u.test(next.text)
}

function serialize(pieces: Piece[]): string {
  const merged: Piece[] = []
  for (const p of pieces) {
    if (!p.text) continue
    const last = merged.at(-1)
    if (last && last.code === p.code && last.link?.href === p.link?.href && sameStyles(last.styles, p.styles))
      last.text += p.text
    else merged.push({ ...p, styles: [...p.styles], link: p.link ? { ...p.link } : null })
  }
  let out = ''
  // One marker pair spans adjacent pieces that share a style (a heading's strong over its words and
  // inline code, a strike through bold text), so a closing run never meets an opening one as literal marks.
  let open: { style: Style; mark: string }[] = []
  for (const p of merged) {
    let common = 0
    while (common < open.length && common < p.styles.length && open[common]!.style === p.styles[common])
      common++
    // A closing run right before plain words cannot close after punctuation: close and reopen the
    // outer styles with their other marker instead, so the words follow a delimiter, not the run.
    if (
      open.length > common &&
      p.styles.length === common &&
      !p.code &&
      !p.link &&
      !/^[\s\p{P}\p{S}]/u.test(p.text) &&
      /[\p{P}\p{S}]$/u.test(out)
    )
      common = 0
    for (let i = open.length - 1; i >= common; i--) out += open[i]!.mark
    open = open.slice(0, common)
    for (let i = common; i < p.styles.length; i++) {
      const style = p.styles[i]!
      const marks = MARKS[style]
      // Only a preceding star delimiter collides with a star marker, and an underscore marker cannot
      // close before a following word, so it is used only when this span does not end before one.
      const mark =
        marks.length > 1 && endsWithMarker(out, '*') && !closesBeforeWord(merged, merged.indexOf(p), i)
          ? marks[1]!
          : marks[0]!
      out += mark
      open.push({ style, mark })
    }
    let text = p.code ? codeSpan(p.text) : escapeText(p.text, out === '')
    if (p.link && p.link.href) text = `[${text}](${linkDest(p.link.href)})`
    out += text
  }
  for (let i = open.length - 1; i >= 0; i--) out += open[i]!.mark
  return out
}

function ellipsis(): Piece {
  return { text: '…', styles: [], link: null, code: false }
}

function cutPieces(pieces: Piece[], max: number): Piece[] {
  const plain = piecesText(pieces)
  if (plain.length <= max) return pieces
  let to = Math.max(0, max - 1)
  // Never end on the high half of a character written as two code units.
  if (
    to > 0 &&
    to < plain.length &&
    /[\uD800-\uDBFF]/.test(plain[to - 1]!) &&
    /[\uDC00-\uDFFF]/.test(plain[to]!)
  )
    to--
  return [...slicePieces(pieces, 0, to), ellipsis()]
}

function candidates(root: Node): Node[] {
  const out: Node[] = []
  const walk = (node: Node) => {
    if (SKIP.has(node.type)) return
    if (['paragraph', 'heading', 'code', 'html'].includes(node.type)) {
      out.push(node)
      return
    }
    if (node.type === 'list' || node.type === 'table') {
      for (const child of node.children ?? []) out.push(child)
      return
    }
    if (node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem') {
      for (const child of node.children ?? []) walk(child)
      return
    }
    out.push(node)
  }
  walk(root)
  return out
}

const BARE_LABEL = /^[^.!?]{0,40}:$/

/**
 * Markdown as one line of inline markdown for a preview: the first block that reads as text, its marks
 * kept where they are inline (emphasis, code, links), block markers removed, cut to `max` visible
 * characters. The result is safe to place in the middle of a sentence, or in a compact markdown view:
 * literal text is escaped, and a cut never splits a marker.
 */
export function excerptMarkdown(md: string, max = 120): string {
  if (typeof md !== 'string' || !md) return ''
  const root = parser.parse(md) as Node
  let first: Piece[] = []
  for (const node of candidates(root)) {
    const pieces = piecesOf(node)
    if (!pieces.length) continue
    if (!first.length) first = pieces
    if (!BARE_LABEL.test(piecesText(pieces))) {
      return serialize(cutPieces(pieces, max))
    }
  }
  return first.length ? serialize(cutPieces(first, max)) : ''
}

/**
 * All of a markdown document as one inline flow of markdown, cut to `max` visible characters: for an
 * excerpt that keeps the document's formatting while showing more than one block.
 */
export function inlineExcerpt(md: string, max = 200): string {
  if (typeof md !== 'string' || !md) return ''
  const root = parser.parse(md) as Node
  return serialize(cutPieces(piecesOf(root), max))
}

const SNIPPET = 120

/**
 * A window around the first `needle` (lowercased) in the plain text of `md`, as inline markdown that
 * keeps the formatting of what it shows and never cuts a marker. Null when the needle is not in the
 * visible text. Link targets are not visible text; the caller handles a needle only in one.
 */
export function markdownWindow(md: string, needle: string, width = SNIPPET): string | null {
  const pieces = piecesOf(parser.parse(md) as Node)
  const plain = piecesText(pieces)
  const lower = plain.toLowerCase()
  const at = lower.indexOf(needle)
  if (at < 0) return null
  let start = at
  let end = at + needle.length
  if (lower.length !== plain.length) {
    let pos = 0
    let i = 0
    for (const ch of plain) {
      if (pos <= at) start = i
      pos += ch.toLowerCase().length
      i += ch.length
      if (pos >= at + needle.length) {
        end = i
        break
      }
    }
  }
  let from = Math.max(0, Math.min(start - 40, plain.length - width))
  if (end - start >= width) from = start
  else if (end > from + width) from = end - width
  let to = Math.min(plain.length, from + width)
  if (from > 0 && /[\uDC00-\uDFFF]/.test(plain[from]!)) from++
  if (to < plain.length && /[\uD800-\uDBFF]/.test(plain[to - 1]!)) to--
  while (from < to && plain[from] === ' ') from++
  while (to > from && plain[to - 1] === ' ') to--
  const out: Piece[] = []
  if (from > 0) out.push(ellipsis())
  out.push(...slicePieces(pieces, from, to))
  if (to < plain.length) out.push(ellipsis())
  return serialize(out)
}

/** The visible text of markdown, re-exported so callers read both from one place. */
export { plainText }
