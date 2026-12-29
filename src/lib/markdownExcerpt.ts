import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import { unified } from 'unified'

import { cellBreaks, plainText } from './markdownPlain'

const parser = unified().use(remarkParse).use(remarkGfm)

type EncodeSides = { inside: boolean; outside: boolean }

function classifyCharacter(code: number): 1 | 2 | undefined {
  if (Number.isNaN(code)) return undefined
  const ch = String.fromCharCode(code)
  if (/\s/.test(ch)) return 1
  if (/[\p{P}\p{S}]/u.test(ch)) return 2
  return undefined
}

/** Whether the characters inside and outside an attention run must be encoded for the run to form. */
function encodeAttention(outside: number, inside: number, strict = false): EncodeSides {
  const outsideKind = classifyCharacter(outside)
  const insideKind = classifyCharacter(inside)
  if (outsideKind === undefined)
    return insideKind === undefined
      ? strict
        ? { inside: true, outside: true }
        : { inside: false, outside: false }
      : insideKind === 1
        ? { inside: true, outside: true }
        : { inside: false, outside: true }
  if (outsideKind === 1)
    return insideKind === undefined
      ? { inside: false, outside: false }
      : insideKind === 1
        ? { inside: true, outside: true }
        : { inside: false, outside: false }
  return insideKind === undefined
    ? { inside: false, outside: false }
    : insideKind === 1
      ? { inside: true, outside: false }
      : { inside: false, outside: false }
}

const charRef = (code: number) => `&#x${code.toString(16)};`

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** Encodes the character at the start of `text` as one reference, keeping a surrogate pair whole. */
function encodeHead(text: string): string {
  const code = text.codePointAt(0)!
  return charRef(code) + text.slice(code > 0xffff ? 2 : 1)
}

/** Encodes the character at the end of `text` as one reference, keeping a surrogate pair whole and
 *  escaping a backslash right before it, which would otherwise turn the reference into literal text. */
function encodeTail(text: string): string {
  let start = text.length - 1
  const last = text.charCodeAt(start)
  if (isLowSurrogate(last) && start > 0 && isHighSurrogate(text.charCodeAt(start - 1))) start--
  const code = text.codePointAt(start)!
  let before = text.slice(0, start)
  let slashes = 0
  while (before.length - 1 - slashes >= 0 && before[before.length - 1 - slashes] === '\\') slashes++
  if (slashes % 2 === 1) before = before.slice(0, -1) + charRef(0x5c)
  return before + charRef(code)
}

