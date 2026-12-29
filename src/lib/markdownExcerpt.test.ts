import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: () => {} } }) }))
vi.mock('#/lib/project', () => ({ useProjectAgents: () => [] }))
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) }
})

import { Markdown } from '#/components/Markdown'
import { excerptMarkdown, inlineExcerpt, markdownWindow, pastHeadings } from './markdownExcerpt'
import { plainText } from './markdownPlain'

describe('excerptMarkdown', () => {
  it('keeps inline formatting and reads the first block with words', () => {
    expect(excerptMarkdown('**Bold** and [a link](https://example.com) with `code`')).toBe(
      '**Bold** and [a link](https://example.com) with `code`',
    )
    expect(excerptMarkdown('# Heading\n\n- **item**')).toBe('**Heading**')
  })

  it('skips bare labels and a rule before the text', () => {
    expect(excerptMarkdown('**Evidence:**\n- webhook retries now back off')).toBe(
      'webhook retries now back off',
    )
    expect(excerptMarkdown('---\nReal text')).toBe('Real text')
    expect(excerptMarkdown('Notes:')).toBe('Notes:')
  })

  it('keeps escaped marks literal so they show as written', () => {
    const out = excerptMarkdown('Use \\*\\*kwargs\\*\\* here')
    expect(out).toBe('Use \\*\\*kwargs\\*\\* here')
    expect(plainText(out)).toBe('Use **kwargs** here')
  })

  it('keeps code as a code span and cuts without leaving half a marker', () => {
    expect(excerptMarkdown('```rust\nlet x = 1;\n```')).toBe('`let x = 1;`')
    const cut = excerptMarkdown(
      `${'word '.repeat(5)}[the log](https://example.com/${'p'.repeat(60)}) ${'word '.repeat(40)} done`,
      120,
    )
    expect(plainText(cut).length).toBeLessThanOrEqual(121)
    expect(cut.endsWith('…')).toBe(true)
    expect(plainText(cut)).toContain('the log')
  })

  it('reads a code block from the first line it has', () => {
    expect(excerptMarkdown('```rust\nlet x = 1;\n```')).toBe('`let x = 1;`')
  })

  it('writes one marker pair around a heading and its inline formatting', () => {
    const out = excerptMarkdown('## **Bold** title\n\nbody')
    expect(plainText(out)).toBe('Bold title')
    const html = renderToStaticMarkup(createElement(Markdown, { inline: true, children: out }))
    const shown = html
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(shown).toContain('Bold title')
    expect(shown).not.toContain('**')
  })

  it('writes one strike pair around text and inline code', () => {
    const out = excerptMarkdown('~~old `x` here~~')
    expect(plainText(out)).toBe('old x here')
    const html = renderToStaticMarkup(createElement(Markdown, { inline: true, children: out }))
    expect(html).toContain('<del>old <code')
    expect(html).toContain('x</code> here</del>')
    const shown = html.replace(/<[^>]+>/g, '')
    expect(shown).not.toContain('~')
  })

  it('keeps a marker boundary between neighboring styles beside punctuation', () => {
    const src = '## ~~done!~~**v2**'
    const out = excerptMarkdown(src)
    const html = renderToStaticMarkup(createElement(Markdown, { inline: true, children: out }))
    const shown = html
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(shown).toBe('done!v2')
    expect(shown).not.toContain('~')
    expect(plainText(out)).toBe(plainText(src))
  })

  it('keeps a link a link when literal text before it ends with a bang', () => {
    const src = '*_a!_[a](https://x.example/u)*'
    const out = excerptMarkdown(src)
    const html = renderToStaticMarkup(createElement(Markdown, { inline: true, children: out }))
    const shown = html
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(html).toContain('<a href="https://x.example/u"')
    expect(html).not.toContain('<img')
    expect(shown).toBe('a!a')
    expect(plainText(out)).toBe(plainText(src))
  })

  it('reads a line break in a table cell as a space', () => {
    expect(excerptMarkdown('| a |\n| - |\n| first<br>**second** |')).toBe('a')
    expect(inlineExcerpt('| a |\n| - |\n| first<br>**second** |', 80)).toBe('a first **second**')
  })

  it('keeps table cell runs joined with no space between them', () => {
    const md = '| **Name**: value |\n| --- |'
    expect(plainText(excerptMarkdown(md))).toBe('Name: value')
  })

  it('does not split a surrogate pair at the cut', () => {
    const out = excerptMarkdown(`${'a'.repeat(118)}😀 bbbb`, 120)
    expect(out.endsWith('…')).toBe(true)
    const plain = plainText(out)
    expect(plain.length).toBeLessThanOrEqual(120)
    expect(plain).not.toMatch(/[\uD800-\uDFFF]/)
    expect(plain).toBe(`${'a'.repeat(118)}…`)
  })
})

