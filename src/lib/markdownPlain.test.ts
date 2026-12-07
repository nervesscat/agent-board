import { describe, expect, it } from 'vitest'

import { plainText } from './markdownPlain'

describe('plainText', () => {
  it('drops emphasis and strong markers', () => {
    expect(plainText('a *b* and _c_ and **d** and __e__')).toBe('a b and c and d and e')
  })

  it('drops strikethrough markers', () => {
    expect(plainText('this is ~~old~~ news')).toBe('this is old news')
  })

  it('turns a link into its text', () => {
    expect(plainText('see [the docs](https://example.com/docs) now')).toBe('see the docs now')
  })

  it('turns an image into its alt text', () => {
    expect(plainText('before ![a chart](/uploads/x.png) after')).toBe('before a chart after')
  })

  it('keeps inline code text without the backticks', () => {
    expect(plainText('run `pnpm test` first')).toBe('run pnpm test first')
  })

  it('keeps code block text and drops the fence', () => {
    expect(plainText('before\n\n```ts\nconst a = 1\n```\n\nafter')).toBe('before const a = 1 after')
  })

  it('drops list markers and keeps the items', () => {
    expect(plainText('- one\n- two\n3. three')).toBe('one two three')
  })

  it('keeps nested list items in order', () => {
    expect(plainText('- one\n  - inner a\n  - inner b\n- two')).toBe('one inner a inner b two')
  })

  it('reduces a table to its cell text separated by spaces', () => {
    expect(plainText('| name | state |\n| --- | --- |\n| build | **done** |')).toBe('name state build done')
  })

  it('drops heading and blockquote markers', () => {
    expect(plainText('## Title\n\n> quoted line')).toBe('Title quoted line')
  })

  it('drops html tags', () => {
    expect(plainText('a <b>bold</b> and <span class="x">span</span> text')).toBe('a bold and span text')
  })

  it('keeps @mentions as written', () => {
    expect(plainText('ask @claude to look')).toBe('ask @claude to look')
  })

  it('collapses newlines and runs of whitespace to one space', () => {
    expect(plainText('  first line\n\n\nsecond   line\tend  ')).toBe('first line second line end')
  })

  it('returns an empty string for empty input', () => {
    expect(plainText('')).toBe('')
  })

  it('returns an empty string for null-like input', () => {
    expect(plainText(null as unknown as string)).toBe('')
    expect(plainText(undefined as unknown as string)).toBe('')
  })

  it('returns an empty string for a string that is only markdown syntax', () => {
    expect(plainText('# \n\n> \n\n---\n\n- ')).toBe('')
  })
})
