/**
 * What the lines of a Markdown text are on the page, for the readers of the editor (`RichEditor.tsx`): marked reads some
 * lines under a list item or a quote as the page does not, and the editor would save them as something else.
 */
import { Lexer } from 'marked'

/** The width of a line's indent in columns (a tab goes to the next multiple of four, as markdown counts it). */
export function columnsOf(line: string): number {
  let at = 0
  for (const c of /^\s*/.exec(line)?.[0] ?? '') at += c === '\t' ? 4 - (at % 4) : 1
  return at
}

/**
 * The line without `width` columns of the space it starts with. A tab that goes past them leaves the rest as spaces, and one
 * after them is as wide as it was, but for a line of code, which keeps its own tabs.
 */
export function withoutIndent(line: string, width: number, inCode = false): string {
  if (!inCode && line.trim()) return ' '.repeat(Math.max(0, columnsOf(line) - width)) + line.trimStart()
  let at = 0
  let i = 0
  for (; at < width && /[ \t]/.test(line[i] ?? ''); i++) at += line[i] === '\t' ? 4 - (at % 4) : 1
  return ' '.repeat(Math.max(0, at - width)) + line.slice(i)
}

/** The line with spaces for the tabs before and after its list and quote markers, up to the columns they reach. */
export function expandTabs(line: string): string {
  const start = /^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])(?:[ \t]{1,4}(?![ \t])|$))*/.exec(line)?.[0] ?? ''
  if (!start.trim()) return line
  let read = ''
  for (const c of start) read += c === '\t' ? ' '.repeat(4 - (read.length % 4)) : c
  return read + line.slice(start.length)
}

/** A line of `=`, of one or two `-`, or of the dashes of a table: right under a text it makes a heading or a table of it. */
export const isUnderline = (line: string) =>
  /^(?!\s*-[ \t]+\S)\s*(?:=+|-{1,2}|\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?)\s*$/.test(line)

/** Whether a line right under a text is more of it, by marked's rule for a paragraph: it starts no block, nor a footnote. */
const goesOn = (line: string) =>
  !/^ {0,3}\[\^[^\]\s]+\]:/.test(line) &&
  Lexer.rules.block.gfm.paragraph.exec(`a\n${line.trimEnd()}\n`)?.[0] !== 'a'

/** The markers a line starts with. After one with more than four spaces the rest of the line is code. */
const MARKERS = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?![ \t]))*(?:(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$))/

/** Which lines are in a fenced code block that a line above them opened, its last line included, at any indent. */
export function fenceLines(lines: string[]): boolean[] {
  let fence = ''
  return lines.map((line) => {
    if (!fence) {
      fence = /^(?:\s|[-+*>]\s|\d+[.)]\s)*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] ?? ''
      return false
    }
    const closing = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line)?.[1]
    if (closing?.startsWith(fence)) fence = ''
    return true
  })
}

export interface LineOnPage {
  /** The column the text of the innermost item the line can be in starts at. */
  width: number
  /** It is more of the paragraph above it, also when it is indented less than that (a lazy line). */
  moreText: boolean
  /** It is more of that text because it has four columns more than the item it is in: whatever it starts with is text. */
  deep: boolean
  /** A line under it makes a heading of its text, or a table of which it is the head. */
  inHead: boolean
  /** It is in a fenced code block that a line above it opened, or it is the end of that block. */
  inFence: boolean
  /** It is in a code block, fenced or indented. */
  inCode: boolean
}

/** What starts a list right under a text: a bullet or a 1, with text after it. */
const STARTS_UNDER_TEXT = /^(?:[-+*]|1[.)])[ \t]+\S/

const countOf = (text: string, char: string) => text.split(char).length - 1
/** How many cells a row of a table has. */
const cellsOf = (row: string) =>
  row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/).length

