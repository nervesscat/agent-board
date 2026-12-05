import { describe, expect, it } from 'vitest'

import { KINDS, type Kind } from './kinds'
import { defaultStepsFor, LEVEL_PRESETS, levelSource, levelStepsFor, offeredPresets } from './workflowKinds'
import {
  DEFAULT_WORKFLOW_PRESET,
  isRetiredKindPreset,
  isWorkflowPreset,
  levelDef,
  mergeSteps,
  orderProblem,
  presetIdAsRead,
  RETIRED_KIND_PRESET_IDS,
  readProjectTweaks,
  resolveWorkflow,
  validateTweaks,
  WORKFLOW_PRESET_DEFS,
  type WorkflowStepId,
} from './workflow'

const NON_SOFTWARE_KINDS = KINDS.filter((k): k is Exclude<Kind, 'software'> => k !== 'software')

/** Every set of kinds of the given size, in KINDS order. */
const sets = (size: number): Kind[][] => {
  const out: Kind[][] = []
  const walk = (start: number, picked: Kind[]) => {
    if (picked.length === size) return out.push([...picked])
    for (let i = start; i < KINDS.length; i++) walk(i + 1, [...picked, KINDS[i]!])
  }
  walk(0, [])
  return out
}

/** Software's git steps, the ones a software secondary of a kind without git brings, in their order. */
const GIT = ['preview', 'push', 'pr', 'ci'] as const

describe('the levels a project offers', () => {
  it('offers Light, Standard, Thorough and Maximum, in that order, for every single kind', () => {
    for (const kind of KINDS) {
      const expected = kind === 'software' ? [...LEVEL_PRESETS, 'content'] : [...LEVEL_PRESETS]
      expect(offeredPresets([kind]), kind).toEqual(expected)
    }
  })

  it('offers the same four levels for every set of kinds, and Content only where software is one of them', () => {
    for (const size of [2, 3]) {
      for (const kinds of sets(size)) {
        const offered = offeredPresets(kinds)
        expect(offered.slice(0, 4), kinds.join()).toEqual([...LEVEL_PRESETS])
        expect(offered.includes('content'), kinds.join()).toBe(kinds.includes('software'))
      }
    }
  })

  it('offers no kind id: the nine kind ids are retired, not presets', () => {
    for (const kind of NON_SOFTWARE_KINDS) expect(offeredPresets([kind])).not.toContain(kind)
    expect([...RETIRED_KIND_PRESET_IDS].sort()).toEqual(NON_SOFTWARE_KINDS.slice().sort())
    for (const id of RETIRED_KIND_PRESET_IDS) {
      expect(isWorkflowPreset(id), id).toBe(false)
      expect(isRetiredKindPreset(id), id).toBe(true)
      expect(presetIdAsRead(id), id).toBe(DEFAULT_WORKFLOW_PRESET)
    }
    expect(isWorkflowPreset('standard')).toBe(true)
    expect(presetIdAsRead('light')).toBe('light')
  })

  it("names each level the same for every kind: its label is the level's own", () => {
    for (const kind of KINDS)
      for (const level of LEVEL_PRESETS)
        expect(levelDef(kind, level).label, `${kind} ${level}`).toBe(WORKFLOW_PRESET_DEFS[level].label)
  })
})

describe('the default steps of a project with more than one kind', () => {
  it("is software's Standard for a software principal, whatever its other kinds", () => {
    expect(defaultStepsFor(['software'], 'software')).toEqual([...WORKFLOW_PRESET_DEFS.standard.steps])
    expect(defaultStepsFor(['software', 'music', 'writing'], 'software')).toEqual([
      ...WORKFLOW_PRESET_DEFS.standard.steps,
    ])
  })

  it("is the principal kind's Standard, and nothing more, for any kinds without software beside it (every pair and triple)", () => {
    for (const size of [1, 2, 3]) {
      for (const kinds of sets(size)) {
        if (kinds.includes('software')) continue
        for (const principal of kinds) {
          expect(defaultStepsFor(kinds, principal), `${kinds.join()} / ${principal}`).toEqual(
            levelDef(principal, DEFAULT_WORKFLOW_PRESET).steps,
          )
        }
      }
    }
  })

  it('takes the principal kind the project names, and a principal that is not one of the kinds gives way', () => {
    expect(defaultStepsFor(['music', 'art'], 'art')).toEqual([...levelDef('art', 'standard').steps])
    expect(defaultStepsFor(['music', 'art'], 'video')).toEqual([...levelDef('music', 'standard').steps])
  })

  it('adds a software secondary the git steps after the rounds, in order, and no spec, review or brief step', () => {
    const music = levelDef('music', 'standard').steps
    const at = music.indexOf('rounds') + 1
    expect(defaultStepsFor(['music', 'software'], 'music')).toEqual([
      ...music.slice(0, at),
      ...GIT,
      ...music.slice(at),
    ])
    const steps = defaultStepsFor(['music', 'software'], 'music')
    expect(steps).not.toContain('spec')
    expect(steps).not.toContain('review')
    expect(steps).not.toContain('tests')
  })

  it('adds the git steps to every level of a kind without git with a software secondary, and nothing to a software principal', () => {
    for (const kind of NON_SOFTWARE_KINDS)
      for (const level of LEVEL_PRESETS) {
        const base = levelDef(kind, level).steps
        const at = base.indexOf('rounds') + 1
        expect(levelStepsFor([kind, 'software'], kind, level), `${kind} ${level}`).toEqual([
          ...base.slice(0, at),
          ...GIT,
          ...base.slice(at),
        ])
        expect(levelStepsFor([kind], kind, level), `${kind} ${level}`).toEqual([...base])
      }
    for (const level of LEVEL_PRESETS)
      expect(levelStepsFor(['software', 'music'], 'software', level)).toEqual([
        ...WORKFLOW_PRESET_DEFS[level].steps,
      ])
  })
})

