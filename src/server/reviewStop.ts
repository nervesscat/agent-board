/**
 * The review stop rule as a function. The served review text (workflow/review.md and its variants,
 * and the ticket agent's rules) is the rule the agent follows; this function is that same rule, so
 * the replay test can run it over the recorded rounds of a review. Change one, change the other.
 *
 * The rule, after review round `r` (the rounds so far are the input, the last one is round `r`):
 * 1. At least one confirmed finding and all of them minor: the minor-final-fix, one last fix pass, then the hand-off.
 *    A round with no confirmed finding is not this end unless it has no plausible finding either (the clean round).
 * 2. Round `r` reached the ceiling (budget + 3): the ceiling-final-fix. Medium and major findings are
 *    fixed in one last pass; the minor and plausible ones are the open list.
 * 3. The last two rounds each had half or more of their confirmed findings from the previous fix pass:
 *    the next fix pass is class-level (narrow or redesign the part that keeps producing the class).
 * 4. Otherwise the fix-and-review: the builder fixes the confirmed and plausible findings, then review.
 *
 * The served rule also needs the round to have no failed criterion and no merge-check failure for rule 1;
 * the caller checks those, since this function sees only the findings.
 */

export type ReviewSeverity = 'minor' | 'medium' | 'major'

export interface ReviewFinding {
  id: string
  severity: ReviewSeverity
  /** `refuted` findings never reach the rule; they are kept so a recorded round reads whole. */
  verdict: 'confirmed' | 'plausible' | 'refuted'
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
  confirmed: number
  fromPreviousFix: number
}

/** The ceiling of a review: its budget (the workflow's rounds for the complexity) plus three rounds. */
export const reviewCeiling = (budget: number) => budget + 3

const confirmedOf = (round: ReviewRound) => round.findings.filter((f) => f.verdict === 'confirmed')
const plausibleOf = (round: ReviewRound) => round.findings.filter((f) => f.verdict === 'plausible')

function regression(round: ReviewRound): RegressionNumbers {
  const confirmed = confirmedOf(round)
  return {
    round: round.round,
    confirmed: confirmed.length,
    fromPreviousFix: confirmed.filter((f) => f.fromPreviousFix).length,
  }
}

/** Half or more of the round's confirmed findings came from the previous fix pass (none: never). */
const isRegression = (n: RegressionNumbers) => n.confirmed > 0 && n.fromPreviousFix * 2 >= n.confirmed

/** The next step after the last of `rounds` (the round just reviewed), for a review with `budget` rounds. */
export function reviewStopStep(rounds: ReviewRound[], budget: number): ReviewStep {
  if (rounds.length === 0) throw new Error('reviewStopStep needs at least one reviewed round')
  const last = rounds[rounds.length - 1]!
  const confirmed = confirmedOf(last)
  const plausible = plausibleOf(last).map((f) => f.id)
  const ids = (list: ReviewFinding[]) => list.map((f) => f.id)

  // 1. Minor-only: at least one confirmed finding and all of them minor. A round with no confirmed finding
  //    ends the cycle only when it has no plausible one either (the clean round).
  if (confirmed.length > 0 ? confirmed.every((f) => f.severity === 'minor') : plausible.length === 0) {
    return { step: 'minor-final-fix', fix: ids(confirmed), open: plausible }
  }
  // 2. The ceiling: the last review of the cycle; medium and major are fixed, the rest is the open list.
  if (last.round >= reviewCeiling(budget)) {
    return {
      step: 'ceiling-final-fix',
      fix: ids(confirmed.filter((f) => f.severity !== 'minor')),
      open: [...ids(confirmed.filter((f) => f.severity === 'minor')), ...plausible],
    }
  }
  // 3. Two rounds in a row of regressions: the fix pass is class-level.
  const recent = rounds.slice(-2).map(regression)
  if (rounds.length >= 2 && recent.every(isRegression)) {
    return { step: 'class-level-fix', fix: [...ids(confirmed), ...plausible], measured: recent }
  }
  // 4. Otherwise the builder fixes what the round confirmed and what it found plausible.
  return { step: 'fix-and-review', fix: [...ids(confirmed), ...plausible] }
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
