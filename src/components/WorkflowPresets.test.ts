import { describe, expect, it } from 'vitest'

import { shared } from '#/i18n'
import { plainText } from '#/lib/markdownPlain'
import type { WorkflowOverview } from '#/lib/api'

import { presetLine } from './WorkflowPresets'

type Preset = WorkflowOverview['presets'][number]
const preset = (over: Partial<Preset>) => over as Pick<Preset, 'id' | 'kind' | 'description' | 'custom'>

describe('a preset card line', () => {
  it('keeps a description as markdown for its card to render', () => {
    const line = presetLine(
      preset({ id: 'my-flow', kind: 'software', description: 'Writes **the** [guide](https://example.com)' }),
      shared.t,
    )
    expect(line).toBe('Writes **the** [guide](https://example.com)')
    expect(plainText(line)).toBe('Writes the guide')
  })

  it('says how a level differs from the others, for work with code and without', () => {
    const line = (kind: Preset['kind']) =>
      presetLine(preset({ id: 'light', kind, description: 'Every step, one after the other' }), shared.t)
    expect(line('software')).toBe('No spec, and one review pass per round. The quickest.')
    expect(line('music')).toBe('No brief, and fewer rounds with you. The quickest.')
  })

  it('says which preset a custom workflow was copied from, whatever its description', () => {
    const line = presetLine(
      preset({
        id: 'mine',
        kind: 'software',
        description: '**ignored**',
        custom: { base: 'standard' } as Preset['custom'],
      }),
      shared.t,
    )
    expect(line).not.toContain('**')
    expect(line).not.toBe('')
  })
})
