import { Editor, getSchema, type JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { Node } from '@tiptap/pm/model'
import { type Transaction } from '@tiptap/pm/state'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Markdown } from './Markdown'
import {
  type BlockStyle,
  markdownReader,
  richExtensions,
  shouldAutoLinkAddress,
  takesPastedFiles,
  tidy,
  toggleBlock,
} from './RichEditor'

const extensions = richExtensions()
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions, marked: markdownReader })

/** What the editor stores for `md` once it has loaded it: markdown → document → markdown. */
function roundTrip(md: string): string {
  const doc = Node.fromJSON(schema, markdown.parse(md))
  return tidy(markdown.serialize(doc.toJSON()))
}

const lines = (...l: string[]) => l.join('\n')

describe('RichEditor markdown', () => {
  it('keeps project instructions as they are written', () => {
    const md = lines(
      '## The live board',
      '',
      'The board runs from the main checkout (`C:\\code\\agent-board`) on port 47100, built (`pnpm start`). Never switch branches there.',
      '',
      '## Work and previews',
      '',
      '- Work in a worktree: `git worktree add ../agent-board-<branch> <branch>`, then `pnpm install` in it. Register it with `add_workspace`.',
      '- Preview: `pnpm dev` prints `Preview: http://localhost:<port>`. Post that link on the ticket.',
      '  - Keep it running while the ticket is in review.',
      '- Checks: `pnpm exec prettier --check --end-of-line auto <changed files>`.',
      '',
      '1. Read the [README](https://github.com/nervesscat/agent-board#readme) first.',
      '2. Then *the* **rest**.',
      '',
      '> Never merge; the human does.',
      '',
      '```sh',
      'pnpm typecheck',
      '',
      'pnpm test',
      '```',
      '',
      '- [ ] open',
      '- [x] done',
      '',
      '`CLAUDE.md` in the repo has the details.',
    )
    expect(roundTrip(md)).toBe(md)
  })

  it('escapes markdown characters in plain text so it reads back the same, and stays put after that', () => {
    const md = 'Plain C:\\code\\x, snake_case and 1 < 2 & more: https://example.com/x'
    const once = roundTrip(md)
    expect(once).toBe(
      'Plain C:\\\\code\\\\x, snake\\_case and 1 &lt; 2 &amp; more: [https://example.com/x](https://example.com/x)',
    )
    expect(markdown.parse(once)).toEqual(markdown.parse(md))
    expect(roundTrip(once)).toBe(once)
  })

  it('keeps lines typed with Enter as paragraphs, one apiece, with nothing empty between them', () => {
    const md = 'line 1\n\nline 2\n\nline 3'
    expect(roundTrip(md)).toBe(md)
    const doc = markdown.parse(md)
    expect(doc.content?.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'paragraph'])
    expect(doc.content?.map((n) => n.content?.map((c) => c.text))).toEqual([
      ['line 1'],
      ['line 2'],
      ['line 3'],
    ])
  })

  /** The page shows a tag as written. A browser's own HTML reader is not here: e2e/editor-plain-text.spec.ts has it. */
  it.each([
    ['tags in a text', 'The <button> next to the <textarea> stays grey.'],
    ['words between two angle brackets', 'Stop when i<b and j>k.'],
    ['a style between two angle brackets', 'Stop when i<b and **bold** or ~~this~~ and j>k.'],
    ['a style that ends inside a tag only', '**a <b title="**"> c**'],
    ['a tag that holds a web address', 'Use <a href="https://x.example/a_b*c">docs</a> and <b>this</b>.'],
    ['a code written inside a tag', 'Use <a title="&amp; &lt;" href="https://x.example/?a=1&amp;b=2">.'],
    ['a <br> outside a table', 'Replace every <br> tag.'],
    ['a <br> in a table cell', '| a | b |\n| --- | --- |\n| x<br>**y**<br/>z | <kbd>K</kbd> |'],
    [
      'a tag with an address and a line under it in a bullet',
      '- <a href="https://x.example/a">b</a> c\n  d_e\n- f',
    ],
    ['tags saved with codes', 'The &lt;button&gt; and \\<button> of order\\_items'],
  ])('keeps %s as the page shows it', (_name, md) => {
    const once = roundTrip(md)
    expect(page(once), once).toBe(page(md))
    expect(roundTrip(once)).toBe(once)
  })

  it('keeps a tag with an address that is alone on its line a line of its text', () => {
    const tag = '<img src="https://x.example/a_b.png">'
    for (const [before, under] of [
      ['', ''],
      ['- ', '  '],
      ['1. ', '   '],
      ['- [ ] ', '  '],
      ['> ', '> '],
    ]) {
      const md = `${before}${tag}\n${under}more_words`
      const read = markdown.parse(md)
      const once = roundTrip(md)
      expect(Node.fromJSON(schema, read).textContent).toBe(`${tag}\nmore_words`)
      expect(markdown.parse(once), once).toEqual(read)
      expect(page(once).replace(/<[^>]*>|\s+/g, ''), once).toBe(page(md).replace(/<[^>]*>|\s+/g, ''))
      expect(roundTrip(once)).toBe(once)
    }
  })

  it('keeps the lines under a tag that holds an address in their list item', () => {
    const [list, ...rest] = markdown.parse(
      roundTrip('- <a href="https://x.example/docs">docs</a> a\n  second\n- c'),
    ).content!
    expect(rest).toEqual([])
    expect(list.content).toHaveLength(2)
    expect(Node.fromJSON(schema, list).child(0).textContent).toMatch(/ a\nsecond$/)
  })

  it('writes an address that nothing was typed after as the link it is on the page', () => {
    const address = 'https://shop.example/order_items?from_day=1&to_day=2'
    const cases: [text: string, words: string, href?: string][] = [
      [`See ${address}`, address],
      [`See ${address}.`, address],
      [`See (${address})`, address],
      [`Say "${address}", then`, address],
      [`手順${address}`, address],
      ['See https://x.example/a*b*c/~d~/[id]', 'https://x.example/a*b*c/~d~/[id]'],
      ['See www.shop.example/a_b', 'www.shop.example/a_b', 'http://www.shop.example/a_b'],
      ['Ask first_last@x.example', 'first_last@x.example', 'mailto:first_last@x.example'],
      // A code in an address is part of it.
      ['See https://x.example/?a=1&copy=2', 'https://x.example/?a=1&copy=2'],
      ['See http://localhost:3000/a_b', 'http://localhost:3000/a_b'],
      // Typed in angle brackets, it ends before the second one.
      ['See <https://x.example/a_b>', 'https://x.example/a_b'],
    ]
    for (const type of ['paragraph', 'heading']) {
      for (const [text, words, href = words] of cases) {
        const doc = { type: 'doc', content: [{ type, content: [{ type: 'text', text }] }] }
        const once = tidy(markdown.serialize(doc))
        const read = Node.fromJSON(schema, markdown.parse(once))
        expect(read.textContent, once).toBe(text)
        const links: unknown[] = []
        read.descendants((node) => {
          for (const mark of node.marks) links.push([mark.type.name, node.text, mark.attrs.href])
        })
        expect(links, once).toEqual([['link', words, href]])
        expect(roundTrip(once)).toBe(once)
        // The page asks for the project's agents where a text has an `@`, and there is no project here.
        if (text.includes('@')) continue
        const shown = page(once).replaceAll('&amp;', '&')
        expect(shown, once).toContain(`href="${href.replace('[id]', '%5Bid%5D')}"`)
      }
    }
  })

  it('writes an address in a list item, a cell and italic text as a link, and leaves one in code or a tag', () => {
    const link = '[https://x.example/a\\_b](https://x.example/a_b)'
    const typed = (md: string) => {
      const doc = JSON.parse(
        JSON.stringify(markdown.parse(md)).replaceAll('ADDRESS', 'https://x.example/a_b'),
      )
      const once = tidy(markdown.serialize(doc))
      expect(roundTrip(once)).toBe(once)
      return once
    }
    expect(typed('- a\n- see ADDRESS')).toBe(`- a\n- see ${link}`)
    expect(typed('- [ ] ADDRESS\n- [x] b')).toBe(`- [ ] ${link}\n- [x] b`)
    expect(typed('| a |\n| --- |\n| ADDRESS |')).toContain(`| ${link} |`)
    expect(typed('*See ADDRESS* or `ADDRESS`')).toBe(`*See ${link}* or \`https://x.example/a_b\``)
    expect(typed('<a href="ADDRESS">ADDRESS</a>')).toBe(`<a href="https://x.example/a_b">${link}&lt;/a&gt;`)
    expect(roundTrip('Get ftp://x.example/a\\_b')).toBe('Get ftp://x.example/a\\_b')
  })

  it('keeps the link of an address in angle brackets', () => {
    for (const address of ['https://x.example/a_b?c=1&d=2', 'https://x.example/a']) {
      for (const md of [`<${address}>`, `See <${address}>.`, `- a\n- <${address}>`]) {
        const once = roundTrip(md)
        expect(page(once), once).toBe(page(md))
        expect(roundTrip(once)).toBe(once)
      }
    }
  })

  /** Lines a person typed or pasted as plain text, each of which would read as a block of its own. */
  const plainLines = [
    ['# install the tools', 'pnpm install', '# then run it', 'pnpm dev'],
    ['Totals', '--------', '42'],
    ['Totals', '=====', '42'],
    ['2026. was a good year'],
    ['1) one', '2) two'],
    ['see', '1. one', '2. two'],
    ['    return x'],
    ['\treturn x'],
    ['if x:', '    return x', '\treturn y'],
    ['- item', '- item'],
    ['+ item'],
    ['* item'],
    ['> quoted'],
    ['---'],
    ['- - -'],
    ['#'],
    ['-'],
    ['a | b', '--|--', '1 | 2'],
    ['a', ':--'],
    ['~~~'],
    ['#12 is no heading', '-5 is no item', '1.5 GB'],
  ]
  const paragraph = (...text: string[]) => ({
    type: 'paragraph',
    content: text.flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), { type: 'text', text: line }]),
  })
  const read = (doc: JSONContent) => Node.fromJSON(schema, doc).toJSON()

  it.each(plainLines.map((text) => [text.join(' / '), text]))(
    'saves the plain lines %s as the lines they are',
    (_name, text) => {
      const plain = text as string[]
      for (const content of [[paragraph(...plain)], plain.map((line) => paragraph(line))]) {
        const doc = { type: 'doc', content }
        const once = tidy(markdown.serialize(doc))
        expect(read(markdown.parse(once)), once).toEqual(read(doc))
        expect(roundTrip(once)).toBe(once)
        const shown = page(once).replace(/^<div[^>]*>|<\/div>$/g, '')
        expect(
          shown.match(/<(?!\/)[^>]*>/g)?.every((tag) => /^<(?:p|br\/)>$/.test(tag)),
          shown,
        ).toBe(true)
      }
    },
  )

  it.each(plainLines.map((text) => [text.join(' / '), text]))(
    'saves the plain lines %s as they are in a list, a checklist and a quote',
    (_name, text) => {
      const plain = text as string[]
      const item = (type: string, ...content: JSONContent[]) => ({ type, content })
      // In a numbered item a `#` alone is kept as an agent wrote it (see the tests of bare steps).
      const content = [
        item(
          'bulletList',
          item('listItem', paragraph(...plain), paragraph(...plain)),
          item('listItem', paragraph('b')),
        ),
        item(
          'taskList',
          item('taskItem', paragraph(...plain), paragraph(...plain)),
          item('taskItem', paragraph('b')),
        ),
        item('blockquote', paragraph(...plain), paragraph(...plain)),
        item(
          'orderedList',
          item('listItem', paragraph(...plain), paragraph(...plain)),
          item('listItem', paragraph('b')),
        ),
      ]
      for (const block of content) {
        const doc = { type: 'doc', content: [block] }
        const once = tidy(markdown.serialize(doc))
        expect(read(markdown.parse(once)), once).toEqual(read(doc))
        expect(roundTrip(once)).toBe(once)
      }
    },
  )

  it('keeps the # at the end of a heading', () => {
    for (const title of ['Learn C #', '#', 'a ##', 'Learn C# and F#']) {
      const doc = { type: 'doc', content: [{ ...paragraph(title), type: 'heading', attrs: { level: 2 } }] }
      const once = tidy(markdown.serialize(doc))
      expect(read(markdown.parse(once)), once).toEqual(read(doc))
      expect(page(once)).toContain(`<h2>${title}</h2>`)
    }
  })

  it('keeps the escape of a line an agent wrote as text', () => {
    for (const md of ['2026\\. was a good year', '\\# not a heading', '- 2026\\. was', '\\- a\n\\+ b'])
      expect(roundTrip(md)).toBe(md)
  })

  it.each([
    '1. a\n2.\n3. c',
    '1.\n2. b',
    '1. a\n2.\n\nEnd',
    '1. a\n2.\n   - b\n3. c',
    '- a\n  1. b\n  2.\n  3. d',
    '1. a\n2. #\n3. 10.\n4. +',
  ])('keeps a step with no text in %j', (md) => {
    const once = roundTrip(md)
    expect(page(once), once).toBe(page(md))
    expect(roundTrip(once)).toBe(once)
  })

  it('links a web address typed in a text, and does not link a file name that a country domain would make one', () => {
    for (const name of ['AGENTS.md', 'setup.sh', 'main.py', 'docs/index.md', 'AGENTS.md,']) {
      expect(shouldAutoLinkAddress(name), name).toBe(false)
    }
    for (const address of ['https://example.com/a', 'http://localhost:3000/x', 'www.example.com/a']) {
      expect(shouldAutoLinkAddress(address), address).toBe(true)
    }
  })

  /**
   * The links in the editor after `text` is typed and a space follows it, or after it is pasted, by the plugins the
   * editor runs in a page (it has them only once it is drawn, so they are given to its state here).
   */
  function linksAfter(text: string, how: 'typed' | 'pasted'): string[] {
    const editor = new Editor({ extensions, content: { type: 'doc', content: [{ type: 'paragraph' }] } })
    try {
      let state = editor.state.reconfigure({ plugins: editor.extensionManager.plugins })
      if (how === 'pasted') state = state.apply(state.tr.insertText(text).setMeta('uiEvent', 'paste'))
      else for (const char of `${text} `) state = state.apply(state.tr.insertText(char))
      expect(state.doc.textContent.trimEnd()).toBe(text)
      const links: string[] = []
      state.doc.descendants((node) => {
        const link = node.marks.find((m) => m.type.name === 'link')
        if (link) links.push(`${node.text} -> ${link.attrs.href}`)
      })
      return links
    } finally {
      editor.destroy()
    }
  }

  it.each(['typed', 'pasted'] as const)(
    'leaves a file name that is %s as text, and links an address',
    (how) => {
      for (const text of [
        'Read AGENTS.md',
        'Run setup.sh',
        '(main.py)',
        'docs/index.md',
        'Ask example.com',
      ]) {
        expect(linksAfter(text, how), text).toEqual([])
      }
      expect(linksAfter('See https://example.com/a.md', how)).toEqual([
        'https://example.com/a.md -> https://example.com/a.md',
      ])
      expect(linksAfter('See www.example.com', how)).toEqual(['www.example.com -> http://www.example.com'])
      // The page links an e-mail address too.
      expect(linksAfter('Ask first.last@example.com', how)).toEqual([
        'first.last@example.com -> mailto:first.last@example.com',
      ])
    },
  )

  it('takes a pasted picture, and leaves a paste that also carries text to the editor', () => {
    const picture = new File([new Uint8Array([137, 80, 78, 71])], 'cells.png', { type: 'image/png' })
    // A spreadsheet's cells: their text, an HTML table and a picture of them.
    expect(takesPastedFiles({ types: ['text/plain', 'text/html', 'image/png'], files: [picture] })).toBe(
      false,
    )
    expect(takesPastedFiles({ types: ['image/png'], files: [picture] })).toBe(true)
    expect(takesPastedFiles({ types: ['text/plain'], files: [] })).toBe(false)
  })

  /** What the page shows for a saved text. */
  const page = (saved: string) => renderToStaticMarkup(createElement(Markdown, { children: saved }))
  /** A text with marks: `['two', 'bold', 'italic']`. */
  const styled = (...runs: [text: string, ...marks: string[]][]) =>
    schema.node(
      'paragraph',
      null,
      runs.map(([text, ...marks]) =>
        schema.text(
          text,
          marks.map((mark) => schema.marks[mark].create()),
        ),
      ),
    )

  it('writes styles that overlap in markdown, never as an HTML tag, which the page shows as text', () => {
    const cases: [...Parameters<typeof styled>][] = [
      [
        ['one ', 'bold'],
        ['two', 'bold', 'italic'],
        [' three', 'italic'],
      ],
      [
        ['one ', 'italic'],
        ['two', 'bold', 'italic'],
        [' three', 'bold'],
      ],
      [
        ['one', 'bold'],
        ['two', 'bold', 'italic'],
        ['three', 'italic'],
      ],
      [['one', 'italic'], ['two', 'bold', 'italic'], ['three', 'bold'], [' four']],
      [
        ['one', 'strike'],
        ['two', 'strike', 'italic'],
        ['three', 'italic'],
      ],
      [
        ['one', 'bold'],
        ['two', 'bold', 'strike'],
        ['three', 'strike'],
      ],
    ]
    for (const runs of cases) {
      const doc = schema.node('doc', null, [styled(...runs)])
      const saved = tidy(markdown.serialize(doc.toJSON()))
      expect(page(saved)).not.toMatch(/&lt;|\*|_|~/)
      expect(Node.fromJSON(schema, markdown.parse(saved)).textContent, saved).toBe(doc.textContent)
      expect(page(saved), saved).toContain(
        runs[1][1] === 'strike' || runs[1][2] === 'strike' ? '<del>' : '<em>',
      )
      // An edit later on keeps them, too.
      expect(page(roundTrip(saved)), saved).toBe(page(saved))
    }
    const [first] = cases
    expect(page(tidy(markdown.serialize(styled(...first).toJSON())))).toContain(
      '<strong>one <em>two</em></strong> <em>three</em>',
    )
  })

  it('writes the lines of a table cell so that the page shows them as lines', () => {
    const cell = (type: string, ...content: Node[]) => schema.node(type, null, content)
    const line = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
    const table = (...second: Node[]) =>
      schema.node('doc', null, [
        schema.node('table', null, [
          schema.node('tableRow', null, [
            cell('tableHeader', line('api')),
            cell('tableHeader', line('notes')),
          ]),
          schema.node('tableRow', null, [cell('tableCell', line('x')), cell('tableCell', ...second)]),
        ]),
      ])
    // Enter makes a paragraph in the cell, Shift+Enter a line break: the same two lines.
    const entered = tidy(markdown.serialize(table(line('first'), line('see www.x.example/ab')).toJSON()))
    const broken = tidy(
      markdown.serialize(
        table(
          schema.node('paragraph', null, [
            schema.text('first'),
            schema.node('hardBreak'),
            schema.text('see www.x.example/ab'),
          ]),
        ).toJSON(),
      ),
    )
    expect(entered).toBe(broken)
    expect(page(entered)).toContain('first<br/>')
    expect(page(entered)).toContain('href="http://www.x.example/ab"')
    expect(page(entered)).not.toContain('&lt;')
    // The words `<br>` stay the words.
    const words = tidy(markdown.serialize(table(line('use <br> here')).toJSON()))
    expect(page(words)).toContain('use &lt;br&gt; here')
  })

  it('writes bold text that ends in punctuation so that a word after it is not part of the bold', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('Warning!', [schema.marks.bold.create()]),
        schema.text('do not merge'),
      ]),
    ])
    const saved = tidy(markdown.serialize(doc.toJSON()))
    expect(Node.fromJSON(schema, markdown.parse(saved)).toJSON(), saved).toEqual(doc.toJSON())
    expect(roundTrip(saved)).toBe(saved)
  })

  it('writes any style so that it counts between punctuation and a letter, at its end and its start', () => {
    const shown: Record<string, string> = { bold: 'strong', italic: 'em', strike: 'del' }
    for (const mark of ['bold', 'italic', 'strike']) {
      const as = (text: string) => `<${shown[mark]}>${text}</${shown[mark]}>`
      const cases: [string, ...Parameters<typeof styled>][] = [
        [`${as('Note:')}read this`, ['Note:', mark], ['read this']],
        [`word${as('(x)')}word`, ['word'], ['(x)', mark], ['word']],
        [`caf\u00e9${as('\u00a1ol\u00e9!')}\u00e9`, ['caf\u00e9'], ['\u00a1ol\u00e9!', mark], ['\u00e9']],
        [`${as('done \u{1f389}')}next`, ['done \u{1f389}', mark], ['next']],
      ]
      for (const [expected, ...runs] of cases) {
        const doc = schema.node('doc', null, [styled(...runs)])
        const saved = tidy(markdown.serialize(doc.toJSON()))
        expect(Node.fromJSON(schema, markdown.parse(saved)).textContent, saved).toBe(doc.textContent)
        expect(page(saved), saved).toContain(`<p>${expected}</p>`)
        expect(page(roundTrip(saved)), saved).toBe(page(saved))
      }
    }
  })

  it('writes a letter next to a style as its code only where the style would not count', () => {
    const cases: [string, ...Parameters<typeof styled>][] = [
      ['(**bold**)', ['('], ['bold', 'bold'], [')']],
      ['a**b**c', ['a'], ['b', 'bold'], ['c']],
      ['**Note:** read', ['Note:', 'bold'], [' read']],
      ['**Note:** read', ['Note: ', 'bold'], ['read']],
      ['see **(x)**, or', ['see '], ['(x)', 'bold'], [', or']],
    ]
    for (const [expected, ...runs] of cases) {
      expect(tidy(markdown.serialize(schema.node('doc', null, [styled(...runs)]).toJSON()))).toBe(expected)
    }
    // Overlapping styles with a word right after, and a style that ends with a link.
    const overlap = styled(['one', 'bold'], ['two', 'bold', 'italic'], ['three', 'italic'], ['four'])
    expect(page(tidy(markdown.serialize(overlap.toJSON())))).toContain(
      '<strong>one<em>two</em></strong><em>three</em>four',
    )
    const link = schema.marks.link.create({ href: 'https://x.example/a' })
    // Bold code with a word right after, as an edit of an agent's text leaves it.
    const code = [{ type: 'bold' }, { type: 'code' }]
    const content = [
      { type: 'text', text: 'npm i', marks: code },
      { type: 'text', text: 's' },
    ]
    expect(
      page(tidy(markdown.serialize({ type: 'doc', content: [{ type: 'paragraph', content }] }))),
    ).toMatch(/<strong><code>npm i<\/code><\/strong>s/)
    const linked = schema.node('paragraph', null, [
      schema.text('see ', [schema.marks.bold.create()]),
      schema.text('it', [link, schema.marks.bold.create()]),
      schema.text('now'),
    ])
    expect(page(tidy(markdown.serialize(linked.toJSON())))).toMatch(
      /<strong>see <a [^>]*>it<\/a><\/strong>now/,
    )
  })

  it.each([
    '**`npm i`** now',
    '*`npm i`* now',
    '~~`npm i`~~ now',
    '*run `npm i` now*',
    '[*`a`*](https://x.example/b)',
  ])('keeps the marks around code outside the code | %s', (md) => {
    const editor = new Editor({ extensions, content: md, contentType: 'markdown' })
    try {
      expect(tidy(editor.getMarkdown())).toBe(md)
    } finally {
      editor.destroy()
    }
  })

  it('leaves inline code as it is when it has a bold mark or an escaped underscore after punctuation', () => {
    expect(tidy('Run `x!**a` and `https://x.example/a\\_b` now.')).toBe(
      'Run `x!**a` and `https://x.example/a\\_b` now.',
    )
  })

  it('keeps the link around a picture, so an edit does not drop it', () => {
    const md = '[![CI](/icon.svg)](https://ci.example.com/run/1)'
    const doc = Node.fromJSON(schema, markdown.parse(md))
    expect(doc.child(0).type.name).toBe('image')
    expect(doc.child(0).attrs.href).toBe('https://ci.example.com/run/1')
    expect(roundTrip(md)).toBe(md)
  })

  it('writes a link whose address has a space so that the whole address reads back', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('the spec', [schema.marks.link.create({ href: 'https://example.com/docs/My Spec.md' })]),
        schema.text(' first.'),
      ]),
    ])
    const saved = tidy(markdown.serialize(doc.toJSON()))
    expect(saved).toBe('[the spec](https://example.com/docs/My%20Spec.md) first.')
    expect(Node.fromJSON(schema, markdown.parse(saved)).child(0).child(0).marks[0]?.attrs.href).toBe(
      'https://example.com/docs/My%20Spec.md',
    )
    expect(roundTrip(saved)).toBe(saved)
  })

  it('reads the codes of characters as the characters the page shows, and saves those', () => {
    const cases: [md: string, text: string][] = [
      ['File &rarr; Export &mdash; 5&nbsp;MB &copy;', 'File → Export — 5\xA0MB ©'],
      ['# A &rarr; B', 'A → B'],
      ['- [ ] a &rarr; b', 'a → b'],
      ['- a\n\n  - b\n\n  c &rarr; d', 'abc → d'],
      ['**a &rarr;** [b &rarr;](https://x.example/a)', 'a → b →'],
      ['| a &rarr; b |\n| --- |\n| 5&nbsp;MB |', 'a → b5\xA0MB'],
      // What the page shows as letters stays letters: an escaped code, a code in code, a name that is no code.
      ['&amp;rarr; and \\&rarr;', '&rarr; and &rarr;'],
      ['`&rarr;` and &nosuchname;', '&rarr; and &nosuchname;'],
      ['&lt;b&gt; &amp; &quot;c&quot; &#8594;', '<b> & "c" →'],
    ]
    for (const [md, text] of cases) {
      const saved = roundTrip(md)
      for (const source of [md, saved]) {
        const doc = Node.fromJSON(schema, markdown.parse(source))
        expect(doc.textContent, source).toBe(text)
      }
      expect(roundTrip(saved)).toBe(saved)
    }
    expect(roundTrip('File &rarr; Export')).toBe('File → Export')
  })

  it('writes a link so that its whole address and title read back, whatever is in them', () => {
    const cases: [href: string, title?: string, readBack?: string][] = [
      ['docs/My Spec.md', undefined, 'docs/My%20Spec.md'],
      ['https://x.example/My Spec (v2).md', undefined, 'https://x.example/My%20Spec%20(v2).md'],
      ['https://x.example/a_(b)'],
      ['https://x.example/a)b'],
      ['https://x.example/a(b'],
      ['https://x.example/?a=1&b=2&amp;c=3'],
      ['https://x.example/a%20b'],
      ['docs\\_files\\a.md'],
      ['https://x.example/a', 'Say "hi" (now) &amp; \\ then'],
      ['docs/My Spec.md', 'My title', 'docs/My%20Spec.md'],
    ]
    for (const [href, title = null, readBack = href] of cases) {
      const doc = schema.node('doc', null, [
        schema.node('paragraph', null, [
          schema.text('See '),
          schema.text('the spec', [schema.marks.link.create({ href, title })]),
          schema.text(' first.'),
        ]),
      ])
      const saved = tidy(markdown.serialize(doc.toJSON()))
      const read = Node.fromJSON(schema, markdown.parse(saved)).child(0)
      expect(read.textContent, saved).toBe('See the spec first.')
      expect(read.child(1).marks[0].attrs, saved).toMatchObject({ href: readBack, title })
      expect(roundTrip(saved)).toBe(saved)
      const shown = page(saved)
      expect(shown, saved).toMatch(/<a href="[^"]*"[^>]*>the spec<\/a> first\.<\/p>/)
      if (title?.startsWith('Say'))
        expect(shown).toContain('title="Say &quot;hi&quot; (now) &amp;amp; \\ then"')
    }
  })

  it('keeps a working link as an agent wrote it: an address in <>, and codes in an address', () => {
    const pageLink = (md: string) => /<a href="[^"]*"/.exec(page(md))?.[0]
    for (const md of [
      'See [the spec](<docs/My Spec.md>) first.',
      'See [the spec](<docs/a (b.md> "A \\"title\\"") first.',
      'See [it](https://x.example/?a=1&amp;b=2) first.',
      'See [it][1] first.\n\n[1]: https://x.example/?a=1&amp;copy=2',
      '[![shot](<my shot.png>)](<docs/My Spec.md>)',
    ]) {
      const saved = roundTrip(md)
      expect(pageLink(saved), saved).toBe(pageLink(md))
      expect(roundTrip(saved)).toBe(saved)
    }
    expect(roundTrip('![shot](<my shot.png>)')).toBe('![shot](my%20shot.png)')
  })

  it('keeps a link right after an exclamation mark a link, not a picture', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('Look!'),
        schema.text('here', [schema.marks.link.create({ href: 'https://x.example/a' })]),
      ]),
    ])
    const saved = tidy(markdown.serialize(doc.toJSON()))
    expect(Node.fromJSON(schema, markdown.parse(saved)).toJSON(), saved).toEqual(doc.toJSON())
    expect(page(saved)).toContain('Look!<a ')
  })

  it('keeps a line broken with Shift+Enter as a hard break inside one paragraph', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('line 1'),
        schema.node('hardBreak'),
        schema.text('line 2'),
      ]),
    ])
    const md = tidy(markdown.serialize(doc.toJSON()))
    expect(md).toBe('line 1  \nline 2')
    expect(roundTrip(md)).toBe(md)
    const [p, ...rest] = markdown.parse(md).content ?? []
    expect(rest).toEqual([])
    expect(p?.type).toBe('paragraph')
    expect(p?.content?.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text'])
  })

  it('collapses blank lines outside code blocks only', () => {
    expect(tidy('a\n\n\n\nb\n```\nc\n\n\n\nd\n```\n\n')).toBe('a\n\nb\n```\nc\n\n\n\nd\n```')
  })
})