describe('pastHeadings', () => {
  it('starts a post at what it says, past its headings and a bold label', () => {
    expect(pastHeadings('## What it does\n\nThe page lists the stores.')).toBe('The page lists the stores.')
    expect(pastHeadings('**What it does**\nThe page lists the stores.\n\n**Try it**\nOpen it.')).toBe(
      'The page lists the stores.\n\n**Try it**\nOpen it.',
    )
    expect(pastHeadings('**What it does.** The page lists the stores.')).toBe('The page lists the stores.')
    expect(pastHeadings('**What it does**: The page lists the stores.')).toBe('The page lists the stores.')
  })

  it('keeps a heading that says something itself: a question, a statement, a verdict', () => {
    for (const post of [
      '**Can I delete the old orders table in production?**\n\nIt has 3 rows and nothing reads it.',
      '## Shall I ship it tonight?\n\nThe checks are green.',
      '## 出荷してもいいですか？\n\nテストは通りました。',
      '**Blocked on the API key**\n\nThe payment test cannot run without it.',
      '## Round 1: SHIP\n\nNo problems found.',
      '**I need your OK.** The migration drops two tables.',
      '**What about the key?**\nIt runs out tomorrow.',
      // Whatever its form: no spaces, no closing mark, two words, or opening like a name does.
      '**需要你批准删除旧订单表**\n\n它有三行，没有任何代码读取它。',
      '## 古い注文テーブルを削除してもいいですか\n\n3行だけで、どこからも読まれていません。',
      '## Deploy failed\n\nThe token had expired, so I made a new one.',
      '**When you merge this, the old orders are deleted**\n\nThe migration takes two minutes.',
      '**What I need is the key**\n\nThe old one ran out.',
      '## Which one do you want\n\nBoth pass the tests.',
      '## ❌ Status\n\nThe build does not start.',
      '## Zusammenfassung\n\nDie Seite zeigt die Läden.',
    ])
      expect(pastHeadings(post)).toBe(post)
    // Past the one that names, up to the one that says.
    expect(pastHeadings('## Summary\n\n**May I delete it?**\n\nIt is old.')).toBe(
      '**May I delete it?**\n\nIt is old.',
    )
    expect(pastHeadings('## **Where it stands**\n\nTwo lanes left.')).toBe('Two lanes left.')
    expect(pastHeadings('# Hand-off\n## How to test it:\n1. Open the page.')).toBe('1. Open the page.')
  })

  it('keeps bold words that are part of the sentence, and a post that is only a heading', () => {
    expect(pastHeadings('**Adding** the paged endpoint')).toBe('**Adding** the paged endpoint')
    expect(pastHeadings('**Four stores.**')).toBe('**Four stores.**')
    expect(pastHeadings('**Where it stands:** two lanes left.')).toBe('**Where it stands:** two lanes left.')
    expect(pastHeadings('## Round 1: SHIP')).toBe('## Round 1: SHIP')
    expect(pastHeadings('')).toBe('')
  })
})

describe('excerptMarkdown marker choices', () => {
  const shown = (md: string) =>
    renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()

  it.each([
    ['**a***b*c', 'abc'],
    ['\\**b*c', '*bc'],
    ['*a!*__b__', 'a!b'],
    ['*a*__!b__', 'a!b'],
    ['**~~a~~b**c', 'abc'],
    ['**a *b*c**d', 'a bcd'],
    ['***a**b*c', 'abc'],
    ['~~**a**b~~', 'ab'],
  ])('keeps %s readable as %s', (source, expected) => {
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
    if (!/[_~*]/.test(expected)) {
      expect(shown(out)).not.toMatch(/[_~*]/)
      expect(plainText(out)).not.toMatch(/[_~*]/)
    }
  })
})

describe('inlineExcerpt', () => {
  it('flattens all blocks and keeps inline formatting', () => {
    const out = inlineExcerpt('## Heading\n\n- **bold** item\n> quote with `code`\n', 200)
    expect(plainText(out)).toBe('Heading bold item quote with code')
    expect(out).toContain('**Heading**')
    expect(out).toContain('**bold**')
    expect(out).toContain('`code`')
  })

  it('cuts to the visible length', () => {
    const out = inlineExcerpt('word '.repeat(100), 200)
    expect(plainText(out)).toHaveLength(200)
    expect(out.endsWith('…')).toBe(true)
  })

  it('returns an empty string for empty input', () => {
    expect(inlineExcerpt('')).toBe('')
    expect(excerptMarkdown('')).toBe('')
  })
})

