/**
 * The review stop rule as a function. The served review text (workflow/review.md and its variants,
 * and the ticket agent's rules) is the rule the agent follows; this function is that same rule, so
 * the replay test can run it over the recorded rounds of a review. Change one, change the other.
 *
 * The rule, after review round `r` (the rounds so far are the input, the last one is round `r`):
 * 1. At least one reproduced finding and all of them minor: the minor-final-fix, one last fix pass, then the hand-off.
 *    A round with no reproduced finding is not this end unless it has no traced finding either (the clean round).
 * 2. Round `r` reached the ceiling (budget + 3): the ceiling-final-fix. Medium and major findings are
 *    fixed in one last pass; the minor and traced ones are the open list.
 * 3. The last two rounds each had half or more of their reproduced findings from the previous fix pass:
 *    the next fix pass is class-level (narrow or redesign the part that keeps producing the class).
 * 4. Otherwise the fix-and-review: the builder fixes the reproduced and traced findings, then review.
 *
 * The served rule also needs the round to have no failed criterion (and no merge-check failure, where the workflow has that check) for rule 1;
 * the caller checks those, since this function sees only the findings.
 */

export type ReviewSeverity = 'minor' | 'medium' | 'major'

export interface ReviewFinding {
  id: string
  severity: ReviewSeverity
  /** `refuted` findings never reach the rule; they are kept so a recorded round reads whole. `confirmed` and `plausible` are the words rows written before the evidence split carry: they read as `reproduced` and `traced`. */
  verdict: 'reproduced' | 'traced' | 'confirmed' | 'plausible' | 'refuted'
  /** True when the finding came from the previous fix pass (the recorded origin `previous-fix`). */
  fromPreviousFix: boolean
}

export interface ReviewRound {
  round: number
  findings: ReviewFinding[]
}

export type ReviewStep =
  | { step: 'fix-and-review'; fix: string[] }
  | { step: 'class-level-fix'; fix: string[]; measured: RegressionNumbers[] }
  | { step: 'minor-final-fix'; fix: string[]; open: string[] }
  | { step: 'ceiling-final-fix'; fix: string[]; open: string[] }

/** The card's round badge shows from this round on. */
export const REVIEW_BADGE_FROM = 6

/**
 * The review round a ticket card shows: the highest round its spans and run reports carry, or null
 * below `REVIEW_BADGE_FROM`. Null entries (a span or a report with no round) count as none.
 */
export function reviewBadgeRound(rounds: ReadonlyArray<number | null>): number | null {
  const top = Math.max(0, ...rounds.map((r) => r ?? 0))
  return top >= REVIEW_BADGE_FROM ? top : null
}

export interface RegressionNumbers {
  round: number
  reproduced: number
  fromPreviousFix: number
}

/** The ceiling of a review: its budget (the workflow's rounds for the complexity) plus three rounds. */
export const reviewCeiling = (budget: number) => budget + 3

const reproducedOf = (round: ReviewRound) =>
  round.findings.filter((f) => f.verdict === 'reproduced' || f.verdict === 'confirmed')
const tracedOf = (round: ReviewRound) =>
  round.findings.filter((f) => f.verdict === 'traced' || f.verdict === 'plausible')

function regression(round: ReviewRound): RegressionNumbers {
  const reproduced = reproducedOf(round)
  return {
    round: round.round,
    reproduced: reproduced.length,
    fromPreviousFix: reproduced.filter((f) => f.fromPreviousFix).length,
  }
}

/** Half or more of the round's reproduced findings came from the previous fix pass (none: never). */
const isRegression = (n: RegressionNumbers) => n.reproduced > 0 && n.fromPreviousFix * 2 >= n.reproduced

/** The next step after the last of `rounds` (the round just reviewed), for a review with `budget` rounds. */
export function reviewStopStep(rounds: ReviewRound[], budget: number): ReviewStep {
  if (rounds.length === 0) throw new Error('reviewStopStep needs at least one reviewed round')
  const last = rounds[rounds.length - 1]!
  const reproduced = reproducedOf(last)
  const traced = tracedOf(last).map((f) => f.id)
  const ids = (list: ReviewFinding[]) => list.map((f) => f.id)

  // 1. Minor-only: at least one reproduced finding and all of them minor. A round with no reproduced finding
  //    ends the cycle only when it has no traced one either (the clean round).
  if (reproduced.length > 0 ? reproduced.every((f) => f.severity === 'minor') : traced.length === 0) {
    return { step: 'minor-final-fix', fix: ids(reproduced), open: traced }
  }
  // 2. The ceiling: the last review of the cycle; medium and major are fixed, the rest is the open list.
  if (last.round >= reviewCeiling(budget)) {
    return {
      step: 'ceiling-final-fix',
      fix: ids(reproduced.filter((f) => f.severity !== 'minor')),
      open: [...ids(reproduced.filter((f) => f.severity === 'minor')), ...traced],
    }
  }
  // 3. Two rounds in a row of regressions: the fix pass is class-level.
  const recent = rounds.slice(-2).map(regression)
  if (rounds.length >= 2 && recent.every(isRegression)) {
    return { step: 'class-level-fix', fix: [...ids(reproduced), ...traced], measured: recent }
  }
  // 4. Otherwise the builder fixes what the round reproduced and what it found traced.
  return { step: 'fix-and-review', fix: [...ids(reproduced), ...traced] }
}

/**
 * Runs the rule over recorded rounds in order and says where the cycle ends: the index (0-based) of
 * the round after which the step is final, and that step. Null when the recorded rounds run out first.
 */
export function replayReviewCycle(
  rounds: ReviewRound[],
  budget: number,
): { endedAfter: number; step: ReviewStep } | null {
  for (let i = 0; i < rounds.length; i++) {
    const step = reviewStopStep(rounds.slice(0, i + 1), budget)
    if (step.step === 'minor-final-fix' || step.step === 'ceiling-final-fix') {
      return { endedAfter: i, step }
    }
  }
  return null
}