/**
 * Block styles on a selection, one row per case. The selection is the text between «» in `md` (a caret is «» with nothing
 * between). `expected` is the markdown the editor holds after the style ran. The rules behind the rows:
 * - a caret keeps the editor's own toggle of the whole paragraph or item (the first rows);
 * - the selected text is what changes: it is split off from the text around it, which keeps its block and its list;
 * - a list style on a block that is in that list toggles it off (the block leaves the list, in the item it was in); any
 *   other selected block becomes an item of the list at its own level, with the nested lists, quotes and code blocks
 *   that follow it in its item;
 * - a heading, code block or quote changes its block in place; a first paragraph of a list item leaves the list, and
 *   the paragraph after it becomes the first of the item. A first paragraph followed by a list, quote or code block
 *   stays as it is: markdown cannot write an empty paragraph in front of that rest, so the item would not read back;
 * - a toggle (the selection starts in the style) takes off only the selected blocks of that style;
 * - an ordered item that the style does not touch keeps its number; two ordered lists written next to each other read
 *   back as one, so a list that a paragraph joins numbers on from it;
 * - a selection that covers only line breaks changes nothing; one that covers only empty lines takes the editor's
 *   whole-block toggle, as a caret does (`EMPTY_LINE_CASES`).
 * The rows marked `true` also check that the saved markdown reads back to itself.
 */
