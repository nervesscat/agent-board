import { describe, expect, it } from 'vitest'

import { markdownWindow } from '#/lib/markdownExcerpt'
import { escapeMarkdown, plainText } from '#/lib/markdownPlain'
import { markdownParts } from './markdownParts'
import { textFilter } from './searchFilter'
import { snippetOf } from './searchSnippet'
import { textMemo } from './textMemo'

/*
 * The search as it was before it skipped any text by `textFilter`: every text that could hold the needle went
 * through the parser. What it answers is what the search has to answer.
 */
const reference = (() => {
  const WORD_CHANGER = /[[&`~]|\d[.)]/
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const mayMatch = (body: string, needle: string) =>
    WORD_CHANGER.test(body) || /[^\p{ASCII}]/u.test(needle) || words(body).includes(words(needle))
  const MARKUP = /[[\]`*_~#\\&>|]|^[ \t]*(?:[-+]|\d+[.)])[ \t]/m
  const SNIPPET = 120
  function plainWindow(text: string, needle: string): string | null {
    const lower = text.toLowerCase()
    const at = lower.indexOf(needle)
    if (at < 0) return null
    let start = at
    let end = at + needle.length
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
    if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from]!)) from++
    if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1]!)) to--
    const shown = text.slice(from, to).replace(/\s+/g, ' ').trim()
    return `${from > 0 ? '…' : ''}${shown}${to < text.length ? '…' : ''}`
  }
  const oneSpace = (body: string) => body.replace(/(?<=\S)[ \t]{2,}(?=\S)/g, ' ')
  const withTargets = (text: string) =>
    text.replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, '$1 $2').replace(/^(\s*)\[[^\]\n]+\]:\s*(\S+)/gm, '$1$2')
  return {
    /** The words the parser reads, and the ones it reads with the link targets as words. */
    readings: (body: string) => [plainText(body), plainText(withTargets(oneSpace(body)))],
    snippetOf(body: string, query: string): string | null {
      const text = oneSpace(body)
      const needle = query.replace(/[ \t]+/g, ' ')
      if (!mayMatch(text, needle)) return null
      if (!MARKUP.test(text)) return plainWindow(text.replace(/\s+/g, ' ').trim(), needle)
      const md = markdownWindow(text, needle, SNIPPET)
      if (md !== null) return md
      const window = plainWindow(plainText(withTargets(text)), needle)
      return window === null ? null : escapeMarkdown(window)
    },
  }
})()

/** Numbers that are the same on every run. */
function dice(seed: number) {
  const below = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
  return { below, of: <T>(list: readonly T[]): T => list[below(list.length)]! }
}
type Dice = ReturnType<typeof dice>

const WORD =
  'sidebar side bar a b ab ba br x 1 2 12 3.5 v2.0 Ab KELVIN K İstanbul i̇ ΟΔΟΣ ΣΑΣ ς σ é ñandú 中文 🚀 𐐀 ﬁ ß don\'t a/b x_y a-b 50% $1 {k} "q" c++ -> @me #12 T&C a&b;   ﻿ \u0000 �'.split(
    ' ',
  )
const ENTITIES =
  '&amp; &AMP; &lt; &Lt; &gt; &quot; &nbsp; &copy; &#115; &#x53; &#X130; &#0; &#x1F680; &Sigma; &fjlig; &NotEqualTilde; &bne; &nope; &amp'.split(
    ' ',
  )
const word = (d: Dice): string => (d.below(8) ? d.of(WORD) : d.of(ENTITIES))
const text = (d: Dice, most = 3): string =>
  Array.from({ length: 1 + d.below(most) }, () => inline(d)).join(d.of(['', ' ', ' ', '  ']))
const target = (d: Dice) =>
  d.of(['u', 'https://x.example/sidebar', '<a b>', 'a(b)c', 'a\\)b', '#side', '&amp;x', '']) +
  d.of(['', '', ' "side bar"', " 'b) a'", ' (ab)', '\n"a\nb"'])