type StringifyOptions = NonNullable<Parameters<typeof remarkStringify>[0]>
type StringifyHandler = NonNullable<NonNullable<StringifyOptions['handlers']>['delete']>
type TextHandler = NonNullable<NonNullable<StringifyOptions['handlers']>['text']>
// The serializer encodes the last character of a text run as a character reference when a styled
// neighbor needs a delimiter boundary; an odd run of literal backslashes before it would escape the
// reference and show it as literal text, so make that run even (`\\` renders the same backslash).
const textHandler: TextHandler = (node, _, state, info) => {
  const out = state.safe(node.value ?? '', info)
  const n = out.length
  if (n < 2 || !/[_*~]/.test(info.after)) return out
  // A following style may encode the last character as a reference; count it as the whole astral
  // code point the serializer will encode one unit of, not just its low surrogate.
  let start = n - 1
  if (isLowSurrogate(out.charCodeAt(start)) && start > 0 && isHighSurrogate(out.charCodeAt(start - 1)))
    start--
  const last = out.slice(start)
  if (/^[!-/:-@[-`{-~]$/.test(last)) return out
  let i = start - 1
  while (i >= 0 && out[i] === '\\') i--
  if ((start - 1 - i) % 2 === 1) return out.slice(0, i + 1) + '\\' + out.slice(i + 1)
  return out
}

type EncodeState = { options: { emphasis?: string | null } }

// Emphasis needs the same character-reference encoding as the base handler, but that handler encodes
// one UTF-16 unit at a time and can split a surrogate pair or place a reference after an unescaped
// backslash; encode the whole character and escape the backslash instead.
const emphasisHandler: StringifyHandler = (node, _, state, info) => {
  const marker = state.options.emphasis || '_'
  const exit = state.enter('emphasis')
  const tracker = state.createTracker(info)
  const before = tracker.move(marker)
  let between = tracker.move(
    state.containerPhrasing(node, {
      after: marker,
      before,
      ...tracker.current(),
    }),
  )
  const head = between.charCodeAt(0)
  const open = encodeAttention(info.before.charCodeAt(info.before.length - 1), head, marker === '_')
  if (open.inside && between) between = encodeHead(between)
  const tail = between.charCodeAt(between.length - 1)
  const close = encodeAttention(info.after.charCodeAt(0), tail, marker === '_')
  if (close.inside && between) between = encodeTail(between)
  const after = tracker.move(marker)
  exit()
  state.attentionEncodeSurroundingInfo = { after: close.outside, before: open.outside }
  return before + between + after
}
Object.assign(emphasisHandler, {
  peek: (_node: unknown, _parent: unknown, state: EncodeState) => state.options.emphasis || '_',
})

// GFM's strikethrough handler does not handle delimiter flanking, so a close after punctuation before
// a word would stay literal; handle its surrounding characters like emphasis does.
const deleteHandler: StringifyHandler = (node, _, state, info) => {
  // GFM's strikethrough construct is not part of the base mdast construct type union.
  const exit = state.enter('strikethrough' as never)
  const tracker = state.createTracker(info)
  const before = tracker.move('~~')
  let between = tracker.move(
    state.containerPhrasing(node, {
      after: '~',
      before,
      ...tracker.current(),
    }),
  )
  const head = between.charCodeAt(0)
  const open = encodeAttention(info.before.charCodeAt(info.before.length - 1), head)
  if (open.inside) between = charRef(head) + between.slice(1)
  const tail = between.charCodeAt(between.length - 1)
  const close = encodeAttention(info.after.charCodeAt(0), tail)
  if (close.inside) between = between.slice(0, -1) + charRef(tail)
  const after = tracker.move('~~')
  exit()
  state.attentionEncodeSurroundingInfo = { after: close.outside, before: open.outside }
  return before + between + after
}
type LinkHandler = NonNullable<NonNullable<StringifyOptions['handlers']>['link']>
type LinkNodeLike = {
  url?: string | null
  title?: string | null
  children?: Array<{ type: string; value?: string }>
}

// Only write `<...>` when the link text is a CommonMark autolink: the base check accepts any
// mailto text and any scheme length, which CommonMark then renders as literal angle brackets.
function autolinkValue(node: LinkNodeLike): string | null {
  const url = node.url ?? ''
  const children = node.children ?? []
  if (!url || node.title || children.length !== 1 || children[0]?.type !== 'text') return null
  const raw = children[0].value ?? ''
  if (raw !== url && 'mailto:' + raw !== url) return null
  if (!/^[a-z][a-z+.-]+:/i.test(url) || /[\0- <>\u007F]/.test(url)) return null
  if (/[\0- <>\u007F]/.test(raw)) return null
  if (raw !== url)
    return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
      raw,
    )
      ? raw
      : null
  return /^[A-Za-z][A-Za-z0-9+.-]{0,31}:/.test(raw) ? raw : null
}

// The base link handler writes link text through `state.safe`, which escapes backslashes inside a
// serialized autolink where they show literally, and writes a destination starting with `<` raw,
// where it reads back as an unclosed angle destination. Write autolink text verbatim and use an
// angle destination whenever `<` or a character needing escapes would otherwise start it.
const linkHandler: LinkHandler = (node, _, state, info) => {
  const link = node as unknown as LinkNodeLike
  const url = link.url ?? ''
  const tracker = state.createTracker(info)
  const raw = autolinkValue(link)
  if (raw !== null) {
    // Hide the fact that we're in phrasing, because escapes don't work in an autolink.
    const stack = state.stack
    state.stack = []
    const exit = state.enter('autolink')
    let value = tracker.move('<')
    value += tracker.move(raw)
    value += tracker.move('>')
    exit()
    state.stack = stack
    return value
  }
  const exit = state.enter('link')
  const subexit = state.enter('label')
  let value = tracker.move('[')
  value += tracker.move(
    state.containerPhrasing(node, {
      before: value,
      after: '](',
      ...tracker.current(),
    }),
  )
  value += tracker.move('](')
  subexit()
  if (url.startsWith('<') || /[\0- \u007F]/.test(url)) {
    const destexit = state.enter('destinationLiteral')
    value += tracker.move('<')
    value += tracker.move(state.safe(url, { before: value, after: '>', ...tracker.current() }))
    value += tracker.move('>')
    destexit()
  } else {
    const destexit = state.enter('destinationRaw')
    value += tracker.move(state.safe(url, { before: value, after: ')', ...tracker.current() }))
    destexit()
  }
  value += tracker.move(')')
  exit()
  return value
}
Object.assign(linkHandler, { peek: (node: unknown) => (autolinkValue(node as LinkNodeLike) ? '<' : '[') })

// The serializer peeks a following handler's first character with its info blank; a peek must not
// run this handler and touch the shared state.
Object.assign(deleteHandler, { peek: () => '~' })

// Emphasis and strong use different markers so a closing run never meets the opening run of the
// sibling style; the serializer escapes and encodes whatever else delimiter flanking needs.
const serializer = unified()
  .use(remarkStringify, {
    emphasis: '_',
    strong: '*',
    rule: '-',
    bullet: '-',
    fences: true,
    handlers: { delete: deleteHandler, emphasis: emphasisHandler, link: linkHandler, text: textHandler },
  })
  .use(remarkGfm)

interface Node {
  type: string
  value?: string
  alt?: string | null
  url?: string
  identifier?: string
  children?: Node[]
}

type Style = 'strong' | 'em' | 'del'
type LinkInfo = { href: string }
type Piece = { text: string; styles: Style[]; link: LinkInfo | null; code: boolean }

type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'inlineCode'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'emphasis'; children: InlineNode[] }
  | { type: 'delete'; children: InlineNode[] }
  | { type: 'link'; url: string; children: InlineNode[] }

const BLOCK = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow'])
const SKIP = new Set(['definition', 'thematicBreak', 'yaml'])

const sameStyles = (a: Style[], b: Style[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** Collects inline markdown as styled pieces of visible text, with whitespace collapsed to one space. */
class Collector {
  pieces: Piece[] = []
  definitions = new Map<string, string>()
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
    case 'linkReference': {
      const href = node.identifier ? out.definitions.get(node.identifier) : undefined
      const link = href !== undefined ? { href } : ctx.link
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

/** Definition hrefs by normalized identifier, as reference links resolve them. */
function definitionsOf(root: Node): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (node: Node) => {
    if (node.type === 'definition' && node.identifier && node.url !== undefined && !out.has(node.identifier))
      out.set(node.identifier, node.url)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return out
}

/** The pieces of one node as a fresh collector would hold them. */
function piecesOf(
  node: Node,
  definitions?: Map<string, string>,
  ctx: { styles: Style[]; link: LinkInfo | null; code: boolean } = { styles: [], link: null, code: false },
): Piece[] {
  const out = new Collector()
  if (definitions) out.definitions = definitions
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

function appendPiece(out: Piece[], piece: Piece) {
  if (!piece.text) return
  const last = out.at(-1)
  if (
    last &&
    last.code === piece.code &&
    last.link?.href === piece.link?.href &&
    sameStyles(last.styles, piece.styles)
  )
    last.text += piece.text
  else out.push({ ...piece, styles: [...piece.styles], link: piece.link ? { ...piece.link } : null })
}

function commonStyles(a: Style[], b: Style[]): Style[] {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return a.slice(0, n)
}

/** Adjacent pieces with the same context become one, and spaces at the edge of a style run move out
 *  of the styles that open or close there, so a marker never sits next to a space. */
function preparePieces(pieces: Piece[]): Piece[] {
  const merged: Piece[] = []
  for (const piece of pieces) appendPiece(merged, piece)
  const out: Piece[] = []
  for (let i = 0; i < merged.length; i++) {
    const piece = merged[i]!
    if (piece.styles.length === 0) {
      appendPiece(out, piece)
      continue
    }
    const prev = merged[i - 1]
    const next = merged[i + 1]
    const leadStyles = prev ? commonStyles(prev.styles, piece.styles) : []
    const trailStyles = next ? commonStyles(piece.styles, next.styles) : []
    let text = piece.text
    let lead = ''
    if (leadStyles.length < piece.styles.length) {
      lead = /^ +/.exec(text)?.[0] ?? ''
      if (lead) text = text.slice(lead.length)
    }
    let trail = ''
    if (trailStyles.length < piece.styles.length) {
      trail = / +$/.exec(text)?.[0] ?? ''
      if (trail) text = text.slice(0, -trail.length)
    }
    if (lead) appendPiece(out, { text: lead, styles: leadStyles, link: null, code: false })
    if (text) appendPiece(out, { ...piece, text })
    if (trail) appendPiece(out, { text: trail, styles: trailStyles, link: null, code: false })
  }
  return out
}

function styleNode(style: Style, children: InlineNode[]): InlineNode {
  if (style === 'strong') return { type: 'strong', children }
  if (style === 'em') return { type: 'emphasis', children }
  return { type: 'delete', children }
}

function leafNode(piece: Piece): InlineNode {
  let node: InlineNode = piece.code
    ? { type: 'inlineCode', value: piece.text }
    : { type: 'text', value: piece.text }
  if (piece.link && piece.link.href) node = { type: 'link', url: piece.link.href, children: [node] }
  return node
}

/** One style pair spans the run of adjacent pieces that share that style, so nested and neighboring
 *  formatting nests instead of closing and reopening beside itself. */
function buildInline(pieces: Piece[], depth = 0): InlineNode[] {
  const nodes: InlineNode[] = []
  let i = 0
  while (i < pieces.length) {
    const piece = pieces[i]!
    if (piece.styles.length > depth) {
      const style = piece.styles[depth]!
      let j = i + 1
      while (j < pieces.length && pieces[j]!.styles.length > depth && pieces[j]!.styles[depth] === style) j++
      nodes.push(styleNode(style, buildInline(pieces.slice(i, j), depth + 1)))
      i = j
      continue
    }
    nodes.push(leafNode(piece))
    i++
  }
  return nodes
}

/** Joins a surrogate pair split by the serializer's surrounding-character encoding, which encodes the
 *  bare UTF-16 unit that happens to sit next to a delimiter. Raw pairs (text or code) stay untouched. */
function joinSurrogateRefs(md: string): string {
  // Literal text in code spans, autolinks and link destinations is not decoded by the serializer;
  // leave it alone so only references the serializer split are joined.
  const protectedRanges: Array<[number, number]> = []
  const escaped = (index: number) => {
    let slashes = 0
    while (index - 1 - slashes >= 0 && md[index - 1 - slashes] === '\\') slashes++
    return slashes % 2 === 1
  }
  let scan = 0
  while (scan < md.length) {
    const ch = md[scan]
    if (ch === ']' && md[scan + 1] === '(' && !escaped(scan)) {
      // A link destination is written verbatim (only its punctuation is escaped), so a raw
      // backtick or bracket in it is not a code-span fence; skip the whole destination.
      const start = scan + 2
      let j = start
      let closed = false
      if (md[start] === '<') {
        j = start + 1
        while (j < md.length) {
          if (md[j] === '>' && !escaped(j)) {
            j++
            closed = true
            break
          }
          j++
        }
      } else {
        while (j < md.length) {
          if (md[j] === ')' && !escaped(j)) {
            closed = true
            break
          }
          j++
        }
      }
      if (closed) {
        protectedRanges.push([start, j])
        scan = j
        continue
      }
    }
    if (ch === '`' && !escaped(scan)) {
      let run = 1
      while (md[scan + run] === '`') run++
      let end = -1
      for (let j = scan + run; j < md.length; ) {
        if (md[j] !== '`') {
          j++
          continue
        }
        let r = 1
        while (md[j + r] === '`') r++
        if (r === run) {
          end = j + r
          break
        }
        j += r
      }
      if (end >= 0) {
        protectedRanges.push([scan, end])
        scan = end
        continue
      }
      scan += run
      continue
    }
    if (ch === '<' && !escaped(scan)) {
      const rest = md.slice(scan)
      const match = /^<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*>|^<[^\s<>@]+@[^\s<>]+>/.exec(rest)
      if (match) {
        protectedRanges.push([scan, scan + match[0].length])
        scan += match[0].length
        continue
      }
    }
    scan++
  }
  const isProtected = (index: number) => {
    for (const [start, end] of protectedRanges) {
      if (index >= start && index < end) return true
      if (index < start) return false
    }
    return false
  }
  const token = /&#xD[89A-F][0-9A-Fa-f]{2};|&#xD[C-F][0-9A-Fa-f]{2};|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g
  const codeOf = (text: string) =>
    text.startsWith('&') ? parseInt(text.slice(3, -1), 16) : text.charCodeAt(0)
  let out = ''
  let last = 0
  let pending: { high: number; start: number; end: number; ref: boolean } | null = null
  for (let match = token.exec(md); match; match = token.exec(md)) {
    if (isProtected(match.index)) {
      pending = null
      continue
    }
    const code = codeOf(match[0])
    const ref = match[0].startsWith('&')
    if (isHighSurrogate(code)) {
      pending = { high: code, start: match.index, end: match.index + match[0].length, ref }
      continue
    }
    if (isLowSurrogate(code) && pending && pending.end === match.index && (pending.ref || ref)) {
      out +=
        md.slice(last, pending.start) + charRef(((pending.high - 0xd800) << 10) + (code - 0xdc00) + 0x10000)
      last = match.index + match[0].length
    }
    pending = null
  }
  return out ? out + md.slice(last) : md
}

function serialize(pieces: Piece[]): string {
  const prepared = preparePieces(pieces)
  if (!prepared.length) return ''
  const tree = {
    type: 'root',
    children: [{ type: 'paragraph', children: buildInline(prepared) }],
  }
  return joinSurrogateRefs(
    serializer.stringify(tree as unknown as Parameters<typeof serializer.stringify>[0]).replace(/\n$/, ''),
  )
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

/** A line that is a heading alone: "## What it does", "**What it does**". */
const HEADING_LINE = /^(?:#{1,6}\s+(.*?)\s*#*|\*\*([^*]+)\*\*:?|__([^_]+)__:?)$/
/** Bold words that open a line and are closed like a label, with a sentence of its own after them: "**What it does.** The page…". */
const OPENING_BOLD =
  /^(?:\*\*([^*\n]{1,40}[.:])\*\*|__([^_\n]{1,40}[.:])__|\*\*([^*\n]{1,40})\*\*:|__([^_\n]{1,40})__:)\s+(?=[^\s\p{Ll}])/u

/** What the parts of a post are called: in the words the board's own instructions ask agents for, and the plain ones. */
const PART_NAME = new RegExp(
  `^(?:${[
    'summary|overview|status|state|update|progress|results?|report|notes|details|changes|context|background',
    'hand-?off|tl;dr|what (?:it|this|the change) does|what (?:changed|i did|was done)|where (?:it|this) stands',
    'try it|what to (?:try|test)|how to (?:try|test)(?: it)?|how it (?:works|was tested)|how i tested it',
    'why it happened|close cases checked|check these first|readings i chose|rules i bent|extras i added',
  ].join('|')})$`,
  'i',
)

/**
 * Whether a heading only names what follows it. It has to be one of the names above: the form of any other does not tell
 * a name from a sentence ("Try it" and "Deploy failed", "What it does" and "What I need is the key", or a whole question
 * in Chinese, which has no spaces). A name shown costs a glance; a question left out is one the person never sees.
 */
const onlyNames = (heading: string) =>
  PART_NAME.test(heading.replace(/[*_`]/g, '').trim().replace(/[.:]$/, ''))

/**
 * A post past the headings it opens with that only name what follows, so that a one-line preview shows what it says and
 * not what it calls it. As it is when nothing follows them.
 */
export function pastHeadings(md: string): string {
  const lines = md.split('\n')
  const at = lines.findIndex((line) => {
    if (!line.trim()) return false
    const heading = HEADING_LINE.exec(line.trim())
    return !heading || !onlyNames(heading[1] ?? heading[2] ?? heading[3] ?? '')
  })
  if (at < 0) return md
  const rest = lines.slice(at).join('\n').trimStart()
  const bold = OPENING_BOLD.exec(rest)
  return bold && onlyNames(bold[1] ?? bold[2] ?? bold[3] ?? bold[4]!) ? rest.slice(bold[0].length) : rest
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
  // A summary and a list read the same few bodies on every poll, and a parse is the cost: the excerpts are kept.
  const memoable = md.length <= EXCERPT_MEMO_MAX_CHARS
  const key = `${max}:${md}`
  if (memoable) {
    const hit = excerptMemo.get(key)
    if (hit !== undefined) return hit
  }
  const out = excerptUncached(md, max)
  if (memoable) {
    if (excerptMemo.size >= EXCERPT_MEMO_ENTRIES) excerptMemo.delete(excerptMemo.keys().next().value!)
    excerptMemo.set(key, out)
  }
  return out
}

/**
 * The newest excerpts kept (the oldest is dropped first), and the longest body whose excerpt is kept. A whole
 * project's poll reads a few hundred bodies; 2048 entries of at most 16,000 characters each bound the memory
 * (about 33 MB at the very most for one-byte text, about 66 MB once a body holds a character past U+00FF, such
 * as a dash or a curly quote; a few MB for bodies of the usual size).
 */
const EXCERPT_MEMO_ENTRIES = 2048
const EXCERPT_MEMO_MAX_CHARS = 16_000
const excerptMemo = new Map<string, string>()

function excerptUncached(md: string, max: number): string {
  const root = cellBreaks(parser.parse(md) as Node)
  const definitions = definitionsOf(root)
  let first: Piece[] = []
  for (const node of candidates(root)) {
    const pieces = piecesOf(node, definitions)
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
  const root = cellBreaks(parser.parse(md) as Node)
  return serialize(cutPieces(piecesOf(root, definitionsOf(root)), max))
}

const SNIPPET = 120

/**
 * A window around the first `needle` (lowercased) in the plain text of `md`, as inline markdown that
 * keeps the formatting of what it shows and never cuts a marker. Null when the needle is not in the
 * visible text. Link targets are not visible text; the caller handles a needle only in one.
 */
export function markdownWindow(md: string, needle: string, width = SNIPPET): string | null {
  return windowIn([inlineFlow(md)], needle, width)
}

/** The visible words of a markdown document, in styled pieces: the part of `markdownWindow` that parses. */
export type InlineFlow = { pieces: readonly Piece[]; text: string }

/** Characters and line starts that can make markdown more than paragraphs of plain words, bare links included. */
const MORE_THAN_WORDS = /[[\]`*_~#\\&<>|@\0]|:\/\/|www\.|^[ \t]+\S|^(?:[-+=]|\d{1,9}[.)])/im

export function inlineFlow(md: string): InlineFlow {
  // Paragraphs of words read as they are written: the parser would give this one piece, at many times the cost.
  if (!MORE_THAN_WORDS.test(md)) {
    const text = md
      .replace(/[ \t\r\n]+$/, '')
      .replace(/\s+/g, ' ')
      .replace(/^ /, '')
    return { pieces: text ? [{ text, styles: [], link: null, code: false }] : [], text }
  }
  const root = cellBreaks(parser.parse(md) as Node)
  const out = new Collector()
  out.definitions = definitionsOf(root)
  collect(root, { styles: [], link: null, code: false }, out)
  return { pieces: out.pieces, text: piecesText(out.pieces) }
}

/** `markdownWindow` over the blocks of these flows, one after the other, as if they were one document. */
export function windowIn(flows: readonly InlineFlow[], needle: string, width = SNIPPET): string | null {
  const joined = new Collector()
  for (const flow of flows) {
    joined.space()
    for (const piece of flow.pieces) joined.push(piece.text, piece)
  }
  const pieces = joined.finish()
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