describe('markdownWindow', () => {
  it('keeps the formatting around the hit', () => {
    const out = markdownWindow('the **urgent** [docs](https://example.com) item', 'urgent')!
    expect(out).toContain('**urgent**')
    expect(plainText(out)).toBe('the urgent docs item')
  })

  it('cuts a window around a code span without losing its fence', () => {
    const body = `${'a '.repeat(30)}\`code ${'b '.repeat(20)}needle\` ${'z '.repeat(40)}`
    const out = markdownWindow(body, 'needle')!
    expect(plainText(out)).toContain('needle')
    expect(out).toContain('`')
    expect((out.match(/(?<!\\)`/g) ?? []).length % 2).toBe(0)
  })

  it('shows a link without half its syntax when the window cuts through it', () => {
    const body = `${'a '.repeat(30)}[the docs](https://example.com/${'p'.repeat(20)}) needle ${'z '.repeat(40)}`
    const out = markdownWindow(body, 'needle')!
    expect(plainText(out)).toContain('needle')
    expect(out).toMatch(/\[the docs\]\(https:\/\/example\.com\/p+\)/)
  })

  it('returns null when the needle is only in a link target', () => {
    expect(markdownWindow('[label](https://x.example/needle)', 'needle')).toBeNull()
  })

  it('finds a needle spanning adjacent runs in a table cell', () => {
    const out = markdownWindow('| **Name**: value |\n| --- |', 'name: value')
    expect(out).not.toBeNull()
    expect(plainText(out!)).toContain('Name: value')
  })
})

describe('excerpt round-20 delimiter and boundary scenarios', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
  const shown = (md: string) =>
    html(md)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()

  function readsAs(source: string, out: string, expected: string) {
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  }

  it('keeps the space outside a closing marker when an excerpt cuts inside a style (C1)', () => {
    const cases: Array<[string, string]> = [
      [excerptMarkdown('**Bold heading**', 6), 'Bold …'],
      [inlineExcerpt('A *very long emphasized phrase* ends', 8), 'A very …'],
      [inlineExcerpt('Strike ~~through this long text~~ done', 16), 'Strike through …'],
    ]
    for (const [out, expected] of cases) {
      expect(shown(out)).toBe(expected)
      expect(plainText(out)).toBe(expected)
      expect(shown(out)).not.toMatch(/[*_~]/)
      expect(plainText(out)).not.toMatch(/[*_~]/)
    }
  })

  it.each([
    ['_a!_**a**b', 'a!ab'],
    ['__a!__*a*b', 'a!ab'],
    ['_a._**a**b', 'a.ab'],
  ])('keeps neighboring star styles separate for %s (C2)', (source, expected) => {
    readsAs(source, excerptMarkdown(source), expected)
  })

  it.each([
    ['**__a!__**b', 'a!b'],
    ['*_`x`_*b', 'xb'],
    ['*_a!_*b', 'a!b'],
  ])('keeps flattened nested emphasis readable for %s (C3)', (source, expected) => {
    readsAs(source, excerptMarkdown(source), expected)
  })

  it.each([
    ['x*_a*', 'x_a'],
    ['x**~a**', 'x~a'],
  ])('keeps a leading literal mark inside mid-word emphasis for %s (C4)', (source, expected) => {
    readsAs(source, excerptMarkdown(source), expected)
  })

  it.each([
    ['\\---', '---'],
    ['\\>x', '>x'],
  ])('escapes a leading block marker for %s (C5)', (source, expected) => {
    readsAs(source, excerptMarkdown(source), expected)
  })
})

describe('excerpt serialization edge cases', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
  const shown = (md: string) =>
    html(md)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()

  it('keeps a link a link when a literal bang comes before it', () => {
    const source = '\\![docs](https://x.example/u)'
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe('!docs')
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(plainText(source))
    expect(html(out)).toContain('<a href="https://x.example/u"')
    expect(html(out)).not.toContain('<img')
  })

  it('wraps a heading and its mixed strong, em and code in shared style nodes', () => {
    const source = '## **Bold** *title* `code`'
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe('Bold title code')
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(plainText(source))
    const rendered = html(out)
    expect(rendered).toMatch(/<strong>Bold <em>title<\/em> <code[^>]*>code<\/code><\/strong>/)
    expect(rendered).not.toMatch(/[*_`]/)
  })

  it('keeps code inside styles and inside links', () => {
    const styled = '**see `code`**'
    const styledOut = excerptMarkdown(styled)
    expect(shown(styledOut)).toBe('see code')
    expect(plainText(styledOut)).toBe(plainText(styled))
    expect(html(styledOut)).toMatch(/<strong>see <code[^>]*>code<\/code><\/strong>/)

    const linked = '[`code`](https://x.example/u)'
    const linkedOut = excerptMarkdown(linked)
    expect(shown(linkedOut)).toBe('code')
    expect(plainText(linkedOut)).toBe(plainText(linked))
    expect(html(linkedOut)).toMatch(/<a href="https:\/\/x\.example\/u"[^>]*><code[^>]*>code<\/code><\/a>/)

    const both = '**[`code`](https://x.example/u)**'
    const bothOut = excerptMarkdown(both)
    expect(shown(bothOut)).toBe('code')
    expect(plainText(bothOut)).toBe(plainText(both))
    expect(html(bothOut)).toMatch(
      /<strong><a href="https:\/\/x\.example\/u"[^>]*><code[^>]*>code<\/code><\/a><\/strong>/,
    )
  })

  it('keeps links inside emphasis', () => {
    const source = '*see [docs](https://x.example/u)*'
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe('see docs')
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(plainText(source))
    expect(html(out)).toMatch(/<em>see <a href="https:\/\/x\.example\/u"[^>]*>docs<\/a><\/em>/)
  })

  it.each([
    ['\\# heading', '# heading'],
    ['\\- item', '- item'],
    ['\\> quote', '> quote'],
    ['1\\. item', '1. item'],
  ])('escapes a leading block marker for %s', (source, expected) => {
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  })

  it.each([
    ['***a!*** b', 'a! b'],
    ['**a _b!_**c', 'a b!c'],
    ['## ~~done!~~**v2**', 'done!v2'],
    ['## ~~done!~~*v2*', 'done!v2'],
  ])('keeps nested punctuation readable for %s', (source, expected) => {
    const out = excerptMarkdown(source)
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  })

  it('does not split a surrogate pair inside a style at the cut', () => {
    const out = excerptMarkdown(`**${'a'.repeat(118)}😀 bbbb**`, 120)
    expect(out.endsWith('…')).toBe(true)
    const plain = plainText(out)
    expect(plain.length).toBeLessThanOrEqual(120)
    expect(plain).not.toMatch(/[\uD800-\uDFFF]/)
    expect(plain).toBe(`${'a'.repeat(118)}…`)
  })
})

describe('excerpt astral and backslash boundary scenarios', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
  const shown = (md: string) =>
    html(md)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()

  function readsAs(source: string, out: string, expected: string) {
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  }

  it.each([
    ['Ship*🚀*now', 'Ship🚀now'],
    ['x*😀*y', 'x😀y'],
    ['1*🇺🇸*2', '1🇺🇸2'],
    ['x*𐐀a*y', 'x𐐀ay'],
    ['x𐐀*a*y', 'x𐐀ay'],
  ])('keeps an astral character next to emphasis intact for %s (C1)', (source, expected) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    expect(shown(out)).not.toContain('\uFFFD')
    expect(shown(out)).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it.each([
    ['a\\b*cd*', 'a\\bcd'],
    ['x*a\\b*y', 'xa\\by'],
  ])('keeps a literal backslash before an encoded emphasis edge for %s (C2)', (source, expected) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    expect(shown(out)).not.toContain('&#x')
  })

  it('keeps an astral character next to emphasis when cutting (C1)', () => {
    const out = excerptMarkdown('Ship*🚀*now', 8)
    expect(shown(out)).toBe(`${shown('Ship*🚀*n')}…`)
    expect(plainText(out)).toBe('Ship🚀n…')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(shown(out)).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('keeps a backslash before an encoded emphasis edge when cutting (C2)', () => {
    const out = excerptMarkdown('a\\b*cd* tail with words', 5)
    expect(shown(out)).toBe('a\\bc…')
    expect(plainText(out)).toBe('a\\bc…')
    expect(shown(out)).not.toContain('&#x')
  })

  it('keeps an astral character next to emphasis in a window (C1)', () => {
    const body = `${'x '.repeat(50)}q*🚀needle* ${'z '.repeat(50)}`
    const out = markdownWindow(body, 'needle')!
    expect(shown(out)).toContain('q🚀needle')
    expect(plainText(out)).toContain('q🚀needle')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(shown(out)).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('keeps a backslash before an encoded emphasis edge in a window (C2)', () => {
    const body = `${'x '.repeat(50)}a\\b*needle* ${'z '.repeat(50)}`
    const out = markdownWindow(body, 'needle')!
    expect(shown(out)).toContain('a\\bneedle')
    expect(plainText(out)).toContain('a\\bneedle')
    expect(shown(out)).not.toContain('&#x')
  })

  it.each([
    ['a\\🚀*b*', 'a\\🚀b'],
    ['a\\𐐀*b*', 'a\\𐐀b'],
    ['a\\😀*word*', 'a\\😀word'],
  ])(
    'keeps a literal backslash before a trailing astral character next to emphasis for %s',
    (source, expected) => {
      const out = excerptMarkdown(source)
      readsAs(source, out, expected)
      expect(shown(out)).not.toContain('&#x')
    },
  )

  it('keeps a literal backslash before an astral character next to emphasis when cutting', () => {
    const source = 'a\\🚀*bcd* tail'
    const out = excerptMarkdown(source, 6)
    expect(shown(out)).toBe('a\\🚀b…')
    expect(shown(out)).toBe(`${shown(source).slice(0, 5)}…`)
    expect(plainText(out)).toBe('a\\🚀b…')
    expect(plainText(out)).toBe(`${plainText(source).slice(0, 5)}…`)
    expect(shown(out)).not.toContain('&#x')
  })

  it('keeps a literal backslash before an astral character next to emphasis in a window', () => {
    const body = `${'x '.repeat(50)}a\\🚀*needle* ${'z '.repeat(50)}`
    const out = markdownWindow(body, 'needle')!
    expect(shown(out)).toContain('a\\🚀needle')
    expect(plainText(out)).toContain('a\\🚀needle')
    expect(shown(out)).not.toContain('&#x')
  })

  it('keeps literal surrogate references inside inline code', () => {
    const source = '`&#xD83D;&#xDE00;`'
    const out = excerptMarkdown(source)
    expect(out).toContain('&#xD83D;&#xDE00;')
    expect(out).not.toContain('&#x1f600;')
    expect(shown(out)).toBe('&#xD83D;&#xDE00;')
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe('&#xD83D;&#xDE00;')
    expect(plainText(out)).toBe(plainText(source))
  })

  it('keeps literal surrogate references inside an autolink', () => {
    const source = '<https://x.example/&#xD83D;&#xDE00;>'
    const out = excerptMarkdown(source)
    expect(out).toContain('&#xD83D;&#xDE00;')
    expect(out).not.toContain('&#x1f600;')
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(plainText(source))
    const hrefOf = (md: string) => /<a href="([^"]+)"/.exec(html(md))?.[1].replace(/&amp;/g, '&')
    expect(hrefOf(out)).toBe(hrefOf(source))
    expect(hrefOf(out)).toContain('&#xD83D;&#xDE00;')
  })

  it('keeps literal surrogate references in a window', () => {
    const codeBody = `${'x '.repeat(10)}\`&#xD83D;&#xDE00;\` needle ${'z '.repeat(60)}`
    const codeOut = markdownWindow(codeBody, 'needle')!
    expect(codeOut).toContain('`&#xD83D;&#xDE00;`')
    expect(codeOut).not.toContain('&#x1f600;')
    expect(shown(codeOut)).toContain('&#xD83D;&#xDE00; needle')
    expect(plainText(codeOut)).toContain('&#xD83D;&#xDE00; needle')
    const linkBody = `${'x '.repeat(10)}<https://x.example/&#xD83D;&#xDE00;> needle ${'z '.repeat(60)}`
    const linkOut = markdownWindow(linkBody, 'needle')!
    expect(linkOut).toContain('<https://x.example/&#xD83D;&#xDE00;>')
    expect(linkOut).not.toContain('&#x1f600;')
    expect(shown(linkOut)).toContain('https://x.example/&#xD83D;&#xDE00; needle')
    expect(plainText(linkOut)).toContain('https://x.example/&#xD83D;&#xDE00; needle')
  })

  it('still joins a surrogate pair split by emphasis around an astral character', () => {
    const source = '*a*🚀*b*'
    const out = excerptMarkdown(source)
    expect(out).toContain('&#x1f680;')
    expect(out).not.toMatch(/d83d|de00/i)
    readsAs(source, out, 'a🚀b')
  })

  it('treats a backtick in a link destination as literal and keeps emphasis and code intact', () => {
    const source = '[x](a`b) x*a*🚀*b*y `c`'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'x xa🚀by c')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(html(out)).toMatch(/<code[^>]*>c<\/code>/)
  })

  it('keeps emphasis between two link destinations that contain backticks', () => {
    const source = '[x](a`b) x*a*🚀*b*y [z](c`d)'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'x xa🚀by z')
    expect(shown(out)).not.toContain('\uFFFD')
    expect((html(out).match(/<a /g) ?? []).length).toBe(2)
  })

  it('keeps a split astral character after an angle link destination containing a backtick', () => {
    const source = '[x](<https://a\\>b`c d>) *a*🚀*b* `c`'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'x a🚀b c')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(html(out)).toMatch(/<code[^>]*>c<\/code>/)
  })

  it('keeps a split astral character beside a backtick link when cutting an inline excerpt', () => {
    const source = '[x](a`b) x*a*🚀*b*y `c` tail'
    const out = inlineExcerpt(source, 12)
    expect(shown(out)).toBe('x xa🚀by c …')
    expect(plainText(out)).toBe('x xa🚀by c …')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(html(out)).toMatch(/<code[^>]*>c<\/code>/)
  })

  it('keeps a split astral character beside a backtick link in a window', () => {
    const body = `${'x '.repeat(50)}[x](a\`b) *a*🚀*b* \`c\` ${'z '.repeat(50)}`
    const out = markdownWindow(body, '🚀')!
    expect(shown(out)).toContain('a🚀b c')
    expect(plainText(out)).toContain('a🚀b c')
    expect(shown(out)).not.toContain('\uFFFD')
    expect(out).toContain('[x](a`b)')
  })

  it('keeps literal surrogate references in inline code after a backtick link', () => {
    const source = '[x](a`b) `&#xD83D;&#xDE00;`'
    const out = excerptMarkdown(source)
    expect(out).toContain('`&#xD83D;&#xDE00;`')
    expect(out).not.toContain('&#x1f600;')
    expect(html(out)).toMatch(/<code[^>]*>&amp;#xD83D;&amp;#xDE00;<\/code>/)
    readsAs(source, out, 'x &#xD83D;&#xDE00;')
  })
})