describe('the source a level of a project is served from', () => {
  it("is the principal kind's own version of the level, with the steps the project gives it", () => {
    const source = levelSource(['research'], 'research', 'thorough')
    expect(source.id).toBe('thorough')
    expect(source.base.kind).toBe('research')
    expect(source.steps).toEqual([...levelDef('research', 'thorough').steps])
    const software = levelSource(['software'], 'software', 'thorough')
    expect([software.base.kind, software.steps]).toEqual([
      'software',
      [...WORKFLOW_PRESET_DEFS.thorough.steps],
    ])
  })
})

describe('a stored order of a non-software principal once software is added', () => {
  const kinds = ['music', 'software']
  const steps = defaultStepsFor(kinds, 'music')
  const ref = levelSource(kinds, 'music', 'standard')
  const readOrder = (order: unknown) =>
    readProjectTweaks({ standard: { order } }, (id) => (id === 'standard' ? ref : id)).standard?.order

  it('serves every valid single swap of the standard level as stored, with the git steps placed after the rounds', () => {
    const base = [...levelDef('music', 'standard').steps]
    let kept = 0
    for (let i = 0; i < base.length - 1; i++) {
      const order = [...base]
      ;[order[i], order[i + 1]] = [order[i + 1]!, order[i]!]
      const served = readOrder(order)
      if (served === undefined) continue
      // The stored order, with the git steps where the software secondary has them.
      expect(served, `swap ${i}`).toEqual(mergeSteps(order as WorkflowStepId[], steps, true))
      expect(served.indexOf('rounds'), `swap ${i}`).toBeLessThan(served.indexOf('preview'))
      expect(orderProblem(ref, [...served]), `swap ${i}`).toBeNull()
      kept++
    }
    expect(kept).toBeGreaterThan(0)
  })

  it("serves the order the human saved, with the git steps placed, when the level's own steps are all there", () => {
    const order = ['claim', 'build', 'brief', 'gate', 'intent', 'deliver', 'rounds', 'summary', 'handoff']
    const served = readOrder(order)!
    expect(served.filter((id) => order.includes(id))).toEqual(order)
    expect(served.length).toBe(steps.length)
  })

  it('reads an order that lacks a step of the level, or has one the level does not have, as the default', () => {
    expect(readOrder(['claim', 'build', 'gate', 'deliver', 'rounds', 'summary', 'handoff'])).toBeUndefined()
    expect(
      readOrder([
        'claim',
        'brief',
        'spec',
        'build',
        'gate',
        'intent',
        'deliver',
        'rounds',
        'summary',
        'handoff',
      ]),
    ).toBeUndefined()
  })

  it('refuses to save an order that puts the push before the gate, with the software steps in it', () => {
    const order: WorkflowStepId[] = steps.filter((id) => id !== 'push')
    order.splice(order.indexOf('gate'), 0, 'push')
    const result = validateTweaks(ref, { order })
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.errors.join('\n')).toMatch(/push must come after/)
  })

  it('keeps a saved order of a software principal as saved', () => {
    const order = [...WORKFLOW_PRESET_DEFS.standard.steps]
    const [review, preview] = [order.indexOf('review'), order.indexOf('preview')]
    ;[order[review], order[preview]] = [order[preview]!, order[review]!]
    expect(readProjectTweaks({ standard: { order } }).standard?.order).toEqual(order)
  })
})

describe('the claim step of a mixed project', () => {
  const claimWords = (kinds: string[], principal: Kind) => {
    const ref = levelSource(kinds, principal, 'standard')
    return resolveWorkflow(ref, null, 'mid').steps.find((s) => s.id === 'claim')!
  }

  it('sets up the worktree and branch when software is a secondary, as the software steps do', () => {
    const claim = claimWords(['music', 'software'], 'music')
    expect(claim.what).toMatch(/branch/)
    expect(claim.what).toMatch(/worktree/)
    expect(`${claim.what} ${claim.handoff}`).not.toMatch(/no repository|the files the ticket names/)
  })

  it("keeps a music-only project's claim text as its own", () => {
    const claim = claimWords(['music'], 'music')
    expect(claim.what).toBe(levelDef('music', 'standard').text.claim!.what)
    expect(claim.handoff).toBe(levelDef('music', 'standard').text.claim!.handoff)
  })
})

describe('the levels of a software project are the software cycle', () => {
  it('keeps each software level as it was defined', () => {
    for (const level of LEVEL_PRESETS) expect(levelDef('software', level)).toBe(WORKFLOW_PRESET_DEFS[level])
  })

  it('serves the default level as Standard for every kind', () => {
    expect(DEFAULT_WORKFLOW_PRESET).toBe('standard')
    for (const kind of KINDS) expect(levelDef(kind, 'standard').label).toBe('Standard')
  })
})