const CASES: [name: string, md: string, style: BlockStyle, expected: string, reload?: true][] = [
  ['caret | heading', 'Hello «»brave world', 'heading', '## Hello brave world'],
  ['caret | bulletList', 'Hello «»brave world', 'bulletList', '- Hello brave world'],
  ['caret | orderedList', 'Hello «»brave world', 'orderedList', '1. Hello brave world'],
  ['caret | taskList', 'Hello «»brave world', 'taskList', '- [ ] Hello brave world'],
  ['caret | quote', 'Hello «»brave world', 'quote', '> Hello brave world'],
  ['caret in an item | quote', '- one\n- t«»wo\n- three', 'quote', '- one\n\n> two\n\n- three'],
  ['caret in a checklist item | quote', '- [ ] t«»wo', 'quote', '> two'],
  ['caret in a nested item | quote', '- one\n  - t«»wo', 'quote', '- one\n  > two'],
  ['caret | code', 'Hello «»brave world', 'code', '```\nHello brave world\n```'],
  ['one paragraph | heading', 'Hello «brave» world', 'heading', 'Hello \n\n## brave\n\n world'],
  ['one paragraph | bulletList', 'Hello «brave» world', 'bulletList', 'Hello \n\n- brave\n\n world'],
  [
    'one paragraph | orderedList',
    'Hello «brave» world',
    'orderedList',
    'Hello \n\n1. brave\n\n&#32;world',
    true,
  ],
  ['one paragraph | taskList', 'Hello «brave» world', 'taskList', 'Hello \n\n- [ ] brave\n\n&#32;world'],
  [
    'one paragraph | taskList reads back with the text after it',
    'Hello «brave» world',
    'taskList',
    'Hello \n\n- [ ] brave\n\n&#32;world',
    true,
  ],
  ['one paragraph | quote', 'Hello «brave» world', 'quote', 'Hello \n\n> brave\n\n world'],
  ['one paragraph | code', 'Hello «brave» world', 'code', 'Hello \n\n```\nbrave\n```\n\n world'],
  [
    'several paragraphs | heading',
    'one «two\n\nthree» four',
    'heading',
    'one \n\n## two\n\n## three\n\n four',
  ],
  [
    'several paragraphs | bulletList',
    'one «two\n\nthree» four',
    'bulletList',
    'one \n\n- two\n- three\n\n four',
  ],
  [
    'several paragraphs | orderedList',
    'one «two\n\nthree» four',
    'orderedList',
    'one \n\n1. two\n2. three\n\n&#32;four',
    true,
  ],
  [
    'several paragraphs | taskList',
    'one «two\n\nthree» four',
    'taskList',
    'one \n\n- [ ] two\n- [ ] three\n\n&#32;four',
  ],
  ['several paragraphs | quote', 'one «two\n\nthree» four', 'quote', 'one \n\n> two\n>\n> three\n\n four'],
  [
    'several paragraphs | code',
    'one «two\n\nthree» four',
    'code',
    'one \n\n```\ntwo\n```\n\n```\nthree\n```\n\n four',
  ],
  [
    'part of one item | heading',
    '- one «two» three\n- four',
    'heading',
    '- one \n  ## two\n\n   three\n- four',
  ],
  [
    'part of one item | bulletList',
    '- one «two» three\n- four',
    'bulletList',
    '- one \n\ntwo\n\n-  three\n- four',
  ],
  [
    'part of one item | orderedList',
    '- one «two» three\n- four',
    'orderedList',
    '- one \n\n1. two\n\n-  three\n- four',
  ],
  [
    'part of one item | taskList',
    '- one «two» three\n- four',
    'taskList',
    '- one \n\n- [ ] two\n\n-  three\n- four',
  ],
  ['part of one item | quote', '- one «two» three\n- four', 'quote', '- one \n  > two\n\n   three\n- four'],
  [
    'part of one item | code',
    '- one «two» three\n- four',
    'code',
    '- one \n  ```\n  two\n  ```\n\n   three\n- four',
  ],
  [
    'part of one numbered item | heading',
    '1. one «two» three\n2. four',
    'heading',
    '1. one \n   ## two\n\n    three\n2. four',
  ],
  [
    'part of one numbered item | bulletList',
    '1. one «two» three\n2. four',
    'bulletList',
    '1. one \n\n- two\n\n1.  three\n2. four',
  ],
  [
    'part of one numbered item | orderedList',
    '1. one «two» three\n2. four',
    'orderedList',
    '1. one \n\ntwo\n\n1.  three\n2. four',
  ],
  [
    'part of one numbered item | taskList',
    '1. one «two» three\n2. four',
    'taskList',
    '1. one \n\n- [ ] two\n\n1.  three\n2. four',
  ],
  [
    'part of one numbered item | quote',
    '1. one «two» three\n2. four',
    'quote',
    '1. one \n   > two\n\n    three\n2. four',
  ],
  [
    'part of one numbered item | code',
    '1. one «two» three\n2. four',
    'code',
    '1. one \n   ```\n   two\n   ```\n\n    three\n2. four',
  ],
  [
    'across items | heading',
    '- one «two\n- three» four',
    'heading',
    '- one \n  ## two\n\n## three\n\n-  four',
  ],
  [
    'across items | bulletList',
    '- one «two\n- three» four',
    'bulletList',
    '- one \n\ntwo\n\nthree\n\n-  four',
  ],
  [
    'across items | orderedList',
    '- one «two\n- three» four',
    'orderedList',
    '- one \n\n1. two\n2. three\n\n-  four',
  ],
  [
    'across items | taskList',
    '- one «two\n- three» four',
    'taskList',
    '- one \n\n- [ ] two\n- [ ] three\n\n-  four',
  ],
  ['across items | quote', '- one «two\n- three» four', 'quote', '- one \n  > two\n\n> three\n\n-  four'],
  [
    'across items | code',
    '- one «two\n- three» four',
    'code',
    '- one \n  ```\n  two\n  ```\n\n```\nthree\n```\n\n-  four',
  ],
  [
    'across numbered items | heading',
    '1. one «two\n2. three» four',
    'heading',
    '1. one \n   ## two\n\n## three\n\n2.  four',
  ],
  [
    'across numbered items | bulletList',
    '1. one «two\n2. three» four',
    'bulletList',
    '1. one \n\n- two\n- three\n\n2.  four',
  ],
  [
    'across numbered items | orderedList',
    '1. one «two\n2. three» four',
    'orderedList',
    '1. one \n\ntwo\n\nthree\n\n2.  four',
  ],
  [
    'across numbered items | taskList',
    '1. one «two\n2. three» four',
    'taskList',
    '1. one \n\n- [ ] two\n- [ ] three\n\n2.  four',
  ],
  [
    'across numbered items | quote',
    '1. one «two\n2. three» four',
    'quote',
    '1. one \n   > two\n\n> three\n\n2.  four',
  ],
  [
    'across numbered items | code',
    '1. one «two\n2. three» four',
    'code',
    '1. one \n   ```\n   two\n   ```\n\n```\nthree\n```\n\n2.  four',
  ],
  [
    'inside nested item | heading',
    '- one\n  - nest «ed» item\n- x',
    'heading',
    '- one\n  - nest \n    ## ed\n  \n     item\n- x',
  ],
  [
    'inside nested item | bulletList',
    '- one\n  - nest «ed» item\n- x',
    'bulletList',
    '- one\n  - nest \n\n  ed\n  -  item\n- x',
  ],
  [
    'inside nested item | orderedList',
    '- one\n  - nest «ed» item\n- x',
    'orderedList',
    '- one\n  - nest \n  1. ed\n  -  item\n- x',
  ],
  [
    'inside nested item | taskList',
    '- one\n  - nest «ed» item\n- x',
    'taskList',
    '- one\n  - nest \n  - [ ] ed\n  -  item\n- x',
  ],
  [
    'inside nested item | quote',
    '- one\n  - nest «ed» item\n- x',
    'quote',
    '- one\n  - nest \n    > ed\n  \n     item\n- x',
  ],
  [
    'inside nested item | code',
    '- one\n  - nest «ed» item\n- x',
    'code',
    '- one\n  - nest \n    ```\n    ed\n    ```\n  \n     item\n- x',
  ],
  [
    'inside nested numbered item | heading',
    '1. one\n   - nest «ed» item\n2. x',
    'heading',
    '1. one\n   - nest \n     ## ed\n   \n      item\n2. x',
  ],
  [
    'inside nested numbered item | bulletList',
    '1. one\n   - nest «ed» item\n2. x',
    'bulletList',
    '1. one\n   - nest \n\n   ed\n   -  item\n2. x',
  ],
  [
    'inside nested numbered item | orderedList',
    '1. one\n   - nest «ed» item\n2. x',
    'orderedList',
    '1. one\n   - nest \n   1. ed\n   -  item\n2. x',
  ],
  [
    'inside nested numbered item | taskList',
    '1. one\n   - nest «ed» item\n2. x',
    'taskList',
    '1. one\n   - nest \n   - [ ] ed\n   -  item\n2. x',
  ],
  [
    'inside nested numbered item | quote',
    '1. one\n   - nest «ed» item\n2. x',
    'quote',
    '1. one\n   - nest \n     > ed\n   \n      item\n2. x',
  ],
  [
    'inside nested numbered item | code',
    '1. one\n   - nest «ed» item\n2. x',
    'code',
    '1. one\n   - nest \n     ```\n     ed\n     ```\n   \n      item\n2. x',
  ],
  [
    'across levels | heading',
    '- one\n  - tw«o\n- th»ree',
    'heading',
    '- one\n  - tw\n    ## o\n\n## th\n\n- ree',
  ],
  [
    'across levels | bulletList',
    '- one\n  - tw«o\n- th»ree',
    'bulletList',
    '- one\n  - tw\n\n  o\n\nth\n\n- ree',
  ],
  [
    'across levels | orderedList',
    '- one\n  - tw«o\n- th»ree',
    'orderedList',
    '- one\n  - tw\n  1. o\n\n1. th\n\n- ree',
  ],
  [
    'across levels | taskList',
    '- one\n  - tw«o\n- th»ree',
    'taskList',
    '- one\n  - tw\n  - [ ] o\n\n- [ ] th\n\n- ree',
  ],
  ['across levels | quote', '- one\n  - tw«o\n- th»ree', 'quote', '- one\n  - tw\n    > o\n\n> th\n\n- ree'],
  [
    'across levels | code',
    '- one\n  - tw«o\n- th»ree',
    'code',
    '- one\n  - tw\n    ```\n    o\n    ```\n\n```\nth\n```\n\n- ree',
  ],
  [
    'across numbered levels | heading',
    '1. one\n   - tw«o\n2. th»ree',
    'heading',
    '1. one\n   - tw\n     ## o\n\n## th\n\n2. ree',
  ],
  [
    'across numbered levels | bulletList',
    '1. one\n   - tw«o\n2. th»ree',
    'bulletList',
    '1. one\n   - tw\n\n   o\n2. th\n\n   ree',
  ],
  [
    'across numbered levels | orderedList',
    '1. one\n   - tw«o\n2. th»ree',
    'orderedList',
    '1. one\n   - tw\n   1. o\n2. th\n\n   ree',
  ],
  [
    'across numbered levels | taskList',
    '1. one\n   - tw«o\n2. th»ree',
    'taskList',
    '1. one\n   - tw\n   - [ ] o\n\n- [ ] th\n\n2. ree',
  ],
  [
    'across numbered levels | quote',
    '1. one\n   - tw«o\n2. th»ree',
    'quote',
    '1. one\n   - tw\n     > o\n\n> th\n\n2. ree',
  ],
  [
    'quote over a whole list item and the item after it',
    '- \u00abone\n- two\n- three\u00bb',
    'quote',
    '> one\n>\n> two\n>\n> three',
  ],
  [
    'quote from the middle of a list, not running past the selection',
    '- one\n- \u00abtwo\n- three\n- four\u00bb five',
    'quote',
    '- one\n\n> two\n>\n> three\n>\n> four\n\n-  five',
  ],
  [
    'quote across the last two items of a list',
    '- one\n- \u00abtwo\n- three\u00bb',
    'quote',
    '- one\n\n> two\n>\n> three',
  ],
  [
    'across numbered levels | code',
    '1. one\n   - tw«o\n2. th»ree',
    'code',
    '1. one\n   - tw\n     ```\n     o\n     ```\n\n```\nth\n```\n\n2. ree',
  ],
  [
    'heading on a selection inside a list item (it threw before)',
    '- one two\n- three «four»',
    'heading',
    '- one two\n- three \n  ## four',
  ],
  [
    'bullet on the whole text of an item with a nested list keeps the nested list',
    '- «one»\n  - nested',
    'bulletList',
    'one\n\n- nested',
  ],
  [
    'heading on part of an item that has a nested list keeps the nested list',
    '- one «two» three\n  - nested',
    'heading',
    '- one \n  ## two\n\n   three\n  - nested',
  ],
  [
    'numbered over two nested bullets of a numbered item keeps the later numbers',
    '1. x\n   - «a\n   - b»\n2. y\n3. z',
    'orderedList',
    '1. x\n   1. a\n   2. b\n2. y\n3. z',
  ],
  [
    'numbered on a word of a nested bullet keeps the item and its text',
    '- a\n  - bc «d»',
    'orderedList',
    '- a\n  - bc \n  1. d',
  ],
  [
    'heading across a numbered item and its nested item',
    '1. «a\n   - Hello brave» world',
    'heading',
    '1. a\n   ## Hello brave\n   -  world',
  ],
  [
    'heading across a nested item to its end keeps its sibling',
    '- one\n  - «nested»\n  - x',
    'heading',
    '- one\n  ## nested\n  - x',
  ],
  [
    'checklist on a word of a nested item keeps the item above it',
    '- one\n  - «two» three\n- four',
    'taskList',
    '- one\n  - [ ] two\n  -  three\n- four',
  ],
  [
    'numbered over a whole numbered item and the item after it',
    '1. «one\n2. two»\n\nplain',
    'orderedList',
    'one\n\ntwo\n\nplain',
  ],
  [
    'checklist on a nested item that is not first keeps the selection',
    '- a\n  - b\n  - «c»\n- d',
    'taskList',
    '- a\n  - b\n  - [ ] c\n- d',
  ],
  [
    'bullet on a middle item keeps the numbers of the items after it',
    '1. a\n2. «b»\n3. c',
    'bulletList',
    '1. a\n\n- b\n\n3. c',
  ],
  [
    'bullet on the whole text of a numbered item with a nested list keeps the numbers after',
    '1. «b»\n   - n\n2. c\n3. d',
    'bulletList',
    '- b\n  - n\n\n2. c\n3. d',
  ],
  [
    'numbered toggled off on such an item keeps the numbers after',
    '1. «b»\n   - n\n2. c\n3. d',
    'orderedList',
    'b\n\n- n\n\n2. c\n3. d',
  ],
  [
    'quote on the text before the rest of a two-level item keeps the rest in its item',
    '- a\n  - «bc» d',
    'quote',
    '- a\n  > bc\n  -  d',
  ],
  [
    'heading before a hard break keeps the break and the text after it in the item',
    '- one «two»  \n  three\n- four',
    'heading',
    '- one \n  ## two\n\n  three\n- four',
  ],
  [
    'heading on a numbered item with a nested list keeps the next numbers',
    '1. «a»\n   - n\n2. b\n3. c',
    'heading',
    '1. a\n   - n\n2. b\n3. c',
  ],
  [
    'a selection after a hard break does not restyle the text before it',
    'x  \n«brave» world',
    'heading',
    'x\n\n## brave\n\n world',
  ],
  [
    'heading on a middle word of a numbered item keeps the next number',
    '1. one «two» three\n2. four',
    'heading',
    '1. one \n   ## two\n\n    three\n2. four',
  ],
  [
    'checklist on a nested word keeps its siblings under the outer item',
    '- one\n  - nest «ed» item\n  - later',
    'taskList',
    '- one\n  - nest \n  - [ ] ed\n  -  item\n  - later',
  ],
  [
    'numbered from a nested bullet into the next numbered item',
    '1. a\n   - «b\n2. c»',
    'orderedList',
    '1. a\n   1. b\n2. c',
  ],
  [
    'bullet toggle-off touching a numbered item leaves that item numbered',
    '- «a\n1. b»',
    'bulletList',
    'a\n\n1. b',
  ],
  [
    'heading on a nested numbered word keeps the outer item number',
    '1. a\n   1. «b»\n2. c',
    'heading',
    '1. a\n   ## b\n2. c',
  ],
  [
    'heading on a nested word keeps its later siblings nested',
    '- one\n  - nest «ed» item\n  - later',
    'heading',
    '- one\n  - nest \n    ## ed\n  \n     item\n  - later',
  ],
  [
    'heading on the middle paragraph of a numbered item keeps the next number',
    '1. a\n\n   «b»\n\n   c\n2. d',
    'heading',
    '1. a\n   ## b\n\n   c\n2. d',
  ],
  [
    'bullet on the middle paragraph of a numbered item keeps the next number',
    '1. a\n\n   «b»\n\n   c\n2. d',
    'bulletList',
    '1. a\n\n- b\n\n1. c\n2. d',
  ],
  [
    'quote on a selection that starts in a quote and runs past it lifts the quoted block',
    '> «a\n\nb»',
    'quote',
    'a\n\nb',
  ],
  [
    'quote on a selection that starts in a quote and ends in the text after it lifts only the quoted text',
    '> «one\n\ntwo» three',
    'quote',
    'one\n\ntwo\n\n three',
  ],
  [
    'heading on a selection that starts in a heading and runs into a paragraph turns only the heading off',
    '## «a\n\nb»',
    'heading',
    'a\n\nb',
  ],
  [
    'code on a selection that starts in a code block and runs into a heading leaves the heading as it is',
    '```\n«a\n```\n\n## b»',
    'code',
    'a\n\n## b',
  ],
  [
    'code on a selection that starts in a code block and runs into a paragraph leaves the paragraph as it is',
    '```\n«a\n```\n\nb»',
    'code',
    'a\n\nb',
  ],
  [
    'heading on a word before a line break in the same paragraph does not restyle the line after it',
    'Hello «brave»\nworld',
    'heading',
    'Hello \n\n## brave\n\nworld',
  ],
  [
    'numbered over a paragraph between two numbered lists joins the list after it, so it reads back the same',
    '1. a\n2. b\n\n«X»\n\n5. c\n6. d',
    'orderedList',
    '1. a\n2. b\n3. X\n4. c\n5. d',
  ],
  [
    'numbered over a paragraph after a list that ends at 4 joins the list after it, so it reads back the same',
    '3. a\n4. b\n\n«X»\n\n9. c',
    'orderedList',
    '3. a\n4. b\n5. X\n6. c',
  ],
  [
    'bullet on a quoted paragraph inside a list item takes it off the list and keeps its quote',
    '- a\n  > «b»',
    'bulletList',
    '- a\n\n> b',
  ],
  [
    'bullet on one quoted paragraph of an item keeps the next quoted paragraph in the item',
    '- x\n  > «a»\n  > b',
    'bulletList',
    '- x\n\n> a\n\n-\n  > b',
  ],
  [
    'numbered over a paragraph before a list that goes on from it joins that list',
    '«X»\n\n2. c\n3. d',
    'orderedList',
    '1. X\n2. c\n3. d',
  ],
  [
    'numbered over a paragraph before a list that does not go on from it joins it, so it reads back the same',
    '«X»\n\n1. c\n2. d',
    'orderedList',
    '1. X\n2. c\n3. d',
  ],
  [
    'quote on a paragraph of a list item inside a quote takes it out of the quote',
    '> - a\n>\n>   «b»\n>\n>   c',
    'quote',
    '> - a\n\nb\n\n> - c',
  ],
  [
    'heading on the first paragraph of an item keeps its nested list in the item',
    '- «a»\n  - b\n- c',
    'heading',
    '- a\n  - b\n- c',
  ],
  [
    'quote on the first paragraph of an item keeps the nested list of the next item in that item',
    '- «a\n- b»\n  - x\n- c',
    'quote',
    '> a\n\n- b\n  - x\n- c',
  ],
  [
    'heading on the first paragraph of an item keeps the paragraph after it in the item',
    '- «a»\n\n  b\n- c',
    'heading',
    '## a\n\n- b\n- c',
  ],
  [
    'bullet on the first paragraph of an item followed by a quote takes it out with the quote',
    '- «a»\n  > b',
    'bulletList',
    'a\n\n> b',
  ],
  [
    'checklist on the first paragraph of a numbered item followed by a quote makes it an item with the quote',
    '1. «a»\n   > b',
    'taskList',
    '- [ ] a\n  > b',
  ],
  [
    'bullet on the first paragraph of an item followed by a code block takes it out with the code',
    '- «a»\n  ```\n  code\n  ```\n- c',
    'bulletList',
    'a\n\n```\ncode\n```\n\n- c',
  ],
  [
    'numbered on a quoted paragraph of a bullet item numbers the item with it',
    '- «a\n\n  > b»\n- c',
    'orderedList',
    '1. a\n   > 1. b\n\n- c',
  ],
  [
    'a selection ending right after a soft break restyles only the text before it | quote',
    'Hello «brave\n»world',
    'quote',
    'Hello \n\n> brave\n\nworld',
  ],
  [
    'a selection ending right after a soft break restyles only the text before it | heading',
    'Hello «brave\n»world',
    'heading',
    'Hello \n\n## brave\n\nworld',
  ],
  [
    'a selection starting right before a hard break restyles only the text after it | heading',
    'Hello«  \nbrave» there',
    'heading',
    'Hello\n\n## brave\n\n there',
    true,
  ],
  [
    'a selection starting right before a hard break restyles only the text after it | bulletList',
    'Hello«  \nbrave» there',
    'bulletList',
    'Hello\n\n- brave\n\n there',
    true,
  ],
  [
    'a selection starting right before a hard break restyles only the text after it | quote',
    'Hello«  \nbrave» there',
    'quote',
    'Hello\n\n> brave\n\n there',
    true,
  ],
  [
    'a selection starting at a leading hard break restyles only the text after it | heading',
    '«  \nbrave» there',
    'heading',
    '## brave\n\n there',
    true,
  ],
  [
    'a selection starting at a leading hard break restyles only the text after it | bulletList',
    '«  \nbrave» there',
    'bulletList',
    '- brave\n\n there',
    true,
  ],
  [
    'a selection over the whole text of a paragraph that starts with a hard break | bulletList',
    '«  \nbrave there»',
    'bulletList',
    '- brave there',
    true,
  ],
  [
    'a selection starting right before a soft break restyles only the text after it | heading',
    'Hello«\nbrave» there',
    'heading',
    'Hello\n\n## brave\n\n there',
    true,
  ],
  [
    'a selection starting right before a soft break restyles only the text after it | quote',
    'Hello«\nbrave» there',
    'quote',
    'Hello\n\n> brave\n\n there',
    true,
  ],
  [
    'heading on a selection that covers a hard break reads back with the same blocks',
    'x«one  \ntwo» y',
    'heading',
    'x\n\n## one\n\n## two\n\n y',
    true,
  ],
  [
    'checklist on a selection that covers a hard break reads back with the same items',
    'x«one  \ntwo» y',
    'taskList',
    'x\n\n- [ ] one\n- [ ] two\n\n&#32;y',
    true,
  ],
  [
    'numbered over a paragraph between a bullet list and a numbered list reads back with the same numbers',
    '- a\n\n«X»\n\n1. c\n2. d',
    'orderedList',
    '- a\n\n1. X\n2. c\n3. d',
    true,
  ],
  [
    'numbered over a paragraph between two numbered lists reads back with the same numbers',
    '1. a\n2. b\n\n«X»\n\n5. c\n6. d',
    'orderedList',
    '1. a\n2. b\n3. X\n4. c\n5. d',
    true,
  ],
  [
    'numbered over a paragraph before a numbered list reads back with the same numbers',
    '«X»\n\n1. c\n2. d',
    'orderedList',
    '1. X\n2. c\n3. d',
    true,
  ],
  [
    'heading on the first paragraph of an item with a quote after it leaves the item as it is and reads back',
    '- «a»\n  > b\n- c',
    'heading',
    '- a\n  > b\n- c',
    true,
  ],
  [
    'heading on the first paragraph of a numbered item with a nested list reads back with the item and its nested list',
    '1. «a»\n   - n\n2. b\n3. c',
    'heading',
    '1. a\n   - n\n2. b\n3. c',
    true,
  ],
  [
    'quote on the first paragraph of an item with a nested list leaves the item as it is and reads back',
    '- «a»\n  - b\n- c',
    'quote',
    '- a\n  - b\n- c',
    true,
  ],
  [
    'heading on the first paragraph of an item followed by a code block keeps the code in the item',
    '- «a»\n  ```\n  code\n  ```\n- c',
    'heading',
    '- a\n  ```\n  code\n  ```\n- c',
    true,
  ],
  [
    'quote on the first paragraph of an item followed by a code block keeps the code in the item',
    '- «a»\n  ```\n  code\n  ```\n- c',
    'quote',
    '- a\n  ```\n  code\n  ```\n- c',
    true,
  ],
  [
    'bullet on a whole code block that is not in a list converts it',
    '```\n«abc»\n```',
    'bulletList',
    '- abc',
  ],
  [
    'numbered on a whole code block that is not in a list converts it',
    '```\n«abc»\n```',
    'orderedList',
    '1. abc',
  ],
  [
    'checklist on a whole code block in a quote converts it',
    '> ```\n> «abc»\n> ```',
    'taskList',
    '> - [ ] abc',
  ],
  [
    'heading on a selection over two leading hard breaks restyles only the text after them',
    '«\\\n\\\nab»c',
    'heading',
    '## ab\n\nc',
    true,
  ],
  [
    'heading on a word in the middle of a list item reads back in the item',
    '- Hello «brave» world',
    'heading',
    '- Hello \n  ## brave\n\n   world',
    true,
  ],
  [
    'quote on the first item of an ordered list that starts at 2 inside a bullet item reads back with the list',
    '- x\n  1. «one»\n  2. two\n- y',
    'quote',
    '- x\n  > one\n  \n  2. two\n- y',
    true,
  ],
  [
    'numbered over a selection covering a hard break reads back with the text after it',
    'x «one  \ntwo» y',
    'orderedList',
    'x \n\n1. one  \ntwo\n\n&#32;y',
    true,
  ],
  [
    'numbered over a word reads back with the text after it',
    'x «one» y',
    'orderedList',
    'x \n\n1. one\n\n&#32;y',
    true,
  ],
  [
    'bullet over a selection covering a hard break reads back with the text after it',
    'x «one  \ntwo» y',
    'bulletList',
    'x \n\n- one  \ntwo\n\n y',
    true,
  ],
  [
    'a selection of only a soft break changes nothing',
    'Hello brave«\n»world',
    'heading',
    'Hello brave\nworld',
  ],
  [
    'quote on a middle item of a numbered list nested in a bullet item reads back with the same items',
    '- x\n  1. a\n  2. «b»\n  3. c',
    'quote',
    '- x\n  1. a\n  \n  > b\n  \n  3. c',
    true,
  ],
  [
    'heading on a single space between two words keeps the heading on reload',
    'Hello« »brave world',
    'heading',
    'Hello\n\n## &#32;\n\nbrave world',
    true,
  ],
  [
    'numbered list on a single space between two words keeps the item on reload',
    'Hello« »brave world',
    'orderedList',
    'Hello\n\n1. &#32;\n\nbrave world',
    true,
  ],
  [
    'quote on a single space between two words keeps the quote on reload',
    'Hello« »brave world',
    'quote',
    'Hello\n\n> &#32;\n\nbrave world',
    true,
  ],
  [
    'numbered over a selection that runs into a code block of a bullet item and its second code block reads back with both',
    '- «x\n  ```\n  co»de\n  ```\n- c',
    'orderedList',
    '1. x\n   ```\n   co\n   ```\n   ```\n   de\n   ```\n\n- c',
    true,
  ],
]