describe('excerpt link and autolink serialization scenarios', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
  const shown = (md: string) =>
    html(md)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
  const hrefOf = (md: string) => /<a href="([^"]+)"/.exec(html(md))?.[1].replace(/&amp;/g, '&')

  function readsAs(source: string, out: string, expected: string) {
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  }

  function singleLink(source: string, out: string) {
    const rendered = html(out)
    expect(rendered).toContain('<a href=')
    expect(rendered).not.toContain('<img')
    expect((rendered.match(/<a /g) ?? []).length).toBe(1)
    expect(hrefOf(out)).toBe(hrefOf(source))
  }

  it.each(['[x](&lt;a)', '[x](\\<a)'])(
    'keeps a link destination starting with < a link for %s (C1)',
    (source) => {
      const out = excerptMarkdown(source)
      readsAs(source, out, 'x')
      singleLink(source, out)
      expect(out).toContain('[x](')
      expect(shown(out)).not.toContain('[')
      expect(plainText(out)).toBe('x')
    },
  )

  it('keeps emphasis and code intact after a destination starting with < (C1)', () => {
    const source = '[x](\\<a\\`b) *a*🚀*b* `c`'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'x a🚀b c')
    singleLink(source, out)
    expect(shown(out)).not.toContain('\uFFFD')
    expect(out).not.toMatch(/&#xd83d;|&#xde00;/i)
    expect(out).toContain('&#x1f680;')
    expect(html(out)).toMatch(/<code[^>]*>c<\/code>/)
  })

  it.each([
    ['<https://x/a\\`b>', 'https://x/a\\`b', 1],
    ['http://a\\', 'http://a\\', 1],
    ['https://x/a\\\\b', 'https://x/a\\\\b', 2],
  ])('keeps autolink backslashes literal for %s (C2)', (source, expected, slashes) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    expect((shown(out).match(/\\/g) ?? []).length).toBe(slashes)
    expect(shown(out)).not.toMatch(/[<>]/)
    singleLink(source, out)
  })

  it.each([
    ['[a@b_c](mailto:a@b_c)', 'a@b_c'],
    ['[a)b@c](mailto:a\\)b@c)', 'a)b@c'],
  ])('keeps an invalid email autolink a normal link for %s (C3)', (source, expected) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    expect(out.startsWith('[')).toBe(true)
    expect(out).toContain('](')
    expect(out).not.toContain(`<${expected}>`)
    expect(shown(out)).not.toMatch(/[<>]/)
    singleLink(source, out)
  })

  it('keeps a scheme longer than 32 characters a normal link (C3)', () => {
    const scheme = 'a'.repeat(33)
    const source = `[${scheme}:x](${scheme}:x)`
    const expected = `${scheme}:x`
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    expect(out.startsWith('[')).toBe(true)
    expect(out).toContain('](')
    expect(out).not.toContain(`<${expected}>`)
    expect(shown(out)).not.toMatch(/[<>]/)
    singleLink(source, out)
  })
})