function inline(d: Dice): string {
  const w = () => word(d)
  switch (d.below(22)) {
    case 0:
      return `**${w()}**`
    case 1:
      return `${w()}*${w()}*${w()}`
    case 2:
      return `_${w()}_`
    case 3:
      return `~~${w()}~~${w()}`
    case 4:
      return `\`${w()}\``
    case 5:
      return `\`\` ${w()} \` ${w()} \`\``
    case 6:
      return `${w()}[${w()}](${target(d)})${w()}`
    case 7:
      return `![${w()} *${w()}*](${target(d)})${w()}`
    case 8:
      return `${w()}[${w()}][d]${w()}`
    case 9:
      return `[d]${w()}`
    case 10:
      return `${w()}[^n]${w()}`
    case 11:
      return `<https://x.example/${w()}>`
    case 12:
      return `www.x.example/${w()}`
    case 13:
      return `<b>${w()}</b>`
    case 14:
      return `${w()}<br>${w()}`
    case 15:
      return `${w()}\\${d.of(['*', '_', '[', '&', '\\', 'a', '\n'])}${w()}`
    case 16:
      return `${w()}${w()}`
    default:
      return w()
  }
}

function block(d: Dice, depth = 0): string {
  const nested = (mark: string, rest: string) =>
    block(d, depth + 1)
      .split('\n')
      .map((line, i) => (i ? rest : mark) + line)
      .join('\n')
  const fence = d.of(['```', '~~~', '````'])
  switch (d.below(depth > 2 ? 7 : 12)) {
    case 0:
      return `${'#'.repeat(1 + d.below(6))} ${text(d)}${d.of(['', ' ##'])}`
    case 1:
      return `${text(d)}\n${d.of(['===', '---'])}`
    case 2:
      return `${fence}${d.of(['', 'ts', 'side title="bar"'])}\n${text(d)}\n${text(d)}${d.of(['', `\n${fence}`])}`
    case 3:
      return `[${d.of(['d', 'side', '^n'])}]: ${target(d)}${d.of(['', '\n'])}${text(d)}`
    case 4: {
      const row = (n: number) =>
        `| ${Array.from({ length: n }, () => text(d, 2).replaceAll('\n', ' ')).join(' | ')} |`
      return `${row(2)}\n| ${d.of(['-', ':-', ':-:'])} | - |\n${row(1 + d.below(3))}\n${row(2)}`
    }
    case 5:
      return `    ${text(d)}\n    ${text(d)}`
    case 6:
      return d.of(['***', '- - -', `<div>${text(d)}\n</div>`, `<!-- ${text(d)} -->`])
    case 7:
      return nested('> ', d.of(['> ', '']))
    case 8:
      return nested('- ', '  ')
    case 9:
      return nested(d.of(['1. ', '12) ', '- 2. ']), '   ')
    case 10:
      return nested(d.of(['- [x] ', '* [ ] ']), '  ')
    default:
      return `${text(d)}\n${text(d)}`
  }
}

/** Marks and words thrown together: what no one writes, and the parser reads all the same. */
const SCRAPS = [
  ...[
    '[',
    ']',
    '(',
    ')',
    '](',
    '][',
    ']:',
    '!',
    '`',
    '``',
    '```',
    '~~~',
    '~',
    '*',
    '**',
    '_',
    '\\',
    '<',
    '>',
    '|',
  ],
  ...[
    '&',
    ';',
    ':',
    '#',
    '# ',
    '- ',
    '+ ',
    '> ',
    '1. ',
    '2) ',
    '.',
    '=',
    '\n',
    '\n\n',
    '\r\n',
    '\r',
    ' ',
    '\t',
  ],
  ...['    ', '<br>', '<br/>', '<BR />', '| - |', '[^n]', '[d]: u\n', '"', "'", '^'],
]
const scraps = (d: Dice) =>
  Array.from({ length: 1 + d.below(18) }, () => (d.below(5) < 2 ? word(d) : d.of(SCRAPS))).join('')

/** Plain words, long enough that a window does not reach past them. */
const filler = (d: Dice) =>
  Array.from({ length: 5 + d.below(40) }, () =>
    d.of(['lorem', 'ipsum', '*dolor*', 'dolor', 'sit-amet', 'www.a.b', '-', '=', '12.', '\n']),
  ).join(' ')

const body = (d: Dice): string =>
  d.below(3)
    ? Array.from({ length: 1 + d.below(d.of([4, 12])) }, () => (d.below(4) ? block(d) : filler(d))).join(
        d.of(['\n\n', '\n\n', '\n \n\n', '\n', '\r\n\r\n']),
      )
    : Array.from({ length: 1 + d.below(4) }, () => scraps(d)).join(d.of(['', '\n\n']))

/** What is searched: a piece of the words read, in either way, of the raw text, or a word that may not be there. */
function needleFor(d: Dice, md: string, readings: string[]): string {
  const from = [...readings, ...readings, md, 'sidebar', word(d)][d.below(7)]!.toLowerCase()
  const at = d.below(from.length || 1)
  return from.slice(at, at + 1 + d.below(d.of([4, 12, 60]))).trim()
}

