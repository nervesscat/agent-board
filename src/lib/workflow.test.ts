import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { COMPLEXITIES, type Complexity } from './constants'
import { KINDS, type Kind } from './kinds'
import {
  levelDef,
  presetSourceWith,
  WORKFLOW_PRESETS,
  WORKFLOW_PRESET_DEFS,
  WORKFLOW_STEPS,
  WORKFLOW_STEP_IDS,
  WORKFLOW_TAGS_MAX,
  addStep,
  addableSteps,
  applyTagPatch,
  customOrderProblem,
  defaultEffort,
  pickWorkflow,
  readWorkflowTags,
  type PresetTweak,
  type WorkflowPresetId,
  type WorkflowStepId,
  moveStep,
  normalizeTweaks,
  orderProblem,
  readProjectTweaks,
  resolveWorkflow,
  REVIEW_ROUND_RECORDS,
  reviewPhaseRuns,
  stepHandoff,
  validateTweaks,
} from './workflow'

const ids = (id: WorkflowPresetId, tweak?: PresetTweak | null, complexity?: Complexity | null) =>
  resolveWorkflow(id, tweak, complexity ?? null)
    .steps.filter((s) => !s.skipped)
    .map((s) => s.id)
const runs = (id: WorkflowPresetId, level: Complexity | null = 'mid', tweak?: PresetTweak) =>
  Object.fromEntries(reviewPhaseRuns(resolveWorkflow(id, tweak, level)).map((p) => [p.phase, p.expected]))
const reviewOf = (id: WorkflowPresetId, level: Complexity | null = 'mid', tweak?: PresetTweak) =>
  resolveWorkflow(id, tweak, level).steps.find((s) => s.id === 'review')!

const STANDARD = [
  'claim',
  'spec',
  'build',
  'gate',
  'review',
  'preview',
  'intent',
  'push',
  'pr',
  'ci',
  'summary',
  'handoff',
]

