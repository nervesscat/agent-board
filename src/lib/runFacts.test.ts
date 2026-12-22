import { describe, expect, it } from 'vitest'

import { TEMPLATE_CLI, chooseModelEffort, modelPassed } from './resumeTemplates'
import {
  MODEL_ID_PATTERN,
  cliLabel,
  claudeTier,
  factSource,
  modelLabel,
  sameFamily,
  sameModel,
} from './runFacts'

describe('a run’s facts', () => {
  it('reads a Claude model id as its name and version, and any other id as it is', () => {
    expect(modelLabel('claude-haiku-5-5')).toBe('Haiku 5.5')
    expect(modelLabel('anthropic/claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelLabel('opus')).toBe('opus')
    expect(modelLabel('gpt-5-codex')).toBe('gpt-5-codex')
  })

  it('names each CLI as a person does, and shows an unknown one as it is', () => {
    expect(cliLabel('claude')).toBe('Claude Code')
    expect(cliLabel('codex')).toBe('Codex')
    expect(cliLabel('opencode')).toBe('OpenCode')
    expect(cliLabel('gemini')).toBe('gemini')
  })

  it('keeps where a fact came from; a value with no source was sent by hand, and an empty value is unknown', () => {
    expect(factSource('', 'recorded')).toBe('')
    expect(factSource('opus', '')).toBe('requested')
    expect(factSource('opus', 'recorded')).toBe('recorded')
    expect(factSource('opus', 'requested')).toBe('requested')
    expect(factSource('opus', 'something-else')).toBe('requested')
  })

  it('takes a model id a CLI names, and refuses spaces, shell text and an empty or too long one', () => {
    for (const ok of [
      'opus',
      'claude-haiku-5-5',
      'gpt-5-codex',
      'anthropic/claude-haiku-5-5',
      'deepseek-v4.1-flash',
      'a'.repeat(100),
    ])
      expect(MODEL_ID_PATTERN.test(ok), ok).toBe(true)
    for (const bad of ['', ' opus', 'opus; rm', 'a b', '<synthetic>', 'a'.repeat(101)])
      expect(MODEL_ID_PATTERN.test(bad), bad).toBe(false)
  })

  it('reads the tier of a Claude model id for the resume chooser, and no tier for another family', () => {
    expect(claudeTier('claude-haiku-5-5')).toBe('haiku')
    expect(claudeTier('anthropic/claude-sonnet-4-6')).toBe('sonnet')
    expect(claudeTier('gpt-5-codex')).toBeNull()
    expect(claudeTier('claude-fable-5-2')).toBeNull()
  })

  it('a resume takes the asking run’s Claude tier as its own choice, and a free-text model falls to the table', () => {
    expect(chooseModelEffort('mid', { model: 'claude-opus-5-5', effort: 'high' }, 'claude-code')).toEqual({
      model: 'opus',
      effort: 'high',
      choice: 'run',
    })
    expect(chooseModelEffort('mid', { model: 'gpt-5-codex', effort: 'high' }, 'opencode-run')).toMatchObject({
      choice: 'unrecorded',
    })
  })

  it('a resume run records the CLI its template runs', () => {
    expect(TEMPLATE_CLI).toEqual({
      'claude-code': 'claude',
      'codex-exec': 'codex',
      'opencode-run': 'opencode',
    })
  })

  it('names a model the same when it is an alias of the same Claude tier, or the same after a provider', () => {
    expect(sameModel('opus', 'claude-opus-5-5')).toBe(true)
    expect(sameModel('claude-haiku-5-5', 'anthropic/claude-haiku-5-5')).toBe(true)
    expect(sameModel('deepseek-v4.1-flash', 'opencode-go/deepseek-v4.1-flash')).toBe(true)
    expect(sameModel('gpt-5-codex', 'claude-haiku-5-5')).toBe(false)
    expect(sameModel('opus', 'claude-haiku-5-5')).toBe(false)
  })

  it('takes a model id that starts with a dash, as the character set allows', () => {
    expect(MODEL_ID_PATTERN.test('-x')).toBe(true)
  })

  it('a template passes the model id of its tier: the id the run actually runs on', () => {
    expect(modelPassed('codex-exec', 'opus')).toBe('gpt-5-codex')
    expect(modelPassed('claude-code', 'haiku')).toBe('haiku')
    expect(modelPassed('opencode-run', 'opus')).toBe('anthropic/claude-opus-5-5')
  })

  it('a record of the same Claude family stands for a requested model of another tier, and another family does not', () => {
    expect(sameFamily('opus', 'claude-haiku-5-5')).toBe(true)
    expect(sameFamily('claude-fable-5-2', 'claude-fable-5-3')).toBe(true)
    expect(sameFamily('gpt-5-codex', 'claude-haiku-5-5')).toBe(false)
    expect(sameFamily('deepseek-v4.1-flash', 'opencode-go/deepseek-v4.1-flash')).toBe(true)
  })

  it('reads a dated snapshot, a provider and an older Claude generation as the same model or family', () => {
    expect(sameModel('claude-fable-5-2-20260101', 'claude-fable-5-2')).toBe(true)
    expect(sameFamily('claude-3-5-sonnet-20241022', 'opus')).toBe(true)
    expect(sameFamily('gpt-5-codex', 'claude-3-5-sonnet-20241022')).toBe(false)
  })

  it('a full Claude id of another version is another model, and a non-Claude model that only contains claude- is not Claude', () => {
    expect(sameModel('claude-haiku-4-5', 'claude-haiku-5-5')).toBe(false)
    expect(sameModel('haiku', 'claude-haiku-5-5')).toBe(true)
    expect(sameFamily('openrouter/claude-distill-8b', 'claude-haiku-5-5')).toBe(false)
  })

  it('a Claude 3 name counts as Claude, and an open-router model that contains a digit after claude- does not', () => {
    expect(sameFamily('claude-3-5-sonnet-20241022', 'opus')).toBe(true)
    expect(sameFamily('openrouter/claude-3-distill-8b', 'claude-haiku-5-5')).toBe(false)
  })

  it('an open-router model named after Claude 2 is not Claude, and a Claude 2 release name is', () => {
    expect(sameFamily('openrouter/claude-2-clone', 'claude-haiku-5-5')).toBe(false)
    expect(sameFamily('openrouter/claude-2.1-distill-8b', 'claude-haiku-5-5')).toBe(false)
    expect(sameFamily('claude-2.1', 'opus')).toBe(true)
  })
})
