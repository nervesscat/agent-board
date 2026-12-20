import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  type ReviewFinding,
  type ReviewRound,
  replayReviewCycle,
  reviewCeiling,
  reviewStopStep,
} from './reviewStop'

/**
 * The workflow's review rounds per complexity (src/lib/workflow.ts, the full-cycle preset):
 * low 0, mid 1, high 3, max 10. The ceiling of each is that budget plus three.
 */
const BUDGETS = { low: 0, mid: 1, high: 3, max: 10 } as const

const fixture = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'long-review-rounds.json'), 'utf8'),
) as {
  rounds: {
    round: number
    findings: { id: string; severity: ReviewFinding['severity']; verdict: string; origin: string }[]
  }[]
}

/** The recorded rounds in the rule's shape: an origin of `previous-fix` is a finding of the previous fix pass. */
const recorded: ReviewRound[] = fixture.rounds.map((r) => ({
  round: r.round,
  findings: r.findings.map((f) => ({
    id: f.id,
    severity: f.severity,
    verdict: f.verdict as ReviewFinding['verdict'],
    fromPreviousFix: f.origin === 'previous-fix',
  })),
}))

/** A small seeded generator, so the generated rounds are the same on every run. */
function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function generatedRounds(seed: number, count: number, severityBias: number): ReviewRound[] {
  const random = generator(seed)
  const severities: ReviewFinding['severity'][] = ['minor', 'medium', 'major']
  return Array.from({ length: count }, (_, i) => ({
    round: i + 1,
    findings: Array.from({ length: Math.floor(random() * 7) }, (_, j) => {
      // severityBias > 0 pushes the mix to medium and major; 0 is an even mix.
      const pick = random() < severityBias ? 1 + Math.floor(random() * 2) : Math.floor(random() * 3)
      return {
        id: `R${i + 1}-${j}`,
        severity: severities[pick]!,
        verdict: random() < 0.85 ? 'confirmed' : 'plausible',
        fromPreviousFix: random() < 0.5,
      }
    }),
  }))
}

describe('the review stop rule over the recorded long review', () => {
  it('the fixture is the recorded rounds: 44 rounds, the round 34 gap kept out, every finding with its severity', () => {
    expect(recorded).toHaveLength(44)
    expect(recorded.map((r) => r.round)).not.toContain(34)
    expect(
      recorded.every((r) => r.findings.every((f) => ['minor', 'medium', 'major'].includes(f.severity))),
    ).toBe(true)
  })

  it('round 4, the second regression in a row, makes the fix pass class-level with the measured numbers (high budget)', () => {
    const step = reviewStopStep(recorded.slice(0, 4), BUDGETS.high)
    expect(step).toEqual({
      step: 'class-level-fix',
      fix: expect.any(Array),
      measured: [
        { round: 3, confirmed: 7, fromPreviousFix: 4 },
        { round: 4, confirmed: 3, fromPreviousFix: 3 },
      ],
    })
  })

  it('a high ticket (budget 3, ceiling 6) ends the cycle at round 6: the ceiling, with the open list', () => {
    expect(reviewCeiling(BUDGETS.high)).toBe(6)
    const end = replayReviewCycle(recorded, BUDGETS.high)!
    expect(recorded[end.endedAfter]!.round).toBe(6)
    expect(end.step.step).toBe('ceiling-final-fix')
    // Round 6: five medium confirmed, one minor confirmed and one plausible; the minor and the plausible stay open.
    expect(end.step).toEqual({
      step: 'ceiling-final-fix',
      fix: expect.any(Array),
      open: expect.any(Array),
    })
    if (end.step.step === 'ceiling-final-fix') {
      expect(end.step.fix).toHaveLength(5)
      expect(end.step.open).toHaveLength(2)
    }
  })

  it('the recorded review at its own budget (a low ticket, budget 0, ceiling 3) ends at round 3, by round 6 at the latest', () => {
    // The recorded ticket is a low ticket, so its budget is 0 and its ceiling is budget plus three (3).
    const end = replayReviewCycle(recorded, BUDGETS.low)!
    expect(end.step.step).toBe('ceiling-final-fix')
    expect(recorded[end.endedAfter]!.round).toBe(3)
    expect(recorded[end.endedAfter]!.round).toBeLessThanOrEqual(6)
  })

  it('a mid ticket (budget 1, ceiling 4) ends at round 4 and a low one (budget 0, ceiling 3) at round 3, never later', () => {
    const mid = replayReviewCycle(recorded, BUDGETS.mid)!
    expect(recorded[mid.endedAfter]!.round).toBe(4)
    expect(mid.step.step).toBe('ceiling-final-fix')
    const low = replayReviewCycle(recorded, BUDGETS.low)!
    expect(recorded[low.endedAfter]!.round).toBe(3)
    expect(low.step.step).toBe('ceiling-final-fix')
  })

  it('a max ticket (budget 10, ceiling 13) ends at round 13, before the minor-only round 17 that a longer budget would reach', () => {
    const max = replayReviewCycle(recorded, BUDGETS.max)!
    expect(recorded[max.endedAfter]!.round).toBe(13)
    expect(max.step.step).toBe('ceiling-final-fix')
  })

  it('a minor-only round ends the cycle at once, with its minor findings fixed in the last pass', () => {
    const at17 = recorded.slice(0, recorded.findIndex((r) => r.round === 17) + 1)
    const step = reviewStopStep(at17, BUDGETS.max)
    expect(step.step).toBe('minor-final-fix')
    expect(step.step === 'minor-final-fix' && step.fix).toHaveLength(4)
  })
})

describe('a round with only plausible findings', () => {
  it('goes back to the builder, not to the minor-only end (no confirmed finding is not a minor-only round)', () => {
    const rounds: ReviewRound[] = [
      { round: 1, findings: [{ id: 'P1', severity: 'major', verdict: 'plausible', fromPreviousFix: false }] },
    ]
    expect(reviewStopStep(rounds, BUDGETS.high)).toEqual({ step: 'fix-and-review', fix: ['P1'] })
    expect(replayReviewCycle(rounds, BUDGETS.high)).toBeNull()
  })
})

describe('no cycle runs past the ceiling, for any budget', () => {
  it.each(Object.entries(BUDGETS))(
    'budget %s: a generated review of any mix ends by its ceiling',
    (_name, budget) => {
      for (const seed of [1, 7, 42, 1234, 99991]) {
        for (const bias of [0, 0.5, 1]) {
          const rounds = generatedRounds(seed, 60, bias)
          const end = replayReviewCycle(rounds, budget)
          expect(end, `seed ${seed} bias ${bias}`).not.toBeNull()
          expect(rounds[end!.endedAfter]!.round, `seed ${seed} bias ${bias}`).toBeLessThanOrEqual(
            reviewCeiling(budget),
          )
        }
      }
    },
  )

  it('a review of only medium findings runs to the ceiling exactly and ends there', () => {
    const rounds: ReviewRound[] = Array.from({ length: 20 }, (_, i) => ({
      round: i + 1,
      findings: [{ id: `M${i + 1}`, severity: 'medium', verdict: 'confirmed', fromPreviousFix: false }],
    }))
    for (const budget of Object.values(BUDGETS)) {
      const end = replayReviewCycle(rounds, budget)!
      expect(rounds[end.endedAfter]!.round).toBe(reviewCeiling(budget))
      expect(end.step.step).toBe('ceiling-final-fix')
    }
  })
})