describe('the catalogue and the presets (A1)', () => {
  it('has the five presets with a label and a one-line description', () => {
    expect([...WORKFLOW_PRESETS]).toEqual(['light', 'standard', 'thorough', 'maximum', 'content'])
    for (const id of WORKFLOW_PRESETS) {
      const p = WORKFLOW_PRESET_DEFS[id]
      expect(p.label).toBe(id[0]!.toUpperCase() + id.slice(1))
      expect(p.description.length).toBeGreaterThan(20)
      expect(p.description).not.toContain('\n')
    }
  })

  it('describes every step with a label, what it does, a default hand-off, an agent, a lock and its ordering', () => {
    expect(Object.keys(WORKFLOW_STEPS).sort()).toEqual([...WORKFLOW_STEP_IDS].sort())
    for (const id of WORKFLOW_STEP_IDS) {
      const s = WORKFLOW_STEPS[id]
      expect(s.id).toBe(id)
      expect(s.label).not.toBe('')
      expect(s.what.length).toBeGreaterThan(30)
      expect(s.handoff.length).toBeGreaterThan(20)
      expect(s.after).toBeInstanceOf(Array)
      expect(typeof s.aboveLow).toBe('boolean')
      // A locked step says why, an unlocked one does not.
      expect(s.lockReason === null).toBe(s.lock === null)
    }
    expect(WORKFLOW_STEP_IDS.filter((id) => WORKFLOW_STEPS[id].lock === 'always')).toEqual([
      'claim',
      'build',
      'gate',
      'rounds',
      'push',
      'pr',
      'summary',
      'handoff',
    ])
    expect(WORKFLOW_STEPS.intent.lock).toBe('above-low')
    expect(WORKFLOW_STEPS.review.hasSubSteps).toBe(true)
  })

  it('imports nothing from the server or the database', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, 'workflow.ts'), 'utf8')
    expect(source).not.toMatch(/from ['"]#\/(server|db)/)
    expect(source).not.toMatch(/from ['"]\.\.?\/.*(server|db)/)
    expect(source).not.toMatch(/from ['"]node:/)
  })

  it('has a procedure file for every step and a variant for each preset review', () => {
    const dir = path.join(import.meta.dirname, '..', 'server', 'skill', 'workflow')
    const files = fs.readdirSync(dir)
    for (const id of WORKFLOW_STEP_IDS) expect(files, id).toContain(`${id}.md`)
    for (const id of ['light', 'thorough', 'maximum']) expect(files).toContain(`review.${id}.md`)
  })
})

describe('Standard is today’s protocol (A2)', () => {
  it('resolves to the twelve steps in order, numbered from 1, with the rounds 0, 1, 3, 10', () => {
    const w = resolveWorkflow('standard', undefined, 'mid')
    expect(w.steps.map((s) => s.id)).toEqual(STANDARD)
    expect(w.steps.map((s) => s.number)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
    expect(w.numbered).toBe(12)
    expect(w.rounds).toEqual({ low: 0, mid: 1, high: 3, max: 10 })
    expect(w.tweaked).toBe(false)
    expect(w.tweak).toBeNull()
  })

  it('gives the review its seven phases in order, verify in parallel with the hunts, and what happens between rounds', () => {
    const review = reviewOf('standard').review!
    expect(review.phases.map((p) => p.id)).toEqual([
      'review.spec',
      'review.env',
      'review.verify',
      'review.hunt-a',
      'review.hunt-b',
      'review.refute',
      'review.merge',
    ])
    expect(review.phases.map((p) => p.number)).toEqual(['5.1', '5.2', '5.3', '5.4', '5.5', '5.6', '5.7'])
    expect(review.phases.map((p) => p.parallel)).toEqual([
      null,
      null,
      'checks',
      'checks',
      'checks',
      null,
      null,
    ])
    expect(review.phases.map((p) => p.agent)).toEqual([
      'spec',
      'env',
      'verify',
      'hunt',
      'hunt',
      'refute',
      'merge',
    ])
    expect(review.between.map((p) => [p.id, p.agent])).toEqual([
      ['review.fix', 'builder'],
      ['review.gate', 'you'],
    ])
    expect(review.runs).toEqual([
      expect.objectContaining({ phasesArg: 'spec,env,verify,hunt,hunt,refute,merge', agentSuffix: null }),
    ])
  })

  it('shows the rounds per complexity: skipped at low, then 1, 3 and 10', () => {
    const rounds = (level: Complexity) => reviewOf('standard', level).review!.rounds
    expect(COMPLEXITIES.map(rounds)).toEqual([0, 1, 3, 10])
    expect(reviewOf('standard', 'mid').skipped).toBeNull()
    expect(reviewOf('standard', 'low').skipped?.reason).toBe('low')
  })

  it('drops the spec and the review for a low ticket and leaves the rest as it is', () => {
    const low = resolveWorkflow('standard', undefined, 'low')
    expect(low.steps.filter((s) => s.skipped).map((s) => s.id)).toEqual(['spec', 'review'])
    expect(low.steps.find((s) => s.id === 'spec')!.skipped).toEqual({
      reason: 'low',
      note: 'skipped: low ticket',
    })
    expect(ids('standard', null, 'low')).toEqual(STANDARD.filter((id) => id !== 'spec' && id !== 'review'))
    expect(low.numbered).toBe(10)
    // The order itself keeps them, so a table of the workflow is still whole.
    expect(low.steps.map((s) => s.id)).toEqual(STANDARD)
    expect(low.steps.find((s) => s.id === 'intent')!.skipped).toBeNull()
  })

  it('with no complexity skips nothing for being low, and says which steps a low ticket drops', () => {
    const w = resolveWorkflow('standard')
    expect(w.complexity).toBeNull()
    expect(w.steps.every((s) => !s.skipped)).toBe(true)
    expect(w.steps.filter((s) => s.skipsOnLow).map((s) => s.id)).toEqual(['spec', 'review'])
    expect(reviewOf('standard', null).review!.rounds).toBeNull()
    expect(reviewOf('standard', null).review!.roundsByComplexity).toEqual({
      low: 0,
      mid: 1,
      high: 3,
      max: 10,
    })
  })

  it('names who runs each step and what its default hand-off is', () => {
    const w = resolveWorkflow('standard', undefined, 'mid')
    expect(w.steps.map((s) => s.agentLabel)).toEqual([
      'you',
      'spec',
      'builder',
      'you',
      '/feature-review',
      'you',
      'intent',
      'you',
      'you',
      'you',
      'you',
      'you',
    ])
    for (const s of w.steps) expect(s.handoff).toBe(WORKFLOW_STEPS[s.id].handoff)
  })
})

describe('Light (A3)', () => {
  it('is the eleven steps with one reviewer and no other review phase', () => {
    expect(ids('light')).toEqual(STANDARD.filter((id) => id !== 'spec'))
    expect(ids('light')).toHaveLength(11)
    const review = reviewOf('light').review!
    expect(review.phases.map((p) => p.id)).toEqual(['review.reviewer'])
    expect(review.runs[0]!.phasesArg).toBe('reviewer')
    expect(runs('light')).toEqual({ hunt: 1 })
    const everything = JSON.stringify(resolveWorkflow('light', undefined, 'high'))
    for (const word of [
      'review.spec',
      'review.env',
      'review.verify',
      'review.hunt-a',
      'review.refute',
      'review.merge',
    ])
      expect(everything).not.toContain(word)
    expect(resolveWorkflow('light').rounds).toEqual({ low: 0, mid: 1, high: 2, max: 3 })
  })
})

describe('Thorough (A4)', () => {
  it('is Standard plus the test-writing pass between the build and the gate', () => {
    const order = ids('thorough')
    expect(order).toHaveLength(13)
    expect(order.filter((id) => id !== 'tests')).toEqual(STANDARD)
    expect(order.indexOf('tests')).toBe(order.indexOf('build') + 1)
  })

  it('adds the security hunt and the intent check to every review round, and one more round above low', () => {
    const standard = reviewOf('standard').review!.phases.map((p) => p.id.replace('review.', ''))
    const thorough = reviewOf('thorough').review!.phases.map((p) => p.id.replace('review.', ''))
    expect(thorough.filter((id) => !standard.includes(id))).toEqual(['hunt-security', 'intent'])
    expect(thorough.indexOf('hunt-security')).toBe(thorough.indexOf('hunt-b') + 1)
    expect(thorough.at(-1)).toBe('intent')
    const a = WORKFLOW_PRESET_DEFS.standard.rounds
    const b = WORKFLOW_PRESET_DEFS.thorough.rounds
    expect(b).toEqual({ low: 0, mid: 2, high: 4, max: 11 })
    for (const level of ['mid', 'high', 'max'] as const) expect(b[level]).toBe(a[level] + 1)
    expect(reviewOf('thorough').review!.runs[0]!.phasesArg).toBe(
      'spec,env,verify,hunt,hunt,hunt-security,refute,merge',
    )
  })
})

describe('Maximum (A5)', () => {
  it('is Thorough plus a second spec after the first, with the rounds 0, 3, 5 and 12', () => {
    const order = ids('maximum')
    expect(order).toHaveLength(14)
    expect(order.filter((id) => id !== 'spec2')).toEqual(ids('thorough'))
    expect(order.indexOf('spec2')).toBe(order.indexOf('spec') + 1)
    expect(resolveWorkflow('maximum').rounds).toEqual({ low: 0, mid: 3, high: 5, max: 12 })
  })

  it('reviews every round twice, by different agents, and reconciles', () => {
    const review = reviewOf('maximum').review!
    expect(review.phases.map((p) => p.id)).toEqual([
      'review.first',
      'review.second',
      'review.reconcile',
      'review.intent',
    ])
    const [first, second] = review.phases
    expect(first!.children.map((p) => p.id.replace('review.first.', ''))).toEqual([
      'spec',
      'env',
      'verify',
      'hunt-a',
      'hunt-b',
      'hunt-security',
      'refute',
      'merge',
    ])
    expect(second!.children).toHaveLength(8)
    expect(first!.children[0]!.number).toBe('7.1.1')
    expect(review.runs.map((r) => r.agentSuffix)).toEqual(['first', 'second'])
    expect(second!.label).toContain('different agent')
  })

  it('runs every agent step at high effort, and the intent check at the effort its complexity sets', () => {
    const w = resolveWorkflow('maximum', undefined, 'mid')
    const agentSteps = w.steps.filter((s) => s.effort !== null)
    expect(agentSteps.map((s) => s.id)).toEqual(['spec', 'spec2', 'build', 'tests', 'review', 'intent'])
    for (const s of agentSteps) expect(s.effortLevel, s.id).toBe(s.id === 'intent' ? 'medium' : 'high')
    // Steps the ticket agent does itself have no effort.
    expect(w.steps.find((s) => s.id === 'gate')!.effort).toBeNull()
  })
})

describe('the locks (A6)', () => {
  const locked: WorkflowStepId[] = ['claim', 'build', 'gate', 'push', 'pr', 'summary', 'handoff']

  it.each(locked)('refuses to turn %s off, naming it and saying it is locked', (id) => {
    const r = validateTweaks('standard', { steps: { [id]: { enabled: false } } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe(`${id} is locked: it cannot be turned off`)
    // A saved one is ignored when the workflow is read.
    const w = resolveWorkflow('standard', { steps: { [id]: { enabled: false } } }, 'mid')
    expect(w.steps.find((s) => s.id === id)!.skipped).toBeNull()
    expect(w.steps.find((s) => s.id === id)!.enabled).toBe(true)
    expect(w.tweaked).toBe(false)
  })

  it('accepts turning the intent check off, and applies it to a low ticket only', () => {
    const tweak = { steps: { intent: { enabled: false } } }
    expect(validateTweaks('standard', tweak).ok).toBe(true)
    for (const level of ['mid', 'high', 'max'] as const) {
      const w = resolveWorkflow('standard', tweak, level)
      expect(w.steps.find((s) => s.id === 'intent')!.skipped, level).toBeNull()
    }
    const low = resolveWorkflow('standard', tweak, 'low')
    expect(low.steps.find((s) => s.id === 'intent')!.skipped?.reason).toBe('off')
    expect(low.numbered).toBe(9)
    expect(resolveWorkflow('standard', tweak).steps.find((s) => s.id === 'intent')!.skipsOnLow).toBe(true)
  })

  it('can turn the unlocked steps off, and numbers the rest without a gap', () => {
    const w = resolveWorkflow(
      'standard',
      { steps: { preview: { enabled: false }, ci: { enabled: false } } },
      'mid',
    )
    const preview = w.steps.find((s) => s.id === 'preview')!
    expect(preview.skipped).toEqual({ reason: 'off', note: 'skipped: turned off on the Workflow page' })
    expect(preview.enabled).toBe(false)
    expect(w.steps.filter((s) => !s.skipped).map((s) => s.number)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    )
    expect(ids('standard', { steps: { review: { enabled: false } } }, 'mid')).not.toContain('review')
  })
})

describe('what a tweak may name (A7)', () => {
  const problem = (id: WorkflowPresetId, input: unknown) => {
    const r = validateTweaks(id, input)
    return r.ok ? null : r.error
  }

  it('rejects an unknown step, in the steps and in the order, naming it', () => {
    expect(problem('standard', { steps: { nope: { enabled: false } } })).toBe('steps: unknown step "nope"')
    expect(problem('standard', { order: [...STANDARD.slice(0, 11), 'nope'] })).toBe(
      'order: unknown step "nope"',
    )
  })

  it('rejects a step the preset does not have', () => {
    expect(problem('standard', { steps: { spec2: { enabled: false } } })).toBe(
      'steps: spec2 is not a step of the Standard workflow',
    )
    expect(problem('standard', { order: [...STANDARD, 'spec2'] })).toBe(
      'order: "spec2" is not a step of the Standard workflow',
    )
    expect(problem('light', { steps: { spec: {} } })).toContain('spec is not a step of the Light workflow')
  })

  it('rejects an unknown key at every level', () => {
    expect(problem('standard', { color: 'red' })).toBe(
      'unknown key "color": a tweak has order, steps, agents and rounds',
    )
    expect(problem('standard', { steps: { build: { agent: 'x' } } })).toContain('unknown key "agent"')
    expect(problem('standard', { rounds: { huge: 1 } })).toContain('unknown complexity "huge"')
    expect(problem('standard', 'text')).toBe('tweaks must be an object')
    expect(problem('standard', [1])).toBe('tweaks must be an object')
  })
})

describe('the order (A8)', () => {
  const swap = (order: string[], a: string, b: string) =>
    order.map((id) => (id === a ? b : id === b ? a : id))
  const without = (order: string[], id: string) => order.filter((x) => x !== id)

  it.each([
    ['swapping the spec and the second spec', 'maximum', (o: string[]) => swap(o, 'spec', 'spec2')],
    ['moving the preview before the review', 'standard', (o: string[]) => swap(o, 'review', 'preview')],
    ['swapping the CI and the summary', 'standard', (o: string[]) => swap(o, 'ci', 'summary')],
  ])('accepts %s', (_, preset, change) => {
    const order = change([...WORKFLOW_PRESET_DEFS[preset as WorkflowPresetId].steps])
    expect(orderProblem(preset as WorkflowPresetId, order)).toBeNull()
    expect(validateTweaks(preset as WorkflowPresetId, { order }).ok).toBe(true)
  })

  it.each([
    ['the build above the spec', (o: string[]) => swap(o, 'spec', 'build'), 'build must come after spec'],
    ['the gate above the build', (o: string[]) => swap(o, 'build', 'gate'), 'gate must come after build'],
    ['the PR above the push', (o: string[]) => swap(o, 'push', 'pr'), 'pr must come after push'],
    [
      'the preview above the gate',
      (o: string[]) => [
        ...o.slice(0, o.indexOf('gate')),
        'preview',
        'gate',
        ...o.slice(o.indexOf('gate') + 1).filter((id) => id !== 'preview'),
      ],
      'preview must come after gate',
    ],
    [
      'the intent check above the review',
      (o: string[]) => swap(o, 'review', 'intent'),
      'intent must come after review',
    ],
    ['the claim off the front', (o: string[]) => swap(o, 'claim', 'spec'), 'claim must stay first'],
    ['the hand-off off the end', (o: string[]) => swap(o, 'handoff', 'summary'), 'handoff must stay last'],
    [
      'a step missing',
      (o: string[]) => without(o, 'ci'),
      'order: it must list every step of the Standard workflow once (missing: ci)',
    ],
    ['a step twice', (o: string[]) => [...o, 'ci'], 'order: "ci" is listed twice'],
  ])('rejects %s, naming the pair', (_, change, message) => {
    const r = validateTweaks('standard', { order: change([...STANDARD]) })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe(message)
  })

  it('moves a step a place at a time, and says why it cannot', () => {
    const order = [...WORKFLOW_PRESET_DEFS.standard.steps]
    const up = moveStep('standard', order, 'preview', 'up')
    expect(up.ok && up.order.indexOf('preview')).toBe(order.indexOf('preview') - 1)
    expect(moveStep('standard', order, 'build', 'up')).toEqual({
      ok: false,
      reason: 'build must come after spec',
    })
    expect(moveStep('standard', order, 'claim', 'up')).toEqual({
      ok: false,
      reason: 'claim is already first',
    })
    expect(moveStep('standard', order, 'handoff', 'down')).toEqual({
      ok: false,
      reason: 'handoff is already last',
    })
    expect(moveStep('standard', order, 'spec', 'up')).toEqual({ ok: false, reason: 'claim must stay first' })
    expect(moveStep('standard', order, 'summary', 'down')).toEqual({
      ok: false,
      reason: 'handoff must stay last',
    })
  })

  it('hands the graph the reasons: every step says whether it can move up and down', () => {
    const w = resolveWorkflow('standard', undefined, 'mid')
    const by = Object.fromEntries(w.steps.map((s) => [s.id, s.moveBlocked]))
    expect(by.build).toEqual({ up: 'build must come after spec', down: 'gate must come after build' })
    expect(by.claim.up).toBe('claim is already first')
    expect(by.handoff.down).toBe('handoff is already last')
    expect(by.review).toEqual({ up: 'review must come after gate', down: null })
    expect(by.preview.up).toBeNull()
  })

  it('applies a saved order and marks the steps that moved', () => {
    const order = swap([...STANDARD], 'review', 'preview') as WorkflowStepId[]
    const w = resolveWorkflow('standard', { order }, 'mid')
    expect(w.steps.map((s) => s.id)).toEqual(order)
    expect(w.steps.filter((s) => s.edited.moved).map((s) => s.id)).toEqual(['preview', 'review'])
    expect(w.tweaked).toBe(true)
  })
})

describe('the values (A9)', () => {
  const problem = (input: unknown) => {
    const r = validateTweaks('standard', input)
    return r.ok ? null : r.error
  }

  it('accepts the efforts auto, low, medium and high, and nothing else', () => {
    for (const effort of ['auto', 'low', 'medium', 'high'])
      expect(validateTweaks('standard', { steps: { build: { effort } } }).ok, effort).toBe(true)
    expect(problem({ steps: { build: { effort: 'max' } } })).toBe(
      'steps.build.effort: one of auto, low, medium, high',
    )
    expect(problem({ steps: { build: { effort: 3 } } })).toContain('steps.build.effort')
  })

  it('refuses an effort on a step that runs no agent', () => {
    expect(problem({ steps: { gate: { effort: 'high' } } })).toContain('gate runs no agent of its own')
  })

  it('takes rounds as whole numbers from 0 to 12 per complexity', () => {
    for (const n of [0, 1, 12])
      expect(validateTweaks('standard', { rounds: { mid: n } }).ok, String(n)).toBe(true)
    for (const n of [-1, 13, 1.5, '2', null, NaN])
      expect(problem({ rounds: { mid: n } }), String(n)).toBe('rounds.mid: a whole number from 0 to 12')
  })

  it('refuses every key a step has no setting for: an instruction text and a position among them', () => {
    expect(problem({ steps: { build: { instructions: 'x' } } })).toBe(
      'steps.build: unknown key "instructions" (enabled and effort)',
    )
    expect(problem({ steps: { build: { instructions: '' } } })).toContain('unknown key "instructions"')
    expect(problem({ steps: { spec: { effort: 'high', foo: 1 } } })).toContain('unknown key "foo"')
    for (const key of ['x', 'y', 'position'])
      expect(problem({ steps: { spec: { [key]: 1 } } }), key).toContain(`unknown key "${key}"`)
    expect(problem({ x: 1 })).toBe('unknown key "x": a tweak has order, steps, agents and rounds')
    expect(problem({ instructions: 'x' })).toContain('unknown key "instructions"')
    expect(problem({ steps: { build: { enabled: false } } })).toBe('build is locked: it cannot be turned off')
    expect(validateTweaks('standard', { steps: { spec: { effort: 'high' } } }).ok).toBe(true)
  })

  it('reports every problem, the first one as the error', () => {
    const r = validateTweaks('standard', { rounds: { mid: 99 }, steps: { build: { enabled: false }, x: {} } })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.errors).toHaveLength(3)
      expect(r.error).toBe(r.errors[0])
    }
  })

  it('normalizes away what is the preset default, and to null when nothing is left', () => {
    const tweak: PresetTweak = {
      order: [...WORKFLOW_PRESET_DEFS.standard.steps],
      steps: {
        build: { enabled: true, effort: 'auto' },
        intent: { effort: 'auto' },
        spec: { effort: 'high' },
      },
      rounds: { low: 0, mid: 1, high: 4, max: 10 },
    }
    expect(normalizeTweaks('standard', tweak)).toEqual({
      steps: { spec: { effort: 'high' } },
      rounds: { high: 4 },
    })
    expect(normalizeTweaks('standard', { order: [...WORKFLOW_PRESET_DEFS.standard.steps] })).toBeNull()
    expect(normalizeTweaks('standard', {})).toBeNull()
    expect(normalizeTweaks('standard', null)).toBeNull()
    expect(normalizeTweaks('standard', { steps: { build: {} }, rounds: {} })).toBeNull()
    // Maximum's own default effort is not a tweak; auto is.
    expect(normalizeTweaks('maximum', { steps: { build: { effort: 'high' } } })).toBeNull()
    expect(normalizeTweaks('maximum', { steps: { build: { effort: 'auto' } } })).toEqual({
      steps: { build: { effort: 'auto' } },
    })
  })
})

describe('a tweak the catalogue no longer matches (A10)', () => {
  it('resolves to the default workflow and never throws', () => {
    const stale = {
      order: ['claim', 'gone', 'build', 'spec', 'gate'],
      steps: { gone: { enabled: false }, build: { enabled: false, effort: 'bogus' }, ci: 'nope' },
      rounds: { mid: 99, huge: 3 },
      agents: { build: 7, gone: 'x', gate: 'y', 'review.first': 'z' },
      extra: true,
    }
    const w = resolveWorkflow('standard', stale, 'mid')
    expect(w.steps.map((s) => s.id)).toEqual(STANDARD)
    expect(w.rounds).toEqual({ low: 0, mid: 1, high: 3, max: 10 })
    expect(w.tweaked).toBe(false)
    for (const junk of [null, undefined, 3, 'x', [], { steps: 4 }, { order: 'a' }, { rounds: [] }])
      expect(() => resolveWorkflow('standard', junk, 'mid')).not.toThrow()
  })

  it('ignores the unknown ids of an order that is otherwise valid, and keeps the valid parts', () => {
    const order = [
      'claim',
      'spec',
      'build',
      'gate',
      'preview',
      'review',
      'intent',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ]
    const w = resolveWorkflow(
      'standard',
      {
        order: [...order.slice(0, 4), 'gone', ...order.slice(4), 'retired'],
        steps: { ci: { enabled: false }, retired: {} },
      },
      'mid',
    )
    expect(w.steps.map((s) => s.id)).toEqual(order)
    expect(w.steps.find((s) => s.id === 'ci')!.skipped?.reason).toBe('off')
  })

  it('reads a project’s stored tweaks leniently', () => {
    expect(readProjectTweaks(null)).toEqual({})
    expect(readProjectTweaks('x')).toEqual({})
    expect(
      readProjectTweaks({
        standard: { rounds: { mid: 2, high: 99 } },
        light: { steps: { build: { enabled: false } } },
        gone: {},
      }),
    ).toEqual({ standard: { rounds: { mid: 2 } } })
  })
})

describe('the effort (A11)', () => {
  it('follows the complexity with auto: low, medium, medium, high', () => {
    const levels = COMPLEXITIES.map(
      (level) =>
        resolveWorkflow('standard', undefined, level).steps.find((s) => s.id === 'build')!.effortLevel,
    )
    expect(levels).toEqual(['low', 'medium', 'medium', 'high'])
    expect(resolveWorkflow('standard').steps.find((s) => s.id === 'build')!.effortLevel).toBeNull()
    expect(resolveWorkflow('standard').steps.find((s) => s.id === 'build')!.effort).toBe('auto')
  })

  it('lets an explicit effort win, and has the intent check follow the complexity in every preset', () => {
    const tweak = { steps: { build: { effort: 'high' as const }, spec: { effort: 'low' as const } } }
    const w = resolveWorkflow('standard', tweak, 'low')
    expect(w.steps.find((s) => s.id === 'build')!.effortLevel).toBe('high')
    expect(w.steps.find((s) => s.id === 'build')!.edited.effort).toBe(true)
    // Content has no intent check: every other preset runs it at the complexity's effort.
    const byLevel = { low: 'low', mid: 'medium', high: 'medium', max: 'high' } as const
    for (const preset of WORKFLOW_PRESETS.filter((p) => WORKFLOW_PRESET_DEFS[p].steps.includes('intent')))
      for (const level of COMPLEXITIES)
        expect(
          resolveWorkflow(preset, undefined, level).steps.find((s) => s.id === 'intent')!.effortLevel,
        ).toBe(byLevel[level])
    const raised = resolveWorkflow('standard', { steps: { intent: { effort: 'medium' } } }, 'mid')
    expect(raised.steps.find((s) => s.id === 'intent')!.effortLevel).toBe('medium')
  })
})

describe('the phases a round needs (A12)', () => {
  it('counts the runs of each kind per preset', () => {
    expect(runs('standard')).toEqual({ spec: 1, env: 1, verify: 1, hunt: 2, refute: 1, merge: 1 })
    expect(runs('light')).toEqual({ hunt: 1 })
    expect(runs('thorough')).toEqual({ spec: 1, env: 1, verify: 1, hunt: 3, refute: 1, merge: 1 })
    expect(runs('maximum')).toEqual({ spec: 2, env: 2, verify: 2, hunt: 6, refute: 2, merge: 2 })
  })

  it('lists them in the order the cycle runs them', () => {
    expect(reviewPhaseRuns(resolveWorkflow('standard', undefined, 'mid')).map((p) => p.phase)).toEqual([
      'spec',
      'env',
      'verify',
      'hunt',
      'refute',
      'merge',
    ])
  })

  it('is empty for a low ticket, a review switched off and a review with no rounds', () => {
    for (const preset of WORKFLOW_PRESETS) expect(runs(preset, 'low')).toEqual({})
    expect(runs('standard', 'mid', { steps: { review: { enabled: false } } })).toEqual({})
    expect(runs('standard', 'high', { rounds: { high: 0 } })).toEqual({})
  })

  it('follows a review a human gave a low ticket', () => {
    expect(runs('standard', 'low', { rounds: { low: 1 } })).toEqual({
      spec: 1,
      env: 1,
      verify: 1,
      hunt: 2,
      refute: 1,
      merge: 1,
    })
  })
})

describe('the phases a round needs by its shape', () => {
  const shaped = (id: WorkflowPresetId, shape: 'first' | 'later' | 'delta') =>
    Object.fromEntries(
      reviewPhaseRuns(resolveWorkflow(id, undefined, 'high'), shape).map((p) => [p.phase, p.expected]),
    )

  it('drops the spec after round 1, and narrows a delta round to verify and one hunt per review', () => {
    expect(shaped('standard', 'first')).toEqual({ spec: 1, env: 1, verify: 1, hunt: 2, refute: 1, merge: 1 })
    expect(shaped('standard', 'later')).toEqual({ env: 1, verify: 1, hunt: 2, refute: 1, merge: 1 })
    expect(shaped('standard', 'delta')).toEqual({ verify: 1, hunt: 1 })
    expect(shaped('thorough', 'later')).toEqual({ env: 1, verify: 1, hunt: 3, refute: 1, merge: 1 })
    expect(shaped('thorough', 'delta')).toEqual({ verify: 1, hunt: 1 })
    expect(shaped('maximum', 'later')).toEqual({ env: 2, verify: 2, hunt: 6, refute: 2, merge: 2 })
    expect(shaped('maximum', 'delta')).toEqual({ verify: 2, hunt: 2 })
  })

  it('keeps Light as it is in every round: it has no delta round', () => {
    for (const shape of ['first', 'later', 'delta'] as const)
      expect(shaped('light', shape)).toEqual({ hunt: 1 })
    expect(reviewOf('light', 'high').review!.perDeltaRound).toBeNull()
    expect(reviewOf('light', 'high').review!.runs[0]!.delta).toBeNull()
  })

  it('gives each run the arguments of a later and of a delta round, the Team agent kept at each token', () => {
    const [run] = reviewOf('standard', 'high').review!.runs
    expect(run!.later).toEqual({
      phasesArg: 'env,verify,hunt,hunt,refute,merge',
      agentsArg: 'env,verify,hunt,hunt,refute,merge',
    })
    expect(run!.delta).toEqual({
      phasesArg: 'verify,hunt,refute,merge',
      agentsArg: 'verify,hunt,refute,merge',
    })
    const thorough = reviewOf('thorough', 'high').review!.runs[0]!
    expect(thorough.delta!.phasesArg).toBe('verify,hunt,refute,merge')
    const picked = resolveWorkflow('standard', { agents: { 'review.hunt-a': 'acme' } }, 'high', ['acme'])
    const pickedRun = picked.steps.find((s) => s.id === 'review')!.review!.runs[0]!
    expect(pickedRun.delta!.agentsArg).toBe('verify,acme,refute,merge')
    expect(pickedRun.later.agentsArg).toBe('env,verify,acme,hunt,refute,merge')
    for (const r of reviewOf('maximum', 'high').review!.runs) {
      expect(r.later.phasesArg.split(',')).not.toContain('spec')
      expect(r.delta!.phasesArg).toBe('verify,hunt,refute,merge')
    }
  })

  it('names the two records once', () => {
    expect(REVIEW_ROUND_RECORDS.delta).toEqual({ phase: 'review', note: 'delta round' })
    expect(REVIEW_ROUND_RECORDS.baseUnchanged).toEqual({ phase: 'merge', note: 'base unchanged' })
  })
})

describe('what the human edited', () => {
  it('marks the steps, the tweak and the rounds, and keeps the hand-off the preset words', () => {
    const tweak = {
      steps: { build: { effort: 'high' as const }, ci: { enabled: false } },
      agents: { build: 'acme-dev' },
      rounds: { mid: 3 },
    }
    const w = resolveWorkflow('standard', tweak, 'mid', ['acme-dev'])
    const build = w.steps.find((s) => s.id === 'build')!
    expect(build.handoff).toBe(WORKFLOW_STEPS.build.handoff)
    expect(build.edited).toEqual({ enabled: false, effort: true, agent: true, moved: false, any: true })
    expect(w.steps.find((s) => s.id === 'ci')!.edited.enabled).toBe(true)
    expect(w.steps.find((s) => s.id === 'gate')!.edited.any).toBe(false)
    expect(w.rounds.mid).toBe(3)
    expect(w.defaultRounds.mid).toBe(1)
    expect(reviewOf('standard', 'mid', tweak).review!.rounds).toBe(3)
    expect(w.tweak).toEqual({
      steps: { build: { effort: 'high' }, ci: { enabled: false } },
      agents: { build: 'acme-dev' },
      rounds: { mid: 3 },
    })
  })

  it("serves the preset's hand-off wording for every step and never marks one as edited by text (A4, A8)", () => {
    for (const preset of WORKFLOW_PRESETS)
      for (const level of COMPLEXITIES) {
        const w = resolveWorkflow(preset, { steps: { build: { instructions: 'x' } } }, level)
        expect(w.tweaked, `${preset} ${level}`).toBe(false)
        expect(w.tweak).toBeNull()
        for (const step of w.steps) {
          expect(step.handoff.length).toBeGreaterThan(0)
          expect(Object.keys(step.edited).sort()).toEqual(['agent', 'any', 'effort', 'enabled', 'moved'])
          expect(step.handoff).not.toBe('x')
        }
      }
    // The flow variants of the wording still read from the preset, not from a stored value.
    expect(stepHandoff('thorough', 'intent')).toContain('an ordinary round of the budget')
    expect(
      resolveWorkflow('standard', { steps: { build: { instructions: 'x' } } }, 'mid').steps[2]!.handoff,
    ).toBe(WORKFLOW_STEPS.build.handoff)
  })

  it('drops a stored instruction when reading, and keeps what sits beside it (A8)', () => {
    expect(
      readProjectTweaks({
        standard: { steps: { build: { instructions: 'x', effort: 'high' }, spec: { instructions: 'y' } } },
        light: { steps: { intent: { instructions: 'z' } } },
      }),
    ).toEqual({ standard: { steps: { build: { effort: 'high' } } } })
    expect(
      JSON.stringify(
        readProjectTweaks({ standard: { instructions: 'x', steps: { ci: { instructions: 'q' } } } }),
      ),
    ).not.toContain('instructions')
  })

  it("reads a retired kind's tweak as Standard's for the principal kind only (C1; round 4, C7)", () => {
    const saved = {
      music: { steps: { build: { effort: 'high' } } },
      writing: { steps: { build: { effort: 'low' } } },
    }
    expect(readProjectTweaks(saved, undefined, 'music').standard?.steps?.build?.effort).toBe('high')
    expect(readProjectTweaks(saved, undefined, 'writing').standard?.steps?.build?.effort).toBe('low')
    // Another kind's tweak is not Standard's: a software project's Standard reads neither key (C7).
    expect(readProjectTweaks(saved).standard).toBeUndefined()
    expect(
      readProjectTweaks({ writing: { steps: { build: { effort: 'low' } } } }, undefined, 'software').standard,
    ).toBeUndefined()
    expect(
      readProjectTweaks({ writing: { steps: { build: { effort: 'low' } } } }, undefined, 'music').standard,
    ).toBeUndefined()
  })

  it('is per preset: a tweak of one leaves the others as shipped', () => {
    const tweak: PresetTweak = { rounds: { mid: 5 } }
    expect(resolveWorkflow('thorough', tweak).rounds.mid).toBe(5)
    expect(resolveWorkflow('thorough').rounds.mid).toBe(2)
  })
})

describe('the Content preset (A6, A10, A11, A14)', () => {
  const CONTENT = ['claim', 'build', 'gate', 'rounds', 'summary', 'handoff']

  it('has the steps claim, build, gate, human rounds, summary and hand-off, and no review, preview, CI or code delivery', () => {
    expect(ids('content')).toEqual(CONTENT)
    expect(WORKFLOW_PRESET_DEFS.content.pickable).toBe(false)
    for (const complexity of COMPLEXITIES) {
      expect(resolveWorkflow('content', undefined, complexity).steps.some((s) => s.id === 'review')).toBe(
        false,
      )
      expect(runs('content', complexity)).toEqual({})
    }
  })

  it('locks the human rounds on and gives them no effort, no span and no review budget', () => {
    const rounds = WORKFLOW_STEPS.rounds
    expect([rounds.agent, rounds.lock, rounds.span, rounds.handoff.length > 20]).toEqual([
      'you',
      'always',
      null,
      true,
    ])
    const step = resolveWorkflow('content', undefined, 'high').steps.find((s) => s.id === 'rounds')!
    expect([step.effort, step.skipped, step.enabled]).toEqual([null, null, true])
  })

  it('is not offered as an addable step to any workflow, Content included', () => {
    expect(addableSteps(WORKFLOW_PRESET_DEFS.standard.steps)).not.toContain('rounds')
    expect(addableSteps([...WORKFLOW_PRESET_DEFS.content.steps])).not.toContain('rounds')
    expect(addStep(WORKFLOW_PRESET_DEFS.standard.steps, 'rounds')).toEqual({
      ok: false,
      reason: 'rounds is part of its preset and cannot be added',
    })
  })

  it('keeps the locked steps of a copy of Standard without asking for the human rounds it does not have', () => {
    expect(customOrderProblem([...WORKFLOW_PRESET_DEFS.standard.steps])).toBe(null)
    expect(customOrderProblem([...CONTENT], WORKFLOW_PRESET_DEFS.content.steps)).toBe(null)
    expect(
      customOrderProblem(
        CONTENT.filter((id) => id !== 'rounds'),
        WORKFLOW_PRESET_DEFS.content.steps,
      ),
    ).toBe('rounds is locked: it cannot be removed')
  })
})

describe('the tag map (A3, A6)', () => {
  const VALID = ['light', 'standard', 'thorough', 'maximum', 'content', 'custom-abcdef12']

  it('refuses a patch longer than the map holds before reading it, so its cost stays linear', () => {
    const big: Record<string, string> = {}
    for (let i = 0; i < WORKFLOW_TAGS_MAX + 1; i++) big[`tag${i}`] = 'light'
    const r = applyTagPatch({}, big, VALID)
    expect(r).toEqual({ ok: false, errors: [`tags: a patch names at most ${WORKFLOW_TAGS_MAX} tags`] })
  })

  it('refuses a tag named __proto__ instead of reporting it saved', () => {
    const r = applyTagPatch({}, JSON.parse('{"__proto__":"light","Brand":"content"}'), VALID)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join('; ')).toContain('"__proto__" is not a tag name')
  })

  it('stores a patch: a key sets its tag, null removes it, the tags it does not name stay', () => {
    const first = applyTagPatch({}, { Brand: 'light', UI: 'content' }, VALID)
    expect(first).toEqual({ ok: true, tags: { Brand: 'light', UI: 'content' } })
    const next = applyTagPatch(first.ok ? first.tags : {}, { LinkedIn: 'light', UI: null }, VALID)
    expect(next).toEqual({ ok: true, tags: { Brand: 'light', LinkedIn: 'light' } })
  })

  it('trims a tag, and keeps the stored spelling of a tag the map already has in any casing', () => {
    const r = applyTagPatch({ Brand: 'light' }, { '  brand ': 'content', ' Security ': 'standard' }, VALID)
    expect(r).toEqual({ ok: true, tags: { Brand: 'content', Security: 'standard' } })
    const cased = applyTagPatch({}, { '  Design  ': 'light' }, VALID)
    expect(cased).toEqual({ ok: true, tags: { Design: 'light' } })
  })

  it('refuses each bad case, naming it, and applies none of the patch', () => {
    const stored = { Brand: 'light' }
    const long = 'x'.repeat(41)
    const many = Object.fromEntries(Array.from({ length: WORKFLOW_TAGS_MAX }, (_, i) => [`t${i}`, 'light']))
    const cases: [unknown, RegExp][] = [
      [{ '   ': 'light' }, /must be 1 to 40 characters/],
      [{ [long]: 'light' }, /must be 1 to 40 characters/],
      [{ UI: 'nope' }, /give null or one of light, standard/],
      [{ UI: 5 }, /give null or one of/],
      [{ UI: 'light', ui: 'content' }, /"ui" is given twice/],
      [{ UI: 'light', Brand: 'nope' }, /"Brand" maps to "nope"/],
      ['not a map', /an object of tag -> workflow id/],
    ]
    for (const [patch, error] of cases) {
      const r = applyTagPatch(stored, patch, VALID)
      expect(r.ok, JSON.stringify(patch)).toBe(false)
      if (!r.ok) expect(r.errors.join(' '), JSON.stringify(patch)).toMatch(error)
    }
    const full = applyTagPatch(many, { extra: 'light' }, VALID)
    expect(full.ok).toBe(false)
    expect(!full.ok && full.errors.join(' ')).toContain(`at most ${WORKFLOW_TAGS_MAX} tags`)
    expect(applyTagPatch(stored, { UI: 'custom-abcdef12' }, VALID)).toEqual({
      ok: true,
      tags: { Brand: 'light', UI: 'custom-abcdef12' },
    })
  })

  it('reads a stored map leniently: a tag with no string value is dropped, a dead value stays', () => {
    expect(readWorkflowTags(null)).toEqual({})
    expect(readWorkflowTags({ Brand: 'light', '': 'light', Bad: 3, Gone: 'custom-deadbeef00' })).toEqual({
      Brand: 'light',
      Gone: 'custom-deadbeef00',
    })
  })
})

describe('which workflow a ticket follows (A6)', () => {
  const map = { Brand: 'light', UI: 'maximum', Dead: 'custom-deadbeef00' }
  const live = (id: string) =>
    id !== 'custom-deadbeef00' && (WORKFLOW_PRESETS as readonly string[]).includes(id)
  const pick = (own: string | null, tags: string[], tagMap: Record<string, string> | null = map) =>
    pickWorkflow({ own, tags, tagMap, live, project: 'standard' })

  it('takes the own workflow first, then the first matching tag in the ticket order, then the project', () => {
    expect(pick('thorough', ['Brand'])).toEqual({ id: 'thorough', source: 'own', tag: null, fellBack: null })
    expect(pick(null, ['Implementation', 'brand', 'UI'])).toEqual({
      id: 'light',
      source: 'tag',
      tag: 'brand',
      fellBack: null,
    })
    expect(pick(null, ['UI', 'Brand']).id).toBe('maximum')
    expect(pick(null, ['Implementation'])).toEqual({
      id: 'standard',
      source: 'project',
      tag: null,
      fellBack: null,
    })
    expect(pick(null, [], null)).toEqual({ id: 'standard', source: 'project', tag: null, fellBack: null })
  })

  it('skips a stale own id and a tag whose workflow is gone, and says which own id it skipped', () => {
    expect(pick('custom-gone000000', ['UI'])).toEqual({
      id: 'maximum',
      source: 'tag',
      tag: 'UI',
      fellBack: 'custom-gone000000',
    })
    expect(pick('custom-gone000000', ['Dead'])).toEqual({
      id: 'standard',
      source: 'project',
      tag: null,
      fellBack: 'custom-gone000000',
    })
    expect(pick(null, ['Dead', 'UI']).id).toBe('maximum')
  })
})

// The names of the default Team agents. The human can rename, remove or replace the Team, so the preset and
// step text names none of them: which agent runs a step is shown live, from the Team, not written in the text.
const AGENT_NAMES =
  /\b(builders?|reviewers?|environments?|env|verif(?:y|ies)|hunts?|refutes?|merges?|runners?)\b|spec agent|intent agent/i
const agentNameIn = (text: string) => AGENT_NAMES.exec(text)?.[0] ?? null

describe('the preset and step text names no Team agent (criteria 1 and 2)', () => {
  it('names no Team agent in any preset description', () => {
    for (const id of WORKFLOW_PRESETS)
      expect(agentNameIn(WORKFLOW_PRESET_DEFS[id].description), id).toBeNull()
  })

  it('names no Team agent in the catalogue, the presets’ own text, or any resolved step and review phase, for every preset, complexity, tweak and Team', () => {
    const flatten = (list: readonly { what: string; children?: readonly unknown[] }[]): string[] =>
      list.flatMap((s) => [s.what, ...flatten((s.children ?? []) as typeof list)])
    const texts: [string, string][] = []
    for (const id of WORKFLOW_STEP_IDS) {
      texts.push(
        [`catalogue ${id} what`, WORKFLOW_STEPS[id].what],
        [`catalogue ${id} handoff`, WORKFLOW_STEPS[id].handoff],
      )
    }
    for (const id of WORKFLOW_PRESETS)
      for (const [step, own] of Object.entries(WORKFLOW_PRESET_DEFS[id].text))
        for (const [kind, line] of Object.entries(own ?? {})) texts.push([`${id} text ${step} ${kind}`, line])
    const tweaks: (object | null)[] = [
      null,
      { steps: { spec: { enabled: false } } },
      { steps: { intent: { enabled: false } } },
      { steps: { preview: { enabled: false } } },
      { steps: { ci: { enabled: false } } },
    ]
    const teams = [
      [],
      ['builder', 'acme-dev'],
      ['reviewer', 'env', 'hunt', 'verify', 'refute', 'merge', 'spec', 'intent', 'runner'],
    ]
    for (const id of WORKFLOW_PRESETS)
      for (const complexity of [null, ...COMPLEXITIES])
        for (const tweak of tweaks)
          for (const team of teams) {
            const w = resolveWorkflow(id, tweak, complexity, team)
            const where = `${id}/${complexity}/${JSON.stringify(tweak)}/${team.length}`
            for (const step of w.steps) {
              texts.push(
                [`${where} ${step.id} what`, step.what],
                [`${where} ${step.id} handoff`, step.handoff],
              )
            }
            const review = w.steps.find((s) => s.id === 'review')?.review
            if (review) {
              texts.push([`${where} review survival`, review.survival])
              for (const line of flatten([...review.phases, ...review.between]))
                texts.push([`${where} review phase`, line])
            }
          }
    const hits = texts
      .filter(([, text]) => agentNameIn(text) !== null)
      .map(([where, text]) => `${where}: ${text}`)
    expect(hits).toEqual([])
    expect(texts.length).toBeGreaterThan(500)
  })

  it('finds the forbidden words it scans for, so the scan above cannot pass by matching nothing', () => {
    for (const word of [
      'builder',
      'the reviewer',
      'an env file',
      'verify it',
      'the hunts',
      'refute',
      'merge',
      'runner',
      'spec agent',
      'intent agent',
    ])
      expect(agentNameIn(word), word).not.toBeNull()
    for (const word of [
      'the build step',
      'the intent check',
      'the base check',
      '/feature-review',
      'the ticket agent',
      'the human',
      'verification',
    ])
      expect(agentNameIn(word), word).toBeNull()
  })
})

// --- the levels of a kind without git (criteria 90 to 92) ---

const NO_GIT_KINDS = KINDS.filter((k): k is Exclude<Kind, 'software'> => k !== 'software')
const KIND_STANDARD = ['claim', 'brief', 'build', 'gate', 'intent', 'deliver', 'rounds', 'summary', 'handoff']
const KIND_LIGHT = ['claim', 'build', 'gate', 'intent', 'deliver', 'rounds', 'summary', 'handoff']
const KIND_ROUND_TABLE: Record<WorkflowPresetId, Record<Complexity, number>> = {
  light: { low: 0, mid: 1, high: 2, max: 3 },
  standard: { low: 0, mid: 1, high: 3, max: 10 },
  thorough: { low: 0, mid: 2, high: 4, max: 11 },
  maximum: { low: 0, mid: 3, high: 5, max: 12 },
  content: { low: 0, mid: 0, high: 0, max: 0 },
}
// `push-back` is the intent check's own word, not git's push: it is matched out.
const GIT_WORDS = /\b(branch(es)?|PRs?|pull requests?|CI|previews?|commits?|push(?!-back)(ed|es)?)\b/i
const NO_GIT_STEPS = ['spec', 'spec2', 'review', 'tests', 'preview', 'push', 'pr', 'ci']

describe('the levels of every kind without git (criteria 90 to 92)', () => {
  it('gives every kind the same step list for each level (90)', () => {
    for (const kind of NO_GIT_KINDS) {
      expect(levelDef(kind, 'light').steps, kind).toEqual(KIND_LIGHT)
      expect(levelDef(kind, 'standard').steps, kind).toEqual(KIND_STANDARD)
      expect(levelDef(kind, 'thorough').steps, kind).toEqual(KIND_STANDARD)
      expect(levelDef(kind, 'maximum').steps, kind).toEqual(KIND_STANDARD)
    }
  })

  it('puts the intent check after the gate and before the first human round, in every level', () => {
    for (const kind of NO_GIT_KINDS)
      for (const level of ['light', 'standard', 'thorough', 'maximum'] as const) {
        const steps = levelDef(kind, level).steps
        expect(steps.indexOf('intent'), `${kind} ${level}`).toBe(steps.indexOf('gate') + 1)
        expect(steps.indexOf('rounds'), `${kind} ${level}`).toBeGreaterThan(steps.indexOf('intent'))
      }
  })

  it('states the human-round count per complexity for each level, and locks the rounds step (91)', () => {
    for (const kind of NO_GIT_KINDS)
      for (const level of ['light', 'standard', 'thorough', 'maximum'] as const) {
        const w = resolveWorkflow(presetSourceWith(levelDef(kind, level)), undefined, null)
        expect(w.rounds, `${kind} ${level}`).toEqual(KIND_ROUND_TABLE[level])
        const rounds = resolveWorkflow(presetSourceWith(levelDef(kind, level)), undefined, 'mid').steps.find(
          (s) => s.id === 'rounds',
        )!
        expect(rounds.lock, kind).toBe('always')
      }
  })

  it('has no spec, review, test, preview, push, PR or CI step, and no text that names a PR, CI, branch, preview or commit (92)', () => {
    for (const kind of NO_GIT_KINDS)
      for (const level of ['light', 'standard', 'thorough', 'maximum'] as const) {
        const def = levelDef(kind, level)
        for (const id of NO_GIT_STEPS) expect(def.steps, `${kind} ${level}`).not.toContain(id)
        const texts = [
          def.description,
          ...Object.values(def.text).flatMap((words) => [words?.what, words?.handoff]),
        ]
        for (const text of texts)
          if (text !== undefined)
            expect(GIT_WORDS.exec(text)?.[0] ?? null, `${kind} ${level}: ${text}`).toBeNull()
      }
  })

  it('has no brief in Light, and its text names no brief', () => {
    for (const kind of NO_GIT_KINDS) {
      const def = levelDef(kind, 'light')
      expect(def.steps, kind).not.toContain('brief')
      // The words of the steps Light has: its brief-less steps name no brief.
      for (const [id, words] of Object.entries(def.text))
        for (const text of [words?.what, words?.handoff])
          if (text !== undefined && def.steps.includes(id as WorkflowStepId))
            expect(text, `${kind} ${id}`).not.toMatch(/\bthe brief\b/)
    }
  })

  it('has Thorough and Maximum check intent after each human round, as the rounds step says', () => {
    for (const kind of NO_GIT_KINDS) {
      expect(levelDef(kind, 'standard').text.rounds?.what ?? '', kind).not.toMatch(/after each round/)
      for (const level of ['thorough', 'maximum'] as const)
        expect(levelDef(kind, level).text.rounds?.what, `${kind} ${level}`).toMatch(
          /After each round the intent check runs/,
        )
    }
  })

  it('has Maximum at high effort on the build only (the brief runs as the ticket agent, with no effort), and every other level at the intent check only', () => {
    for (const kind of NO_GIT_KINDS) {
      expect(levelDef(kind, 'maximum').effort, kind).toEqual({ build: 'high', intent: 'auto' })
      // The brief is a step with no agent of its own: it has no effort to set, so no effort is served on it.
      expect(defaultEffort(presetSourceWith(levelDef(kind, 'maximum')), 'brief'), kind).toBeNull()
      for (const level of ['light', 'standard', 'thorough'] as const)
        expect(levelDef(kind, level).effort, `${kind} ${level}`).toEqual({ intent: 'auto' })
    }
  })

  it('describes Maximum of a kind without git as high effort on the build, not on the brief, which has no effort (round 5, C3)', () => {
    for (const kind of NO_GIT_KINDS) {
      const description = levelDef(kind, 'maximum').description
      expect(description, kind).toBe(
        'Thorough, with high effort on the build, and the most human rounds for each complexity.',
      )
      expect(description, kind).not.toContain('the brief')
    }
  })
})
