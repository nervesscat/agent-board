import { describe, expect, it } from 'vitest'

import { KINDS, type Kind } from './kinds'
import { defaultStepsFor, KIND_PRESET, offeredPresets, SOFTWARE_PRESETS } from './workflowKinds'
import {
  ALL_WORKFLOW_PRESETS,
  KIND_WORKFLOW_PRESETS,
  roleOf,
  resolveWorkflow,
  WORKFLOW_PRESET_DEFS,
  type WorkflowPresetId,
  type WorkflowStepId,
} from './workflow'

const NON_SOFTWARE_KINDS = KINDS.filter((k): k is Exclude<Kind, 'software'> => k !== 'software')
const GIT_WORDS = /\b(branch(es)?|PRs?|pull requests?|CI|previews?|commits?|push(ed|es)?)\b/i

describe('the default preset of each kind', () => {
  it('gives every kind its own default, Standard for software and a non-software preset for the others', () => {
    expect(KIND_PRESET.software).toBe('standard')
    const defaults = KINDS.map((k) => KIND_PRESET[k])
    expect(new Set(defaults).size).toBe(KINDS.length)
    for (const kind of NON_SOFTWARE_KINDS) {
      const id = KIND_PRESET[kind]
      expect(ALL_WORKFLOW_PRESETS, kind).toContain(id)
      expect(WORKFLOW_PRESET_DEFS[id].pickable, kind).toBe(true)
    }
    expect(KIND_WORKFLOW_PRESETS).toHaveLength(NON_SOFTWARE_KINDS.length)
  })

  it('keeps the five software presets as the software cycle, Content among them', () => {
    expect(SOFTWARE_PRESETS).toEqual(['light', 'standard', 'thorough', 'maximum'])
    expect(offeredPresets(['software'])).toEqual(['light', 'standard', 'thorough', 'maximum', 'content'])
  })

  it('offers only the kinds presets of a project with no software kind, and the software ones once software is a kind', () => {
    expect(offeredPresets(['music'])).toEqual(['music'])
    expect(offeredPresets(['writing', 'life'])).toEqual(['writing', 'life'])
    expect(offeredPresets(['software', 'music'])).toEqual([
      'light',
      'standard',
      'thorough',
      'maximum',
      'content',
      'music',
    ])
  })
})

describe('the steps of each non-software preset', () => {
  it('has no push, PR, CI or preview step, and no step whose words name one of them', () => {
    // Content is the software project's Content preset as it always was (its text is not the kinds' own).
    for (const id of KIND_WORKFLOW_PRESETS) {
      const def = WORKFLOW_PRESET_DEFS[id]
      for (const step of def.steps) {
        expect(['push', 'pr', 'ci', 'preview'], `${id}: ${step}`).not.toContain(step)
      }
      for (const [step, words] of Object.entries(def.text) as [
        WorkflowStepId,
        { what?: string; handoff?: string },
      ][]) {
        for (const text of [words.what, words.handoff]) {
          if (text !== undefined)
            expect(GIT_WORDS.exec(text)?.[0] ?? null, `${id} ${step}: ${text}`).toBeNull()
        }
      }
    }
  })

  it('has a deliver step after the gate, and a brief after the claim, in every kind preset', () => {
    for (const kind of NON_SOFTWARE_KINDS) {
      const steps = WORKFLOW_PRESET_DEFS[KIND_PRESET[kind]].steps
      expect(steps, kind).toContain('deliver')
      expect(steps.indexOf('deliver'), kind).toBeGreaterThan(steps.indexOf('gate'))
      expect(steps.indexOf('brief'), kind).toBe(steps.indexOf('claim') + 1)
    }
  })

  it('has its intent check only where the kind asks for one', () => {
    for (const kind of ['music', 'art', 'life'] as const)
      expect(WORKFLOW_PRESET_DEFS[KIND_PRESET[kind]].steps).not.toContain('intent')
    for (const kind of ['writing', 'video', 'research', 'lawyer', 'accountant', 'cybersecurity'] as const)
      expect(WORKFLOW_PRESET_DEFS[KIND_PRESET[kind]].steps).toContain('intent')
  })

  it('has only roles the project can have: its maker, the ticket agent and the built-in intent check', () => {
    for (const kind of NON_SOFTWARE_KINDS) {
      const id: WorkflowPresetId = KIND_PRESET[kind]
      const w = resolveWorkflow(id, undefined, 'mid', ['maker'])
      for (const step of w.steps) {
        expect(['you', 'intent', 'maker'], `${kind}: ${step.id}`).toContain(roleOf(id, step.id))
      }
      expect(roleOf(id, 'build')).toBe('maker')
    }
  })

  it('ends with the summary and the hand-off', () => {
    for (const kind of NON_SOFTWARE_KINDS) {
      const steps = WORKFLOW_PRESET_DEFS[KIND_PRESET[kind]].steps
      expect(steps.slice(-2), kind).toEqual(['summary', 'handoff'])
    }
  })

  it('has no review rounds for any ticket', () => {
    for (const kind of NON_SOFTWARE_KINDS) {
      for (const complexity of ['low', 'mid', 'high', 'max'] as const) {
        const w = resolveWorkflow(KIND_PRESET[kind], undefined, complexity)
        expect(
          w.steps.some((s) => s.id === 'review'),
          kind,
        ).toBe(false)
      }
    }
  })
})