/** The whole document selected (Ctrl+A): each block style applies to every block it covers. */
const SELECT_ALL_CASES: [name: string, style: BlockStyle, expected: string][] = [
  ['heading', 'heading', '## one\n\n## two'],
  ['bulletList', 'bulletList', '- one\n- two'],
  ['orderedList', 'orderedList', '1. one\n2. two'],
  ['taskList', 'taskList', '- [ ] one\n- [ ] two'],
  ['quote', 'quote', '> one\n>\n> two'],
  ['code', 'code', '```\none\n```\n\n```\ntwo\n```'],
]

describe('RichEditor block styles on the whole document', () => {
  it.each(SELECT_ALL_CASES)('select all | %s', (_name, style, expected) => {
    const editor = new Editor({ extensions, content: 'one\n\ntwo', contentType: 'markdown' })
    try {
      editor.commands.selectAll()
      toggleBlock(editor, style)
      const out = tidy(editor.getMarkdown())
      expect(out).toBe(expected)
      expect(roundTrip(out)).toBe(out)
    } finally {
      editor.destroy()
    }
  })

  // A second press on the same whole-document selection takes the style off again, as on a text selection.
  it.each(SELECT_ALL_CASES)('select all, toggled twice | %s', (_name, style, expected) => {
    const editor = new Editor({ extensions, content: 'one\n\ntwo', contentType: 'markdown' })
    try {
      editor.commands.selectAll()
      toggleBlock(editor, style)
      expect(tidy(editor.getMarkdown())).toBe(expected)
      editor.commands.selectAll()
      toggleBlock(editor, style)
      const out = tidy(editor.getMarkdown())
      expect(out).toBe('one\n\ntwo')
      expect(roundTrip(out)).toBe(out)
    } finally {
      editor.destroy()
    }
  })
})