/** More of them for a change of the filter: SEARCH_SEEDS=50, each with other texts. */
const SEEDS = Number(process.env.SEARCH_SEEDS ?? 1)

describe('the search and what it was before it skipped texts', () => {
  for (let seed = 1; seed <= SEEDS; seed++)
    it(`answers the same for every generated text and needle (seed ${seed})`, () => {
      const d = dice(seed)
      let found = 0
      let skipped = 0
      for (let i = 0; i < 600; i++) {
        const md = body(d)
        const readings = reference.readings(md)
        for (let k = 0; k < 4; k++) {
          const needle = needleFor(d, md, readings)
          if (!needle) continue
          const expected = reference.snippetOf(md, needle)
          const got = snippetOf(md, needle)
          if (got !== expected) expect({ md, needle, got }).toEqual({ md, needle, got: expected })
          if (expected !== null) found++
          else if (!textFilter(needle)(md)) skipped++
        }
      }
      // It compared hits, and misses the parser was spared, not only one of them.
      expect(found).toBeGreaterThan(400)
      expect(skipped).toBeGreaterThan(100)
    })
})

describe('textFilter', () => {
  const mayHold = (needle: string, md: string) => textFilter(needle)(md)

  it.each([
    ['a link', 'sidebar', 'see si[de](https://x.example "t")bar'],
    ['a label', 'sidebar', 'side[^n]bar'],
    ['a definition', 'side bar', 'side\n\n[d]: https://x.example\n"title"\n\nbar'],
    ["a fence's language", 'side bar', 'side\n```ts\nbar\n```'],
    ["a list's number", 'side bar', '1. side\n2. bar'],
    ['an entity', 'sidebar', '&#115;ideba&#x72;'],
    ['a mark', 'sidebar', 'side**bar** and s\\idebar'],
    ['a kelvin sign', 'kelvin', 'Kelvin'],
    ['a capital sigma', 'οδος', '**ΟΔΟΣ**'],
  ])('lets a text through whose words meet over %s', (_, needle, md) => {
    expect(mayHold(needle, md)).toBe(true)
  })

  it.each([
    ['a link and code', 'sidebar', 'The [side](https://x.example/bar) of `the` bar. &amp; more'],
    ['a list', 'zebra', '1. one\n2. two `three`\n3. [four](u)'],
    ['no such mark', '->', 'a [link](u) and `code`'],
    ['another script', '中文', 'a [link](u) and `code`, 中 and 文'],
  ])('rules out a text with %s that lacks the needle', (_, needle, md) => {
    expect(mayHold(needle, md)).toBe(false)
  })

  it('looks for a needle past its length by how it starts', () => {
    const long = 'abcdefghij'.repeat(5)
    expect(mayHold(long, `x ${long} [y](z)`)).toBe(true)
    expect(mayHold(long, `x ${long.slice(0, 20)} [y](z)`)).toBe(false)
  })
})

describe('markdownParts', () => {
  it('cuts at the blocks of the top level, and joins to the same text', () => {
    const md = '# One\n\n- a\n\n  b\n\n- c\n\n```\nd\n\ne\n```\n\nlast\n'
    expect(markdownParts(md)).toEqual(['# One\n\n- a\n\n  b\n\n- c\n\n', '```\nd\n\ne\n```\n\n', 'last\n'])
  })

  it.each([
    ['a definition', 'see [d]\n\nmore\n\n[d]: u'],
    ['a comment over a blank line', '<!-- a\n\nb -->\n\nc'],
    ['a fence that may be of a list', '1. a\n   ```\n   b\n\nc\n   ```\n\nd'],
  ])('keeps a text whole over %s', (_, md) => {
    expect(markdownParts(md)).toEqual([md])
  })
})

describe('textMemo', () => {
  it('works a text out once, and drops the oldest past its size', () => {
    const worked: string[] = []
    const memo = textMemo((s) => {
      worked.push(s)
      return s.length
    }, 10)
    expect([memo('aaaa'), memo('bbbb'), memo('aaaa')]).toEqual([4, 4, 4])
    expect(worked).toEqual(['aaaa', 'bbbb'])
    memo('cccc')
    memo('bbbb')
    expect(worked).toEqual(['aaaa', 'bbbb', 'cccc'])
    memo('aaaa')
    expect(worked).toHaveLength(4)
    // One longer than all it may keep is worked out each time, and drops nothing.
    memo('d'.repeat(11))
    memo('d'.repeat(11))
    memo('aaaa')
    expect(worked).toHaveLength(6)
  })
})