describe('excerpt reference-style link serialization scenarios', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { inline: true, children: md }))
  const shown = (md: string) =>
    html(md)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
  const hrefOf = (md: string) => /<a href="([^"]+)"/.exec(html(md))?.[1].replace(/&amp;/g, '&')
  const linkCount = (md: string) => (html(md).match(/<a /g) ?? []).length

  function readsAs(source: string, out: string, expected: string) {
    expect(shown(out)).toBe(expected)
    expect(shown(out)).toBe(shown(source))
    expect(plainText(out)).toBe(expected)
    expect(plainText(out)).toBe(plainText(source))
  }

  function singleReferenceLink(source: string, out: string, href: string) {
    expect(linkCount(out)).toBe(1)
    expect(html(out)).not.toContain('<img')
    expect(hrefOf(out)).toBe(href)
    expect(hrefOf(out)).toBe(hrefOf(source))
    expect(shown(out)).not.toContain(']:')
    expect(shown(out)).not.toContain(href)
    expect(plainText(out)).not.toContain(href)
  }

  const full = '[docs][1] here\n\n[1]: https://example.com/guide'

  it('keeps the href of a full reference link in excerptMarkdown (C1)', () => {
    const out = excerptMarkdown(full)
    readsAs(full, out, 'docs here')
    singleReferenceLink(full, out, 'https://example.com/guide')
  })

  it('keeps the href of a full reference link in inlineExcerpt (C1)', () => {
    const out = inlineExcerpt(full)
    readsAs(full, out, 'docs here')
    singleReferenceLink(full, out, 'https://example.com/guide')
  })

  it('keeps the href of a full reference link in markdownWindow (C1)', () => {
    const out = markdownWindow(full, 'here')!
    expect(out).not.toBeNull()
    readsAs(full, out, 'docs here')
    singleReferenceLink(full, out, 'https://example.com/guide')
  })

  it('keeps the href of a reference link when a window cuts around it (C1)', () => {
    const body = `${'a '.repeat(30)}[docs][1] here ${'z '.repeat(40)}\n\n[1]: https://example.com/guide`
    const out = markdownWindow(body, 'here')!
    expect(out).not.toBeNull()
    expect(linkCount(out)).toBe(1)
    expect(html(out)).not.toContain('<img')
    expect(hrefOf(out)).toBe('https://example.com/guide')
    expect(shown(out)).toContain('here')
    expect(plainText(out)).toContain('here')
    expect(shown(out)).not.toContain(']:')
    expect(shown(out)).not.toContain('https://example.com/guide')
    expect(plainText(out)).not.toContain('https://example.com/guide')
  })

  it('resolves a reference identifier without regard to case (C1)', () => {
    const source = '[docs][Ref] here\n\n[ref]: https://example.com/guide'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'docs here')
    singleReferenceLink(source, out, 'https://example.com/guide')
  })

  it.each([
    ['collapsed', '[docs][] here\n\n[docs]: https://example.com/guide', 'docs here'],
    ['shortcut', 'see [docs] here\n\n[docs]: https://example.com/guide', 'see docs here'],
  ])('resolves a %s reference link (C1)', (_kind, source, expected) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, expected)
    singleReferenceLink(source, out, 'https://example.com/guide')
  })

  it.each([
    ['full', '[docs][1] here'],
    ['shortcut', '[docs] here'],
  ])('keeps an unresolved %s reference as plain text (C1)', (_kind, source) => {
    const out = excerptMarkdown(source)
    readsAs(source, out, source)
    expect(linkCount(out)).toBe(0)
    expect(html(out)).not.toContain('<a href')
    expect(html(out)).not.toContain('<img')
  })

  it('never shows definition lines as visible text (C1)', () => {
    const source = '[1]: https://example.com/guide\n[2]: https://example.com/other\n\nText [docs][1] here'
    const out = excerptMarkdown(source)
    readsAs(source, out, 'Text docs here')
    expect(linkCount(out)).toBe(1)
    expect(hrefOf(out)).toBe('https://example.com/guide')
    expect(shown(out)).not.toContain('example.com')
    expect(plainText(out)).not.toContain('example.com')
    const inline = inlineExcerpt(source)
    readsAs(source, inline, 'Text docs here')
    expect(linkCount(inline)).toBe(1)
    expect(hrefOf(inline)).toBe('https://example.com/guide')
    expect(shown(inline)).not.toContain('example.com')
  })
  const duplicateDefinitions = '[foo]: https://first.example\n[foo]: https://second.example\n\n[foo] here'
  const everyOutput = (source: string, needle = 'here') => [
    excerptMarkdown(source),
    inlineExcerpt(source),
    markdownWindow(source, needle)!,
  ]

  it('keeps the first of two definitions for the same label in every excerpt output (C1)', () => {
    for (const out of everyOutput(duplicateDefinitions)) {
      readsAs(duplicateDefinitions, out, 'foo here')
      singleReferenceLink(duplicateDefinitions, out, 'https://first.example')
    }
  })

  it.each([
    [
      'shortcut',
      '[foo]: https://first.example\n[foo]: https://second.example\n\nsee [foo] here',
      'see foo here',
    ],
    ['full', '[foo]: https://first.example\n[foo]: https://second.example\n\n[docs][foo] here', 'docs here'],
    ['collapsed', '[foo]: https://first.example\n[foo]: https://second.example\n\n[foo][] here', 'foo here'],
  ])('keeps the first definition for a %s reference link (C1)', (_kind, source, expected) => {
    for (const out of everyOutput(source)) {
      readsAs(source, out, expected)
      singleReferenceLink(source, out, 'https://first.example')
    }
  })

  it('keeps the first definition for labels differing only in case or whitespace (C1)', () => {
    for (const source of [
      '[Foo   Bar]: https://first.example\n[foo bar]: https://second.example\n\n[foo bar] here',
      '[foo bar]: https://first.example\n[Foo   Bar]: https://second.example\n\n[foo bar] here',
    ]) {
      for (const out of everyOutput(source)) {
        readsAs(source, out, 'foo bar here')
        singleReferenceLink(source, out, 'https://first.example')
      }
    }
  })

  it('keeps the first definition when an earlier definition is for another unused label (C1)', () => {
    const source =
      '[unused]: https://unused.example\n[foo]: https://first.example\n[foo]: https://second.example\n\n[foo] here'
    for (const out of everyOutput(source)) {
      readsAs(source, out, 'foo here')
      singleReferenceLink(source, out, 'https://first.example')
    }
  })

  it('keeps the first definition when two duplicates are separated by a paragraph (C1)', () => {
    const source =
      '[foo]: https://first.example\n\nA middle paragraph.\n\n[foo]: https://second.example\n\n[foo] here'
    for (const out of [inlineExcerpt(source), markdownWindow(source, 'here')!]) {
      expect(linkCount(out)).toBe(1)
      expect(hrefOf(out)).toBe('https://first.example')
      expect(hrefOf(out)).toBe(hrefOf(source))
    }
    const leading =
      '[foo] here\n\n[foo]: https://first.example\n\nA middle paragraph.\n\n[foo]: https://second.example'
    const excerpt = excerptMarkdown(leading)
    expect(shown(excerpt)).toBe('foo here')
    expect(linkCount(excerpt)).toBe(1)
    expect(hrefOf(excerpt)).toBe('https://first.example')
    expect(hrefOf(excerpt)).toBe(hrefOf(leading))
    expect(shown(excerpt)).not.toContain(']:')
  })
})