describe('the default steps of a project with more than one kind', () => {
  it('keeps Standard unchanged for a software principal, whatever its other kinds', () => {
    expect(defaultStepsFor(['software'], 'software')).toEqual([...WORKFLOW_PRESET_DEFS.standard.steps])
    expect(defaultStepsFor(['software', 'music', 'writing'], 'software')).toEqual([
      ...WORKFLOW_PRESET_DEFS.standard.steps,
    ])
  })

  it('is the principal kind steps alone for a single kind', () => {
    expect(defaultStepsFor(['music'], 'music')).toEqual([...WORKFLOW_PRESET_DEFS.music.steps])
  })

  it('adds the steps a secondary kind has and the principal lacks, after the nearest shared step', () => {
    expect(defaultStepsFor(['music', 'video'], 'music')).toEqual([
      'claim',
      'brief',
      'build',
      'gate',
      'intent',
      'deliver',
      'rounds',
      'summary',
      'handoff',
    ])
    expect(defaultStepsFor(['writing', 'research'], 'writing')).toEqual([
      ...WORKFLOW_PRESET_DEFS.writing.steps,
    ])
  })

  it('keeps the principal last two steps last, and is the same for the same input', () => {
    const a = defaultStepsFor(['art', 'music', 'lawyer', 'life'], 'life')
    expect(a.slice(-2)).toEqual(['summary', 'handoff'])
    for (let i = 0; i < 3; i++) expect(defaultStepsFor(['art', 'music', 'lawyer', 'life'], 'life')).toEqual(a)
  })

  it('adds a software secondary only its git steps, and only to a non-software principal', () => {
    expect(defaultStepsFor(['music', 'software'], 'music')).toEqual([
      'claim',
      'brief',
      'build',
      'gate',
      'preview',
      'push',
      'pr',
      'ci',
      'deliver',
      'rounds',
      'summary',
      'handoff',
    ])
    expect(
      defaultStepsFor(['music', 'software'], 'music').filter((s) => s === 'spec' || s === 'review'),
    ).toEqual([])
  })

  it('takes a kind the principal names, and a principal that is not one of the kinds gives way', () => {
    expect(defaultStepsFor(['music', 'art'], 'art')).toEqual([...WORKFLOW_PRESET_DEFS.art.steps])
    expect(defaultStepsFor(['music', 'art'], 'video')).toEqual([...WORKFLOW_PRESET_DEFS.music.steps])
  })
})
