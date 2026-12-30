import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { type ReviewFinding, type ReviewRound, replayReviewCycle, reviewStopStep } from './reviewStop'

/**
 * Budgets the presets give (src/lib/workflow.ts): one round for a mid or high ticket of Light and Standard, four for a
 * high one of Thorough, ten for a max one of Standard. The cycle never runs past the budget.
 */
const BUDGETS = { one: 1, four: 4, ten: 10 } as const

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
        verdict: random() < 0.85 ? 'reproduced' : 'traced',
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

  it('round 4, the second regression in a row, makes the fix pass class-level with the measured numbers', () => {
    const step = reviewStopStep(recorded.slice(0, 4), BUDGETS.ten)
    expect(step).toEqual({
      step: 'class-level-fix',
      fix: expect.any(Array),
      measured: [
        { round: 3, reproduced: 7, fromPreviousFix: 4 },
        { round: 4, reproduced: 3, fromPreviousFix: 3 },
      ],
    })
  })

  it.each([
    ['one round', BUDGETS.one],
    ['four rounds', BUDGETS.four],
    ['ten rounds', BUDGETS.ten],
  ])('a budget of %s ends the cycle at that round, never later', (_name, budget) => {
    const end = replayReviewCycle(recorded, budget)!
    expect(recorded[end.endedAfter]!.round).toBe(budget)
    expect(end.step.step).toBe('last-round-fix')
  })

  it('the last round has every reproduced finding fixed, the minor one too, and only the traced one open', () => {
    // Round 6: five medium reproduced, one minor reproduced and one traced.
    const step = reviewStopStep(recorded.slice(0, 6), 6)
    expect(step.step === 'last-round-fix' && [step.fix.length, step.open.length]).toEqual([6, 1])
  })

  it('a minor-only round ends the cycle at once, with its minor findings fixed in the last pass', () => {
    const at17 = recorded.slice(0, recorded.findIndex((r) => r.round === 17) + 1)
    const step = reviewStopStep(at17, BUDGETS.ten)
    expect(step.step).toBe('minor-final-fix')
    expect(step.step === 'minor-final-fix' && step.fix).toHaveLength(4)
  })
})

describe('a round with only traced findings', () => {
  it('goes back to the builder, not to the minor-only end (no reproduced finding is not a minor-only round)', () => {
    const rounds: ReviewRound[] = [
      { round: 1, findings: [{ id: 'P1', severity: 'major', verdict: 'traced', fromPreviousFix: false }] },
    ]
    expect(reviewStopStep(rounds, BUDGETS.four)).toEqual({ step: 'fix-and-review', fix: ['P1'] })
    expect(replayReviewCycle(rounds, BUDGETS.four)).toBeNull()
  })
})

describe('no cycle runs past its budget', () => {
  it.each(Object.entries(BUDGETS))(
    'budget %s: a generated review of any mix ends by its last round',
    (_name, budget) => {
      for (const seed of [1, 7, 42, 1234, 99991]) {
        for (const bias of [0, 0.5, 1]) {
          const rounds = generatedRounds(seed, 60, bias)
          const end = replayReviewCycle(rounds, budget)
          expect(end, `seed ${seed} bias ${bias}`).not.toBeNull()
          expect(rounds[end!.endedAfter]!.round, `seed ${seed} bias ${bias}`).toBeLessThanOrEqual(budget)
        }
      }
    },
  )

  it('a review of only medium findings runs to its last round exactly and ends there', () => {
    const rounds: ReviewRound[] = Array.from({ length: 20 }, (_, i) => ({
      round: i + 1,
      findings: [{ id: `M${i + 1}`, severity: 'medium', verdict: 'reproduced', fromPreviousFix: false }],
    }))
    for (const budget of Object.values(BUDGETS)) {
      const end = replayReviewCycle(rounds, budget)!
      expect(rounds[end.endedAfter]!.round).toBe(budget)
      expect(end.step.step).toBe('last-round-fix')
    }
  })
})