describe('RichEditor quote on the whole document with a heading in a list item', () => {
  it('does not throw, and reloads to the editor document', () => {
    const editor = new Editor({
      extensions,
      content: '- ## a\n  - b\n\nplain',
      contentType: 'markdown',
    })
    try {
      editor.commands.selectAll()
      expect(() => toggleBlock(editor, 'quote')).not.toThrow()
      const reloaded = Node.fromJSON(schema, markdown.parse(tidy(editor.getMarkdown())))
      expect(reloaded.textContent).toBe(editor.state.doc.textContent)
    } finally {
      editor.destroy()
    }
  })
})

describe('RichEditor bullet list on text in a list item with two headings', () => {
  it('does not throw, and reloads to the editor document', () => {
    const editor = new Editor({
      extensions,
      content: '- ## a\n  ## c',
      contentType: 'markdown',
    })
    try {
      // Select the text from the first heading to the end of the second one.
      let from = -1
      let to = -1
      editor.state.doc.descendants((node, pos) => {
        if (!node.isText) return true
        if (node.text === 'a') from = pos
        if (node.text === 'c') to = pos + node.nodeSize
        return true
      })
      expect(from).toBeGreaterThan(-1)
      expect(to).toBeGreaterThan(from)
      editor.commands.setTextSelection({ from, to })
      expect(() => toggleBlock(editor, 'bulletList')).not.toThrow()
      const reloaded = Node.fromJSON(schema, markdown.parse(tidy(editor.getMarkdown())))
      expect(reloaded.textContent).toBe(editor.state.doc.textContent)
    } finally {
      editor.destroy()
    }
  })
})

describe('RichEditor numbered items with code blocks', () => {
  it('reads two code blocks of one numbered item back as both', () => {
    const md = '1. x\n   ```\n   code\n   ```\n   ```\n   code\n   ```'
    expect(roundTrip(md)).toBe(md)
    const item = markdown.parse(md).content?.[0]?.content?.[0]
    expect(item?.content?.map((n) => n.type)).toEqual(['paragraph', 'codeBlock', 'codeBlock'])
    expect(item?.content?.slice(1).map((n) => n.content?.[0]?.text)).toEqual(['code', 'code'])
  })

  it('reloads a numbered selection over a code block to the editor text', () => {
    const editor = setup('- «x\n  ```\n  co»de\n  ```\n- c')
    try {
      expect(editor.state.doc.textContent).toBe('xcodec')
      toggleBlock(editor, 'orderedList')
      const reloaded = Node.fromJSON(schema, markdown.parse(tidy(editor.getMarkdown())))
      expect(reloaded.textContent).toBe(editor.state.doc.textContent)
    } finally {
      editor.destroy()
    }
  })
})

/** The text of every code block in `md`, in order. */
function codeBlockTexts(md: string): string[] {
  const found: string[] = []
  const walk = (node: JSONContent) => {
    if (node.type === 'codeBlock') found.push(node.content?.[0]?.text ?? '')
    node.content?.forEach(walk)
  }
  walk(markdown.parse(md))
  return found
}

/**
 * A fenced code block indented under a step, a bullet or a checklist item by more than its marker, or indented under a
 * paragraph by two spaces: the reader gets the fence with a space in front, and must still read it as the code block.
 */
describe('RichEditor code blocks indented under a step', () => {
  it.each([
    [
      'numbered step, fence indented by 4',
      '1. Install:\n\n    ```sh\n    pnpm install\n    ```\n\n2. Start it.\n\nThen',
      ['pnpm install'],
    ],
    [
      'numbered step, tilde fence indented by 4',
      '1. Install:\n\n    ~~~sh\n    pnpm install\n    ~~~\n\n2. Start it.\n\nThen',
      ['pnpm install'],
    ],
    [
      'numbered step, code indented inside the fence',
      '1. Install:\n\n    ```sh\n    if ok:\n        pnpm install\n    ```\n\n2. Start it.',
      ['if ok:\n    pnpm install'],
    ],
    [
      'bullet, fence indented by 3',
      '- Install:\n\n   ```sh\n   pnpm install\n   ```\n\n- Start it.\n\nThen',
      ['pnpm install'],
    ],
    [
      'bullet, fence indented by 4',
      '- Install:\n\n    ```sh\n    pnpm install\n    ```\n\n- Start it.\n\nThen',
      ['pnpm install'],
    ],
    [
      'checklist item, fence indented by 4',
      '- [ ] Install:\n\n    ```sh\n    pnpm install\n    ```\n\n- [ ] Start it.\n\nThen',
      ['pnpm install'],
    ],
    [
      'paragraph, fence indented by 2',
      'Install:\n\n  ```sh\n  pnpm install\n  ```\n\nThen',
      ['pnpm install'],
    ],
  ])('keeps the code block of a %s when the text is saved and read again', (_name, md, code) => {
    expect(codeBlockTexts(md)).toEqual(code)
    const once = roundTrip(md)
    expect(codeBlockTexts(once)).toEqual(code)
    expect(roundTrip(once)).toBe(once)
  })

  const sample = ['~~~yaml', 'jobs:', '  build:', '    steps: 1', '~~~']
  it.each([
    ['a paragraph', 'As a fence:', '    '],
    ['a bullet', '- As a fence:', '      '],
    ['a numbered step', '1. As a fence:', '       '],
  ])(
    'keeps the indentation of indented code that starts with a tilde fence, under %s',
    (_name, text, indent) => {
      const md = lines(text, '', ...sample.map((line) => indent + line))
      expect(codeBlockTexts(md)).toEqual([lines(...sample)])
      const once = roundTrip(md)
      expect(codeBlockTexts(once)).toEqual([lines(...sample)])
      expect(roundTrip(once)).toBe(once)
    },
  )

  it('keeps the code block under its step when the text is saved', () => {
    const saved = roundTrip('1. Install:\n\n    ```sh\n    pnpm install\n    ```\n\n2. Start it.\n\nThen')
    expect(saved).toBe('1. Install:\n   ```sh\n   pnpm install\n   ```\n2. Start it.\n\nThen')
    const [list] = markdown.parse(saved).content ?? []
    expect(list?.content?.map((item) => item.content?.map((n) => n.type))).toEqual([
      ['paragraph', 'codeBlock'],
      ['paragraph'],
    ])
  })
})

/**
 * A list item whose first block is a code block: the block is written right after the marker, and its lines go under the
 * marker, so the item reads back with the block in it, and the marker keeps its space.
 */
describe('RichEditor list items that start with a code block', () => {
  it.each([
    ['bullet', '- ```sh\n  npm ci\n  npm test\n  ```\n- Then read it.', 'codeBlock'],
    ['numbered item', '1. ```sh\n   npm ci\n   npm test\n   ```\n2. Then read it.', 'codeBlock'],
    ['numbered item from 10', '10. ```sh\n    npm ci\n    ```\n11. Then read it.', 'codeBlock'],
    [
      'bullet with a blank line in its code',
      '- ```sh\n  npm ci\n\n  npm test\n  ```\n- Then read it.',
      'codeBlock',
    ],
    ['bullet that starts with a quote', '- > npm ci\n  > npm test\n- Then read it.', 'blockquote'],
    ['bullet that starts with a nested list', '- - npm ci\n  - npm test\n- Then read it.', 'bulletList'],
  ])('saves a %s that starts with a block as it reads', (_name, md, first) => {
    expect(roundTrip(md)).toBe(md)
    const [list] = markdown.parse(md).content ?? []
    expect(list?.content?.[0]?.content?.[0]?.type).toBe(first)
    expect(list?.content?.[1]?.content?.map((n) => n.type)).toEqual(['paragraph'])
  })
})

/**
 * The lines under a numbered item, indented by more than its number: bullets and paragraphs. They must stay where they are
 * (the bullets as siblings, the paragraphs as paragraphs) and not drift on each save.
 */
