import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProjectAgent } from '#/lib/api'
import { excerptMarkdown } from '#/lib/markdownExcerpt'
import { plainText } from '#/lib/markdownPlain'

const project = vi.hoisted(() => ({ agents: [] as unknown[] }))
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: () => {} } }) }))
vi.mock('#/lib/project', () => ({ useProjectAgents: () => project.agents }))
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) }
})

import { Markdown } from './Markdown'

const html = (children: string, props: { inline?: boolean; links?: 'anchors' | 'text' } = {}) =>
  renderToStaticMarkup(createElement(Markdown, { ...props, children }))
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()

describe('a fold (<details>) in a text', () => {
  const list = '<details><summary>The <b>log</b></summary>\n\n- one\n- `two`\n\n</details>'

  it('is drawn as a fold with its title and the blocks it holds, closed unless it says open', () => {
    const out = html(`${list}\n\nAfter.`)
    expect(out).toMatch(/<details class="[^"]*">\s*<summary[^>]*>.*The log.*<\/summary>\s*<ul>/s)
    expect(out).toContain('<code>two</code>')
    expect(out).not.toContain('&lt;')
    expect(html(list.replace('<details>', '<details open>'))).toContain('<details open')
  })

  it('reads folds that touch each other or their words, and one in another', () => {
    const two = html(
      '<details>\n<summary>A</summary>\n**a**\n</details>\n<details><summary>B</summary>\n\nb\n\n</details>',
    )
    expect(two.match(/<details/g)).toHaveLength(2)
    expect(two).toContain('<strong>a</strong>')
    const nested = html(`<details><summary>Out</summary>\n\n${list}\n\n</details>`)
    expect(nested).toMatch(/<details.*Out.*<details.*The log.*<\/details>.*<\/details>/s)
  })

  it('stays as written when it is not whole, or is code', () => {
    expect(html('<details><summary>Log</summary>\n\nline')).toContain('&lt;details&gt;')
    expect(html('<details>\n\nline\n\n</details>')).toContain('&lt;details&gt;')
    expect(html('line\n\n</details>')).toContain('&lt;/details&gt;')
    expect(html('`<details>`')).toContain('<code>&lt;details&gt;</code>')
  })

  it('reads the same in one line, with no tags in it', () => {
    const inline = html(list, { inline: true })
    expect(inline).not.toContain('<details')
    expect(text(inline)).toBe('The log one two')
    expect(plainText(list)).toBe('The log one two')
    expect(excerptMarkdown(list)).toBe('The log')
  })
})

describe("GitHub's marked quotes", () => {
  it('open with the word in bold, here and in one line', () => {
    const quote = '> [!WARNING]\n> This deletes **all**.'
    expect(text(html(quote))).toBe('Warning: This deletes all.')
    expect(html(quote)).toContain('<strong>Warning:</strong>')
    expect(plainText(quote)).toBe('Warning: This deletes all.')
    expect(text(html('> [!WARNING] not a mark'))).toBe('[!WARNING] not a mark')
    expect(text(html('> [!NOTE]\n>\n> A paragraph of its own.'))).toBe('Note: A paragraph of its own.')
  })
})

describe('Markdown in a table cell', () => {
  it('draws a <br> as a line break, and shows any other tag, and a <br> outside a table, as written', () => {
    const table = html('| a |\n| - |\n| first<br>**second<BR />third** `<br>` <b>x</b> |')
    expect(table).toContain('first<br/>')
    expect(table).toContain('second<br/>')
    expect(table).toContain('<code>&lt;br&gt;</code> &lt;b&gt;x&lt;/b&gt;')
    expect(html('Replace <br> here')).toContain('Replace &lt;br&gt; here')
  })
})