describe('excerptMarkdown memo', () => {
  it('gives the same excerpt again, and a different one for a different max', () => {
    const body = '**Ship** the *fix* now\n\nmore words here'
    const first = excerptMarkdown(body, 60)
    expect(excerptMarkdown(body, 60)).toBe(first)
    expect(excerptMarkdown(body, 6)).not.toBe(first)
    expect(excerptMarkdown(body, 60)).toBe(first)
  })

  it('keeps every excerpt right once more bodies pass through than the memo holds', () => {
    const first = excerptMarkdown('item 0 **bold**', 40)
    // More than the memo holds (2048 entries): item 0 is dropped.
    for (let i = 1; i < 2100; i++) excerptMarkdown(`item ${i} **bold**`, 40)
    // Item 0 was dropped from the memo: it is read again, to the same excerpt.
    expect(excerptMarkdown('item 0 **bold**', 40)).toBe(first)
    expect(excerptMarkdown('item 2099 **bold**', 40)).toBe('item 2099 **bold**')
  })

  it('reads a body past the memo limit in full, the same each time', () => {
    const long = 'word '.repeat(4000)
    const first = excerptMarkdown(long, 30)
    expect(first.startsWith('word word')).toBe(true)
    expect(excerptMarkdown(long, 30)).toBe(first)
  })
})