describe('RichEditor numbered items with bullets or paragraphs under them', () => {
  it('keeps the bullets under a numbered item on one level', () => {
    const md = '1. Look at:\n\n    - the header\n    - the footer\n    - the menu\n\n2. Write it down.'
    const once = roundTrip(md)
    expect(once).toBe('1. Look at:\n   - the header\n   - the footer\n   - the menu\n2. Write it down.')
    const [list] = markdown.parse(once).content ?? []
    const bullets = list?.content?.[0]?.content?.[1]
    expect(bullets?.content?.map((item) => item.content?.[0]?.content?.[0]?.text)).toEqual([
      'the header',
      'the footer',
      'the menu',
    ])
  })

  it('keeps the paragraphs under a numbered item as they are, save after save', () => {
    const md = '1. First\n\n   a second paragraph\n\n   a third paragraph\n\n2. Last'
    const once = roundTrip(md)
    expect(once).toBe('1. First\n\n   a second paragraph\n\n   a third paragraph\n2. Last')
    let saved = once
    for (let i = 0; i < 3; i++) saved = roundTrip(saved)
    expect(saved).toBe(once)
  })

  it.each([
    ['a line that starts with a number', '1. We support Node\n   22. and later.\n2. Then stop.\n3. End.', 3],
    ['lines that start with numbers and dots', '1. a\n   3. b\n   4. c\n2. d', 2],
    ['a list from 0', '0. a\n   0. b\n   1. c\n1. d', 2],
  ])('keeps %s inside its step, and the other steps numbered as they are', (_name, md, steps) => {
    expect(roundTrip(md)).toBe(md)
    const [list] = markdown.parse(md).content ?? []
    expect(list?.content?.length).toBe(steps)
  })
})

/**
 * A picture alone on its line in a list item is a block of its own. Right under a nested list, a quote or a text it would
 * read back as more of that, so it keeps the blank line in front of it, as a paragraph does.
 */
describe('RichEditor pictures in a list item', () => {
  const page = (md: string) => renderToStaticMarkup(createElement(Markdown, null, md))

  it.each([
    ['bullets of a step', '1. Open:\n   - save\n   - wait\n\n   ![p](/p.svg)\n2. Next'],
    ['bullets of a step numbered from ten', '10. Open:\n    - save\n\n    ![p](/p.svg)\n11. Next'],
    ['steps of a step', '1. Open:\n   1. save\n   2. wait\n\n   ![p](/p.svg)\n2. Next'],
    ['checkboxes of a step', '1. Open:\n   - [ ] save\n\n   ![p](/p.svg)\n2. Next'],
    ['bullets of a bullet', '- Open:\n  - save\n  - wait\n\n  ![p](/p.svg)\n- Next'],
    ['bullets of a checkbox', '- [ ] Open:\n  - save\n\n  ![p](/p.svg)\n- [ ] Next'],
    ['bullets of a nested bullet', '1. A\n   - Open:\n     - save\n\n     ![p](/p.svg)\n2. Next'],
    ['a quote', '1. Open:\n   > save\n\n   ![p](/p.svg)\n2. Next'],
    ['the text of a step', '1. Open:\n\n   ![p](/p.svg)\n2. Next'],
    ['another picture', '1. Open:\n   - save\n\n   ![p](/p.svg)\n\n   ![q](/q.svg)\n2. Next'],
    ['bullets, with a link around it', '1. Open:\n   - save\n\n   [![p](/p.svg)](/x)\n2. Next'],
    ['bullets, with text after it', '1. Open:\n   - save\n\n   ![p](/p.svg)\n\n   more\n2. Next'],
  ])('keeps a picture after %s where it is', (_name, md) => {
    const saved = roundTrip(md)
    // The library indents a blank line inside a nested item.
    expect(saved.replace(/^ +$/gm, '')).toBe(md)
    expect(page(saved)).toBe(page(md))
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['a step', '1. Open:\n\n   ![p](/p.svg)\n\n   ---\n2. Next'],
    ['a step that starts with the picture', '1. ![p](/p.svg)\n\n   ---\n2. Next'],
    ['a bullet', '- Open:\n\n  ![p](/p.svg)\n\n  ---\n- Next'],
  ])('keeps a divider under a picture in %s a divider, not a heading', (_name, md) => {
    const saved = roundTrip(md)
    expect(page(saved)).toBe(page(md))
    expect(roundTrip(saved)).toBe(saved)
  })
})

/**
 * A line of a numbered item that starts with a tag, as agents write placeholders (`<title>`): the lines under it stay.
 * The same in a page: e2e/editor-html-lines.spec.ts.
 */
describe('RichEditor numbered items with a line that starts with a tag', () => {
  it.each([
    [
      'a bullet under a tag',
      '1. <title>\n   - at most 200\n2. next',
      '1. &lt;title&gt;\n   - at most 200\n2. next',
    ],
    [
      'a bullet under a tag and words',
      '1. <title> is\n   - at most 200\n2. next',
      '1. &lt;title&gt; is\n   - at most 200\n2. next',
    ],
    [
      'a quote under a tag',
      '1. <title>\n   > see `docs`\n2. next',
      '1. &lt;title&gt;\n   > see `docs`\n2. next',
    ],
    [
      'a bullet under a tag on the second line',
      '1. text\n   <title>\n   - a\n2. n',
      '1. text\n&lt;title&gt;\n   - a\n2. n',
    ],
    [
      'a bullet under a tag no page knows',
      '1. <branch-name>\n   - pushed first\n2. next',
      '1. &lt;branch-name&gt;\n   - pushed first\n2. next',
    ],
    [
      'numbered steps under a tag',
      '1. <details>\n   1. a\n   2. b\n2. next',
      '1. &lt;details&gt;\n   1. a\n   2. b\n2. next',
    ],
    [
      'code under a tag',
      '1. <details>\n   ```\n   a\n   ```\n2. next',
      '1. &lt;details&gt;\n   ```\n   a\n   ```\n2. next',
    ],
    [
      'a bullet under a tag in a paragraph of its own',
      '1. text\n\n   <title>\n   - a\n2. n',
      '1. text\n\n   &lt;title&gt;\n   - a\n2. n',
    ],
    [
      'a second tag among the bullets',
      '1. <title>\n   - a\n\n   <details>\n   - b\n2. n',
      '1. &lt;title&gt;\n   - a\n\n   &lt;details&gt;\n   - b\n2. n',
    ],
    [
      'a bullet under a tag in a nested step',
      '1. a\n   1. <title>\n      - b\n   2. c\n2. n',
      '1. a\n   1. &lt;title&gt;\n      - b\n   2. c\n2. n',
    ],
  ])('keeps %s', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['a bullet with text', ['   - Start:', '     <branch>'], '     '],
    ['a checkbox', ['   - [ ] Start:', '     <branch>'], '     '],
    ['a checkbox after a bullet', ['   - plain', '   - [ ] Start:', '     <branch>'], '     '],
    ['a bullet that is only the tag', ['   - <branch>'], '     '],
    ['a bullet under a bullet', ['   - a', '     - b', '       <branch>'], '       '],
  ])('keeps the marks and links of a list under a tag line in %s', (_name, above, indent) => {
    const marks = 'use **pnpm dev**, see [the guide](https://example.com/a_b)'
    const step = (marker: string) => lines('1. Set up', ...above, `${indent}${marker}${marks}`, '2. Check')
    for (const marker of ['1. ', '- ', '- [ ] ', '> ']) {
      const saved = roundTrip(step(marker))
      expect(saved).toContain('&lt;branch&gt;')
      expect(saved).toContain(`\n${indent}${marker}${marks}\n2. Check`)
      expect(roundTrip(saved)).toBe(saved)
    }
    expect(roundTrip(step('1. '))).toBe(roundTrip(step('1. ')))
  })

  // A line of the paragraph with nothing on it.
  it.each([
    ['between two lines', 'a\n\nb', '1. a\n\n   b\n   - c\n2. n'],
    ['on the first line', '\nb', '1. \n   b\n   - c\n2. n'],
  ])('keeps the text under an empty line %s in its step', (_name, text, saved) => {
    const paragraph = (words: string) => ({ type: 'paragraph', content: [{ type: 'text', text: words }] })
    const item = (...content: JSONContent[]) => ({ type: 'listItem', content })
    const bullets = { type: 'bulletList', content: [item(paragraph('c'))] }
    const list = { type: 'orderedList', content: [item(paragraph(text), bullets), item(paragraph('n'))] }
    expect(tidy(markdown.serialize({ type: 'doc', content: [list] }))).toBe(saved)
    const [read, ...after] = markdown.parse(saved).content ?? []
    expect(read?.content?.length).toBe(2)
    expect(after).toEqual([])
  })

  it('reads the lines of text around a tag as one paragraph, with their marks', () => {
    const [list] = markdown.parse('1. **one**\n   <details> two\n   `three`\n2. n').content ?? []
    const blocks = list?.content?.[0]?.content
    expect(blocks?.map((block) => block.type)).toEqual(['paragraph'])
    expect(blocks?.[0]?.content?.map((node) => node.text).join('')).toBe('one\n<details> two\nthree')
    expect(blocks?.[0]?.content?.at(-1)?.marks).toEqual([{ type: 'code' }])
  })
})

/**
 * A number followed by another space than the plain one, as text pasted from Word, the web or a Japanese page has it. The
 * library reads those as a numbered list too, and the editor writes the list with a plain space.
 */
describe('RichEditor numbered items with a Unicode space after the number', () => {
  it.each([
    [
      'a non-breaking space',
      'The plan.\n\n1.\u00A0Open the app\n\nEnd',
      'The plan.\n\n1. Open the app\n\nEnd',
    ],
    ['a full-width space', '1.\u3000手順', '1. 手順'],
    ['a narrow non-breaking space', '1)\u202FOpen', '1. Open'],
    ['two such spaces', '1.\u00A0\u00A0Open', '1. \u00A0Open'],
    ['one in a list from 0', '0.\u00A0Open', '0. Open'],
    ['one in a list under a bullet', '- a\n  1.\u00A0b', '- a\n  1. b'],
    ['one in a list under a step', '1. Do\n\n   1.\u00A0x', '1. Do\n   1. x'],
    ['one in a quote', '> 1.\u00A0b', '> 1. b'],
    ['one with bullets under the step', '1.\u00A0a\n   - **b**\n   - c', '1. a\n   - **b**\n   - c'],
    ['one in each of two steps', '1.\u00A0a **b**\n2.\u00A0c', '1. a **b**\n2. c'],
    ['one on a line of text in a step', '1. a\n   2.\u00A0b\n2. c', '1. a\n   2.\u00A0b\n2. c'],
  ])('reads %s, and keeps the text save after save', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })
})

describe('RichEditor numbered items indented less than the first', () => {
  it.each([
    ['a list', 'x\n\n   1. a\n1. b\n2. c', 'x\n\n1. a\n\n1. b\n2. c'],
    [
      'a step, under a line with a non-breaking space after its number',
      '1. Do:\n   1. Open\n      1. x\n   2. Close\n2. n',
      '1. Do:\n   1. Open\n   1. x\n   \n   2. Close\n2. n',
    ],
  ])('are kept in %s', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
  })
})

describe('RichEditor quotes that end with a list only the editor reads', () => {
  it.each([
    ['a non-breaking space after the number', '> 1. a\nb', '> 1. a\n> b'],
    ['a letter for its number', '> a. one\nb', '> a. one\n> b'],
    ['a letter for its number, in a step', '1. x\n   > a. one\n   b', '1. x\n   > a. one\n   > b'],
  ])('reads the line under a list with %s', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })
})

/**
 * The library reads one or two letters and a full stop or a bracket as a list's marker, which the page does not. A step
 * is text from its first letter, and a word the library cannot write back as a marker is text anywhere.
 */
describe('RichEditor text that starts with a letter or a short word and a full stop', () => {
  const page = (md: string) => renderToStaticMarkup(createElement(Markdown, null, md))

  it.each([
    ['steps', 'Ask\n\n1. Dr. Smith signs it\n2. No. Do not ship it yet\n3. Go. Then wait\n4. a) first'],
    ['more steps', '1. St. Mary\n2. Mr. X\n3. Is. It\n4. OK. Go\n5. c. third\n6. Mix. it'],
    ['a step in a quote', '> 1. No. not yet'],
    ['a quote in a step', '1. > No. not yet\n   > a) first\n2. next'],
    ['a step under a bullet', '- step\n  1. No. Not yet'],
    ['a step under a step', '1. step\n   1. No. Not yet\n   2. Go. Then wait\n2. next'],
    ['a step with bullets under it', '1. No. Not yet\n   - **a**\n   - Dr. b\n2. next'],
    ['a line under the text of a step', '1. Ask\n   Dr. Smith\n2. next'],
    ['lettered lines under the text of a step', '1. Ask\n   a. one\n   b. two\n2. next'],
    ['lettered lines of a step out of order', '1. a. one\n   d. four\n2. next'],
    ['a later paragraph of a step', '1. Ask\n\n   No. Not yet\n2. next'],
    ['a paragraph', 'Ask\n\nNo. Not yet'],
  ])('keeps the word in %s, save after save', (_name, md) => {
    const saved = roundTrip(md)
    expect(saved).toBe(md)
    expect(page(saved)).toBe(page(md))
  })

  it.each([
    ['a line right under a step', '1. Ask\nNo. Not yet\n2. next', '1. Ask\n   No. Not yet\n2. next'],
    ['lettered lines right under a step', '1. a\na. b\nb. c\n2. d', '1. a\n   a. b\n   b. c\n2. d'],
    ['a line under an indented list', '- x\n\n 1. a\nNo. b', '- x\n\n1. a\n   No. b'],
    ['a line with a number, far under a step', '1. foo\n     2. bar', '1. foo\n   2. bar'],
    ['a paragraph after a list', '1. Ask\n\nNo. Not yet', '1. Ask\n\nNo. Not yet'],
    ['lettered lines that skip a letter', 'a. one\nb. two\nd. four', 'a. one\nb. two\n\nd. four'],
    ['a word after a line with letters', 'OK. Then\nNo. Not yet', 'OK. Then\n\nNo. Not yet'],
  ])('does not number %s as the next step', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('still reads a lettered list, and writes it with its letters', () => {
    const md = 'a. one\nb. two\n\nThen\n\nII. two\nIII. three'
    expect(markdown.parse(md).content?.map((node) => node.type)).toEqual([
      'orderedList',
      'paragraph',
      'orderedList',
    ])
    expect(roundTrip(md)).toBe(md)
  })
})

/**
 * A line under a step that is indented less than the step's text: it is not in the step, so it does not underline the
 * text above it as a heading.
 */
describe('RichEditor lines of dashes or equals signs right under a numbered list', () => {
  const page = (md: string) => renderToStaticMarkup(createElement(Markdown, null, md))

  it.each([
    [
      'a divider after one space',
      '1. Build it\n2. Ship it\n ---\nNotes',
      '1. Build it\n2. Ship it\n\n---\n\nNotes',
    ],
    ['a divider after two spaces', '1. a\n  ---\nNotes', '1. a\n\n---\n\nNotes'],
    ['a divider after three spaces, under step 10', '10. a\n   ---\nNotes', '10. a\n\n---\n\nNotes'],
    ['a divider of stars', '1. a\n ***\nNotes', '1. a\n\n---\n\nNotes'],
    ['a divider between steps', '1. a\n ---\n2. b', '1. a\n\n---\n\n2. b'],
    ['a divider under a step in a step', '1. a\n   1. b\n ---\n2. c', '1. a\n   1. b\n\n---\n\n2. c'],
    ['a divider under a later paragraph', '1. a\n\n   b\n ---\nc', '1. a\n\n   b\n\n---\n\nc'],
    ['a divider under a list in a quote', '> 1. a\n>  ---\n> b', '> 1. a\n>\n> ---\n>\n> b'],
    ['an empty bullet', '1. Build it\n2. Ship it\n-', '1. Build it\n2. Ship it\n\n-'],
    ['an empty bullet after a space', '1. a\n -\n2. b', '1. a\n\n-\n\n2. b'],
    ['equals signs', '1. Build it\n2. Ship it\n=====\nNotes', '1. Build it\n2. Ship it\n=====\nNotes'],
    ['equals signs after a space', '1. a\n ==\n   - b\n2. c', '1. a\n==\n   - b\n2. c'],
    ['equals signs under a second line', '1. a\nb\n===\nc', '1. a\nb\n===\nc'],
    ['equals signs under a step of a bullet', '- x\n  1. a\n  ===\n  b', '- x\n  1. a\n  ===\n  b'],
    ['two dashes', '1. a\n--\nb', '1. a\n--\nb'],
    ['equals signs under a bullet in a step', '1. - b\n===\nc', '1. - b\n   \\===\n   c'],
    ['equals signs under a quote in a step', '1. > b\n===', '1. > b\n   > \\==='],
  ])('keeps %s as the page shows it', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(page(saved)).toBe(page(md))
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['dashes', '1. a\n   ---\n2. b', '1. ## a\n2. b'],
    ['equals signs', '1. a\n   ===\n2. b', '1. # a\n2. b'],
  ])('still reads %s under the text of a step as its heading', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(page(saved)).toBe(page(md))
  })

  it('leaves such lines in the code of a step as they are', () => {
    const md = '1. a\n   ```yaml\n   a: 1\n ---\n ===\n   b: 2\n   ```\n2. b'
    expect(codeBlockTexts(md)).toEqual(['a: 1\n---\n===\nb: 2'])
  })

  it('writes a line of dashes or equals signs in a text so that it is no heading', () => {
    for (const md of ['a\n\\===\nb', 'a  \n\\---', '> a\n> \\=='] as const) {
      expect(roundTrip(md)).toBe(md)
    }
    expect(roundTrip('a\n`===`')).toBe('a\n`===`')
  })
})

