import { describe, expect, it } from 'vitest'

import { escapeMarkdown, plainText } from './markdownPlain'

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

  it('reads a line break in a table cell as a space, and a <br> elsewhere as the words it is', () => {
    expect(plainText('| a | b |\n| - | - |\n| first<br>second | **x<br/>y** |')).toBe('a b first second x y')
    expect(plainText('Replace <br> here')).toBe('Replace <br> here')
  })

  it('reduces a table to its cell text separated by spaces', () => {
    expect(plainText('| name | state |\n| --- | --- |\n| build | **done** |')).toBe('name state build done')
  })

  it('drops heading and blockquote markers', () => {
    expect(plainText('## Title\n\n> quoted line')).toBe('Title quoted line')
  })

  it('keeps html-like text as written, since the renderer shows it as written', () => {
    expect(plainText('a <b>bold</b> and <span class="x">span</span> text')).toBe(
      'a <b>bold</b> and <span class="x">span</span> text',
    )
  })

  it('keeps generic type names that look like tags', () => {
    expect(plainText('use Vec<String> for the cache')).toBe('use Vec<String> for the cache')
    expect(plainText('Map<K, V> and Option<T> are fine')).toBe('Map<K, V> and Option<T> are fine')
  })

  it('keeps a br tag as written, not as a line break', () => {
    expect(plainText('first<br>second')).toBe('first<br>second')
    expect(plainText('first<br />second')).toBe('first<br />second')
  })

  it('keeps tag-like text inside inline code and code blocks', () => {
    expect(plainText('use `Vec<String>` here')).toBe('use Vec<String> here')
    expect(plainText('before\n\n```rust\nlet v: Vec<String>\n```\n\nafter')).toBe(
      'before let v: Vec<String> after',
    )
  })

  it('joins inline pieces of one paragraph with no space, and paragraphs with one', () => {
    expect(plainText('x**d**y and `code`z\n\nnext')).toBe('xdy and codez next')
  })

  it('keeps the alt text of a reference-style image', () => {
    expect(plainText('See ![flow chart][f] now\n\n[f]: /uploads/flow.png')).toBe('See flow chart now')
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

describe('escapeMarkdown', () => {
  it('makes a plain line read back as the same text, after a label', () => {
    for (const s of [
      '**kwargs**',
      'a [b](c) d',
      '`code`',
      'x_y_z and ~~s~~',
      '<b>x</b> Vec<String>',
      'a&amp;b &copy;',
      '\\ back',
      'http://a.b/c_d?x=1&y=2 and _lead_ or a_ b',
      "don't stop 1. one # two",
      '&copy; &amp; a & b',
      'see https://site.example/_frr_next/~a*b[c] now',
      'see [g](./h_i_j) and [k](https://x.example/_a_/b) ok',
    ])
      expect(plainText(`label: ${escapeMarkdown(s)}`)).toBe(`label: ${s}`)
  })

  it('reads back exactly when the text glues a URL to its words, or holds a link-like image', () => {
    for (const s of [
      'Fix:www.x.example/*docs* now',
      'Fix:https://x.example/*docs* now',
      'https://site.example/_frr_next/ build',
      '![x](a*b) and https://a/b*',
    ])
      expect(plainText(`label: ${escapeMarkdown(s)}`), s).toBe(`label: ${s}`)
  })

  it('keeps a bare URL as written, with no backslash in it', () => {
    expect(escapeMarkdown('https://site.example/_frr_next/ build')).toBe(
      'https://site.example/_frr_next/ build',
    )
  })

  it('escapes a long text with many bare URLs in one pass, not one parse per URL', () => {
    // The last URL does not read back as it is, so every URL before it was re-checked one by one: seconds at 200.
    const text = `${Array.from({ length: 200 }, (_, i) => `https://e.x/a${i}_b`).join(' ')} https://e.x/z*`
    const t0 = performance.now()
    const out = escapeMarkdown(text)
    // One pass takes milliseconds. The bound is loose for a loaded machine.
    expect(performance.now() - t0).toBeLessThan(500)
    expect(plainText(`x: ${out}`)).toBe(`x: ${text}`)
  })

  it('reads back a backtick inside a bare URL in a quoted sentence, as written', () => {
    const text = 'www.x.example/`v1`'
    expect(plainText(`completed "${escapeMarkdown(text)}" on #1 task`)).toBe(`completed "${text}" on #1 task`)
  })

  it('leaves text with no marks as it was', () => {
    expect(escapeMarkdown('plain words, 2026.')).toBe('plain words, 2026.')
  })
})
