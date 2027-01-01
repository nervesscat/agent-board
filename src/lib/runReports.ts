import type { TFunction } from 'i18next'

import { shared } from '#/i18n'

/**
 * Run reports: what a subagent records about how it did its run, before it hands back
 * (src/server/runReports.ts stores them; the templates ship under src/server/skill/review/run-reports).
 *
 * A report has structured fields wherever a value is compared or counted — times, counts, ratings, a
 * boolean per prescribed step — and named prose sections for everything else (RUN_REPORT_SECTIONS, then
 * the sections of that agent).
 */

/** The default subagents that write one report per run. An agent that works alone writes the builder's. */
export const RUN_REPORT_AGENTS = [
  'spec',
  'builder',
  'runner',
  'env',
  'verify',
  'hunt',
  'refute',
  'merge',
  'intent',
] as const
export type RunReportAgent = (typeof RUN_REPORT_AGENTS)[number]

/**
 * The counts each default agent reports, by key: the same keys are required and allowed, and a report
 * with another key, or without one of these, is refused. A project agent's report keeps counts of its own.
 */
export const RUN_REPORT_COUNTS: Record<RunReportAgent, readonly string[]> = {
  spec: ['criteria', 'questions', 'offHost'],
  builder: ['criteria', 'findingsFixed', 'tests', 'appliedAsProposed', 'adapted', 'writtenAnew', 'discarded'],
  env: ['services', 'failures', 'browserKits', 'cliSandboxes'],
  verify: [
    'criteria',
    'passed',
    'failed',
    'unverified',
    'reproduced',
    'traced',
    'offHost',
    'browserProbesDone',
    'browserProbesNotDone',
  ],
  hunt: [
    'candidates',
    'dropped',
    'kept',
    'patchesWritten',
    'patchNone',
    'reproduced',
    'traced',
    'browserProbesDone',
    'browserProbesNotDone',
  ],
  refute: ['candidates', 'reproduced', 'traced', 'refuted', 'major', 'medium', 'minor'],
  merge: ['conflicts', 'testsRun', 'newFailures'],
  intent: ['asks', 'doneAsAsked', 'doneDifferently', 'notDone', 'cannotJudge'],
  runner: ['phases', 'findings', 'rounds'],
}

/** The model a run can be set to on its hand-off or span start: the names the review skills pass for `model=`. */
export const RUN_REPORT_MODELS = ['opus', 'sonnet', 'haiku'] as const
/** The thinking effort a run can be set to: a hand-off records the level it resolved to, never `auto`. */
export const RUN_REPORT_EFFORTS = ['low', 'medium', 'high'] as const

/** A step of the agent's prescribed procedure: whether it was done, and what happened ('' when none). */
export type RunReportStep = { name: string; done: boolean; note: string }

/** Where the run's time went, in milliseconds. Free of prose, so a run's parts can be added up. */
export type RunReportTime = {
  readingMs: number
  runningMs: number
  waitingMs: number
  writingMs: number
  otherMs: number
}
export const RUN_REPORT_TIME_KEYS = ['readingMs', 'runningMs', 'waitingMs', 'writingMs', 'otherMs'] as const

/**
 * How a run's duration was obtained: measured on the work timeline, or unknown (a report without a run
 * keeps the agent's own figure only as reportedDurationMs, never as the duration). `self` is the source
 * rows written before `unknown` carry: the agent's own figure, which new reports never store.
 */
export type RunReportDurationSource = 'measured' | 'self' | 'unknown'

/** What every template's report carries as prose, whatever the agent. */
export const RUN_REPORT_SECTIONS = [
  'brief',
  'readRan',
  'problems',
  'gaps',
  'moreTime',
  'improvements',
] as const

/** The prose sections each default agent adds to the common ones. */
export const AGENT_SECTIONS: Record<RunReportAgent, readonly string[]> = {
  spec: ['intent', 'inferences', 'questions'],
  builder: ['approach', 'alternatives', 'selfTests', 'fixPass'],
  runner: ['scheduling', 'judging'],
  env: ['provisioning', 'freshness'],
  verify: ['evidence', 'unexercised'],
  hunt: ['techniques', 'surfaces', 'candidates'],
  refute: ['disproof', 'unsettled'],
  merge: ['conflicts'],
  intent: ['asked', 'compared', 'pushbacks'],
}

const SECTION_KEYS = [
  'brief',
  'readRan',
  'problems',
  'gaps',
  'moreTime',
  'improvements',
  'intent',
  'inferences',
  'questions',
  'approach',
  'alternatives',
  'selfTests',
  'fixPass',
  'scheduling',
  'judging',
  'provisioning',
  'freshness',
  'evidence',
  'unexercised',
  'techniques',
  'surfaces',
  'candidates',
  'disproof',
  'unsettled',
  'asked',
  'compared',
  'pushbacks',
  'conflicts',
] as const

