import { inlineFlow, windowIn } from '#/lib/markdownExcerpt'
import { escapeMarkdown, plainText } from '#/lib/markdownPlain'
import { markdownParts } from './markdownParts'
import { textFilter } from './searchFilter'
import { textMemo } from './textMemo'

/** What a ticket search shows of a text it found: the words around the hit. */

const SNIPPET = 120

/**
 * The words of the texts searched last, up to 8 million characters of text for each (some tens of MB): the next
 * letter typed, or the next search, does not parse them again.
 */
const flowOf = textMemo(inlineFlow, 8_000_000)
const plainOf = textMemo((md) => ({ text: plainText(md) }), 8_000_000)

/** `textFilter` of the needle asked last: a search asks about one needle, text after text. */
let lastFilter: { needle: string; mayHold: (text: string) => boolean } | undefined
function mayHold(text: string, needle: string): boolean {
  if (lastFilter?.needle !== needle) lastFilter = { needle, mayHold: textFilter(needle) }
  return lastFilter.mayHold(text)
}

/** Markdown characters that can change the words or their formatting: such a body goes through the parser. */
const MARKUP = /[[\]`*_~#\\&>|]|^[ \t]*(?:[-+]|\d+[.)])[ \t]/m

/** A window of plain text around `needle` (lowercased), with ellipses where it was cut. */
function plainWindow(text: string, needle: string): string | null {
  const lower = text.toLowerCase()
  const at = lower.indexOf(needle)
  if (at < 0) return null
  let start = at
  let end = at + needle.length
  // Lowercasing makes a few characters longer (İ): find where the hit sits in the text itself.
  if (lower.length !== text.length) {
    let pos = 0
    let i = 0
    for (const ch of text) {
      if (pos <= at) start = i
      pos += ch.toLowerCase().length
      i += ch.length
      if (pos >= at + needle.length) {
        end = i
        break
      }
    }
  }
  let from = Math.max(0, Math.min(start - 40, text.length - SNIPPET))
  if (end - start >= SNIPPET) from = start
  else if (end > from + SNIPPET) from = end - SNIPPET
  let to = Math.min(text.length, from + SNIPPET)
  // Never half of a character written as two.
  if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from]!)) from++
  if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1]!)) to--
  const words = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${words}${to < text.length ? '…' : ''}`
}

/** A window reaches no further than SNIPPET past its hit on either side: with one character more there, it is cut. */
const AROUND = SNIPPET + 1

/**
 * The parts of `text` a window around the first `needle` is made of, read by `read`, and null when it is not there:
 * the first part that has it, and the ones beside it until there are words enough on each side. The others are not
 * read, but for those before it that might have had it. A needle with a space can go from one part into the next, so
 * the whole text is read for it.
 */
function partsAround<T extends { text: string }>(
  text: string,
  needle: string,
  read: (md: string) => T,
): T[] | null {
  if (!mayHold(text, needle)) return null
  const parts = /\s/.test(needle) ? [text] : markdownParts(text)
  for (let at = 0; at < parts.length; at++) {
    if (parts.length > 1 && !mayHold(parts[at]!, needle)) continue
    const hit = read(parts[at]!)
    const lower = hit.text.toLowerCase()
    const place = lower.indexOf(needle)
    if (place < 0) continue
    const found = [hit]
    // The words beside the hit in its own part; lowercasing can move their places, and then they do not count.
    const same = lower.length === hit.text.length
    let left = same ? place : 0
    for (let i = at - 1; i >= 0 && left < AROUND; i--) {
      found.unshift(read(parts[i]!))
      left += found[0]!.text.length
    }
    let right = same ? lower.length - place - needle.length : 0
    for (let i = at + 1; i < parts.length && right < AROUND; i++) {
      found.push(read(parts[i]!))
      right += found.at(-1)!.text.length
    }
    return found
  }
  return null
}

/**
 * The words around the first place `needle` (lowercased) is in `body`, in any casing: one line of at
 * most 120 visible characters, `…` where it was cut, as inline markdown so the hit renders as the body
 * does. The window is cut on the parsed text, so it never starts or ends inside a marker; a needle only
 * in a link target still counts, and is read with the target as literal words.
 */
export function snippetOf(body: string, query: string): string | null {
  // The parser is the cost of a search: only the texts that may hold the needle reach it.
  if (!mayHold(body, query)) return null
  // A run of spaces between two words reads as one, in the body (a code block too) and in the needle, as it is
  // drawn. Indentation and the spaces before a line break stay: they are markdown's.
  const text = body.replace(/(?<=\S)[ \t]{2,}(?=\S)/g, ' ')
  const needle = query.replace(/[ \t]+/g, ' ')
  if (!MARKUP.test(text)) return plainWindow(text.replace(/\s+/g, ' ').trim(), needle)
  const flows = partsAround(text, needle, flowOf)
  const md = flows && windowIn(flows, needle, SNIPPET)
  if (md !== null) return md
  const withTargets = text
    .replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, '$1 $2')
    .replace(/^(\s*)\[[^\]\n]+\]:\s*(\S+)/gm, '$1$2')
  const plain = partsAround(withTargets, needle, plainOf)
  const window = plain && plainWindow(plain.flatMap((p) => p.text || []).join(' '), needle)
  return window === null ? null : escapeMarkdown(window)
}
