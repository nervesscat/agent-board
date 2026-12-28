import { describe, expect, it } from 'vitest'

import { latestFacts } from './RunFacts'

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