/** A key of a report in words: `browserProbesNotDone` is "browser probes not done". */
export const spelledKey = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .toLowerCase()

/** A section key as the board shows it. An unknown key is spelled out as it is. */
export const runReportSectionLabel = (key: string, t: TFunction = shared.t): string =>
  ((SECTION_KEYS as readonly string[]).includes(key)
    ? t(`runReport.section.${key as (typeof SECTION_KEYS)[number]}`)
    : undefined) ??
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .replace(/^./, (c) => c.toUpperCase())

/** The label of a run's duration: measured, self-reported (legacy rows only), or plain. */
export const runReportDurationLabel = (source: RunReportDurationSource, t: TFunction = shared.t): string =>
  source === 'measured'
    ? t('runReport.durationMeasured')
    : source === 'self'
      ? t('runReport.durationSelf')
      : t('runReport.duration')

/** The sections a report of this agent should carry: the common ones, then its own. */
export function sectionsForAgent(agent: string): string[] {
  const kind = agent.trim().toLowerCase().split('/').at(-1) ?? ''
  const own = (AGENT_SECTIONS as Record<string, readonly string[]>)[kind] ?? []
  return [...RUN_REPORT_SECTIONS, ...own]
}

/** A run report as the API returns it (a run_reports row). */
export interface RunReport {
  id: number
  projectId: number
  ticketId: number
  /** The kind of run that wrote it: one of RUN_REPORT_AGENTS, or a project agent's name. */
  agent: string
  /** The review round it belongs to; null on a run outside a review. */
  round: number | null
  branch: string
  headSha: string
  /** The model and the effort of the run, as its hand-off or span start set them ('' when none did). */
  model: string
  effort: string
  /** The CLI the run ran in ('' when unknown), and where each of the three facts came from (recorded or requested). */
  cli: string
  modelSource: string
  effortSource: string
  cliSource: string
  /** The run it reports on: the id of its span start or hand-off, null when it was written without one. */
  runRef: number | null
  /** The agent that briefed it ('' when unknown). */
  briefedBy: string
  startedAt: string | null
  endedAt: string | null
  /** The duration the report reads back: measured on the work timeline when one covers the run. */
  durationMs: number
  durationSource: RunReportDurationSource
  /** The agent's own estimate, kept beside the measured duration (null when it gave none). */
  reportedDurationMs: number | null
  /** The review cycle the run belongs to: 1 until the ticket is sent back, then 2, and so on (null before cycles). */
  reviewCycle: number | null
  time: RunReportTime
  /** The agent's own rating 1–5 of the run's difficulty. */
  difficulty: number | null
  /** Written before `unverified` replaced it: null on a report written since. */
  confidence: number | null
  steps: RunReportStep[]
  counts: Record<string, number>
  /** What the run could not check, one string each (null on a report written before this field). */
  unverified: string[] | null
  sections: Record<string, string>
  author: string
  createdAt: string
}

/** A report in a list, with the ticket it is on (the project's list reads across tickets). */
export interface RunReportRow extends RunReport {
  ticketTitle: string
}

/** A name as it is compared: the last segment of a sub-identity (`orch/hunt-1` is `hunt-1`), lowercased. */
export const runNameSegment = (name: string) => name.trim().toLowerCase().split('/').at(-1) ?? ''

/**
 * The kind of run a name stands for: a known agent (`hunt`) or that agent's numbered worker (`hunt-1`).
 * A known name wins before the number is stripped, so a project agent actually named `hunt-1` is not
 * folded into `hunt`. A hunt may also carry a word (`hunt-security`, `hunt-security-2`), and Light's one
 * reviewer (`reviewer`) is a hunt; `huntress` or a bare `hunt-` is neither. The one exception to the
 * known-name rule is `reviewer` itself: even where the project has an agent of that name it counts as
 * `hunt`, for the review phases and for its run report alike, so one span or report named `reviewer` and
 * one named `hunt` (the hunt template's name) each clear both flags of Light's one review run.
 */
export function runKindOf(name: string, known: Set<string>) {
  const seg = runNameSegment(name)
  if (!seg) return null
  if (seg === 'reviewer' && known.has('hunt')) return 'hunt'
  if (known.has(seg)) return seg
  const base = seg.replace(/-\d+$/, '')
  if (base !== seg && known.has(base)) return base
  if (known.has('hunt') && (seg === 'reviewer' || /^hunt-[a-z][a-z0-9_]*(-\d+)?$/.test(seg))) return 'hunt'
  return null
}