describe('inline Markdown', () => {
  it('renders bold, a link, emphasis and inline code without raw marks', () => {
    const out = html('**bold** and [docs](https://example.com) and *em* and `code`', { inline: true })
    expect(out).toContain('data-md-inline')
    expect(out).toContain('<strong>bold</strong>')
    expect(out).toContain('href="https://example.com"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('<em>em</em>')
    expect(out).toContain('<code')
    const shown = text(out)
    expect(shown).toContain('bold and docs and em and code')
    expect(shown).not.toContain('**')
    expect(shown).not.toContain('](')
    expect(shown).not.toContain('`')
  })

  it('opens a page of the board in this tab, and any other address in a new one', () => {
    expect(html('[the ticket](/projects/1/features/2)')).not.toContain('target=')
    expect(html('[the file](/api/uploads/2)')).toContain('target="_blank"')
    expect(html('[elsewhere](https://example.com/projects/1)')).toContain('target="_blank"')
  })

  it('keeps paragraphs, headings and lists inline with spaces between their words', () => {
    const out = html('# Title\n\nFirst para\n\n- one\n- two', { inline: true })
    expect(out).not.toContain('<p>')
    expect(out).not.toContain('<div')
    expect(out).not.toContain('<h1')
    expect(out).not.toContain('<ul')
    expect(text(out)).toContain('Title First para')
    expect(text(out)).toContain('one')
    expect(text(out)).toContain('two')
  })

  it('keeps escaped marks literal in the words', () => {
    const out = html('Use \\*\\*kwargs\\*\\* here', { inline: true })
    expect(text(out)).toBe('Use **kwargs** here')
    expect(out).not.toContain('<strong>')
  })

  it('keeps a link’s words as text when it sits inside a link or a button', () => {
    const out = html('see [the docs](https://example.com) now', { inline: true, links: 'text' })
    expect(out).not.toContain('<a')
    expect(text(out)).toBe('see the docs now')
  })

  it('renders block mode inside the prose wrapper', () => {
    const out = html('**bold**')
    expect(out).toContain('prose')
    expect(out).toContain('<strong>bold</strong>')
  })
})

describe('footnotes', () => {
  it('give each block its own ids, so a footnote link lands on the note of its own block', () => {
    const out = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(Markdown, { children: 'First[^1]\n\n[^1]: note of the first' }),
        createElement(Markdown, { children: 'Second[^1]\n\n[^1]: note of the second' }),
      ),
    )
    // The parser's own label above the notes (`footnote-label`) is one fixed id with the same text in every
    // block; a link to a note never lands on it, so it is left out.
    const ids = [...out.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!).filter((id) => id !== 'footnote-label')
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
    const hrefs = [...out.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!)
    for (const href of hrefs) expect(ids).toContain(href)
  })

  it('keep the same ids wherever the block is drawn, so an address to a note still works after a reload', () => {
    const note = 'A claim[^1]\n\n[^1]: The note.'
    const footnoteIds = (markup: string) => [...markup.matchAll(/ id="([^"]*-fn[^"]*)"/g)].map((m) => m[1])
    const alone = html(note)
    // The same block after another element: React's useId gives it a different id in that place on the page.
    const after = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement('p', null, 'before'),
        createElement(Markdown, { children: note }),
      ),
    )
    expect(footnoteIds(alone).length).toBeGreaterThan(0)
    expect(footnoteIds(after)).toEqual(footnoteIds(alone))
    const noteHref = /href="#([^"]*-fn-1)"/.exec(after)?.[1]
    expect(noteHref).toBeDefined()
    expect(footnoteIds(after)).toContain(noteHref)
    expect(noteHref).toBe(/href="#([^"]*-fn-1)"/.exec(alone)?.[1])
  })
})

describe('agent mentions', () => {
  const chip = 'bg-muted px-1'
  const playwright = { name: 'playwright', avatarUrl: null } as unknown as ProjectAgent
  afterEach(() => {
    project.agents = []
  })

  it('links a mention of a project agent in plain text', () => {
    project.agents = [playwright]
    const out = html('Ask @playwright about it.')
    expect(out).toContain(chip)
    expect(text(out)).toContain('@playwright about it.')
  })

  it('leaves an agent name inside a web address alone, so the address works', () => {
    project.agents = [playwright]
    const out = html('See https://www.npmjs.com/package/@playwright/test for the API.')
    expect(out).not.toContain(chip)
    expect(out).toContain('href="https://www.npmjs.com/package/@playwright/test"')
    expect(text(out)).toBe('See https://www.npmjs.com/package/@playwright/test for the API.')
  })

  it('leaves an agent name in a link’s words alone, so the link shows as a link', () => {
    project.agents = [playwright]
    const out = html('[The @playwright docs](https://playwright.dev) are here.')
    expect(out).not.toContain(chip)
    expect(out).toContain('href="https://playwright.dev"')
    expect(text(out)).toBe('The @playwright docs are here.')
  })

  it('leaves an agent name in code alone, whatever kind of block holds it', () => {
    project.agents = [playwright]
    const blocks = [
      '~~~sh\npnpm add -D @playwright/test\n~~~',
      '````md\n```\n@playwright\n```\n````',
      'Install it:\n\n    pnpm add -D @playwright/test',
      'Run `pnpm add -D @playwright/test` now.',
    ]
    for (const md of blocks) {
      const out = html(md)
      expect(out, md).not.toContain(chip)
      expect(text(out), md).toContain('@playwright')
      expect(text(out), md).not.toContain('[@')
    }
  })

  it('leaves an agent name in a reference link, its definition or a picture address alone', () => {
    project.agents = [playwright]
    const docs = html('[the docs][pw]\n\n[pw]: https://www.npmjs.com/package/@playwright/test')
    expect(docs).not.toContain(chip)
    expect(docs).toContain('href="https://www.npmjs.com/package/@playwright/test"')
    expect(text(docs)).toBe('the docs')
    const words = html('[The @playwright docs][pw]\n\n[pw]: https://playwright.dev')
    expect(words).not.toContain(chip)
    expect(words).toContain('href="https://playwright.dev"')
    expect(text(words)).toBe('The @playwright docs')
    const picture = html('![shot](https://x.dev/@playwright/a.png)')
    expect(picture).not.toContain(chip)
    expect(picture).toContain('src="https://x.dev/@playwright/a.png"')
  })

  it('still links a mention next to code and a link', () => {
    project.agents = [playwright]
    const out = html('`pnpm` and [docs](https://example.com) for @playwright')
    expect(out).toContain(chip)
    expect(text(out)).toContain('pnpm and docs for')
    expect(text(out)).toContain('@playwright')
    expect(out).toContain('href="https://example.com"')
  })
})
