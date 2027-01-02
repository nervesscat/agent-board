import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import '#/i18n'

import { RanOn, latestFacts, type RunFactsView } from './RunFacts'

const run = (start: string, facts: { model: string; cli?: string } | undefined, briefed = false) => ({
  start,
  briefed,
  facts: facts && { model: facts.model, modelSource: 'requested', cli: facts.cli ?? '', cliSource: '' },
})

describe('the facts a ticket shows', () => {
  it('reads the newest run of the ticket agent that names a model, before a helper’s newer one', () => {
    const spans = [
      run('2026-12-22T10:00:00.000Z', { model: 'claude-haiku-5-5' }),
      run('2026-12-22T10:30:00.000Z', { model: 'gpt-5-codex', cli: 'codex' }, true),
    ]
    expect(latestFacts(spans)).toMatchObject({ model: 'claude-haiku-5-5' })
  })

  it('reads a helper’s run only when none of the ticket agent’s runs names a model', () => {
    const spans = [
      run('2026-12-22T10:00:00.000Z', undefined),
      run('2026-12-22T10:30:00.000Z', { model: 'gpt-5-codex' }, true),
    ]
    expect(latestFacts(spans)).toMatchObject({ model: 'gpt-5-codex' })
    expect(latestFacts([run('2026-12-22T10:00:00.000Z', undefined)])).toBeNull()
  })
})

describe('RanOn', () => {
  const draw = (facts: RunFactsView) => renderToStaticMarkup(createElement(RanOn, { facts }))
  /** What is on the screen: the markup without the copy of the tip that only a screen reader reads. */
  const seen = (markup: string) =>
    markup.replace(/<span[^>]*class="sr-only"[^>]*>[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '')
  const tip = (markup: string) => markup.match(/class="sr-only"[^>]*>([^<]*)</)?.[1] ?? ''

  it('shows the model alone, and says the rest in its tip', () => {
    const out = draw({
      model: 'claude-haiku-5-5',
      modelSource: 'recorded',
      effort: 'high',
      effortSource: 'recorded',
      cli: 'claude',
      cliSource: 'recorded',
    })
    expect(seen(out)).toBe('Haiku 5.5')
    expect(out).toContain('aria-label="About Haiku 5.5"')
    expect(tip(out)).toBe('Ran on Haiku 5.5\nHigh effort\nClaude Code')
  })

  it('says in its tip when the board only has somebody’s word for it', () => {
    const out = draw({ model: 'gpt-5-codex', modelSource: 'requested', cli: 'codex', cliSource: 'requested' })
    expect(seen(out)).toBe('gpt-5-codex')
    expect(tip(out)).toContain('Codex\nAs the agent or its launcher said.')
  })

  it('names the CLI when no model is known, once', () => {
    const out = draw({ cli: 'opencode', cliSource: 'recorded' })
    expect(seen(out)).toBe('OpenCode')
    expect(tip(out)).toBe('Ran on OpenCode')
  })
})