/** Inline code that is also struck out, bold, italic or a link: those marks go around the code, never inside it. */
describe('RichEditor code with other marks', () => {
  /** What the editor saves for `md` once `edit` ran on it, with the plugins it has in a page. */
  function edited(md: string, edit: (tr: Transaction, code: number) => Transaction): string {
    const editor = new Editor({ element: null, extensions, content: md, contentType: 'markdown' })
    try {
      const state = editor.state.reconfigure({ plugins: editor.extensionManager.plugins })
      let code = -1
      state.doc.descendants((node, pos) => {
        if (code < 0 && node.marks.some((mark) => mark.type.name === 'code')) code = pos
      })
      const { doc } = state.apply(edit(state.tr, code))
      doc.check()
      return tidy(markdown.serialize(doc.toJSON()))
    } finally {
      editor.destroy()
    }
  }

  it.each([
    'Never run ~~`npm start`~~ now.',
    'Always run **`npm test`** now.',
    'Maybe run *`npm test`* now.',
    'Never run **~~`npm start`~~** now.',
    'Read [`npm test`](https://example.com) now.',
    'Read [~~`npm test`~~](https://example.com) now.',
    'Drop ~~the `npm start` step~~ and **the `x` one** now.',
    '~~`a`~~ `b` **`c`** now.',
    '~~``a`b``~~ now.',
    '## Never ~~`npm start`~~ now.',
    '`a`**`b`**`c` now.',
    'Use &lt;b&gt;**`<b>`** and ~~`https://x.example/a_b`~~ now.',
  ])('keeps %s when a word is typed on its line and when it is not', (md) => {
    expect(roundTrip(md)).toBe(md)
    expect(edited(md, (tr) => tr.insertText('x', tr.doc.content.size - 1))).toBe(`${md}x`)
  })

  it.each([
    ['in a paragraph', '`npm run test`', '`npm` **`run`** `test`'],
    ['in a heading', '## `npm run test`', '## `npm` **`run`** `test`'],
    ['in struck out code', '~~`npm run test`~~', '~~`npm` **`run`** `test`~~'],
  ])('writes bold on a part of code around that part: %s', (_name, md, expected) => {
    const saved = edited(md, (tr, code) => tr.addMark(code + 4, code + 7, schema.marks.bold.create()))
    expect(saved).toBe(expected)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('takes a paste into code as it is, in one piece of code', () => {
    const paste = (md: string, text: string) =>
      edited(md, (tr, code) => tr.insertText(text, code + 3).setMeta('uiEvent', 'paste'))
    const text = ' _a_ *b* **c** ~~d~~ https://x.example/a_b '
    expect(paste('Run `npm test` now', text)).toBe(`Run \`npm${text} test\` now`)
  })

  it('takes a paste into struck out code as it is, and keeps the strike', () => {
    const paste = (tr: Transaction, code: number) =>
      tr.insertText(' _a_ *b*', code + 3).setMeta('uiEvent', 'paste')
    expect(edited('Run ~~`npm test`~~ now', paste)).toBe('Run ~~`npm _a_ *b* test`~~ now')
  })

  it('reads the marks of a paste beside code', () => {
    const paste = (tr: Transaction) => tr.insertText('*a* and ~~b~~ ', 1).setMeta('uiEvent', 'paste')
    expect(edited('then `npm _x_`', paste)).toBe('*a* and ~~b~~ then `npm _x_`')
  })
})

/** A footnote: its reference in the text and its note, both kept as they are written. */
describe('RichEditor numbered items whose text is a marker or an address line', () => {
  const step = (...text: string[]) => lines('Totals', '', `1. ${text.join('\n   ')}`, '2. next', '', 'End')

  it.each([
    ['a number', step('10.')],
    ['a number and a bracket', step('5)')],
    ['two numbers', step('10. 11.')],
    ['a number after a number', step('10.', '20.')],
    ['a number with a bullet under it', step('10.', '- a')],
    ['a number under a line of text', step('a', '10.')],
    ['a number in a bullet', step('- 10.')],
    ['a number in a quote', step('> 10.')],
    ['a plus', step('+')],
    ['a hash', step('#')],
    ['two hashes', step('##')],
    ['a hash in a bullet', step('- #')],
    ['a hash in a quote', step('> #')],
    ['a hash with a bullet under it', step('#', '- a')],
    ['a number in a list under a bullet', lines('- k', '  1. 10.', '  2. next', '', 'End')],
    ['a hash in a list under a bullet', lines('- k', '  1. #', '  2. next', '', 'End')],
  ])('keeps %s as written', (_name, md) => {
    expect(roundTrip(md)).toBe(md)
  })

  it.each([
    [
      'a step',
      step('[staging]: https://x.io/app'),
      step('\\[staging\\]: [https://x.io/app](https://x.io/app)'),
    ],
    ['a bullet in a step', step('- [s]: https://x.io'), step('- \\[s\\]: [https://x.io](https://x.io)')],
    ['a quote in a step', step('> [s]: https://x.io'), step('> \\[s\\]: [https://x.io](https://x.io)')],
    ['a step with text under it', step('[s]: x', '- a'), step('\\[s\\]: x', '- a')],
    ['a later paragraph of a step', step('a\n', '[s]: x'), step('a\n', '\\[s\\]: x')],
    [
      'two steps with one label',
      step('[s]: x\n2. [s]: y'),
      lines('Totals', '', '1. \\[s\\]: x', '2. \\[s\\]: y', '3. next', '', 'End'),
    ],
    ['a step, with a > alone', step('>'), step('&gt;')],
    ['a step, with a * alone', step('*'), step('\\*')],
  ])('keeps the text of %s, save after save', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('does not turn an empty quote or bullet under the text of a step into the text of its marker', () => {
    expect(roundTrip(step('a', '>'))).not.toContain('&gt;')
    expect(roundTrip(step('a\n', '+'))).not.toContain('+')
  })

  it('reads a label in another step as a link to its address, as the page shows it', () => {
    expect(roundTrip('1. [s]: https://x.io\n2. open [s]')).toBe(
      '1. \\[s\\]: [https://x.io](https://x.io)\n2. open [s](https://x.io)',
    )
  })
})

describe('RichEditor footnotes', () => {
  it.each([
    ['a note of some words', 'It is fast[^1].\n\n[^1]: Measured on a laptop.\n\nThen'],
    ['a note of one word', 'It is fast[^1].\n\n[^1]: note\n\nThen'],
    ['a note that is an address', 'See[^src].\n\n[^src]: https://example.com/a_b'],
    [
      'a note with markdown in it',
      'A[^long-note].\n\n[^long-note]: See **the** `pnpm test` [run](https://x.io).',
    ],
    [
      'a note of two paragraphs and code',
      'A[^1].\n\n[^1]: First.\n\n    Second.\n\n    ```\n    a\n\n\n    b\n    ```\n\nThen',
    ],
    ['a note wrapped on the next line', 'A[^1].\n\n[^1]: Measured on\na laptop.\n\nThen'],
    ['two references side by side', 'A[^1][^2].\n\n[^1]: one\n\n[^2]: two'],
    ['a reference in bold text', 'A **fast[^1] one** here.\n\n[^1]: note'],
    [
      'a reference in a heading, a list and a quote',
      '## Fast[^1]\n\n- a[^1]\n\n- [ ] b[^1]\n\n> c[^1]\n\n[^1]: note',
    ],
    ['a note under a list item and in a quote', '- a[^1]\n\n  [^1]: one\n- b\n\n> c[^2]\n>\n> [^2]: two'],
    ['a reference before a word in brackets', 'A[^1](see below) and [^1] (b).\n\n[^1]: note'],
  ])('keeps %s', (_name, md) => {
    expect(roundTrip(md)).toBe(md)
  })

  it('keeps notes right under each other, and one right under its text, as notes', () => {
    const saved = 'A[^1] b[^2].\n\n[^1]: one\n\n[^2]: two\n\n- then'
    expect(roundTrip('A[^1] b[^2].\n[^1]: one\n[^2]: two\n- then')).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('keeps the footnote when the text around it is edited or listed', () => {
    const editor = new Editor({
      element: null,
      extensions,
      content: 'It is fast[^1].\n\n[^1]: Measured on a *laptop*.',
      contentType: 'markdown',
    })
    const typeAtEnd = (text: string) =>
      editor.view.dispatch(editor.state.tr.insertText(text, editor.state.doc.content.size - 1))
    typeAtEnd(' And [not] a desk.')
    expect(tidy(editor.getMarkdown())).toBe(
      'It is fast[^1].\n\n[^1]: Measured on a *laptop*. And \\[not\\] a desk.',
    )
    editor.commands.selectAll()
    toggleBlock(editor, 'bulletList')
    expect(tidy(editor.getMarkdown())).toBe(
      '- It is fast[^1].\n- [^1]: Measured on a *laptop*. And \\[not\\] a desk.',
    )
    editor.destroy()
  })

  it('leaves brackets that are no footnote, links and code as they were', () => {
    for (const md of [
      'A \\[^1\\] in brackets.',
      'A [^1](https://example.com) link.',
      'Code `[^1]` stays.',
      '```\n[^1]: note\n```',
    ])
      expect(roundTrip(md)).toBe(md)
    const [first] = markdown.parse('A [^1](https://example.com) link.').content ?? []
    expect(first?.content?.[1]?.marks?.[0]?.type).toBe('link')
  })
})

/**
 * A code block that holds fence lines of its own: a sample inside a longer fence, or inside a tilde fence. It is saved
 * with a fence longer than any run of backticks in it, so it reads back as one block.
 */
describe('RichEditor code blocks that hold fence lines', () => {
  const sample = '# Report\n```json\n{"ok": true}\n```\nDone by me.'
  it.each([
    [
      'four backticks around three',
      '````md\n# Report\n```json\n{"ok": true}\n```\nDone by me.\n````\n\nThen close the ticket.',
      '````md\n# Report\n```json\n{"ok": true}\n```\nDone by me.\n````\n\nThen close the ticket.',
    ],
    [
      'tildes around backticks',
      '~~~md\n# Report\n```json\n{"ok": true}\n```\nDone by me.\n~~~\n\nThen close the ticket.',
      '````md\n# Report\n```json\n{"ok": true}\n```\nDone by me.\n````\n\nThen close the ticket.',
    ],
    [
      'a plain block',
      '```sh\npnpm test\n```\n\nThen close the ticket.',
      '```sh\npnpm test\n```\n\nThen close the ticket.',
    ],
  ])('keeps the code block with %s as one block', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
    const [block, after] = markdown.parse(saved).content ?? []
    expect(block?.type).toBe('codeBlock')
    expect(after?.content?.[0]?.text).toBe('Then close the ticket.')
  })

  it('keeps a sample with fence lines as one block inside a list item', () => {
    const md = '- Sample:\n\n  ````md\n  # Report\n  ```json\n  x\n  ```\n  ````\n- Then.'
    expect(codeBlockTexts(md)).toEqual(['# Report\n```json\nx\n```'])
    const once = roundTrip(md)
    expect(codeBlockTexts(once)).toEqual(['# Report\n```json\nx\n```'])
    expect(roundTrip(once)).toBe(once)
  })

  it.each([
    ['two fences named in code on one line', 'Start with ` ```sh ` and end with ` ``` `.\n\n'],
    ['two bare fences named in code on one line', 'Write ` ``` ` then ` ``` ` around it.\n\n'],
    ['a fence in code that ends its line', 'End it with ` ``` `\n\n'],
    ['a longer fence in code that ends its line', 'Name them: ```a``b`c```\n\n'],
    ['a line of code that starts with a fence', '```a``b`c``` is code.\n\n'],
  ])('keeps the blank lines of a block after %s', (_name, text) => {
    const code = '```\nimport a\n\n\ndef f():\n    pass\n```'
    expect(roundTrip(text + code)).toBe(text + code)
    const inStep = text + '1. Run:\n   ' + code.replace(/\n(?=.)/g, '\n   ')
    expect(codeBlockTexts(roundTrip(inStep))).toEqual(['import a\n\n\ndef f():\n    pass'])
  })

  it('keeps the words of a sample inside a longer fence', () => {
    const [block] = markdown.parse(roundTrip('````md\n' + sample + '\n````')).content ?? []
    expect(block?.content?.[0]?.text).toBe(sample)
  })

  it.each([
    [
      'a code block in a quote, then one with no language',
      '> ```sh\n> pnpm dev\n> ```\n\nPut this in the file:\n\n```\nimport a\n\n\ndef f():\n    pass\n```',
      '> ```sh\n> pnpm dev\n> ```\n\nPut this in the file:\n\n```\nimport a\n\n\ndef f():\n    pass\n```',
    ],
    [
      'a tilde block in a quote, then one with no language',
      '> ~~~sh\n> pnpm dev\n> ~~~\n\n```\na\n\n\nb\n```',
      '> ```sh\n> pnpm dev\n> ```\n\n```\na\n\n\nb\n```',
    ],
    [
      'a list in a quote with a code block in it, then code with a bare dash',
      '> - Run:\n>   ```sh\n>   pnpm test\n>   ```\n\n```\n- \n\n\nx\n```',
      '> - Run:\n>   ```sh\n>   pnpm test\n>   ```\n\n```\n- \n\n\nx\n```',
    ],
  ])('keeps the code after a code block in a quote as written: %s', (_name, md, saved) => {
    expect(roundTrip(md)).toBe(saved)
    expect(roundTrip(saved)).toBe(saved)
    expect(codeBlockTexts(md).length).toBe(2)
  })
})

/**
 * Two plus signs are text: C++ and i++ keep their spaces, and `++word++` is not an underline the page cannot show. The
 * editor has no underline.
 */
describe('RichEditor plus signs in text', () => {
  it.each([
    ['C++ and C++20', 'Port the C++ and C++20 parts.'],
    ['i++ and j++', 'Use i++ or j++ in loops'],
    ['marked with plus signs', 'Start ++important++ to read'],
  ])('keeps the text of %s as written, and reads it as plain text', (_name, md) => {
    expect(roundTrip(md)).toBe(md)
    expect(roundTrip(roundTrip(md))).toBe(md)
    const [paragraph] = markdown.parse(md).content ?? []
    expect(paragraph?.content?.map((n) => n.marks)).toEqual([undefined])
  })

  it('has no underline in the editor', () => {
    expect(Object.keys(schema.marks)).not.toContain('underline')
  })
})

/**
 * A divider in a list item after text: written with a blank line in front, so the text is not read as a heading.
 */
describe('RichEditor dividers in list items', () => {
  it('keeps a divider under the text of a list item a divider, not a heading', () => {
    const md = '- one\n\n  ---\n\n  two'
    const kinds = (source: string) =>
      markdown.parse(source).content?.[0]?.content?.[0]?.content?.map((n) => n.type)
    expect(kinds(md)).toEqual(['paragraph', 'horizontalRule', 'paragraph'])
    const once = roundTrip(md)
    expect(kinds(once)).toEqual(['paragraph', 'horizontalRule', 'paragraph'])
    expect(roundTrip(once)).toBe(once)
  })

  it.each([
    ['at the top level', 'one\n\n---\n\ntwo', ['paragraph', 'horizontalRule', 'paragraph']],
    ['in a numbered item', '1. one\n\n   ---\n\n   two', ['paragraph', 'horizontalRule', 'paragraph']],
    ['in a checklist item', '- [ ] one\n\n  ---\n\n  two', ['paragraph', 'horizontalRule', 'paragraph']],
  ])('keeps a divider %s between its texts', (_name, md, kinds) => {
    const block = (source: string) => {
      const [first] = markdown.parse(source).content ?? []
      return first?.type === 'paragraph' ? markdown.parse(source).content : first?.content?.[0]?.content
    }
    expect(block(md)?.map((n) => n.type)).toEqual(kinds)
    const once = roundTrip(md)
    expect(block(once)?.map((n) => n.type)).toEqual(kinds)
    expect(roundTrip(once)).toBe(once)
  })

  it('keeps a divider in a quote between its texts', () => {
    const md = '> one\n>\n> ---\n>\n> two'
    const kinds = (source: string) => markdown.parse(source).content?.[0]?.content?.map((n) => n.type)
    expect(kinds(md)).toEqual(['paragraph', 'horizontalRule', 'paragraph'])
    const once = roundTrip(md)
    expect(kinds(once)).toEqual(['paragraph', 'horizontalRule', 'paragraph'])
    expect(roundTrip(once)).toBe(once)
  })
})

/**
 * Numbered steps that start with a checkbox: the page shows the checkbox, so the brackets are written as they were.
 */
describe('RichEditor numbered items that start with a checkbox', () => {
  it('saves the checkboxes of numbered steps as written, and keeps them on each save', () => {
    const md = '1. [ ] build\n2. [x] test\n\nEnd.'
    expect(roundTrip(md)).toBe(md)
    expect(roundTrip(roundTrip(md))).toBe(md)
  })

  it('keeps the checkboxes of steps numbered from ten as written', () => {
    const md = '10. [ ] build\n11. [x] test'
    expect(roundTrip(md)).toBe(md)
  })
})

/**
 * A numbered list that starts at 0: its steps keep 0 and 1, so a sentence that names a step points at the right one.
 */
describe('RichEditor numbered lists that start at 0', () => {
  it.each([
    [
      'from 0',
      '0. Back up\n1. Migrate\n\nIf step 1 fails, redo step 0.',
      '0. Back up\n1. Migrate\n\nIf step 1 fails, redo step 0.',
    ],
    ['from 3 (control)', '3. Back up\n4. Migrate\n\nEnd.', '3. Back up\n4. Migrate\n\nEnd.'],
    [
      'from 0 inside a bullet',
      '- Steps:\n  0. Back up\n  1. Migrate\n- Then.',
      '- Steps:\n  \n  0. Back up\n  1. Migrate\n- Then.',
    ],
  ])('keeps the numbers of a list %s on each save', (_name, md, saved) => {
    const once = roundTrip(md)
    expect(once).toBe(saved)
    expect(roundTrip(once)).toBe(once)
  })
})

/**
 * A paragraph after a numbered list in a bullet item, starting with a space: the space is written as an entity, and
 * the reader must read the entity back as the space (not as the literal text).
 */
describe('RichEditor markdown after a numbered list in a bullet item', () => {
  it('keeps the leading space of the paragraph after the list', () => {
    const md = '- x\n  1. a\n\n  &#32;y'
    expect(roundTrip(md)).toBe(md)
    const parsed = markdown.parse(md)
    const item = parsed.content?.[0]?.content?.[0]
    const paragraph = item?.content?.[2]
    expect(paragraph?.content?.[0]?.text).toBe(' y')
  })

  it('reads the ampersand and underscore of that paragraph as written, and keeps them on each save', () => {
    const md = '- x\n  1. a\n\n  R&amp;D snake\\_case'
    expect(roundTrip(md)).toBe(md)
  })

  it('keeps a typed entity in that paragraph as text', () => {
    const md = '- x\n  1. a\n\n  &amp;#32;y'
    expect(roundTrip(md)).toBe(md)
  })

  it('keeps two quotes in a list item apart', () => {
    const md = '- x\n  > a\n  \n  > b'
    expect(roundTrip(md)).toBe(md)
  })
})

/**
 * The numbered list under a bullet (or a quote, or a deeper bullet): its first step is read with its inline markup, as
 * every other step is, so the text is kept and does not grow escapes on each save.
 */
describe('RichEditor inline markup in the first step of a numbered list under a bullet', () => {
  it.each([
    ['code and bold in the steps', '- Setup\n  1. Run `pnpm install`\n  2. Then **restart**\n- Next'],
    [
      'bold and an ampersand in the first step',
      '- Steps:\n  1. **First** do A &amp; B\n  2. **Second** do C',
    ],
    ['bold in a quote', '> - a\n>   1. **b** c'],
    ['bold at the third level', '- a\n  - x\n    1. **b** c'],
  ])('keeps %s as written, save after save', (_name, md) => {
    const once = roundTrip(md)
    expect(once).toBe(md)
    let saved = once
    for (let i = 0; i < 3; i++) saved = roundTrip(saved)
    expect(saved).toBe(once)
  })

  it.each([
    ['a link', '- Steps:\n  1. Open [the page](https://e.com)\n  2. Then stop.'],
    ['a picture', '- Steps:\n  1. ![p](/api/uploads/3)\n  2. Then stop.'],
  ])('keeps %s in the first step as written, save after save', (_name, md) => {
    const once = roundTrip(md)
    expect(once).toBe(md)
    expect(roundTrip(once)).toBe(once)
  })

  it('reads the first step of the list as a paragraph with its code mark', () => {
    const md = '- Setup\n  1. Run `pnpm install`\n  2. Then **restart**\n- Next'
    const numbered = markdown.parse(md).content?.[0]?.content?.[0]?.content?.[1]
    const first = numbered?.content?.[0]?.content?.[0]
    expect(first?.type).toBe('paragraph')
    expect(first?.content?.some((node) => node.marks?.some((mark) => mark.type === 'code'))).toBe(true)
  })
})

/** The editor with `md` loaded, the «» markers taken out, and the text between them selected. */
function setup(md: string): Editor {
  const editor = new Editor({ extensions, content: md, contentType: 'markdown' })
  let from = -1
  let to = -1
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true
    for (let i = 0; i < node.text.length; i++) {
      if (node.text[i] === '«') from = pos + i
      if (node.text[i] === '»') to = pos + i
    }
    return true
  })
  editor.view.dispatch(editor.state.tr.delete(to, to + 1).delete(from, from + 1))
  editor.commands.setTextSelection({ from, to: to - 1 })
  return editor
}

describe('RichEditor block styles on the selected text', () => {
  it.each(CASES)('%s', (_name, md, style, expected, reload) => {
    const editor = setup(md)
    try {
      toggleBlock(editor, style)
      const out = tidy(editor.getMarkdown())
      expect(out).toBe(expected)
      // The saved markdown reads back to itself: what the editor shows is what a reload shows.
      if (reload) expect(roundTrip(out)).toBe(out)
    } finally {
      editor.destroy()
    }
  })
})

/**
 * A selection of empty lines only (no character, no break): the editor's whole-block toggle takes the lines, as it does
 * for a caret. The document is `a`, two empty paragraphs, `b`, and the selection covers the two empty ones.
 */
const EMPTY_LINE_CASES: [name: string, style: BlockStyle, expected: string, reload?: true][] = [
  ['two empty lines | heading', 'heading', 'a\n\nb', true],
  // Saved as two items of one list, which reloads as two lists: the editor's own toggle does the same (not a selection case).
  ['two empty lines | bulletList', 'bulletList', 'a\n\n-\n-\n\nb'],
  ['two empty lines | bulletList reads back', 'bulletList', 'a\n\n-\n-\n\nb', true],
  ['two empty lines | quote', 'quote', 'a\n\n>\n>\n> &nbsp;\n\nb', true],
]

/** The document of `EMPTY_LINE_CASES`, with the two empty paragraphs selected (positions 4 to 6). */
function setupEmptyLines(): Editor {
  const editor = new Editor({
    extensions,
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
        { type: 'paragraph' },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
      ],
    },
  })
  editor.commands.setTextSelection({ from: 4, to: 6 })
  return editor
}

