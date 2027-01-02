import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { InfoTip, acceptsOpenChange } from './InfoTip'

const markup = (props: { label: string; text: string }) => renderToStaticMarkup(createElement(InfoTip, props))

describe('the info icon, as the page holds it', () => {
  it('is a native button named by its label, so it takes the focus and the keyboard', () => {
    const html = markup({ label: 'About Stall threshold', text: 'Two clocks decide how a ticket reads.' })
    expect(html).toMatch(/<button[^>]* type="button"/)
    expect(html).toContain('aria-label="About Stall threshold"')
    expect(html).not.toContain('tabindex="-1"')
    expect(html).not.toContain('title=')
  })

  it('points aria-describedby at a visually hidden copy of the text, so a screen reader reads it on focus', () => {
    const html = markup({ label: 'About Stall threshold', text: 'Two clocks decide how a ticket reads.' })
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1]
    expect(describedBy).toBeTruthy()
    expect(html).toContain(
      `<span id="${describedBy}" aria-hidden="true" inert="" class="sr-only">Two clocks decide how a ticket reads.</span>`,
    )
  })

  it('keeps the touch target at 44 px around a 24 px icon, with a visible focus ring', () => {
    const html = markup({ label: 'About x', text: 'y' })
    expect(html).toContain('before:-inset-2.5')
    expect(html).toContain('focus-visible:ring-2 focus-visible:ring-ring')
  })

  it('gives every instance its own describedby id, so two icons on one page never share a text', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(InfoTip, { label: 'About a', text: 'First.' }),
        createElement(InfoTip, { label: 'About b', text: 'Second.' }),
      ),
    )
    const ids = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1])
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })
})

describe('an icon with no text', () => {
  it('has no tooltip at all for text that is absent or blank, whatever the blank is made of', () => {
    for (const text of [
      '',
      ' ',
      '   ',
      '\n',
      '\u200B',
      '\u200B\u200C\u2060',
      '\u2800',
      '\u00AD',
      undefined,
      null,
      false,
      true,
    ]) {
      const html = renderToStaticMarkup(createElement(InfoTip, { label: 'About x', text: text as string }))
      expect(html, JSON.stringify(text)).not.toContain('data-tip=')
    }
  })
  it('keeps the tooltip for text that shows, including a single character', () => {
    for (const text of ['0', 'a', ' a ']) {
      const html = renderToStaticMarkup(createElement(InfoTip, { label: 'About x', text }))
      expect(html, text).toContain('data-tip=')
    }
  })
})

describe('when the tip opens and closes', () => {
  it('opens on hover, focus, press and a tap alike', () => {
    for (const reason of ['trigger-hover', 'trigger-focus', 'trigger-press']) {
      expect(acceptsOpenChange(true, reason, false)).toBe(true)
      expect(acceptsOpenChange(true, reason, true)).toBe(true)
    }
  })

  it('closes when the pointer leaves the icon, with a mouse', () => {
    expect(acceptsOpenChange(false, 'trigger-hover', false)).toBe(true)
  })

  it('keeps a tap-opened tip open when the browser sends the hover leave that follows the tap', () => {
    expect(acceptsOpenChange(false, 'trigger-hover', true)).toBe(false)
  })

  it('still closes a tap-opened tip on focus loss, Escape or a press outside', () => {
    expect(acceptsOpenChange(false, 'trigger-focus', true)).toBe(true)
    expect(acceptsOpenChange(false, 'escape-key', true)).toBe(true)
    expect(acceptsOpenChange(false, 'outside-press', true)).toBe(true)
  })
})
