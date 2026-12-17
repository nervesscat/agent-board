import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: () => {} } }) }))
vi.mock('#/lib/project', () => ({ useProjectAgents: () => [] }))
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
