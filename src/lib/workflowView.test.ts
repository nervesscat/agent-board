import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { COMPLEXITIES } from './constants'
import { WORKFLOW_PRESETS, resolveWorkflow } from './workflow'
import {
  effortText,
  groupSubSteps,
  lockReasonText,
  moveReason,
  reviewHeaderText,
  reviewRoundsLine,
  roundsText,
  skipText,
  survivalText,
} from './workflowView'

const step = (workflow: ReturnType<typeof resolveWorkflow>, id: string) =>
  workflow.steps.find((s) => s.id === id)!

describe('how the graph words things', () => {
  it('writes rounds', () => {
    expect(roundsText(0)).toBe('no review rounds')
    expect(roundsText(1)).toBe('1 round')
    expect(roundsText(10)).toBe('10 rounds')
  })

  it('says no review, not round counts, for a workflow with no review step', () => {
    const rounds = [0, 1, 3, 10]
    expect(reviewRoundsLine(['claim', 'review', 'handoff'], rounds)).toBe('review rounds 0 / 1 / 3 / 10')
    expect(reviewRoundsLine(['claim', 'handoff'], rounds)).toBe('no review')
    expect(reviewHeaderText(['claim', 'review', 'handoff'], 3)).toBe('review: 3 rounds')
    expect(reviewHeaderText(['claim', 'handoff'], 3)).toBe('no review')
  })

  it('writes an effort chip: an explicit effort as it is, auto with the level it comes to', () => {
    const mid = resolveWorkflow('standard', null, 'mid')
    expect(effortText(step(mid, 'build'))).toBe('Auto: medium')
    expect(effortText(step(mid, 'intent'))).toBe('Auto: medium')
    expect(effortText(step(mid, 'gate'))).toBeNull()
    expect(effortText(step(resolveWorkflow('standard', null, null), 'build'))).toBe('Auto')
    expect(effortText(step(resolveWorkflow('maximum', null, 'mid'), 'build'))).toBe('High')
    expect(effortText(step(resolveWorkflow('standard', null, 'max'), 'review'))).toBe('Auto: high')
  })

  it('says why a step is not run', () => {
    const low = resolveWorkflow('standard', null, 'low')
    expect(skipText(step(low, 'spec'))).toBe('Skipped on low')
    expect(skipText(step(low, 'review'))).toBe('Skipped on low')
    expect(skipText(step(low, 'build'))).toBeNull()
    const off = resolveWorkflow('standard', { steps: { ci: { enabled: false } } }, 'mid')
    expect(skipText(step(off, 'ci'))).toBe('Off')
    const none = resolveWorkflow('standard', { rounds: { mid: 0 } }, 'mid')
    expect(skipText(step(none, 'review'))).toBe('No review rounds')
  })

  it('names the steps of a refused move as the graph does', () => {
    expect(moveReason('build must come after spec')).toBe('Build must come after Spec')
    expect(moveReason('claim must stay first')).toBe('Read and claim must stay first')
    expect(moveReason('handoff must stay last')).toBe('Hand-off must stay last')
    expect(moveReason('pr must come after push')).toBe('Pull request must come after Push')
  })

  it('has the reason the board gives for a move that breaks the order, in words the graph can use', () => {
    const w = resolveWorkflow('standard', null, 'mid')
    expect(moveReason(step(w, 'build').moveBlocked.up!)).toBe('Build must come after Spec')
    expect(step(w, 'preview').moveBlocked.up).toBeNull()
  })
})

describe('the sentences the page shows of the resolved workflow', () => {
  it('says each lock reason as the resolved step carries it (the served text keeps that English)', () => {
    for (const preset of WORKFLOW_PRESETS)
      for (const s of resolveWorkflow(preset, null, 'mid').steps) expect(lockReasonText(s)).toBe(s.lockReason)
  })

  it('says when a round survives as the resolved review does, with and without the round-end intent check', () => {
    for (const preset of WORKFLOW_PRESETS)
      for (const complexity of COMPLEXITIES)
        for (const tweak of [null, { steps: { intent: { enabled: false } } }]) {
          // Content has no review round (its rounds are the human's): there is no review to say.
          const found = step(resolveWorkflow(preset, tweak, complexity), 'review')
          if (!found) continue
          const review = found.review!
          expect(survivalText(preset, review)).toBe(review.survival)
        }
  })

  it('names the base check only in the sentences of a review that has one, in every language', () => {
    const dir = path.join(import.meta.dirname, '..', 'i18n', 'locales')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    expect(files.length).toBeGreaterThanOrEqual(20)
    for (const file of files) {
      const { survival } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).workflowView
      for (const key of ['standard', 'thoroughIntent']) {
        // The base check is the one answered NO.
        expect(survival[key], `${file} ${key}`).not.toContain('NO')
        expect(survival[`${key}MergeCheck`], `${file} ${key}`).toContain('NO')
      }
    }
  })

  it('words a refused move that stops at an end of the order', () => {
    expect(moveReason('build is already first')).toBe('Build is already first')
    expect(moveReason('handoff is already last')).toBe('Hand-off is already last')
  })
})

describe('groupSubSteps', () => {
  const review = (preset: (typeof WORKFLOW_PRESETS)[number]) =>
    step(resolveWorkflow(preset, null, 'mid'), 'review').review!

  it('puts verify and the hunts of Standard side by side, and every other phase on its own', () => {
    const items = groupSubSteps(review('standard').phases)
    expect(items.map((i) => (i.kind === 'single' ? i.step.id : i.steps.map((s) => s.id)))).toEqual([
      'review.spec',
      'review.env',
      ['review.verify', 'review.hunt-a', 'review.hunt-b'],
      'review.refute',
    ])
  })

  it('gives Thorough a third hunt in the parallel group, and Light no group at all', () => {
    const thorough = groupSubSteps(review('thorough').phases).find((i) => i.kind === 'parallel')
    expect(thorough?.kind === 'parallel' && thorough.steps.map((s) => s.id)).toEqual([
      'review.verify',
      'review.hunt-a',
      'review.hunt-b',
      'review.hunt-security',
    ])
    expect(groupSubSteps(review('light').phases).map((i) => i.kind)).toEqual(['single'])
  })

  it('leaves a second full review whole: its own phases are inside it, not beside it', () => {
    const items = groupSubSteps(review('maximum').phases)
    expect(items.every((i) => i.kind === 'single')).toBe(true)
    expect(items.map((i) => (i.kind === 'single' ? i.step.id : ''))).toEqual([
      'review.first',
      'review.second',
      'review.reconcile',
      'review.intent',
    ])
  })
})
