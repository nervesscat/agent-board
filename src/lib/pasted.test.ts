import { describe, expect, it } from 'vitest'

import { editorLanguage, hasFormatting, kindOfPaste, withAddresses } from './pasted'

const lines = (...all: string[]) => all.join('\n')

describe('kindOfPaste', () => {
  it.each([
    [
      'a JavaScript trace',
      lines(
        "Error: cannot read 'id'",
        '    at renderRow (/srv/app/list.js:42:13)',
        '    at Array.map (<anonymous>)',
      ),
    ],
    [
      'a Python trace',
      lines('Traceback (most recent call last):', '  File "a.py", line 3, in <module>', 'KeyError: 1'),
    ],
    ['a Java trace', lines('java.lang.IllegalStateException: no', '\tat com.acme.Cart.total(Cart.java:42)')],
    ['Python', lines('def __init__(self, *args, **kwargs):', '    self.a_b = 1', '    return None')],
    ['TypeScript', lines('const a = 1', 'if (a < 2) {', '  run(a)', '}')],
    ['a diff', lines('diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-one', '+two')],
    ['JSON', lines('{', '  "name": "shop",', '  "private": true', '}')],
    ['YAML with a list', lines('steps:', '  - uses: actions/checkout@v4', '  - run: pnpm test')],
    ['SQL', lines('SELECT id, total', 'FROM orders', 'WHERE total > 200')],
    ['HTML', lines('<ul class="list">', '<li>One</li>', '</ul>')],
    ['a log', lines('2026-01-02 10:00:01 start', '2026-01-02 10:00:02 ready')],
    ['a prompt', lines('$ pnpm test', 'Tests 4 passed')],
  ])('reads %s as code', (_name, text) => {
    expect(kindOfPaste(text)).toBe('code')
  })

  it.each([
    ['a fence', lines('Run this:', '', '```sh', 'pnpm test', '```')],
    ['headings and steps', lines('## Steps', '', '1. Open the page', '2. Press Pay')],
    ['a title over a text', lines('# Read me', '', 'How to start.')],
    ['a table', lines('| Song | Length |', '|---|---|', '| One | 3:20 |')],
    ['a checklist', lines('- [ ] mix', '- [x] record')],
    ['a list', lines('- drums down', '- voice up')],
    ['a list in a list', lines('- drums', '  - snare', '  - kick', '- bass')],
    ['a link', 'See [the plan](https://example.org/plan) first'],
    ['bold in a sentence', '**Note:** the second one is louder.'],
    ['code in a sentence', 'Run `pnpm test` before you push'],
  ])('reads %s as markdown', (_name, text) => {
    expect(kindOfPaste(text)).toBe('markdown')
  })

  it.each([
    ['a letter', lines('Dear all,', 'the song is ready.', 'Please listen to it.', '', 'Ana')],
    ['a poem set in', lines('The night was long', '  and blue as ever', 'and nobody sang')],
    ['a poem with its stops', lines('The night was long;', 'the sea was near;', 'and nobody sang (at all)')],
    ['a poem that names a place', lines('We met', '  at night (when it rains)', '  at noon')],
    ['a list set in under its heading', lines('To fix:', '  the drums', '  the bass')],
    ['prices', lines('$ 20 for the cover', '$ 40 for the poster')],
    ['a name of a method', '__init__'],
    ['a pattern of files', 'src/**/*.ts and test/**/*.ts'],
    ['a call', 'f(*args, **kwargs)'],
    ['a sum', '2 ** 8 ** 2'],
    ['an address', 'https://example.org/a_b_c?x=1&y=2'],
    ['names with underscores', 'max_connections and statement_timeout'],
    ['one line of a list', '- drums down'],
    ['a comment over a command', lines('# install', 'npm ci')],
    ['nothing', ''],
  ])('leaves %s as it is', (_name, text) => {
    expect(kindOfPaste(text)).toBe('text')
  })
})

describe('editorLanguage', () => {
  it('is what VS Code says, and nothing for a page', () => {
    expect(editorLanguage('<div>…</div>', '{"version":1,"mode":"typescript"}')).toBe('typescript')
    expect(editorLanguage('', 'not json')).toBe('')
    expect(editorLanguage('<p>Hello</p>', '')).toBeNull()
    expect(editorLanguage('', '')).toBeNull()
  })

  it('knows another editor by its unbreakable block', () => {
    const html = `<meta charset='utf-8'><div style="color: #000;font-family: Menlo, monospace;white-space: pre;"><div>a</div></div>`
    expect(editorLanguage(html, '')).toBe('')
  })
})

describe('hasFormatting', () => {
  it('tells a document from letters in a wrapper', () => {
    expect(hasFormatting('<meta charset="utf-8"><span style="color:red">__init__</span>')).toBe(false)
    expect(hasFormatting('<p>One</p><p>Two</p>')).toBe(true)
    expect(hasFormatting('<span>a <b>b</b></span>')).toBe(true)
    expect(hasFormatting('<span data-pm-slice="1 1 []">a</span>')).toBe(true)
  })
})

describe('withAddresses', () => {
  it('finds whole web addresses, not the full stop after one nor a file name', () => {
    expect(withAddresses('See https://example.org/a_b, then README.md.')).toEqual([
      { text: 'See ' },
      { text: 'https://example.org/a_b', href: 'https://example.org/a_b' },
      { text: ', then README.md.' },
    ])
    expect(withAddresses('https://example.org')).toEqual([
      { text: 'https://example.org', href: 'https://example.org' },
    ])
    expect(withAddresses('Array.map')).toEqual([{ text: 'Array.map' }])
    expect(withAddresses('')).toEqual([])
  })
})
