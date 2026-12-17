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
import { excerptMarkdown, inlineExcerpt, markdownWindow } from './markdownExcerpt'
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