describe('RichEditor block styles on a selection of empty lines', () => {
  it.each(EMPTY_LINE_CASES)('%s', (_name, style, expected, reload) => {
    const editor = setupEmptyLines()
    try {
      toggleBlock(editor, style)
      const out = tidy(editor.getMarkdown())
      expect(out).toBe(expected)
      if (reload) expect(roundTrip(out)).toBe(out)
    } finally {
      editor.destroy()
    }
  })
})

describe('RichEditor long words', () => {
  it('writes a long word with many addresses without a wait', () => {
    const paths = Array.from({ length: 800 }, (_, i) => `node_modules/.pnpm/pkg${i}@1.2.${i}`).join(':')
    const mails = Array.from({ length: 800 }, (_, i) => `user${i}@x.example`).join(',')
    const start = performance.now()
    for (const text of [paths, mails])
      tidy(
        markdown.serialize({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        }),
      )
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('RichEditor names with an @', () => {
  const typed = (text: string) =>
    tidy(
      markdown.serialize({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      }),
    )

  it.each(['Update to vite@7.1.2 now', 'Use actions/checkout@v4.2.1 here', 'Add @types/node@22.1.0'])(
    'keeps %s as the text the page shows, typed and read',
    (text) => {
      expect(typed(text)).toBe(text)
      expect(roundTrip(text)).toBe(text)
    },
  )

  it('links no user of an address with another scheme, and still links an e-mail address', () => {
    expect(typed('Clone ssh://git@host.example/a.git now')).toBe('Clone ssh://git@host.example/a.git now')
    expect(typed('Ask me@x.example.')).toBe('Ask [me@x.example](mailto:me@x.example).')
  })
})