/** Reads the lines of a list, or of a text in one, from its first line. */
export function linesOnPage(lines: string[]): LineOnPage[] {
  // The columns the texts of the open items start at, outermost first.
  const items: number[] = []
  let fence = ''
  let inTable = false
  let inQuotedTable = false
  // The line above, for the heads of a table, and the quote markers before the fence.
  let last = ''
  let quotes = 0
  let above: 'text' | 'quote' | 'other' = 'other'
  // The lines of the text above, but for its first one.
  let textLines: LineOnPage[] = []
  const width = () => items.at(-1) ?? 0
  const leave = (columns: number) => {
    while (items.length && width() > columns) items.pop()
  }
  const startText = (text: string) => {
    const [prefix = '', opening = ''] = /^(?:>[ \t]{0,4})*(`{3,}(?=[^`]*$)|~{3,})/.exec(text) ?? []
    fence = opening
    quotes = countOf(prefix.slice(0, -opening.length || undefined), '>')
    inQuotedTable &&= above === 'quote' || text.startsWith('>')
    const quote = above === 'quote' ? /^(?:> *)+(?=[^>\s])/ : /^(?:> {0,4})+(?=[^>\s])/
    const quotePrefix = quote.exec(text)?.[0]
    const quoted = quotePrefix && text.slice(quotePrefix.length)
    const isCode = /^(?:[-+*]|\d{1,9}[.)]) {5}/.test(quoted ?? '')
    const underline = above === 'quote' && quoted !== undefined && isUnderline(quoted)
    if (underline && /[|:]/.test(quoted)) inQuotedTable = true
    const words = quoted?.replace(MARKERS, '') ?? text
    above =
      !words.trim() || fence || isCode || underline || inQuotedTable || !goesOn(words)
        ? 'other'
        : quoted
          ? 'quote'
          : 'text'
  }
  return lines.map((line) => {
    const columns = columnsOf(line)
    if (fence) {
      const [, prefix = '', closing] = /^([\s>]*)(`{3,}|~{3,})\s*$/.exec(line) ?? []
      if (closing?.startsWith(fence) && countOf(prefix, '>') === quotes) fence = ''
      return { width: width(), moreText: false, deep: false, inHead: false, inFence: true, inCode: true }
    }
    if (!line.trim()) {
      above = 'other'
      textLines = []
      inTable = false
      inQuotedTable = false
      return { width: width(), moreText: false, deep: false, inHead: false, inFence: false, inCode: false }
    }
    const text = line.trimStart()
    const markers = MARKERS.exec(line)?.[0]
    const underText = above !== 'other'
    const isTight = above === 'text' && columns >= width()
    const deep = columns >= (items.filter((column) => column <= columns).at(-1) ?? 0) + 4
    // Right under a text of the same item only a bullet or a 1, with text after it, starts a list.
    const isMarker =
      markers !== undefined &&
      !deep &&
      !/^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,})$/.test(text) &&
      (!isTight || STARTS_UNDER_TEXT.test(text))
    // A line under the text that makes a heading of it, or a table, which has no more text.
    const isTable = /[|:]/.test(text) && isUnderline(text) && cellsOf(last) === cellsOf(text)
    const isHeading = isTight && !isMarker && (isTable || /^(?:=+|-+)\s*$/.test(text))
    last = markers ? line.slice(markers.length) : text
    inTable = isHeading ? isTable : inTable && !isMarker && goesOn(text)
    if (underText && (deep || (!isMarker && !isHeading && goesOn(text)))) {
      const read = { width: width(), moreText: true, deep, inHead: false, inFence: false, inCode: false }
      textLines.push(read)
      return read
    }
    if (isHeading) for (const read of isTable ? textLines.slice(-1) : textLines) read.inHead = true
    textLines = []
    leave(columns)
    const inCode = columns >= width() + 4
    if (inCode) above = 'other'
    else if (isMarker) {
      const at = (length: number) => columnsOf(line.slice(0, length).replace(/\S/g, ' '))
      let gap = 0
      let used = markers.length
      for (const marker of markers.matchAll(/(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/g)) {
        // Right under a text a second marker must be able to start a list there too, or it is text.
        if (
          isTight &&
          marker.index > line.length - text.length &&
          !STARTS_UNDER_TEXT.test(line.slice(marker.index))
        ) {
          used = marker.index
          break
        }
        const end = at(marker.index + marker[0].trimEnd().length)
        const start = at(marker.index + marker[0].length)
        const hasText = marker.index + marker[0].length < line.trimEnd().length
        gap = start - end
        // More than four columns are the start of indented code, and only one of them is the space after the marker.
        items.push(hasText && gap <= 4 ? start : end + 1)
      }
      if (gap > 4) above = 'other'
      else if (used < markers.length) above = 'text'
      else startText(line.slice(markers.length))
    } else if (isHeading || inTable) above = 'other'
    else startText(text)
    return { width: width(), moreText: false, deep: false, inHead: false, inFence: false, inCode }
  })
}

/** A line of text with the next one behind it. A line break between them goes. */
export function joined(above = '', line: string): string {
  const text = line.trimStart()
  // After a line of a break alone the text is at the start, where it can need a backslash of its own.
  if (/^[\s>]*\\$/.test(above)) return `${above.slice(0, -1)}${text.replace(/^(?=[^\p{L}\p{N}\s])/u, '\\')}`
  return `${above.replace(/(\S.*?)(?: {2,}|\\)$/, '$1')} ${text}`
}

/**
 * Whether the text above a line ends with a line break, which it would lose if the line joined it. A line that would start a
 * block at the text's column, or make a heading of the text, joins it all the same.
 */
export const breaksAbove = (above = '', line: string) => {
  const text = line.trimStart()
  return /(?: {2}|\\)$/.test(above) && goesOn(text) && !isUnderline(text) && !/^[*+]\s*$/.test(text)
}

/**
 * The lines, each as `read` gives it, with one difference: a line that has four columns more than the text above it is more
 * of that text whatever it starts with, so it joins the line above it. So does one of the text's other lines if `joins`
 * says so. `from` has the place in `source` of each line.
 */
export function joinDeepLines(
  source: string[],
  read: (line: string, onPage: LineOnPage) => string,
  joins: (line: string, onPage: LineOnPage, breaks: boolean) => boolean = () => false,
): { lines: string[]; from: number[] } {
  const lines: string[] = []
  const from: number[] = []
  for (const [i, onPage] of linesOnPage(source).entries()) {
    const text = source[i].trimStart()
    const breaks = breaksAbove(lines.at(-1), text)
    if (i && ((onPage.deep && !breaks) || (onPage.moreText && joins(source[i], onPage, breaks)))) {
      lines.push(joined(lines.pop(), text))
      continue
    }
    from.push(i)
    lines.push(read(onPage.deep ? ' '.repeat(onPage.width) + text : source[i], onPage))
  }
  return { lines, from }
}
