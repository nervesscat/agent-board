import { COMPLEXITIES, COMPLEXITY_EFFORT, type Complexity } from './constants'
import { MAX_TAG_LENGTH, normalizeTag } from './tags'

/**
 * The workflow module: the order in which a ticket's agent delegates the build-and-review cycle (read
 * and claim, spec, build, gate, review rounds, preview, intent check, push, PR, CI, summary, hand-off),
 * as data. The board serves a project's active workflow to its agents (`get_workflow`) and the Workflow
 * page draws it as a graph; neither hard-codes the order.
 *
 * Pure and shared by the client and the server: no database, no I/O. The long procedure of each step is
 * markdown the server serves (src/server/skill/workflow/<id>.md); this file holds what the page and the
 * served text both show: the catalogue (every step the cycle can have), the presets (an ordered
 * list of those steps, the review rounds per complexity, an effort each), the tweaks a human saves on
 * top of a preset, and `resolveWorkflow`, which turns a preset and its tweaks into the resolved workflow.
 *
 * A *preset* (`light|standard|thorough|maximum`) is not the review *depth* (`light|standard|deep`):
 * the depth is how hard one review hunts, the preset is which steps and phases a ticket goes through.
 */

// --- ids ---

/**
 * The levels: what every project offers, Light to Maximum, and Content, which only a project with software offers.
 * A level is the software cycle for a project with software as its principal kind, and that kind's own version of
 * the level otherwise (`levelDef`).
 */
export const WORKFLOW_PRESETS = ['light', 'standard', 'thorough', 'maximum', 'content'] as const
export type WorkflowPresetId = (typeof WORKFLOW_PRESETS)[number]

/**
 * The nine default workflows of the kinds without git, retired: they are levels no longer. A stored one reads as
 * Standard (the migration rewrites the table columns; the JSON columns read it so), and an API request naming one is
 * stored as Standard. The kinds' own versions of the levels are what the kinds get instead (`levelDef`).
 */
export const RETIRED_KIND_PRESET_IDS = [
  'writing',
  'music',
  'art',
  'video',
  'research',
  'lawyer',
  'accountant',
  'cybersecurity',
  'life',
] as const
export type RetiredKindPresetId = (typeof RETIRED_KIND_PRESET_IDS)[number]

/** A kind of the project (`#/lib/kinds`): software, or one of the kinds without git. */
export type KindId = 'software' | RetiredKindPresetId

/** The name of each kind without git, as the Kinds settings and the default workflows name it. */
const KIND_NAMES: Readonly<Record<RetiredKindPresetId, string>> = {
  writing: 'Writing',
  music: 'Music',
  art: 'Art',
  video: 'Video',
  research: 'Research',
  lawyer: 'Lawyer',
  accountant: 'Accountant',
  cybersecurity: 'Cybersecurity',
  life: 'Life',
}

/** The preset of a project that never chose one, and of every project stored before presets existed. */
export const DEFAULT_WORKFLOW_PRESET: WorkflowPresetId = 'standard'

export const isWorkflowPreset = (value: unknown): value is WorkflowPresetId =>
  typeof value === 'string' && (WORKFLOW_PRESETS as readonly string[]).includes(value)

export const isRetiredKindPreset = (value: unknown): value is RetiredKindPresetId =>
  typeof value === 'string' && (RETIRED_KIND_PRESET_IDS as readonly string[]).includes(value)

/** A preset id as it reads now: a retired kind id reads as Standard, anything else as it is given. */
export const presetIdAsRead = (value: unknown): unknown =>
  isRetiredKindPreset(value) ? DEFAULT_WORKFLOW_PRESET : value

/** A project's own workflow has an id of this shape: never one of the presets' ids, never reused. */
export const CUSTOM_ID_PREFIX = 'custom-'
export const isCustomWorkflowId = (value: unknown): value is string =>
  typeof value === 'string' && /^custom-[a-z0-9]{6,32}$/.test(value)
/** The longest name a custom workflow has, after trimming. */
export const CUSTOM_NAME_MAX = 60

/** Every step the cycle can have, in the order the fullest preset runs them. Ids are stable. */
export const WORKFLOW_STEP_IDS = [
  'claim',
  'spec',
  'spec2',
  'brief',
  'build',
  'tests',
  'gate',
  'rounds',
  'review',
  'preview',
  'deliver',
  'intent',
  'push',
  'pr',
  'ci',
  'summary',
  'handoff',
] as const
export type WorkflowStepId = (typeof WORKFLOW_STEP_IDS)[number]

export const isWorkflowStep = (value: unknown): value is WorkflowStepId =>
  typeof value === 'string' && (WORKFLOW_STEP_IDS as readonly string[]).includes(value)

/** The thinking effort a step can be set to: `auto` follows the ticket's complexity (COMPLEXITY_EFFORT). */
export const WORKFLOW_EFFORTS = ['auto', 'low', 'medium', 'high'] as const
export type WorkflowEffort = (typeof WORKFLOW_EFFORTS)[number]
export type EffortLevel = Exclude<WorkflowEffort, 'auto'>

/**
 * The steps only one preset has (Content's `rounds`): a workflow gets one by its preset, never by an added step,
 * and the preset's own is always locked on.
 */
export const PRESET_ONLY_STEPS: readonly WorkflowStepId[] = ['rounds', 'brief', 'deliver']

/** The most review rounds a human can set for one complexity; the presets' own never pass it. */
export const ROUNDS_MAX = 12

/**
 * Who runs a step: the ticket agent itself (`you`), or an agent it starts. These are roles, resolved
 * against the project's agents by name and delegation notes: `spec`, `builder`, `intent` and the review's
 * phase agents, and `runner`, the `/feature-review` run that starts those phase agents. The ticket agent
 * runs `runner` itself through the Skill tool, so no Team agent is named for it (its phases name theirs).
 */
export type WorkflowAgent =
  | 'you'
  | 'spec'
  | 'builder'
  | 'maker'
  | 'runner'
  | 'env'
  | 'verify'
  | 'hunt'
  | 'refute'
  | 'merge'
  | 'intent'

/** The kinds of run a review round is made of; the work timeline and the run reports name them. */
export const REVIEW_PHASE_KINDS = ['spec', 'env', 'verify', 'hunt', 'refute', 'merge'] as const
export type ReviewPhaseKind = (typeof REVIEW_PHASE_KINDS)[number]

/**
 * What a review round is: `first` (round 1, every phase, the spec included), `later` (a full round after the
 * first: every phase but the spec, which round 1 wrote once) or `delta` (after a round whose reproduced
 * findings were all `minor`: verify of the fixed findings' criteria and one hunt on the fix commits' diff).
 */
export type ReviewRoundShape = 'first' | 'later' | 'delta'

/**
 * The records the review's orchestrator writes on the ticket's work timeline (`start_span` with this `phase`,
 * the round and this `note`, under its own agent name) and the board's check reads: `delta` marks a round as a
 * delta round (it counts from round 2 on), `baseUnchanged` marks a round's merge check as skipped because
 * `origin/<base>` is already in the head. The review skill gives the same calls word for word.
 */
export const REVIEW_ROUND_RECORDS = {
  delta: { phase: 'review', note: 'delta round' },
  baseUnchanged: { phase: 'merge', note: 'base unchanged' },
} as const

// --- the catalogue ---

/** Why a step cannot be turned off: always, or on every ticket above low (low may still drop it). */
export type WorkflowLock = 'always' | 'above-low'

export interface WorkflowStepDef {
  id: WorkflowStepId
  label: string
  /** One paragraph on what the step does: shown in the node's panel and at the head of the served step. */
  what: string
  /**
   * The hand-off: what the step receives and passes on, and what the ticket agent checks when it returns.
   * It is the preset's own wording; nothing on the Workflow page edits it.
   */
  handoff: string
  agent: WorkflowAgent
  /** `always`: never off. `above-low`: never off for a ticket above low. */
  lock: WorkflowLock | null
  /** Why the lock holds, for the tooltip of a switch that cannot be turned off. */
  lockReason: string | null
  /** The step is dropped for a low ticket (no spec agent, no extra passes). */
  aboveLow: boolean
  /** Steps that must come earlier in the order (those the preset has). */
  after: readonly WorkflowStepId[]
  /** `claim` stays first and `handoff` last, whatever else moves. */
  pinned: 'first' | 'last' | null
  /** The work timeline span the step opens (`start_span`), and whether it carries the round number. */
  span: { phase: string; round: boolean } | null
  /** The step has sub-steps in the graph (the review's phases): they belong to the preset, see `review`. */
  hasSubSteps: boolean
}

const ALWAYS = 'Locked: the ticket cannot be handed off without it.'

/** The human rounds of the Content preset: the human answers each draft on the ticket before the hand-off. */
const ROUNDS_WHAT =
  "Human rounds: the human reads the draft on the ticket and answers it. Each round takes the human's words, revises the draft, runs the self-check again and posts what changed, until the human has no more changes to ask for."
const ROUNDS_HANDOFF =
  'Each revised draft goes to the human with what changed. The last draft the human accepted is the one the summary and the hand-off describe.'

/** A model the board routes work to: the kinds of work are Haiku or Opus; the board never routes to Fable. */
export type RoutedModel = 'haiku' | 'opus'

/**
 * Which model runs each kind of work. The model follows the kind of work, not the ticket's complexity: writing
 * code and tests is Haiku at every complexity, high and max included; investigation and deep thinking (the
 * spec, the review's hunts and refute, the intent check's judgment) is Opus; mechanical runs (the environment,
 * a merge check, the runner that drives /feature-review, the ticket agent's own bookkeeping) are Haiku. An
 * agent the board starts names its model, so none inherits the session's (a Fable session would pass it on).
 * Which side a step falls on is a judgment per step: a change of side is a change of this table and of the tests
 * that pin it (modelRouting tests in src/lib/modelRouting.test.ts).
 */
export const ROLE_MODEL: Readonly<Record<WorkflowAgent, RoutedModel>> = {
  you: 'haiku',
  spec: 'opus',
  builder: 'haiku',
  maker: 'haiku',
  runner: 'haiku',
  env: 'haiku',
  verify: 'haiku',
  hunt: 'opus',
  refute: 'opus',
  merge: 'haiku',
  intent: 'opus',
}

/** What each agent-run step is called in the graph and the served text. */
export const AGENT_LABELS: Record<WorkflowAgent, string> = {
  you: 'you',
  spec: 'spec',
  builder: 'builder',
  maker: 'maker',
  runner: '/feature-review',
  env: 'env',
  verify: 'verify',
  hunt: 'hunt',
  refute: 'refute',
  merge: 'merge',
  intent: 'intent',
}

export const WORKFLOW_STEPS: Readonly<Record<WorkflowStepId, WorkflowStepDef>> = {
  claim: {
    id: 'claim',
    label: 'Read and claim',
    what: "Reads the project (its instructions and its agents) and the whole ticket: the summary first, every post and reply, the decisions with their answers and the attachments. Then claims the ticket on a branch, sets up the ticket's worktree and installs.",
    handoff:
      "The ticket's context (its instructions, the human's posts and replies, the decisions with their answers, the attachments) goes into every brief that follows, with the worktree and the branch.",
    agent: 'you',
    lock: 'always',
    lockReason: 'Locked: nothing can start before the ticket is read and claimed.',
    aboveLow: false,
    after: [],
    pinned: 'first',
    span: null,
    hasSubSteps: false,
  },
  spec: {
    id: 'spec',
    label: 'Spec',
    what: "The spec step restates the ticket as a testable spec (the intent, the acceptance criteria, the surfaces the change touches, what is out of scope) and writes it to the run folder. The ticket agent turns the criteria into tasks, posts the spec, and puts the decisive questions (at most three: a point the human's words allow two readings with visibly different results, or an undecided product choice) on one decision card, all at once, with two options (Take every recommended reading; Answer each question in the reply); the details are taken as defaults under Readings I chose.",
    handoff:
      "The spec's path goes to the build step with the ticket's context. The decisive questions (at most three) are asked here on one decision card, all at once, and the run blocks only if there is one; none means the build starts at once. The details are taken as defaults and recorded under Readings I chose. Nothing is asked after this step except a product choice uncovered while building, which the build puts on its own card; a point found late is built on the reading closest to the human's words and recorded under Readings I chose. After you post a decision card, an agent that can stay alive waits with `wait_for_answer` on the card for up to 30 minutes (the default window); an answer inside the window continues the same run at once; with no answer it ends its turn cleanly with the ticket blocked, and, when the project has a resume command or a resume template, the board resumes it when the human answers.",
    agent: 'spec',
    lock: null,
    lockReason: null,
    aboveLow: true,
    after: ['claim'],
    pinned: null,
    span: { phase: 'spec', round: false },
    hasSubSteps: false,
  },
  spec2: {
    id: 'spec2',
    label: 'Second spec (independent)',
    what: 'A second spec step writes its own spec from the ticket alone, never shown the first one. The ticket agent reconciles the two into the spec the build step gets, so a reading one spec missed is caught before anything is built.',
    handoff:
      "Brief it with the ticket's context only, never the first spec. Combine the two into one spec: the union of the criteria, the stricter reading where they differ; the decisive questions go on one decision card, all at once, and the run blocks on it.",
    agent: 'spec',
    lock: null,
    lockReason: null,
    aboveLow: true,
    after: ['claim'],
    pinned: null,
    span: { phase: 'spec', round: false },
    hasSubSteps: false,
  },
  brief: {
    id: 'brief',
    label: 'Brief',
    what: "The brief is the ticket agent's own write-up of what the work must do, in the ticket's terms: what it is for, its form and size, the sources the human gave, each point asked and what is out of scope. Every decisive point the ticket leaves open is put to the human on a decision card before the work starts.",
    handoff:
      "The brief goes to the build step with the ticket's context and the answers to the cards. Nothing is asked after this step except a point the build finds, which goes on its own card.",
    agent: 'you',
    lock: 'above-low',
    lockReason: 'Locked above low: every ticket above low has its brief written before the work starts.',
    aboveLow: false,
    after: ['claim'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  build: {
    id: 'build',
    label: 'Build',
    what: "The build step writes the change in the ticket's worktree on its branch, with a check for every criterion that runs the real code, and commits it. It never pushes. Where the workflow has no spec step for the ticket, it works from the ticket's own instructions and checks itself.",
    handoff:
      'The commits, what changed per criterion and the checks run go to the gate. The build step\'s "done" is a claim: re-run the checks and read the diff yourself.',
    agent: 'builder',
    lock: 'always',
    lockReason: 'Locked: nothing is delivered without the change being built.',
    aboveLow: false,
    after: ['claim', 'spec', 'spec2'],
    pinned: null,
    span: { phase: 'build', round: false },
    hasSubSteps: false,
  },
  tests: {
    id: 'tests',
    label: 'Test-writing pass',
    what: 'A dedicated pass of the build step that writes only tests: one that runs the real code for every criterion and every edge the spec lists, and a report of what each covers. It changes no product code.',
    handoff:
      'The new tests and their commits go to the gate with the build. A test that passes because it mocks the thing it checks goes back to the build step.',
    agent: 'builder',
    lock: null,
    lockReason: null,
    aboveLow: true,
    after: ['build'],
    pinned: null,
    span: { phase: 'build', round: false },
    hasSubSteps: false,
  },
  gate: {
    id: 'gate',
    label: 'Gate',
    what: "The ticket agent's own check before every review: the project's checks scoped to what changed, the whole diff read, and the added lines searched for what breaks the proof contract (skipped tests, lint or type ignores, branches on the test mode, mocks of the module under change).",
    handoff:
      'A pass goes on with the head SHA and a note of what ran. A failure goes back to the build step with its output and uses up no review round; each return sends the build step back again, with no card and no cap, until the checks pass.',
    agent: 'you',
    lock: 'always',
    lockReason: 'Locked: no change moves on unchecked.',
    aboveLow: false,
    after: ['build', 'tests'],
    pinned: null,
    span: { phase: 'verify', round: false },
    hasSubSteps: false,
  },
  rounds: {
    id: 'rounds',
    label: 'Human rounds',
    what: ROUNDS_WHAT,
    handoff: ROUNDS_HANDOFF,
    agent: 'you',
    lock: 'always',
    lockReason: 'Locked: the human reviews the draft before the hand-off.',
    aboveLow: false,
    after: ['gate'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  review: {
    id: 'review',
    label: 'Review',
    what: "Review rounds: /feature-review tries to break the branch in a worktree of its own and posts what each phase found. A round that does not survive goes back to the build step, then the gate, then the next round, until the stop rule ends the cycle: a round whose reproduced findings are all minor (at least one reproduced finding: a round with only traced findings is not one), or the ceiling of budget plus three rounds, whatever the round found. On a UI change the review's phase reports must show browser probes done; a report that says `browser probes: not done` is a gate return that consumes no review round.",
    handoff:
      "Each round's verdict, reproduced and traced findings with their patches, and failed criteria go to the fix pass. A surviving round ends the cycle and the verdict goes into the summary.",
    agent: 'runner',
    lock: null,
    lockReason: null,
    aboveLow: false,
    after: ['gate'],
    pinned: null,
    span: { phase: 'review', round: true },
    hasSubSteps: true,
  },
  preview: {
    id: 'preview',
    label: 'Preview',
    what: "Starts the ticket's preview of the head (the board's own preview run, or a hand start where the project has none), takes screenshots of the finished thing at the state the ticket is about, and for a UI change prepares the ready browser script the intent check drives (it opens the preview at desktop and phone width, light and dark, uses the feature once and saves screenshots). It keeps running while the ticket is in review.",
    handoff:
      'The preview link, its screenshots and the ready browser script go to the intent check and into the summary. A change with nothing to try has no preview, and the summary says why.',
    agent: 'you',
    lock: null,
    lockReason: null,
    aboveLow: false,
    after: ['gate'],
    pinned: null,
    span: { phase: 'preview', round: false },
    hasSubSteps: false,
  },
  deliver: {
    id: 'deliver',
    label: 'Deliver',
    what: 'The ticket agent attaches the finished files to the ticket, each by its absolute path, with a line on what each is and what the human should check in it. Nothing is sent outside the ticket.',
    handoff:
      'The attached files and the post go to the human rounds and into the summary. A file that does not open goes back to the build step.',
    agent: 'you',
    lock: 'above-low',
    lockReason: 'Locked above low: every ticket above low attaches its finished files to the ticket.',
    aboveLow: false,
    after: ['gate'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  intent: {
    id: 'intent',
    label: 'Intent check',
    what: "The intent check compares what the human asked, in their own words and attachments, with what was built (the running result, its browser script, screenshots and the diff), and says for each thing asked whether it was done as asked, done differently, not done or cannot judge from the result, and names up to three likely push-backs. On a UI ticket it drives the running result at desktop and phone width, light and dark, and uses the feature once; a verdict without that drive is `not checked`, never `matches`. After the spec and before anything is built it also runs once on the plan's readings.",
    handoff:
      'Brief it with only the human\'s words and the result, never the plan, the spec or the findings; pass the preview URL, the ready browser script and its screenshots. A UI check without the drive is `not checked`: fix the running result or script handoff and run it again, never hand off on it. "matches" goes on to the push; "does not match" goes back to the build step, the gate and one more review, outside the round budget, and the loop repeats until it matches, with no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.',
    agent: 'intent',
    lock: 'above-low',
    lockReason:
      "Locked above low: every ticket above low is checked against the human's own words before it is handed off.",
    aboveLow: false,
    after: ['build', 'gate', 'review', 'preview'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  push: {
    id: 'push',
    label: 'Push',
    what: "Pushes the ticket's branch to origin once the intent check (when the ticket has one) matched on this head, and reads the ticket back to see the push registered.",
    handoff: 'The pushed head goes to the PR. A git lock is retried, never a failure.',
    agent: 'you',
    lock: 'always',
    lockReason: ALWAYS,
    aboveLow: false,
    after: ['intent', 'gate'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  pr: {
    id: 'pr',
    label: 'Pull request',
    what: "Opens the PR the project's way, titled and described in the repo's own terms, and records its number on the ticket.",
    handoff: 'The PR number goes to the CI wait and into the summary.',
    agent: 'you',
    lock: 'always',
    lockReason: ALWAYS,
    aboveLow: false,
    after: ['push'],
    pinned: null,
    span: { phase: 'pr', round: false },
    hasSubSteps: false,
  },
  ci: {
    id: 'ci',
    label: 'CI',
    what: "Waits for the PR's CI on the final head to pass the full suites; the step says what to do where no CI runs on pull requests.",
    handoff:
      'Green CI on the final head ends the step. A failure goes back to the build step like a gate failure; a new commit changes the head, so the intent check runs again on it.',
    agent: 'you',
    lock: null,
    lockReason: null,
    aboveLow: false,
    after: ['pr'],
    pinned: null,
    span: { phase: 'pr', round: false },
    hasSubSteps: false,
  },
  summary: {
    id: 'summary',
    label: 'Summary',
    what: "Writes the ticket's summary, the one post the human reads on top of Main: Check these first at the top (the intent check's likely push-backs, up to three, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise), what the change does and its state, each round's verdict, the PR and preview links, what to try, how it was tested and the intent check's verdict, with the screenshots. Then answers each of the human's posts it had answered with a plan.",
    handoff:
      'The summary goes to the hand-off; it is rewritten to the state at the last commit whenever the head changes.',
    agent: 'you',
    lock: 'always',
    lockReason: ALWAYS,
    aboveLow: false,
    after: ['intent', 'pr'],
    pinned: null,
    span: null,
    hasSubSteps: false,
  },
  handoff: {
    id: 'handoff',
    label: 'Hand-off',
    what: "Moves the ticket to review and reads the board's answer: the tasks still open, the subagent runs recorded without a report and the review phases the last round lacks. Each is fixed before the hand-off stands.",
    handoff:
      'The ticket stays in review with its preview running; the result goes back to whoever started this run.',
    agent: 'you',
    lock: 'always',
    lockReason: ALWAYS,
    aboveLow: false,
    after: [],
    pinned: 'last',
    span: null,
    hasSubSteps: false,
  },
}

// --- the presets ---

/** One phase (or a group of phases) inside a review round, shown under the review step. Read-only. */
export interface ReviewSubStepDef {
  /** `review.<name>`; a nested one `review.<group>.<name>`. */
  id: string
  label: string
  what: string
  agent: WorkflowAgent
  /** The kind of run it is, for the phases the board counts; null for the groups and the ticket agent's own. */
  phase: ReviewPhaseKind | null
  /** Sub-steps sharing a group name run in parallel with each other. */
  parallel: string | null
  /** The effort the phase runs at when it is not the review's own: `low` for the mechanical phases; null: the review's. */
  effort: 'low' | null
  children: ReviewSubStepDef[]
}

/** One run of `/feature-review` a round makes: its phases as the `phases=` argument names them. */
export interface ReviewRunDef {
  id: string
  label: string
  /**
   * The phase tokens of `phases=`: the kinds (`REVIEW_PHASE_KINDS`), `hunt`
   * repeated for each independent hunt, `hunt-security` for a hunt with the security checklist and
   * `reviewer` for the single reviewer of a light review.
   */
  phases: string[]
  /** A second review is a separate runner under its own agent name, never shown the first one's findings. */
  agentSuffix: string | null
}

export interface ReviewPlanDef {
  /** The phases of one round, in order. */
  phases: ReviewSubStepDef[]
  /** What happens between two rounds: the fix pass and the gate. */
  between: ReviewSubStepDef[]
  /**
   * When a round survives, in a sentence. `roundIntent` is whether the round-end intent check runs for the
   * ticket: when it does not (the check is turned off for a low ticket), the rule does not ask for it.
   * `mergeCheck` is whether the round has a merge check (`withMergeCheck`).
   */
  survival: (roundIntent: boolean, mergeCheck: boolean) => string
  runs: ReviewRunDef[]
}

export interface WorkflowPresetDef {
  id: WorkflowPresetId
  /** The kind whose level this is: software for the software cycle and Content, a kind without git for its own version. */
  kind: KindId
  label: string
  description: string
  /** Offered in a ticket's Workflow picker (the create dialog and the ticket page). A preset that is not is shown only as a ticket's current pick. */
  pickable: boolean
  /**
   * The preset's `text` covers every step it has, so the steps' own text (what runs for the ticket) does not apply:
   * the preset's words are the whole of what a step says.
   */
  ownWording: boolean
  /** The default order. */
  steps: readonly WorkflowStepId[]
  /** The role of a step where this preset's differs from the catalogue's (a kind's maker builds, not the software builder). */
  roles?: Readonly<Partial<Record<WorkflowStepId, WorkflowAgent>>>
  /** The review rounds per complexity: the budget of the review step. */
  rounds: Readonly<Record<Complexity, number>>
  /** The effort a step has before the human sets one; absent is `auto`. Only agent-run steps have one. */
  effort: Readonly<Partial<Record<WorkflowStepId, WorkflowEffort>>>
  review: ReviewPlanDef
  /** The preset's own words for a step, where they differ from the catalogue's. */
  text: Readonly<Partial<Record<WorkflowStepId, { what?: string; handoff?: string }>>>
}

const sub = (
  id: string,
  label: string,
  agent: WorkflowAgent,
  what: string,
  extra: {
    phase?: ReviewPhaseKind | null
    parallel?: string
    effort?: 'low'
    children?: ReviewSubStepDef[]
  } = {},
): ReviewSubStepDef => ({
  id,
  label,
  what,
  agent,
  phase: extra.phase === undefined ? null : extra.phase,
  parallel: extra.parallel ?? null,
  effort: extra.effort ?? null,
  children: extra.children ?? [],
})

const FIX = sub(
  'review.fix',
  'Fix pass',
  'builder',
  'A round that did not survive goes to the fix pass with its findings and failed criteria, each with its scenario and its patch; the fix pass applies the patches of the findings it fixes, records what it did with each, and discards the rest.',
)
const BETWEEN_GATE = sub(
  'review.gate',
  'Gate',
  'you',
  'The ticket agent runs its own gate on the fix pass before the next round starts.',
)

/** The standard phases of one review round; `prefix` namespaces them inside a second full review. */
function standardPhases(prefix: string, extraHunts: boolean): ReviewSubStepDef[] {
  const id = (name: string) => `${prefix}.${name}`
  return [
    sub(
      id('spec'),
      'Spec',
      'spec',
      'Restates the intent of the change as a testable spec: acceptance criteria, classification and surfaces.',
      {
        phase: 'spec',
      },
    ),
    sub(
      id('env'),
      'Environment',
      'env',
      "Provisions an isolated runtime from the review's own worktree and proves the running code is the commit under review.",
      {
        phase: 'env',
        effort: 'low',
      },
    ),
    sub(
      id('verify'),
      'Verify',
      'verify',
      'Checks each acceptance criterion by using the change (HTTP, browser, a named test) and records PASS, FAIL or UNVERIFIED with the evidence.',
      {
        phase: 'verify',
        parallel: 'checks',
      },
    ),
    sub(
      id('hunt-a'),
      'Hunt A',
      'hunt',
      'Applies the change-type checklists to the change and reports candidate findings, each with a concrete failure scenario.',
      {
        phase: 'hunt',
        parallel: 'checks',
      },
    ),
    sub(
      id('hunt-b'),
      'Hunt B',
      'hunt',
      "A second pass, independent of the first: it never sees pass A's findings, so a finding both reach is more certain.",
      {
        phase: 'hunt',
        parallel: 'checks',
      },
    ),
    ...(extraHunts
      ? [
          sub(
            id('hunt-security'),
            'Security hunt',
            'hunt',
            'A third pass with the security checklist alone: authentication, authorisation, injection, secrets, unsafe input and data exposure.',
            {
              phase: 'hunt',
              parallel: 'checks',
            },
          ),
        ]
      : []),
    sub(
      id('refute'),
      'Refute',
      'refute',
      'Tries to disprove each candidate finding, reproduces the survivors and issues REPRODUCED, TRACED or REFUTED.',
      {
        phase: 'refute',
      },
    ),
  ]
}

/**
 * A level with the merge check as the last phase of each full review. Only a custom workflow stored without
 * `mergeCheck: false` has it (`customSource`); a level whose review is not the full cycle comes back as it is.
 */
function withMergeCheck(def: WorkflowPresetDef): WorkflowPresetDef {
  const add = (list: readonly ReviewSubStepDef[]): ReviewSubStepDef[] =>
    list.flatMap((d) => [
      { ...d, children: add(d.children) },
      ...(d.phase === 'refute'
        ? [
            sub(
              d.id.replace(/refute$/, 'merge'),
              'Merge check',
              'merge',
              'Brings the latest base into a scratch copy and runs the scoped checks on it, so a conflict or a new failure shows before the PR.',
              { phase: 'merge', effort: 'low' },
            ),
          ]
        : []),
    ])
  return {
    ...def,
    review: {
      ...def.review,
      phases: add(def.review.phases),
      runs: def.review.runs.map((r) =>
        r.phases.includes('refute') ? { ...r, phases: [...r.phases, 'merge'] } : r,
      ),
    },
  }
}

/** The review phase that checks intent at the end of a round (Thorough and Maximum). */
export const ROUND_INTENT_ID = 'review.intent'

const INTENT_EACH_ROUND = sub(
  ROUND_INTENT_ID,
  'Intent check',
  'intent',
  "The intent check compares the human's own words with the result at the end of every round, says per ask whether it was done as asked, done differently, not done or cannot judge from the result, drives the running result on a UI ticket, and names likely push-backs, so a round that drifts from what was asked is caught while the build step still has rounds left.",
  { phase: null },
)

/** The intent step's hand-off for a ticket with no review and a preview: a `does not match` has only the builder and the gate to go back to. */
const INTENT_WITHOUT_REVIEW =
  'Brief it with only the human\'s words and the result, never the plan, the spec or the findings; pass the running result\'s URL, the ready browser script `WORKDIR/intent-drive.mjs` and its screenshots. It returns one line per ask (done as asked, done differently (how), not done or cannot judge from the result), up to three likely push-backs and a verdict; a UI check without driving the running result at desktop and phone width, light and dark, and using the feature once is `not checked`, never matches: fix the running result or script handoff and run it again. "matches" goes on to the push; "does not match" goes back to the build step and the gate, then the check again, outside the round budget, until it matches; no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.'

/** The intent step's hand-off for a ticket with no review and no preview: the ticket agent starts the running app and writes the ready script for a UI check. */
const INTENT_WITHOUT_REVIEW_NO_PREVIEW =
  'Brief it with only the human\'s words and the result, never the plan, the spec or the findings. It returns one line per ask (done as asked, done differently (how), not done or cannot judge from the result), up to three likely push-backs and a verdict. This workflow starts no running result for the ticket: on a UI ticket the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs` (it opens that URL, drives desktop and phone width, light and dark, uses the feature once and saves screenshots under `WORKDIR/intent-shots/`), and hands the check that URL, the script and its screenshots, keeping the app running for the check and stopping it by PID afterwards; a UI check without that drive is `not checked`, never matches: fix the handoff and run it again. "matches" goes on to the push; "does not match" goes back to the build step and the gate, then the check again, outside the round budget, until it matches; no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.'

/** The intent step's hand-off where the preview step is turned off: for a UI check the ticket agent starts the running app and writes the ready script. */
const INTENT_COUNTS_AS_ROUND_NO_PREVIEW =
  'Brief it with only the human\'s words and the result, never the plan, the spec or the findings; pass the review\'s screenshots and, on a UI ticket, the app URL, the ready browser script `WORKDIR/intent-drive.mjs` and its screenshots. This workflow starts no running result, so the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the script (it opens that URL, drives desktop and phone width, light and dark, uses the feature once and saves screenshots under `WORKDIR/intent-shots/`), keeps the app running for the check and stops it by PID afterwards. It returns one line per ask (done as asked, done differently (how), not done or cannot judge from the result), up to three likely push-backs and a verdict; a UI check without that drive is `not checked`, never matches: fix the app or script handoff and run it again. "matches" goes on to the push; "does not match" goes back to the build step, the gate and the next review round, an ordinary round of the budget in this workflow; the loop repeats until it matches, with no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.'

/** The intent step's hand-off where the preview step is turned off and an intent return is outside the round budget (Light and Standard). */
const INTENT_WITH_REVIEW_NO_PREVIEW =
  'Brief it with only the human\'s words and the result, never the plan, the spec or the findings; pass the review\'s screenshots and, on a UI ticket, the app URL, the ready browser script `WORKDIR/intent-drive.mjs` and its screenshots. This workflow starts no running result, so the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the script (it opens that URL, drives desktop and phone width, light and dark, uses the feature once and saves screenshots under `WORKDIR/intent-shots/`), keeps the app running for the check and stops it by PID afterwards. It returns one line per ask (done as asked, done differently (how), not done or cannot judge from the result), up to three likely push-backs and a verdict; a UI check without that drive is `not checked`, never matches: fix the app or script handoff and run it again. "matches" goes on to the push; "does not match" goes back to the build step, the gate and one more review, outside the round budget, and the loop repeats until it matches, with no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.'

/** The intent step's hand-off in the presets whose reviews check intent at the end of every round: there a `does not match` is an ordinary round of the budget. */
const INTENT_COUNTS_AS_ROUND =
  'Brief it with only the human\'s words and the result, never the plan, the spec or the findings; pass the preview URL, the ready browser script and its screenshots. It returns one line per ask (done as asked, done differently (how), not done or cannot judge from the result), up to three likely push-backs and a verdict; a UI check without the drive is `not checked`, never matches: fix the running result or script handoff and run it again. "matches" goes on to the push; "does not match" goes back to the build step, the gate and the next review round, an ordinary round of the budget in this workflow; the loop repeats until it matches, with no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.'

const standardSurvival = (mergeCheck: boolean) =>
  `the verdict is SHIP, the works check is YES${mergeCheck ? ', the base check is NO' : ''} and every acceptance criterion is PASS by execution or OFF-HOST (UNVERIFIED only for a reason the escalation rules name that could not be got past)`

const standardTokens = ['spec', 'env', 'verify', 'hunt', 'hunt', 'refute']
const thoroughTokens = ['spec', 'env', 'verify', 'hunt', 'hunt', 'hunt-security', 'refute']

const STANDARD_STEPS: WorkflowStepId[] = [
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

const NO_REVIEW: ReviewPlanDef = {
  phases: [],
  between: [],
  survival: () => 'the human accepts the last version',
  runs: [],
}

const KIND_ROUNDS =
  "Human rounds: the human reads the work on the ticket and answers it. Each round takes the human's words, revises the work, runs the gate again and posts what changed, until the human has no more changes to ask for."

/**
 * The words every kind without git shares, step by step: its steps the work\'s, never a branch, a PR, a CI run or a
 * preview. A kind whose words differ sets them in its own level (`kindLevel`).
 */
const WORK_TEXT: Readonly<Partial<Record<WorkflowStepId, { what?: string; handoff?: string }>>> = {
  claim: {
    what: 'Reads the project (its instructions and its agents) and the whole ticket: the summary first, every post and reply, the decisions with their answers and the attachments. Then claims the ticket. The work is kept on the ticket and in the files the ticket names.',
    handoff:
      "The ticket's context (its instructions, the human's posts and replies, the decisions with their answers, the attachments) goes into every brief that follows.",
  },
  brief: {
    what: "The ticket agent writes the brief the build works from, in the ticket's own terms: what the work is for, its form and size, the sources the human gave, each point asked and what is out of scope. Every decisive point the ticket leaves open is put to the human on a decision card before the build starts.",
    handoff:
      "The brief goes to the build step with the ticket's context and the answers to the cards. Nothing is asked after this step except a point the build finds, which goes on its own card.",
  },
  build: {
    what: "The build step writes the work in the ticket's own files, as its kind has them, and checks each point the brief asks for. The work is a working copy the human has not seen yet, so it is labelled as one.",
    handoff:
      'The files, with what each covers in the brief, go to the gate. The build step\'s "done" is a claim: the gate reads the files itself.',
  },
  tests: {
    what: 'A dedicated pass of the build step that writes only checks: one for each point the brief asks for, each reading the work against that point, and a report of what each covers. It changes no file of the work.',
    handoff:
      'The checks and their report go to the gate with the build. A check that passes whatever the work says goes back to the build step.',
  },
  gate: {
    what: "The ticket agent's own check before the human or the intent check sees the work: each thing the brief asks for is in it, nothing is invented beyond the ticket's words, and the names, figures and wording match what the human gave.",
    handoff:
      'A pass goes on with a note of what was checked. A failure goes back to the build step with what is wrong; each return sends the build step back again, with no card and no cap, until the check passes.',
  },
  intent: {
    what: 'The intent check compares what the human asked, in their own words and attachments, with the work as built, and says for each thing asked whether it was done as asked, done differently, not done or cannot judge from the result, and names up to three likely push-backs.',
    handoff:
      'Brief it with only the human\'s words and the files, never the plan, the brief or the findings. For a ticket that touches a browser UI the ticket agent provides the running result\'s URL and the ready browser script `WORKDIR/intent-drive.mjs` with its screenshots: the live result when the workflow starts one before this check, else it starts the app from the working copy on a free port from `PORTS` with a copy of the data (never the live data) and writes the script, keeps the app running for the check and stops it by its PID afterwards. A UI check without that drive is `not checked`, never matches: fix the handoff and run it again. "matches" goes on to the delivery; "does not match" goes back to the build step and the gate, then the check again, until it matches, with no card. Its likely push-backs go at the top of the summary under Check these first. A two-readings point the build took is recorded under Readings I chose and accepted here.',
  },
  deliver: {
    what: 'The ticket agent attaches the finished files to the ticket, each by its absolute path, with a line on what each is and what the human should check in it. Nothing is sent outside the ticket.',
    handoff:
      'The attached files and the post go to the human rounds and into the summary. A file that does not open goes back to the build step.',
  },
  rounds: { what: KIND_ROUNDS, handoff: ROUNDS_HANDOFF },
  summary: {
    what: "Writes the ticket's summary, the one post the human reads on top of Main: Check these first at the top (the intent check's likely push-backs, up to three, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise), what the work is and its current state, what the human changed in the rounds, how it was checked, and any fact in it the human must confirm. Then answers each of the human's posts it had answered with a plan.",
    handoff: 'The summary goes to the hand-off; it is rewritten to the state at the last change to the work.',
  },
  handoff: {
    what: "Moves the ticket to review and reads the board's answer: the tasks still open and the subagent runs recorded without a report. Each is fixed before the hand-off stands.",
    handoff: 'The ticket stays in review; the result goes back to whoever started this run.',
  },
}

type WorkText = Partial<Record<WorkflowStepId, { what?: string; handoff?: string }>>

export const WORKFLOW_PRESET_DEFS: Readonly<Record<WorkflowPresetId, WorkflowPresetDef>> = {
  light: {
    id: 'light',
    kind: 'software',
    label: 'Light',
    pickable: true,
    ownWording: false,
    description:
      'Build, gate, one review pass, the intent check and the hand-off: no spec step, no setup, no separate passes.',
    steps: STANDARD_STEPS.filter((id) => id !== 'spec'),
    rounds: { low: 0, mid: 1, high: 2, max: 3 },
    effort: { intent: 'auto' },
    review: {
      phases: [
        sub(
          'review.reviewer',
          'Reviewer',
          'hunt',
          "One review pass reads the diff against the ticket's instructions and the gate's results and reports what it can reproduce, in the candidate-finding format. There is no spec, setup, criteria check or disproof phase.",
          { phase: 'hunt' },
        ),
      ],
      between: [FIX, BETWEEN_GATE],
      survival: () =>
        "the review pass reproduced no finding and the build step's evidence covers every acceptance criterion (each shows execution of the real code, is OFF-HOST with who checks it, or is UNVERIFIED only for a reason in Escalation)",
      runs: [{ id: 'review', label: 'Review', phases: ['reviewer'], agentSuffix: null }],
    },
    text: {
      review: {
        what: "One review pass tries to break the branch: it reads the diff against the ticket's instructions and the gate's results and reports what it can reproduce. A round that does not survive goes back to the build step, then the gate, then the next round, until the stop rule ends the cycle: a round whose reproduced findings are all minor (at least one reproduced finding: a round with only traced findings is not one), or the ceiling of budget plus three rounds, whatever the round found.",
        handoff:
          'The findings, each with its scenario and its patch, go to the fix pass. A surviving round ends the cycle and the verdict goes into the summary.',
      },
    },
  },
  standard: {
    id: 'standard',
    kind: 'software',
    label: 'Standard',
    pickable: true,
    ownWording: false,
    description:
      'The full cycle: spec, build, gate, then review rounds of setup, criteria check, two independent passes and a disproof; then the intent check, PR, CI, preview and hand-off.',
    steps: STANDARD_STEPS,
    rounds: { low: 0, mid: 1, high: 3, max: 10 },
    effort: { intent: 'auto' },
    review: {
      phases: standardPhases('review', false),
      between: [FIX, BETWEEN_GATE],
      survival: (_roundIntent, mergeCheck) => standardSurvival(mergeCheck),
      runs: [{ id: 'review', label: 'Review', phases: standardTokens, agentSuffix: null }],
    },
    text: {},
  },
  thorough: {
    id: 'thorough',
    kind: 'software',
    label: 'Thorough',
    pickable: true,
    ownWording: false,
    description:
      'Standard plus a dedicated test-writing pass, a third pass with the security checklist, the intent check at the end of every review round, and one more review round at every level above low.',
    steps: [
      'claim',
      'spec',
      'build',
      'tests',
      'gate',
      'review',
      'preview',
      'intent',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ],
    rounds: { low: 0, mid: 2, high: 4, max: 11 },
    effort: { intent: 'auto' },
    review: {
      phases: [...standardPhases('review', true), INTENT_EACH_ROUND],
      between: [FIX, BETWEEN_GATE],
      survival: (roundIntent, mergeCheck) =>
        roundIntent
          ? `${standardSurvival(mergeCheck)}, and the intent check at the end of the round matches`
          : standardSurvival(mergeCheck),
      runs: [{ id: 'review', label: 'Review', phases: thoroughTokens, agentSuffix: null }],
    },
    text: { intent: { handoff: INTENT_COUNTS_AS_ROUND } },
  },
  maximum: {
    id: 'maximum',
    kind: 'software',
    label: 'Maximum',
    pickable: true,
    ownWording: false,
    description:
      'Thorough plus a second, independent spec, a second full review of every round by a different agent that never sees the first, and high effort on every agent but the intent check, which follows the complexity of the ticket, and the mechanical checks, which run at low.',
    steps: [
      'claim',
      'spec',
      'spec2',
      'build',
      'tests',
      'gate',
      'review',
      'preview',
      'intent',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ],
    rounds: { low: 0, mid: 3, high: 5, max: 12 },
    effort: {
      spec: 'high',
      spec2: 'high',
      build: 'high',
      tests: 'high',
      review: 'high',
      intent: 'auto',
    },
    review: {
      phases: [
        sub(
          'review.first',
          'First review',
          'runner',
          'A full review of the round: every phase the Thorough review runs.',
          { children: standardPhases('review.first', true) },
        ),
        sub(
          'review.second',
          'Second review (different agent)',
          'runner',
          "A second full review of the same round by a separate run under its own agent name. It never sees the first review's findings, so what both find is certain and what only one finds is not lost.",
          { children: standardPhases('review.second', true) },
        ),
        sub(
          'review.reconcile',
          'Reconcile',
          'you',
          'The ticket agent combines both reviews before deciding the round: a finding either review reproduced goes to the fix pass; a verdict that differs is read, never averaged.',
        ),
        INTENT_EACH_ROUND,
      ],
      between: [FIX, BETWEEN_GATE],
      survival: (roundIntent, mergeCheck) =>
        roundIntent
          ? `both reviews survive (${standardSurvival(mergeCheck)}), the reconciliation leaves no finding open and the intent check at the end of the round matches`
          : `both reviews survive (${standardSurvival(mergeCheck)}) and the reconciliation leaves no finding open`,
      runs: [
        { id: 'review.first', label: 'First review', phases: thoroughTokens, agentSuffix: 'first' },
        { id: 'review.second', label: 'Second review', phases: thoroughTokens, agentSuffix: 'second' },
      ],
    },
    text: {
      intent: { handoff: INTENT_COUNTS_AS_ROUND },
      review: {
        what: "Two full reviews of every round: /feature-review runs twice as separate runs under their own agent names, the second never shown the first one's findings, and the ticket agent reconciles both before deciding the round. A round that does not survive goes back to the build step, then the gate, then the next round, until the stop rule ends the cycle: a round whose reproduced findings are all minor (at least one reproduced finding: a round with only traced findings is not one), or the ceiling of budget plus three rounds, whatever the round found.",
        handoff:
          "Both reviews' verdicts and the reconciled findings, each with its scenario and its patch, go to the fix pass. A surviving round ends the cycle and both verdicts go into the summary.",
      },
    },
  },
  content: {
    id: 'content',
    kind: 'software',
    label: 'Content',
    pickable: false,
    ownWording: true,
    description:
      'Claim, a draft built and self-checked, human rounds on the draft, the summary and the hand-off: no spec, no pull request, CI, preview or review phases.',
    steps: ['claim', 'build', 'gate', 'rounds', 'summary', 'handoff'],
    rounds: { low: 0, mid: 0, high: 0, max: 0 },
    effort: {},
    review: {
      phases: [],
      between: [],
      survival: () => 'the human accepts the last draft',
      runs: [],
    },
    text: {
      claim: {
        what: 'Reads the project (its instructions and its agents) and the whole ticket: the summary first, every post and reply, the decisions with their answers and the attachments. Then claims the ticket. A draft needs no branch of its own unless the ticket names a file in a repo.',
        handoff:
          "The ticket's context (its instructions, the human's posts and replies, the decisions with their answers, the attachments) goes into every brief that follows.",
      },
      build: {
        what: 'The build step writes the first draft of the ticket: the text, and any file the ticket asks for. The draft is a working copy the human has not seen yet, so it is labelled as one.',
        handoff:
          'The draft goes to the self-check with what the build step used from the ticket. The build step\'s "done" is a claim: the self-check reads the draft itself.',
      },
      gate: {
        what: "The ticket agent's own self-check before the human sees the draft: each thing the ticket asked for is in it, nothing is invented beyond the ticket's words, and the wording, names and figures match what the human gave.",
        handoff:
          'A draft that passes goes to the human rounds with a note of what was checked. A draft that fails goes back to the build step with what is wrong; each return sends the build step back again, with no card and no cap, until the draft passes.',
      },
      intent: {
        what: 'The intent check compares what the human asked, in their own words and attachments, with the draft as it stands, and says for each thing asked whether it was done as asked, done differently, not done or cannot judge from the result, and names up to three likely push-backs.',
        handoff:
          'Brief it with only the human\'s words and the draft, never the plan or any note on it. "matches" goes on to the next step; `not checked` (no draft or evidence handed over to judge) is never accepted as a match: fix the handoff and run it again. For a ticket that touches a browser UI the ticket agent hands it the running result\'s URL and the ready browser script `WORKDIR/intent-drive.mjs` with its screenshots (the live result when the workflow starts one before this check, else an app it started from the project\'s working files on a free port from `PORTS` with a copy of the data, kept running for the check and stopped by its PID afterwards); a UI check without that drive is `not checked`, never matches: fix the handoff and run it again. "does not match" goes back to the build step and the gate, then the check again, until it matches; no card. Its likely push-backs go at the top of the summary under Check these first.',
      },
      rounds: {
        what: ROUNDS_WHAT,
        handoff: ROUNDS_HANDOFF,
      },
      summary: {
        what: "Writes the ticket's summary, the one post the human reads on top of Main: what the draft says and its current state, what the human changed in the rounds, and how it was checked. Then answers each of the human's posts it had answered with a plan.",
      },
      handoff: {
        what: "Moves the ticket to review and reads the board's answer: the tasks still open and the subagent runs recorded without a report. Each is fixed before the hand-off stands.",
        handoff: 'The ticket stays in review; the result goes back to whoever started this run.',
      },
    },
  },
}

// --- the kinds without git: each kind's own levels ---

/** A kind without git: every kind but software. */
type NonSoftwareKind = RetiredKindPresetId

/** The levels a kind without git has its own version of: Content is software's alone. */
type KindLevel = Exclude<WorkflowPresetId, 'content'>

/** The words a kind without git has of its levels: its work, its Standard description and the steps' own words. */
interface KindWords {
  /** The work the kind makes, named in the descriptions of its levels. */
  work: string
  /** Standard's description: the kind's own. */
  description: string
  /** The steps' own words where they differ from WORK_TEXT's. */
  text: WorkText
}

const KIND_WORDS: Readonly<Record<NonSoftwareKind, KindWords>> = {
  music: {
    work: 'the tracks',
    description:
      'The tracks: a brief, a first version built and checked, the tracks attached, human rounds on the mix, the summary and the hand-off.',
    text: {
      deliver: {
        what: 'The ticket agent attaches the finished tracks to the ticket, each by its absolute path, with a line on each: its length, its mix or version, and what the human should listen for. Any score or stems go with them the same way.',
      },
    },
  },
  art: {
    work: 'the images',
    description:
      'The images: a brief, a first set built and checked against it, the images attached and marked for the Gallery where they belong, human rounds on them, the summary and the hand-off.',
    text: {
      deliver: {
        what: "The ticket agent attaches the finished images to the ticket, each by its absolute path, with a line on each: what it shows and which point of the brief it meets. It marks the images that are to go to the project's Gallery, and the human adds them there.",
      },
    },
  },
  writing: {
    work: 'the document',
    description:
      "A draft the human reads and answers: a brief, the first draft built and self-checked, the human's words checked against it, the document attached, human rounds on it, the summary and the hand-off. No spec or review steps.",
    text: {
      deliver: {
        what: 'The ticket agent attaches the finished document to the ticket, by its absolute path, with its format and version in the post.',
      },
    },
  },
  video: {
    work: 'the cut',
    description:
      "The cut: a cut spec, a first cut built and checked, the human's words checked against it, the cut attached, human rounds, the summary and the hand-off.",
    text: {
      brief: {
        what: 'The ticket agent writes the cut spec the build works from: the length, the shots or sections and their order, the footage and sources the human gave, the sound and the captions, and what is out of scope. Every decisive point the ticket leaves open goes on a decision card before the build starts.',
      },
      deliver: {
        what: 'The ticket agent attaches the finished cut, and any export it needs, to the ticket, each by its absolute path, with its length and format.',
      },
    },
  },
  research: {
    work: 'the report',
    description:
      "The findings: a brief, the research built and checked against its sources, the human's words checked against it, the report attached, human rounds, the summary and the hand-off.",
    text: {
      deliver: {
        what: 'The ticket agent attaches the report and its list of sources to the ticket, each by its absolute path, with the question it answers.',
      },
    },
  },
  lawyer: {
    work: 'the documents',
    description:
      "Documents marked not for sending: a brief with the decisions on the readings, the draft built and checked, the human's words checked against it, the lawyer signs off in the rounds, then the summary.",
    text: {
      deliver: {
        what: 'The ticket agent attaches each document to the ticket, by its absolute path, marked "Not for sending" in its first line and in the post: a draft for the lawyer\'s review, never sent to anyone.',
      },
      rounds: {
        what: "Human rounds: the lawyer reads the documents on the ticket and answers each one. Each round takes the lawyer's words, revises the document, runs the gate again and posts what changed, until the lawyer signs off.",
        handoff:
          'Each revised document goes to the lawyer with what changed. The version the lawyer signed off is the one the summary and the hand-off describe.',
      },
    },
  },
  accountant: {
    work: 'the spreadsheets and the memo',
    description:
      "The spreadsheets and the memo: a brief, the figures built and checked, the human's words checked against them, the human checks every figure in the rounds, then the summary.",
    text: {
      deliver: {
        what: 'The ticket agent attaches the spreadsheets, each with its formulas kept, and the memo that rests on them, to the ticket, each by its absolute path.',
      },
      rounds: {
        what: "Human rounds: the human checks every figure on the ticket against its books and answers each one. Each round takes the human's words, revises the figures, runs the gate again and posts what changed, until the human has no more to ask.",
      },
    },
  },
  cybersecurity: {
    work: 'the report',
    description:
      "The report: a brief (a decision card if the scope is unclear), the assessment built and checked, the human's words checked against it, the report attached, rounds and the summary. Nothing is tested against a system without approval.",
    text: {
      build: {
        what: "The build step writes the assessment in the ticket's own files, checking each point the brief asks for. It tests nothing against any system, account or network unless the human has approved it on the ticket; where a point needs that approval, the step asks for it on a decision card and leaves the point open.",
      },
      deliver: {
        what: 'The ticket agent attaches the report to the ticket, by its absolute path, with the scope it covers and the evidence for each finding.',
      },
    },
  },
  life: {
    work: 'the plan or document',
    description:
      'A plan or a document for a personal matter: a brief, the draft built and checked, the files attached, the human decides in the rounds, then the summary.',
    text: {
      rounds: {
        what: "Human rounds: the human decides between the options the draft gives and answers each round. Each round takes the human's words, revises the draft, runs the gate again and posts what changed, until the human has decided.",
      },
    },
  },
}

/** The steps of Standard for a kind without git: the kind's whole cycle, its brief included. */
const KIND_STEPS: readonly WorkflowStepId[] = [
  'claim',
  'brief',
  'build',
  'gate',
  'intent',
  'deliver',
  'rounds',
  'summary',
  'handoff',
]

/** The human rounds of each level per complexity (low, mid, high, max): the budget the rounds step states. */
const KIND_LEVEL_ROUNDS: Readonly<Record<KindLevel, Readonly<Record<Complexity, number>>>> = {
  light: { low: 0, mid: 1, high: 2, max: 3 },
  standard: { low: 0, mid: 1, high: 3, max: 10 },
  thorough: { low: 0, mid: 2, high: 4, max: 11 },
  maximum: { low: 0, mid: 3, high: 5, max: 12 },
}

const KIND_EFFORT: Readonly<Record<KindLevel, Partial<Record<WorkflowStepId, WorkflowEffort>>>> = {
  light: { intent: 'auto' },
  standard: { intent: 'auto' },
  thorough: { intent: 'auto' },
  // The brief runs as the ticket agent (a `you` step, which has no effort), so Maximum's high effort is the build's.
  maximum: { intent: 'auto', build: 'high' },
}

/** The intent check that runs after each human round (Thorough and Maximum), as the rounds step's own words. */
const ROUND_INTENT_SENTENCE =
  'After each round the intent check runs on the work as the round left it, against the human\'s own words (its step above): a "does not match" goes back to the build step and the gate, and the round is checked again.'

/**
 * The words Light's steps say without a brief: it has none, so what names the brief names what the ticket asks for,
 * the ticket's own words.
 */
const WITHOUT_BRIEF: readonly (readonly [string, string])[] = [
  ['checks each point the brief asks for', 'checks each point the ticket asks for'],
  ['checking each point the brief asks for', 'checking each point the ticket asks for'],
  ['each thing the brief asks for', 'each thing the ticket asks for'],
  ['what each covers in the brief', 'what each covers in the ticket'],
  ['which point of the brief it meets', 'which point of the ticket it meets'],
  ['never the plan, the brief or the findings', 'never the plan or the findings'],
  ['each point the brief asks for', 'each point the ticket asks for'],
]

const withoutBrief = (text: string) =>
  WITHOUT_BRIEF.reduce((out, [from, to]) => out.replaceAll(from, to), text)

/** One kind's level: the steps and words of the level, its rounds, efforts and the maker that builds. */
function kindLevel(kind: NonSoftwareKind, level: KindLevel): WorkflowPresetDef {
  const words = KIND_WORDS[kind]
  const light = level === 'light'
  const text: WorkText = { ...WORK_TEXT }
  for (const [id, own] of Object.entries(words.text) as [
    WorkflowStepId,
    { what?: string; handoff?: string },
  ][])
    text[id] = { ...text[id], ...own }
  if (light)
    for (const [id, own] of Object.entries(text) as [WorkflowStepId, { what?: string; handoff?: string }][])
      text[id] = {
        ...(own.what !== undefined && { what: withoutBrief(own.what) }),
        ...(own.handoff !== undefined && { handoff: withoutBrief(own.handoff) }),
      }
  if (level === 'thorough' || level === 'maximum')
    text.rounds = { ...text.rounds, what: `${text.rounds?.what ?? ''} ${ROUND_INTENT_SENTENCE}` }
  const { work } = words
  const description =
    level === 'light'
      ? `Claim, a first version of ${work} built and checked against the ticket, the intent check, ${work} attached, human rounds, the summary and the hand-off: no brief step.`
      : level === 'standard'
        ? words.description
        : level === 'thorough'
          ? 'Standard, with the intent check after each human round and more human rounds for each complexity.'
          : 'Thorough, with high effort on the build, and the most human rounds for each complexity.'
  return {
    id: level,
    kind,
    label: WORKFLOW_PRESET_DEFS[level].label,
    pickable: true,
    ownWording: true,
    description,
    steps: light ? KIND_STEPS.filter((id) => id !== 'brief') : KIND_STEPS,
    rounds: KIND_LEVEL_ROUNDS[level],
    effort: KIND_EFFORT[level],
    review: NO_REVIEW,
    roles: { build: 'maker' },
    text,
  }
}

/** Every kind without git's four levels, built once. */
const KIND_LEVEL_DEFS = Object.fromEntries(
  (Object.keys(KIND_WORDS) as NonSoftwareKind[]).map((kind) => [
    kind,
    Object.fromEntries(
      (['light', 'standard', 'thorough', 'maximum'] as const).map((level) => [level, kindLevel(kind, level)]),
    ),
  ]),
) as Readonly<Record<NonSoftwareKind, Readonly<Record<KindLevel, WorkflowPresetDef>>>>

/**
 * The definition of a level for a project's kind: software's own for software (and Content, which is software's
 * whatever the kind), that kind's version of the level otherwise. A level id means this whatever else the project
 * has, so the same level is the same variant wherever it is served.
 */
export function levelDef(kind: KindId, level: WorkflowPresetId): WorkflowPresetDef {
  if (kind === 'software' || level === 'content') return WORKFLOW_PRESET_DEFS[level]
  return KIND_LEVEL_DEFS[kind][level]
}

/** The names of the retired kind presets' labels, which no custom workflow may take (the kinds' own names). */
export const RETIRED_KIND_LABELS: readonly string[] = RETIRED_KIND_PRESET_IDS.map((id) => KIND_NAMES[id])

/** The presets in the order they are offered: the four built-in ones lightest to heaviest, then Content. */
export const WORKFLOW_PRESET_LIST: readonly WorkflowPresetDef[] = WORKFLOW_PRESETS.map(
  (id) => WORKFLOW_PRESET_DEFS[id],
)

/** The preset of an id; anything stored that is not one (a catalogue that changed) reads as Standard. */
export const workflowPreset = (id: unknown): WorkflowPresetDef =>
  isWorkflowPreset(id) ? WORKFLOW_PRESET_DEFS[id] : WORKFLOW_PRESET_DEFS[DEFAULT_WORKFLOW_PRESET]

// --- tweaks ---

/** What the human sets on one step; every field is optional and left out when it is the default. */
export interface StepTweak {
  /** false turns the step off; a locked step cannot be turned off (the intent check only for a low ticket). */
  enabled?: boolean
  effort?: WorkflowEffort
}

/**
 * What the human changed in one preset: the order of its steps, each step's switch and effort, the Team
 * agent each node runs and the review rounds per complexity. Sub-steps and procedure stay with the preset,
 * and so does every text: instructions are written on the project's Team page, never here.
 */
export interface PresetTweak {
  order?: WorkflowStepId[]
  steps?: Partial<Record<WorkflowStepId, StepTweak>>
  /**
   * The Team agent a node runs, by name, keyed by node id: a step id (`build`) or a review phase's id
   * (`review.hunt-a`). Only nodes with an agent of their own have one (see `bindableNodes`).
   */
  agents?: Record<string, string>
  rounds?: Partial<Record<Complexity, number>>
}

/**
 * Per default role, the Team agent that holds it under another name: set when that agent is renamed to a name
 * that is not the role's (`renameTeamAgentInTweaks`). A role with no entry is held by the Team agent named like it.
 */
export type TeamHolders = Partial<Record<Exclude<WorkflowAgent, 'you'>, string>>

/** A project's saved tweaks: one per preset it changed, and the default-role holders under `holders`. */
export type ProjectTweaks = Partial<Record<WorkflowPresetId, PresetTweak>> & { holders?: TeamHolders }

/**
 * A project's own workflow: a copy of a preset (or of another custom workflow) that is then changed on its
 * own. `base` is the built-in preset it descends from, which keeps supplying what a custom workflow cannot
 * edit: the review's phases and rounds table, the default effort of a step, the preset's wording and the
 * variants of the step procedures. `tweak.order` is always there: for a custom workflow it is the set of
 * steps it has, in its order. `seed` is the tweak it was created with, which Reset returns it to.
 * `mergeCheck` is false on a workflow whose review has no merge check; one stored without the key was made while
 * the full review had that phase, and keeps it.
 */
export interface CustomWorkflow {
  id: string
  name: string
  base: WorkflowPresetId
  tweak: PresetTweak
  seed: PresetTweak
  mergeCheck?: false
}

/**
 * What the model works from: a preset, or a custom workflow. `base` is the built-in preset def, `steps` the
 * default step set and order (a preset's own; a custom workflow's as created), `custom` whether the step set
 * can differ from `steps`.
 */
export interface WorkflowSource {
  id: string
  label: string
  description: string
  base: WorkflowPresetDef
  steps: readonly WorkflowStepId[]
  custom: boolean
  /** A custom workflow's tweak as created (Reset returns to it); null for a preset. */
  seed: PresetTweak | null
}

/** A preset's id, or the source of a workflow (a custom one's) the caller built with `customSource`. */
export type WorkflowRef = WorkflowPresetId | WorkflowSource

const presetSource = (
  def: WorkflowPresetDef,
  steps: readonly WorkflowStepId[] = def.steps,
): WorkflowSource => ({
  id: def.id,
  label: def.label,
  description: def.description,
  base: def,
  steps,
  custom: false,
  seed: null,
})

/**
 * The wording a preset's steps carry when they run as `steps`: a kind's own claim, build, tests and gate say "files" for a
 * kind without git; with a git step among the steps (a software secondary's, or a custom's added one), they are the
 * software claim, build, tests and gate, which set up the worktree and branch, commit the change there and run the checks
 * on the code.
 */
function wordingFor(def: WorkflowPresetDef, steps: readonly WorkflowStepId[]): WorkText {
  const gitSteps = steps.some((step) => GIT_STEP_IDS.includes(step))
  return def.ownWording && gitSteps
    ? {
        ...def.text,
        ...(def.text.claim && {
          claim: { what: WORKFLOW_STEPS.claim.what, handoff: WORKFLOW_STEPS.claim.handoff },
        }),
        ...(def.text.build && {
          build: { what: WORKFLOW_STEPS.build.what, handoff: WORKFLOW_STEPS.build.handoff },
        }),
        ...(def.text.tests && {
          tests: { what: WORKFLOW_STEPS.tests.what, handoff: WORKFLOW_STEPS.tests.handoff },
        }),
        ...(def.text.gate && {
          gate: { what: WORKFLOW_STEPS.gate.what, handoff: WORKFLOW_STEPS.gate.handoff },
        }),
        ...(def.text.handoff && {
          handoff: { what: WORKFLOW_STEPS.handoff.what, handoff: WORKFLOW_STEPS.handoff.handoff },
        }),
      }
    : def.text
}

/**
 * The source of a level whose steps are the given ones (a project's, from its kinds: a git step a software secondary
 * brings is among them). The level's own definition supplies its review, rounds and words.
 */
export function presetSourceWith(
  def: WorkflowPresetDef,
  steps: readonly WorkflowStepId[] = def.steps,
): WorkflowSource {
  return presetSource({ ...def, text: wordingFor(def, steps) }, steps)
}

/** The steps that work with git: a branch, a push, a PR, a CI run and a preview. */
export const GIT_STEP_IDS: readonly WorkflowStepId[] = ['preview', 'push', 'pr', 'ci']

/**
 * The steps of the software cycle that a project with no software kind has none of (a level takes none): its spec,
 * its second spec, its tests and its review, and the git steps.
 */
export const SOFTWARE_ONLY_STEP_IDS: readonly WorkflowStepId[] = [
  'spec',
  'spec2',
  'tests',
  'review',
  ...GIT_STEP_IDS,
]

/** The steps of the review cycle: a base with no review (every kind's level) has none of them. */
const REVIEW_CYCLE_STEP_IDS: readonly WorkflowStepId[] = ['spec', 'spec2', 'review']

/**
 * Whether a custom workflow may have a step. A project with no software kind has none of the software cycle's steps
 * (SOFTWARE_ONLY_STEP_IDS), and a base with no review has none of the review cycle's. `software` is whether the project
 * has a software kind; the read side passes true, since `servedCustomWorkflows` is what drops the software steps.
 */
export const customMayHaveStep = (
  id: WorkflowStepId,
  base: readonly WorkflowStepId[],
  software: boolean,
): boolean =>
  software
    ? base.includes('review') || !REVIEW_CYCLE_STEP_IDS.includes(id)
    : !SOFTWARE_ONLY_STEP_IDS.includes(id)

/**
 * The source of a custom workflow: its base level's review and wording (the level of the project's kind), its created
 * order as the default.
 */
export function customSource(
  custom: {
    id: string
    name: string
    base: WorkflowPresetId
    seed?: PresetTweak | null
    mergeCheck?: false
  },
  kind: KindId = 'software',
  software = true,
): WorkflowSource {
  const named = levelDef(kind, isWorkflowPreset(custom.base) ? custom.base : DEFAULT_WORKFLOW_PRESET)
  const level = custom.mergeCheck === false ? named : withMergeCheck(named)
  // Content is software's whatever the kind, words and all. A copy of it in a project with no software kind has no git
  // side, so it is worded as its principal kind's workflows without git are (their files wording), not as software's:
  // its claim and its summary's hand-off take the kind's words, and its build is the kind's maker, as a kind's level's is.
  const base =
    !software && level.id === 'content'
      ? {
          ...level,
          kind,
          roles: { build: 'maker' as const },
          text: {
            ...level.text,
            claim: { ...level.text.claim, what: WORK_TEXT.claim?.what },
            summary: { ...level.text.summary, handoff: WORK_TEXT.summary?.handoff },
          },
        }
      : level
  const seedOrder = custom.seed?.order
  return {
    id: custom.id,
    label: custom.name,
    description: `Your own workflow, copied from ${base.label}.`,
    base,
    steps: seedOrder && !customOrderProblem(seedOrder, base.steps) ? seedOrder : base.steps,
    custom: true,
    seed: custom.seed ?? null,
  }
}

/** The source behind a ref; an id that is not a preset reads as Standard. */
const sourceOf = (ref: WorkflowRef): WorkflowSource =>
  typeof ref === 'string' ? presetSource(workflowPreset(ref)) : ref

/** The preset's own default effort for a step with an agent (`auto` when it names none), null with no agent. */
export function defaultEffort(ref: WorkflowRef, id: WorkflowStepId): WorkflowEffort | null {
  if (roleOf(ref, id) === 'you') return null
  return sourceOf(ref).base.effort[id] ?? 'auto'
}

/** The role a step runs as in this workflow: the preset's own where it sets one (a kind's maker builds), else the catalogue's. */
export function roleOf(ref: WorkflowRef, id: WorkflowStepId): WorkflowAgent {
  return sourceOf(ref).base.roles?.[id] ?? WORKFLOW_STEPS[id].agent
}

/** The hand-off of a step before what else runs changes it: the preset's wording, else the catalogue's. */
export const stepHandoff = (ref: WorkflowRef, id: WorkflowStepId) =>
  sourceOf(ref).base.text[id]?.handoff ?? WORKFLOW_STEPS[id].handoff

// --- Team agents ---

/** A node of the graph that runs an agent: a step, or a phase of the review's round. */
export interface WorkflowNode {
  /** A step id (`build`), or a phase's id (`review.hunt-a`, `review.first.hunt-b`). */
  id: string
  label: string
  /** The role: what the Team's agent of that name (or the built-in default of the role) is called. */
  agent: Exclude<WorkflowAgent, 'you'>
  kind: 'step' | 'phase'
}

/** The sub-steps of a plan that are phases (not groups), with their role; the ticket agent's own are `you`. */
function planPhases(preset: WorkflowPresetDef): ReviewSubStepDef[] {
  const out: ReviewSubStepDef[] = []
  const walk = (list: readonly ReviewSubStepDef[]) => {
    for (const d of list) {
      out.push(d)
      walk(d.children)
    }
  }
  walk(preset.review.phases)
  walk(preset.review.between)
  return out
}

/**
 * Whether a step can name a Team agent: it starts an agent of its own. The ticket agent's own steps do not,
 * and neither does the review step (`runner`): the ticket agent runs `/feature-review` itself through the
 * Skill tool, and the phases it starts are the nodes that name their agents.
 */
const stepNamesTeamAgent = (role: WorkflowAgent) => role !== 'you' && role !== 'runner'

/**
 * The nodes of a preset that run an agent and so can name a Team agent: its steps that start an agent of
 * their own (not `you`, not the review step) and the review's phases with one. Groups (Maximum's two
 * reviews) and the ticket agent's own steps and phases are not nodes of that kind.
 */
export function bindableNodes(
  ref: WorkflowRef,
  steps: readonly WorkflowStepId[] = sourceOf(ref).steps,
): WorkflowNode[] {
  const preset = sourceOf(ref).base
  return [
    ...steps.flatMap((id): WorkflowNode[] => {
      const role = roleOf(ref, id)
      return !stepNamesTeamAgent(role)
        ? []
        : [{ id, label: WORKFLOW_STEPS[id].label, agent: role, kind: 'step' }]
    }),
    // The review's phases belong to the workflow only while it has the review step.
    ...(steps.includes('review') ? planPhases(preset) : []).flatMap((d): WorkflowNode[] =>
      d.agent === 'you' || d.children.length
        ? []
        : [{ id: d.id, label: d.label, agent: d.agent, kind: 'phase' }],
    ),
  ]
}

/** The Team agent a node resolves to: the pick, or the default; `missing` when a stored pick is not in the Team. */
export interface TeamAgentRef {
  /** The agent that runs the node: the Team agent's own spelling, or the built-in role's name. */
  name: string
  /** `picked`: the human's pick. `role`: the Team agent named like the role. `default`: the built-in agent of the role. */
  source: 'picked' | 'role' | 'default'
  /** The stored pick: the Team agent's spelling when it is in the Team, the stored name when it is not. */
  picked: string | null
  /** A pick is stored and no Team agent has that name any more: the node runs as if none were stored. */
  missing: boolean
  /** With no pick, the Team agent that holds the node's role under another name (a renamed default holder). */
  holder?: boolean
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * What a node runs with no pick: the role's holder when the Team has it (`holders`), else the Team agent named
 * like its role, else the role's built-in agent.
 */
export function defaultTeamAgent(
  role: Exclude<WorkflowAgent, 'you'>,
  team: readonly string[] = [],
  holders: TeamHolders = {},
): Pick<TeamAgentRef, 'name' | 'source' | 'holder'> {
  const held = holders[role]
  const holder = held === undefined ? undefined : team.find((name) => sameName(name, held))
  if (holder !== undefined) return { name: holder, source: 'role', holder: true }
  const own = team.find((name) => sameName(name, role))
  return own === undefined ? { name: role, source: 'default' } : { name: own, source: 'role' }
}

/**
 * The Team agent a node runs, from its role, the pick stored for it, the names of the project's Team and its
 * default-role holders. With no Team given nothing is in it: every node runs the built-in agent of its role, and
 * a stored pick is missing. A pick whose agent is gone runs as if no holder existed (only deleting the agent
 * makes a step fall back): the Team agent named like the role, else the built-in agent.
 */
export function teamAgentFor(
  role: Exclude<WorkflowAgent, 'you'>,
  pick: string | undefined,
  team: readonly string[] = [],
  holders: TeamHolders = {},
): TeamAgentRef {
  if (pick === undefined) return { ...defaultTeamAgent(role, team, holders), picked: null, missing: false }
  const own = team.find((name) => sameName(name, pick))
  if (own !== undefined) return { name: own, source: 'picked', picked: own, missing: false }
  return { ...defaultTeamAgent(role, team), picked: pick, missing: true }
}

/** The built-in roles a Team agent of the same name stands for (`runner` is not one: no node names a Team agent for it). */
export const DEFAULT_TEAM_ROLES = [
  'spec',
  'builder',
  'maker',
  'env',
  'verify',
  'hunt',
  'refute',
  'merge',
  'intent',
] as const satisfies readonly Exclude<WorkflowAgent, 'you' | 'runner'>[]

export interface TeamAgentRenameInput {
  tweaks: ProjectTweaks
  customs: CustomWorkflow[]
}

export interface TeamAgentRename extends TeamAgentRenameInput {
  /** Whether any stored pick or pin was rewritten. */
  changed: boolean
}

/**
 * The stored tweaks after a Team agent is renamed from `from` to `to` (names compared as `teamAgentFor` does).
 * Every stored pick of the old name follows the rename, in the presets' tweaks and in each custom workflow's tweak
 * and seed; a pick for another agent stays. A default role's holder is recorded in `holders` under the new name,
 * so every node of that role runs it, including nodes added later; renaming it back to the role clears the record,
 * and renaming it again moves it. Nothing is pinned per node. Pure: the inputs are not changed, and `changed` says
 * whether anything was rewritten.
 */
export function renameTeamAgentInTweaks(
  input: TeamAgentRenameInput,
  from: string,
  to: string,
): TeamAgentRename {
  const name = to.trim()
  const holders: TeamHolders = { ...input.tweaks.holders }
  for (const role of DEFAULT_TEAM_ROLES) {
    // The holder of a role is the agent its record names, else the Team agent named like the role.
    if (!sameName(holders[role] ?? role, from)) continue
    if (sameName(name, role)) delete holders[role]
    else holders[role] = name
  }
  let changed = JSON.stringify(holders) !== JSON.stringify(input.tweaks.holders ?? {})
  /** The tweak with the rename carried in, or the same object when nothing in it changes. */
  const carry = (ref: WorkflowRef, tweak: PresetTweak | undefined) => {
    const agents: Record<string, string> = { ...tweak?.agents }
    let touched = false
    for (const [id, picked] of Object.entries(agents))
      if (sameName(picked, from) && picked !== name) {
        agents[id] = name
        touched = true
      }
    return touched ? normalizeTweaks(ref, { ...tweak, agents }) : tweak
  }
  const tweaks: ProjectTweaks = { ...input.tweaks }
  if (Object.keys(holders).length) tweaks.holders = holders
  else delete tweaks.holders
  for (const id of WORKFLOW_PRESETS) {
    const before = input.tweaks[id]
    const after = carry(id, before)
    if (after === before) continue
    changed = true
    if (after) tweaks[id] = after
    else delete tweaks[id]
  }
  const customs = input.customs.map((c): CustomWorkflow => {
    const tweak = carry(customSource(c), c.tweak)
    const seed = carry(customSource({ ...c, seed: null }), c.seed)
    if (tweak === c.tweak && seed === c.seed) return c
    changed = true
    // A custom workflow's tweak keeps its order, so normalizing it never leaves nothing.
    return { ...c, tweak: tweak ?? c.tweak, seed: seed ?? c.seed }
  })
  return { tweaks, customs, changed }
}

/** The text of what a step does for the preset: its own wording, else the catalogue's. */
export const stepWhat = (ref: WorkflowRef, id: WorkflowStepId) =>
  sourceOf(ref).base.text[id]?.what ?? WORKFLOW_STEPS[id].what

/**
 * What runs for a ticket, read from the resolved steps: the served text and the review's phases are built
 * from it, so nothing asks for a step the same text lists as skipped.
 */
export interface FlowState {
  /** The spec step or the second spec runs, so there is a spec for the builder. */
  spec: boolean
  /** The (first) spec step runs: a second spec has one to reconcile with. */
  firstSpec: boolean
  /** The second spec step runs: the plan check follows its reconciliation (or its only spec) instead of the first spec step. */
  secondSpec?: boolean
  tests: boolean
  /** The review has rounds for this ticket. */
  review: boolean
  /** Its rounds end with a merge check (a custom workflow's only, see `withMergeCheck`). */
  mergeCheck?: boolean
  /** The review ends every round with the intent check (Thorough and Maximum) and that check runs. */
  roundIntent: boolean
  preview: boolean
  intent: boolean
  /** The intent check comes before the preview (a mixed default's order): the check is not given the preview. */
  intentFirst?: boolean
  ci: boolean
  /** A git step is among the steps, skipped or not: a mixed default's claim sets up the worktree they work in. */
  git: boolean
  /** The brief step runs: the build works from a brief the ticket agent wrote (a level with no brief step, Light, has none). */
  brief?: boolean
}

/** The text of a step that depends on what else runs for the ticket, else null (its default stands). */
function flowText(
  id: WorkflowStepId,
  flow: FlowState,
  roundIntentRule = false,
): { what?: string; handoff?: string } | null {
  switch (id) {
    case 'intent':
      return {
        ...(flow.preview
          ? flow.spec
            ? {}
            : {
                // Light, and a spec step turned off or skipped for a low ticket, has no plan to check.
                what: WORKFLOW_STEPS.intent.what.replace(
                  " After the spec and before anything is built it also runs once on the plan's readings.",
                  '',
                ),
              }
          : {
              what:
                'The intent check compares what the human asked, in their own words and attachments, with what was built (the diff' +
                (flow.review ? ' and any screenshots the review took' : '') +
                '), and says for each thing asked whether it was done as asked, done differently, not done or cannot judge from the result, and names up to three likely push-backs. On a UI ticket it drives the running result at desktop and phone width, light and dark, and uses the feature once; a verdict without that drive is `not checked`, never `matches`. This workflow starts no running result: for a UI check the ticket agent starts the running app from the worktree and writes `WORKDIR/intent-drive.mjs`, and `not checked` is never accepted.' +
                (flow.spec
                  ? " After the spec is complete and before anything is built it also runs once on the plan's readings."
                  : ''),
            }),
        ...(flow.review
          ? flow.preview
            ? {}
            : {
                handoff: (() => {
                  const base = roundIntentRule
                    ? INTENT_COUNTS_AS_ROUND_NO_PREVIEW
                    : INTENT_WITH_REVIEW_NO_PREVIEW
                  return flow.git
                    ? base
                    : base.replace('"matches" goes on to the push', '"matches" goes on to the next step')
                })(),
              }
          : {
              handoff: flow.preview
                ? flow.git
                  ? INTENT_WITHOUT_REVIEW
                  : INTENT_WITHOUT_REVIEW.replace(
                      '"matches" goes on to the push',
                      '"matches" goes on to the next step',
                    )
                : flow.git
                  ? INTENT_WITHOUT_REVIEW_NO_PREVIEW
                  : INTENT_WITHOUT_REVIEW_NO_PREVIEW.replace(
                      '"matches" goes on to the push',
                      '"matches" goes on to the next step',
                    ),
            }),
      }
    case 'spec2':
      return flow.firstSpec
        ? null
        : {
            what: "A spec step writes the ticket's only spec from the ticket alone, to `01-spec.md`: the Spec step is not run for this ticket, so the build step gets this spec as it is, with nothing to combine.",
            handoff:
              "Brief it with the ticket's context. Its spec is the one the build step gets; the decisive questions go on one decision card, all at once, and the run blocks on it.",
          }
    case 'preview':
      return flow.intent
        ? null
        : {
            what: "Starts the ticket's preview of the head (the board's own preview run, or a hand start where the project has none) and takes screenshots of the finished thing at the state the ticket is about. It keeps running while the ticket is in review.",
            handoff:
              'The preview link and its screenshots go into the summary. A change with nothing to try has no preview, and the summary says why.',
          }
    case 'ci':
      return flow.intent
        ? null
        : {
            handoff:
              'Green CI on the final head ends the step. A failure goes back to the build step like a gate failure.',
          }
    case 'push':
      return flow.intent
        ? null
        : {
            what: "Pushes the ticket's branch to origin and reads the ticket back to see the push registered.",
          }
    case 'summary':
      return flow.intent && flow.review && flow.preview
        ? null
        : {
            what: `Writes the ticket's summary, the one post the human reads on top of Main: ${flow.intent ? "Check these first at the top (the intent check's likely push-backs, up to three, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise), " : ''}what the change does and its state, ${flow.review ? "each round's verdict, " : ''}the PR ${flow.preview ? 'and preview links' : 'link'}, what to try, how it was tested${flow.intent ? " and the intent check's verdict" : ''}, with the screenshots. Then answers each of the human's posts it had answered with a plan.`,
          }
    case 'pr':
      return flow.ci ? null : { handoff: 'The PR number goes into the summary.' }
    case 'gate':
      return flow.review
        ? null
        : {
            what: "The ticket agent's own check before the change goes on: the project's checks scoped to what changed, the whole diff read, and the added lines searched for what breaks the proof contract (skipped tests, lint or type ignores, branches on the test mode, mocks of the module under change).",
            handoff:
              'A pass goes on with the head SHA and a note of what ran. A failure goes back to the build step with its output; each return sends the build step back again, with no card and no cap, until the checks pass.',
          }
    case 'handoff':
      return flow.review && flow.preview
        ? null
        : {
            what: `Moves the ticket to review and reads the board's answer: the tasks still open${flow.review ? ', the subagent runs recorded without a report and the review phases the last round lacks' : ' and the subagent runs recorded without a report'}. Each is fixed before the hand-off stands.`,
            handoff: `The ticket stays in review${flow.preview ? ' with its preview running' : ''}; the result goes back to whoever started this run.`,
          }
    default:
      return null
  }
}

/** An effort as the agent runs it: `auto` follows the ticket's complexity; with none given, null. */
export function effortLevel(effort: WorkflowEffort, complexity: Complexity | null): EffortLevel | null {
  if (effort !== 'auto') return effort
  return complexity ? COMPLEXITY_EFFORT[complexity] : null
}

/**
 * What the order of steps breaks for a custom workflow, in words naming the step, or null when it holds. A
 * custom workflow's steps are its own list: each a known kind once, every step with a lock kept (a locked
 * step cannot be removed), `claim` first, `handoff` last, and each step after the ones it must follow.
 */
export function customOrderProblem(
  order: readonly string[],
  base: readonly WorkflowStepId[] = SHARED_STEP_IDS,
  locked: readonly WorkflowStepId[] = base,
): string | null {
  const seen = new Set<string>()
  for (const id of order) {
    if (!isWorkflowStep(id)) return `order: "${id}" is not a kind of step the workflow has`
    if (seen.has(id)) return `order: "${id}" is listed twice`
    seen.add(id)
  }
  // The locked steps the workflow has: `locked` is its preset's step list, or for a copy of a mixed default the steps it was made with.
  for (const id of locked)
    if (WORKFLOW_STEPS[id].lock !== null && !seen.has(id)) return `${id} is locked: it cannot be removed`
  if (order[0] !== 'claim') return 'claim must stay first'
  if (order.at(-1) !== 'handoff') return 'handoff must stay last'
  for (const id of order as readonly WorkflowStepId[]) {
    for (const dep of WORKFLOW_STEPS[id].after) {
      if (!seen.has(dep)) continue
      // A git step a kind's level does not have may come before a step that follows it (see MERGED_ORDER_EXCEPTIONS).
      if (!base.includes(dep) && MERGED_ORDER_EXCEPTIONS.some(([a, b]) => a === id && b === dep)) continue
      if (order.indexOf(dep) > order.indexOf(id)) return `${id} must come after ${dep}`
    }
  }
  return null
}

/** Every step kind but the ones only one preset has: the steps a custom workflow of the built-in presets is made from. */
const SHARED_STEP_IDS: readonly WorkflowStepId[] = WORKFLOW_STEP_IDS.filter(
  (id) => !PRESET_ONLY_STEPS.includes(id),
)

/**
 * Adds to `base` each step of `source` it lacks, after the nearest step before it in `source` that `base` has (or
 * before the summary, when there is none). Steps added after one anchor keep their order. With `beforeDependents`, a
 * step that a step of `base` must follow goes before the first of those steps, even when its anchor comes after them.
 */
export function mergeSteps(
  base: readonly WorkflowStepId[],
  source: readonly WorkflowStepId[],
  beforeDependents = false,
): WorkflowStepId[] {
  const out = [...base]
  let lastAnchor: string | null = null
  let lastAt = -1
  source.forEach((id, i) => {
    if (out.includes(id)) return
    let anchor: WorkflowStepId | null = null
    for (let j = i - 1; j >= 0 && anchor === null; j--) if (out.includes(source[j]!)) anchor = source[j]!
    const key = anchor ?? ''
    let at: number
    if (key === lastAnchor) at = lastAt + 1
    else if (anchor !== null) at = out.indexOf(anchor) + 1
    else {
      const trailing = out.findIndex((x) => x === 'summary' || x === 'handoff')
      at = trailing === -1 ? out.length : trailing
    }
    // A step some step of the list must follow goes before the first of them, when the anchor puts it after one.
    if (beforeDependents) {
      const dependents = out
        .map((x, k) =>
          WORKFLOW_STEPS[x].after.includes(id) &&
          !MERGED_ORDER_EXCEPTIONS.some(([a, b]) => a === x && b === id)
            ? k
            : -1,
        )
        .filter((k) => k >= 0)
      if (dependents.length) at = Math.min(at, dependents[0]!)
    }
    out.splice(at, 0, id)
    lastAnchor = key
    lastAt = at
  })
  return out
}

/**
 * The order rules a mixed default keeps as they are: a kind's intent check may come before a software preview (the
 * preview is what the software secondary brings, and the intent check is the kind's own), so that pair is not checked
 * where the preview is not the preset's own step.
 */
const MERGED_ORDER_EXCEPTIONS: readonly (readonly [WorkflowStepId, WorkflowStepId])[] = [
  ['intent', 'preview'],
]

/** What the order of a preset (or a custom workflow's step list) breaks, in words naming the pair, or null when it holds. */
export function orderProblem(ref: WorkflowRef, order: readonly string[]): string | null {
  const source = sourceOf(ref)
  if (source.custom) {
    // A custom workflow may add the shared steps, as the editor offers them; a preset-only step (brief, deliver, rounds)
    // is refused, by name, unless the workflow was made with it (its seed, a copy of a mixed default).
    const made = source.seed?.order ?? source.base.steps
    const outside = order.find(
      (id) => PRESET_ONLY_STEPS.includes(id as WorkflowStepId) && !made.includes(id as WorkflowStepId),
    )
    if (outside) return `${outside} is not a step of this workflow`
    return customOrderProblem(order, source.base.steps, made)
  }
  // The steps of the preset as this source has them: a kind's default carries its project's other kinds' steps too.
  const def = source.base
  const steps = source.steps
  const own = new Set<string>(steps)
  const seen = new Set<string>()
  for (const id of order) {
    if (!isWorkflowStep(id)) return `order: unknown step "${id}"`
    if (!own.has(id)) return `order: "${id}" is not a step of the ${def.label} workflow`
    if (seen.has(id)) return `order: "${id}" is listed twice`
    seen.add(id)
  }
  const missing = steps.filter((id) => !seen.has(id))
  if (missing.length)
    return `order: it must list every step of the ${def.label} workflow once (missing: ${missing.join(', ')})`
  if (order[0] !== 'claim') return 'claim must stay first'
  if (order.at(-1) !== 'handoff') return 'handoff must stay last'
  return dependencyProblem(def, order as readonly WorkflowStepId[])
}

/**
 * The dependency rules over the steps an order lists: each step after the ones it must follow. They hold for every
 * pair of the steps, a step another kind brings included, except the mixed default's exceptions.
 */
function dependencyProblem(def: WorkflowPresetDef, order: readonly WorkflowStepId[]): string | null {
  for (const id of order)
    for (const dep of WORKFLOW_STEPS[id].after) {
      if (!order.includes(dep)) continue
      if (!def.steps.includes(dep) && MERGED_ORDER_EXCEPTIONS.some(([a, b]) => a === id && b === dep))
        continue
      if (order.indexOf(dep) > order.indexOf(id)) return `${id} must come after ${dep}`
    }
  return null
}

/**
 * The order with one step moved a place up or down, or why it cannot be: the move swaps neighbours, and
 * a swap that breaks `orderProblem` is refused with its words. A step already at an end cannot go past it.
 */
export function moveStep(
  ref: WorkflowRef,
  order: readonly WorkflowStepId[],
  id: WorkflowStepId,
  direction: 'up' | 'down',
): { ok: true; order: WorkflowStepId[] } | { ok: false; reason: string } {
  const at = order.indexOf(id)
  const to = direction === 'up' ? at - 1 : at + 1
  if (at < 0) return { ok: false, reason: `${id} is not a step of this workflow` }
  if (to < 0) return { ok: false, reason: `${id} is already first` }
  if (to >= order.length) return { ok: false, reason: `${id} is already last` }
  const next = [...order]
  ;[next[at], next[to]] = [next[to]!, next[at]!]
  const problem = orderProblem(ref, next)
  return problem ? { ok: false, reason: problem } : { ok: true, order: next }
}

// --- the steps of a custom workflow ---

/** Whether a step can be taken out of a custom workflow: the ones with no lock. */
export const removableStep = (id: WorkflowStepId): boolean =>
  WORKFLOW_STEPS[id].lock === null && WORKFLOW_STEPS[id].pinned === null

/**
 * The kinds of step a custom workflow does not have yet, in the catalogue's order: those it may have (`customMayHaveStep`
 * for its base's steps and the project's software kind), and none the preset-only steps.
 */
export const addableSteps = (
  order: readonly WorkflowStepId[],
  base: readonly WorkflowStepId[] = WORKFLOW_STEP_IDS,
  software = true,
): WorkflowStepId[] =>
  WORKFLOW_STEP_IDS.filter(
    (id) => !order.includes(id) && !PRESET_ONLY_STEPS.includes(id) && customMayHaveStep(id, base, software),
  )

/**
 * The order with a step of a kind the workflow lacks added where it belongs: after the steps that come before
 * it in the catalogue, else the first place the dependencies allow. Refused with words for a kind that is
 * not one of the catalogue's or one the workflow has already.
 */
export function addStep(
  order: readonly WorkflowStepId[],
  id: string,
  ref?: WorkflowRef,
): { ok: true; order: WorkflowStepId[] } | { ok: false; reason: string } {
  if (!isWorkflowStep(id)) return { ok: false, reason: `"${id}" is not a kind of step the workflow has` }
  if (order.includes(id)) return { ok: false, reason: `${id} is already a step of this workflow` }
  if (PRESET_ONLY_STEPS.includes(id))
    return { ok: false, reason: `${id} is part of its preset and cannot be added` }
  const canon = (x: WorkflowStepId) => WORKFLOW_STEP_IDS.indexOf(x)
  let preferred = 1
  order.forEach((other, i) => {
    if (canon(other) < canon(id)) preferred = i + 1
  })
  // Judged as the save judges the order (orderProblem): a copy's locked steps are those it was made with.
  const problem = (next: string[]) => (ref === undefined ? customOrderProblem(next) : orderProblem(ref, next))
  const places = [preferred, ...Array.from({ length: order.length }, (_, i) => i)]
  for (const at of places) {
    if (at < 1 || at > order.length - 1) continue
    const next = [...order.slice(0, at), id, ...order.slice(at)]
    if (!problem(next)) return { ok: true, order: next }
  }
  // No place: say what stands in the way, from the nearest place the step could go in.
  const near = Math.min(Math.max(preferred, 1), order.length - 1)
  const blocked = problem([...order.slice(0, near), id, ...order.slice(near)])
  return {
    ok: false,
    reason: `${id} cannot be added to this order${blocked ? `: ${blocked}. Move that step first` : ''}`,
  }
}

/** The order without a step, or why it cannot go: a locked step stays, and so does one that is not there. */
export function removeStep(
  order: readonly WorkflowStepId[],
  id: string,
): { ok: true; order: WorkflowStepId[] } | { ok: false; reason: string } {
  if (!isWorkflowStep(id)) return { ok: false, reason: `"${id}" is not a kind of step the workflow has` }
  if (!order.includes(id)) return { ok: false, reason: `${id} is not a step of this workflow` }
  if (!removableStep(id)) return { ok: false, reason: `${id} is locked: it cannot be removed` }
  return { ok: true, order: order.filter((x) => x !== id) }
}

/**
 * The ranges of characters that draw nothing: control (tab and line breaks aside: those are spaces), zero-width,
 * bidi and byte-order marks. The joiners (U+200C, U+200D) stay: they are part of Persian words and emoji sequences.
 */
const INVISIBLE: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
]
const withoutInvisible = (text: string) =>
  [...text]
    .filter((ch) => {
      const code = ch.codePointAt(0)!
      return !INVISIBLE.some(([from, to]) => code >= from && code <= to)
    })
    .join('')

/**
 * The name of a custom workflow checked: trimmed, 1 to 60 characters, and not the name of a preset or of
 * another workflow of the project (in any casing). `others` are the project's workflows without the one
 * being renamed.
 */
export function customNameProblem(
  name: unknown,
  others: readonly { name: string }[],
): { ok: true; name: string } | { ok: false; error: string } {
  // Characters that draw nothing (control, zero-width and bidi marks) are not part of a name: a name made
  // only of them is empty, and one that differs from another only by them is that name.
  const cleaned = typeof name === 'string' ? withoutInvisible(name) : ''
  // The joiners (U+200C, U+200D) stay in a name, as they are part of some words and emoji, but they draw
  // nothing alone: a name with nothing else is empty, and they do not make a name another one.
  const key = (text: string) =>
    text
      .replace(/[\u200c\u200d]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
  if (!key(cleaned)) return { ok: false, error: 'name: give the workflow a name (1 to 60 characters)' }
  const trimmed = cleaned.trim().replace(/\s+/g, ' ')
  if (trimmed.length > CUSTOM_NAME_MAX)
    return { ok: false, error: `name: at most ${CUSTOM_NAME_MAX} characters` }
  // A retired kind's label is reserved for every project, whether or not the project has such a workflow.
  if (RETIRED_KIND_LABELS.some((t) => key(t) === key(trimmed)))
    return { ok: false, error: `name: "${trimmed}" is reserved for a retired kind's label` }
  const taken = [...WORKFLOW_PRESET_LIST.map((def) => def.label), ...others.map((o) => o.name)]
  if (taken.some((t) => key(t) === key(trimmed)))
    return { ok: false, error: `name: "${trimmed}" is already the name of a workflow of this project` }
  return { ok: true, name: trimmed }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const stepWord = (id: string, source: WorkflowSource) => `${id} is not a step of the ${source.label} workflow`

/**
 * What `validateTweaks` needs to know about the project: the names of its Team agents (a pick must be one of
 * them, in any casing), and the picks already stored for the preset, which stay as they are even when their
 * agent has left the Team, so a body that carries them back unchanged is not refused for them.
 */
export interface TweakContext {
  team?: readonly string[]
  stored?: Readonly<Record<string, string>> | null
  /** A custom workflow's steps as stored: the step set a body without an `order` keeps. */
  order?: readonly WorkflowStepId[] | null
}

/**
 * Checks a tweak a human sends for one preset, and answers it typed or with every problem found, the
 * first one first. Nothing is dropped or fixed silently: an unknown key (an instruction text is one), an
 * unknown step or one the preset does not have, a locked step turned off, an effort on a step that runs no
 * agent, an effort or a round count out of range, an order that breaks a dependency, a Team agent picked
 * for a node that runs none or that the project's Team does not have. Run `normalizeTweaks` on the result
 * before saving it.
 */
export function validateTweaks(
  ref: WorkflowRef,
  input: unknown,
  context: TweakContext = {},
): { ok: true; tweak: PresetTweak } | { ok: false; error: string; errors: string[] } {
  const source = sourceOf(ref)
  const preset = source.base
  const errors: string[] = []
  const tweak: PresetTweak = {}
  if (!isRecord(input))
    return { ok: false, error: 'tweaks must be an object', errors: ['tweaks must be an object'] }
  for (const key of Object.keys(input))
    if (!['order', 'steps', 'rounds', 'agents'].includes(key))
      errors.push(`unknown key "${key}": a tweak has order, steps, agents and rounds`)

  if (input.order !== undefined) {
    if (!Array.isArray(input.order) || input.order.some((x) => typeof x !== 'string'))
      errors.push('order: a list of step ids')
    else {
      const problem = orderProblem(source, input.order as string[])
      if (problem) errors.push(problem)
      else tweak.order = input.order as WorkflowStepId[]
    }
  }
  // The steps the workflow has: a preset's own; a custom workflow's as sent, else as stored.
  const own: readonly WorkflowStepId[] = source.custom
    ? (tweak.order ??
      (context.order && !customOrderProblem(context.order, source.base.steps) ? context.order : source.steps))
    : source.steps
  // A custom workflow always keeps its step list, so a body that leaves it out keeps the stored one.
  if (source.custom && tweak.order === undefined && input.order === undefined) tweak.order = [...own]

  if (input.steps !== undefined) {
    if (!isRecord(input.steps)) errors.push('steps: an object keyed by step id')
    else {
      const steps: Partial<Record<WorkflowStepId, StepTweak>> = {}
      for (const [id, value] of Object.entries(input.steps)) {
        if (!isWorkflowStep(id)) {
          errors.push(`steps: unknown step "${id}"`)
          continue
        }
        if (!own.includes(id)) {
          errors.push(`steps: ${stepWord(id, source)}`)
          continue
        }
        if (!isRecord(value)) {
          errors.push(`steps.${id}: an object with enabled and effort`)
          continue
        }
        const mine: StepTweak = {}
        for (const key of Object.keys(value))
          if (!['enabled', 'effort'].includes(key))
            errors.push(`steps.${id}: unknown key "${key}" (enabled and effort)`)
        if (value.enabled !== undefined) {
          if (typeof value.enabled !== 'boolean') errors.push(`steps.${id}.enabled: true or false`)
          else if (!value.enabled && WORKFLOW_STEPS[id].lock === 'always')
            errors.push(`${id} is locked: it cannot be turned off`)
          else mine.enabled = value.enabled
        }
        if (value.effort !== undefined) {
          if (
            typeof value.effort !== 'string' ||
            !(WORKFLOW_EFFORTS as readonly string[]).includes(value.effort)
          )
            errors.push(`steps.${id}.effort: one of ${WORKFLOW_EFFORTS.join(', ')}`)
          else if (roleOf(ref, id) === 'you')
            errors.push(`steps.${id}.effort: ${id} runs no agent of its own, so it has no effort`)
          else mine.effort = value.effort as WorkflowEffort
        }
        steps[id] = mine
      }
      tweak.steps = steps
    }
  }

  if (input.agents !== undefined) {
    if (!isRecord(input.agents)) errors.push('agents: an object keyed by node id, each a Team agent name')
    else {
      const agents: Record<string, string> = {}
      const nodes = new Map(bindableNodes(source, own).map((n) => [n.id, n]))
      const phases = new Map(planPhases(preset).map((d) => [d.id, d]))
      for (const [id, value] of Object.entries(input.agents)) {
        if (isWorkflowStep(id) && !own.includes(id)) {
          errors.push(`agents: ${stepWord(id, source)}`)
          continue
        }
        if (!isWorkflowStep(id) && phases.has(id) && !own.includes('review')) {
          errors.push(`agents: ${id} is a phase of the review, and this workflow has no review step`)
          continue
        }
        if (!nodes.has(id)) {
          const def = isWorkflowStep(id) ? WORKFLOW_STEPS[id] : phases.get(id)
          if (!def) errors.push(`agents: unknown node "${id}"`)
          else if ('children' in def && def.children.length)
            errors.push(`agents.${id}: ${id} is a group of reviews: name an agent for each of its phases`)
          else errors.push(`agents.${id}: ${id} runs no agent of its own, so it has no Team agent`)
          continue
        }
        if (typeof value !== 'string' || !value.trim()) {
          errors.push(`agents.${id}: the name of one of the project's Team agents`)
          continue
        }
        const team = context.team?.find((name) => sameName(name, value))
        const stored = Object.entries(context.stored ?? {}).find(
          ([node, name]) => node === id && sameName(name, value),
        )?.[1]
        if (team !== undefined) agents[id] = team
        else if (stored !== undefined) agents[id] = stored
        else
          errors.push(
            `agents.${id}: "${value.trim()}" is not one of the project's Team agents (add it on the Team page first)`,
          )
      }
      tweak.agents = agents
    }
  }

  if (input.rounds !== undefined) {
    // The rounds belong to the review step: a workflow without one has no rounds to count, so a count is refused, not dropped.
    if (!own.includes('review'))
      errors.push('rounds: this workflow has no review step, so it has no rounds to set')
    else if (!isRecord(input.rounds))
      errors.push('rounds: an object keyed by complexity (low, mid, high, max)')
    else {
      const rounds: Partial<Record<Complexity, number>> = {}
      for (const [level, n] of Object.entries(input.rounds)) {
        if (!(COMPLEXITIES as readonly string[]).includes(level))
          errors.push(`rounds: unknown complexity "${level}" (low, mid, high, max)`)
        else if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > ROUNDS_MAX)
          errors.push(`rounds.${level}: a whole number from 0 to ${ROUNDS_MAX}`)
        else rounds[level as Complexity] = n
      }
      tweak.rounds = rounds
    }
  }

  return errors.length ? { ok: false, error: errors[0]!, errors } : { ok: true, tweak }
}

/**
 * A tweak reduced to what differs from the preset: values equal to the default (the default order, an
 * enabled step, the preset's effort, the preset's rounds) are dropped, and a tweak with nothing left is null.
 * A Team agent pick is always an explicit choice, even one named like its node's role: the picker's Default
 * sends no pick for the node, which clears it. Expects a tweak `validateTweaks` accepted.
 */
export function normalizeTweaks(ref: WorkflowRef, tweak: PresetTweak | null | undefined): PresetTweak | null {
  if (!tweak) return null
  const source = sourceOf(ref)
  const preset = source.base
  const out: PresetTweak = {}
  // A custom workflow's order is its step list: always kept, and the steps below are those it has.
  const own: readonly WorkflowStepId[] = source.custom ? (tweak.order ?? source.steps) : source.steps
  if (source.custom) out.order = [...own]
  else if (tweak.order && tweak.order.some((id, i) => id !== source.steps[i])) out.order = [...tweak.order]
  const steps: Partial<Record<WorkflowStepId, StepTweak>> = {}
  for (const [id, mine] of Object.entries(tweak.steps ?? {}) as [WorkflowStepId, StepTweak][]) {
    if (!own.includes(id)) continue
    const kept: StepTweak = {}
    if (mine.enabled === false) kept.enabled = false
    if (mine.effort !== undefined && mine.effort !== defaultEffort(source, id)) kept.effort = mine.effort
    if (Object.keys(kept).length) steps[id] = kept
  }
  if (Object.keys(steps).length) out.steps = steps
  const bindable = new Set(bindableNodes(source, own).map((n) => n.id))
  const agents: Record<string, string> = {}
  for (const [id, name] of Object.entries(tweak.agents ?? {}))
    if (bindable.has(id) && name.trim()) agents[id] = name.trim()
  if (Object.keys(agents).length) out.agents = agents
  // The rounds belong to the review step: a workflow without it keeps none, so adding it back starts from the preset's.
  const rounds: Partial<Record<Complexity, number>> = {}
  if (own.includes('review'))
    for (const level of COMPLEXITIES) {
      const n = tweak.rounds?.[level]
      if (n !== undefined && n !== preset.rounds[level]) rounds[level] = n
    }
  if (Object.keys(rounds).length) out.rounds = rounds
  return Object.keys(out).length ? out : null
}

/**
 * What a saved tweak still means to the catalogue: unknown steps and nodes, values that no longer pass and
 * keys the page no longer has (a step's instruction text) are dropped, an order that no longer holds is dropped (the default order stands), and a locked step's off
 * switch is ignored. Stored data outlives the catalogue, so reading it never throws.
 */
function readSaved(ref: WorkflowRef, saved: unknown): PresetTweak | null {
  const source = sourceOf(ref)
  const tweak: PresetTweak = {}
  if (source.custom) {
    // A custom workflow keeps its own step list; one that no longer holds is read as the one it was created with.
    // A step the base has no review for (spec, spec2, review) is not one of its steps, so it is dropped here.
    const known =
      isRecord(saved) && Array.isArray(saved.order)
        ? saved.order.filter((id) => isWorkflowStep(id) && customMayHaveStep(id, source.base.steps, true))
        : []
    tweak.order = known.length && !customOrderProblem(known, source.base.steps) ? known : [...source.steps]
  } else if (isRecord(saved) && Array.isArray(saved.order)) {
    // A saved order is kept when it lists exactly the steps the level has (its own, and a git step a software secondary
    // brings), each once, and holds the rules. One the level's steps would break (a step it no longer has, a step
    // missing, a rule broken) reads as the level's default order.
    const known = saved.order.filter(isWorkflowStep)
    // The level's own steps are required, each once, and nothing outside the level's steps; a git step a software
    // secondary brings and the order lacks is placed where the level has it (after the rounds), as it always was.
    const sane =
      new Set(known).size === known.length &&
      source.base.steps.every((id) => known.includes(id)) &&
      known.every((id) => source.steps.includes(id))
    const merged = sane ? mergeSteps(known, source.steps, true) : null
    if (
      merged &&
      merged[0] === 'claim' &&
      merged.at(-1) === 'handoff' &&
      !dependencyProblem(source.base, merged)
    )
      tweak.order = merged
  }
  if (!isRecord(saved)) return source.custom ? normalizeTweaks(source, tweak) : null
  const own: readonly WorkflowStepId[] = tweak.order ?? source.steps
  if (isRecord(saved.steps)) {
    const steps: Partial<Record<WorkflowStepId, StepTweak>> = {}
    for (const [id, value] of Object.entries(saved.steps)) {
      if (!isWorkflowStep(id) || !own.includes(id) || !isRecord(value)) continue
      const mine: StepTweak = {}
      if (value.enabled === false && WORKFLOW_STEPS[id].lock !== 'always') mine.enabled = false
      if (
        typeof value.effort === 'string' &&
        (WORKFLOW_EFFORTS as readonly string[]).includes(value.effort) &&
        roleOf(ref, id) !== 'you'
      )
        mine.effort = value.effort as WorkflowEffort
      steps[id] = mine
    }
    tweak.steps = steps
  }
  if (isRecord(saved.agents)) {
    const ids = new Set(bindableNodes(source, own).map((n) => n.id))
    const agents: Record<string, string> = {}
    for (const [id, name] of Object.entries(saved.agents))
      if (ids.has(id) && typeof name === 'string' && name.trim()) agents[id] = name.trim()
    tweak.agents = agents
  }
  if (isRecord(saved.rounds)) {
    const rounds: Partial<Record<Complexity, number>> = {}
    for (const level of COMPLEXITIES) {
      const n = saved.rounds[level]
      if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= ROUNDS_MAX) rounds[level] = n
    }
    tweak.rounds = rounds
  }
  return normalizeTweaks(source, tweak)
}

/**
 * The tweaks of a project as stored: what is not a level's tweak is dropped, each one cleaned. `refOf` is the source each
 * level is read against (the principal kind's version of it). A retired kind id's tweak reads as Standard's, when Standard
 * has none of its own, and only when that kind is the project's principal: another kind's tweak is not Standard's, so a
 * software project's Standard reads no retired key. The stored JSON is not rewritten.
 */
export function readProjectTweaks(
  saved: unknown,
  refOf: (id: WorkflowPresetId) => WorkflowRef = (id) => id,
  principal: KindId = 'software',
): ProjectTweaks {
  const out: ProjectTweaks = {}
  if (!isRecord(saved)) return out
  const ownRetired = principal === 'software' ? null : principal
  const stored = (id: WorkflowPresetId): unknown => {
    if (id !== DEFAULT_WORKFLOW_PRESET) return saved[id]
    if (saved[id] !== undefined) return saved[id]
    return ownRetired === null ? undefined : saved[ownRetired]
  }
  for (const id of WORKFLOW_PRESETS) {
    const tweak = readSaved(refOf(id), stored(id))
    if (tweak) out[id] = tweak
  }
  const holders: TeamHolders = {}
  if (isRecord(saved.holders))
    for (const role of DEFAULT_TEAM_ROLES) {
      const name = saved.holders[role]
      if (typeof name === 'string' && name.trim() && !sameName(name, role)) holders[role] = name.trim()
    }
  if (Object.keys(holders).length) out.holders = holders
  return out
}

/**
 * The custom workflows of a project as stored, each cleaned: an entry with no valid id or name is dropped, a
 * base that is not a preset reads as Standard, and its tweak and seed are read as any saved tweak is. Never throws.
 */
export function readCustomWorkflows(saved: unknown, kind: KindId = 'software'): CustomWorkflow[] {
  if (!Array.isArray(saved)) return []
  const out: CustomWorkflow[] = []
  const seen = new Set<string>()
  for (const entry of saved) {
    if (!isRecord(entry) || !isCustomWorkflowId(entry.id) || seen.has(entry.id)) continue
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, CUSTOM_NAME_MAX) : ''
    if (!name) continue
    seen.add(entry.id)
    const base = isWorkflowPreset(entry.base) ? entry.base : DEFAULT_WORKFLOW_PRESET
    const kept = {
      id: entry.id,
      name,
      base,
      ...(entry.mergeCheck === false && { mergeCheck: false as const }),
    }
    const seed = readSaved(customSource(kept, kind), entry.seed)!
    const tweak = readSaved(customSource({ ...kept, seed }, kind), entry.tweak)!
    out.push({ ...kept, tweak, seed })
  }
  return out
}

/**
 * A custom workflow with the software-only steps taken out (its order, its seed's and their settings): the git steps and
 * the software cycle's spec, review and tests. A copy made while software was listed still stores them, and a project with
 * no software kind is not served them.
 */
function withoutSoftwareSteps(c: CustomWorkflow): CustomWorkflow {
  const strip = (tweak: PresetTweak): PresetTweak => {
    const steps = tweak.steps
      ? Object.fromEntries(
          Object.entries(tweak.steps).filter(
            ([id]) => !SOFTWARE_ONLY_STEP_IDS.includes(id as WorkflowStepId),
          ),
        )
      : undefined
    return {
      ...tweak,
      ...(tweak.order && { order: tweak.order.filter((id) => !SOFTWARE_ONLY_STEP_IDS.includes(id)) }),
      ...(steps && { steps }),
    }
  }
  return { ...c, tweak: strip(c.tweak), seed: strip(c.seed) }
}

/**
 * The custom workflows of a project as it serves them: as `readCustomWorkflows` reads them, and for a project with no
 * software kind (`software` false) without the software-only steps. The stored JSON is not rewritten.
 */
export function servedCustomWorkflows(saved: unknown, kind: KindId, software: boolean): CustomWorkflow[] {
  const customs = readCustomWorkflows(saved, kind)
  return software ? customs : customs.map(withoutSoftwareSteps)
}

/** JSON with the keys of every object sorted, so two tweaks with the same content read the same in any key order. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  )
}

// --- resolving ---

/** Why a step is not run for this ticket. */
export type SkipReason = 'low' | 'off' | 'rounds'

export interface ResolvedSubStep {
  id: string
  label: string
  what: string
  agent: WorkflowAgent
  agentLabel: string
  /** The model the phase runs on, by its role (ROLE_MODEL). */
  model: RoutedModel
  /** The phase's own effort when it has one (`low` for the mechanical phases); null: the review step's effort. */
  effort: 'low' | null
  phase: ReviewPhaseKind | null
  parallel: string | null
  /** `5.3`: the parent's number and its place among its siblings; null when the parent is not numbered. */
  number: string | null
  /** The Team agent that runs it; null for the ticket agent's own phases and for groups. */
  teamAgent: TeamAgentRef | null
  children: ResolvedSubStep[]
}

export interface ResolvedReview {
  /** The rounds for the ticket's complexity, null when no complexity is given. */
  rounds: number | null
  roundsByComplexity: Record<Complexity, number>
  defaultRounds: Record<Complexity, number>
  survival: string
  /** The phases of one round, then what happens between two rounds. */
  phases: ResolvedSubStep[]
  between: ResolvedSubStep[]
  /**
   * The `/feature-review` runs one round makes, each with its `phases=` argument and, one name per token of
   * it in the same order, the Team agent that briefs the phase (`agents=`: the role's name where the Team has
   * no agent for it).
   */
  runs: (ReviewRunDef & {
    phasesArg: string
    agentsArg: string
    /** The same run in a full round after the first: no `spec` token (round 1 wrote the spec). */
    later: { phasesArg: string; agentsArg: string }
    /** The same run in a delta round (`verify`, one `hunt`, `refute`); null when the review has no refute. */
    delta: { phasesArg: string; agentsArg: string } | null
  })[]
  /** The kind of run round 1 needs and how many of each: what the hand-off checks. */
  perRound: { phase: ReviewPhaseKind; expected: number }[]
  /** What a full round after the first needs: `perRound` without the spec. */
  perLaterRound: { phase: ReviewPhaseKind; expected: number }[]
  /** What a delta round needs: one `verify` and one `hunt` per run of the round; null when there is no delta round. */
  perDeltaRound: { phase: ReviewPhaseKind; expected: number }[] | null
}

export interface ResolvedStep {
  id: WorkflowStepId
  label: string
  what: string
  agent: WorkflowAgent
  /** `you`, `spec`, `/feature-review`: how the graph and the served text name who runs it. */
  agentLabel: string
  /** What the step receives and passes on: the preset's wording, read-only. */
  handoff: string
  lock: WorkflowLock | null
  lockReason: string | null
  /** Its place in the order, from 0, skipped steps included. */
  position: number
  /** 1-based among the steps this ticket runs; null when it is skipped. */
  number: number | null
  /** The step's switch as saved (a locked step is always on). */
  enabled: boolean
  /** Null when the step runs for this ticket. */
  skipped: { reason: SkipReason; note: string } | null
  /** The step does not run for a low ticket (so the page can say so when no complexity is picked). */
  skipsOnLow: boolean
  /** Null when the step runs no agent of its own. */
  effort: WorkflowEffort | null
  effortDefault: WorkflowEffort | null
  /** The level an agent runs at: `auto` resolved by complexity; null without an agent or a complexity. */
  effortLevel: EffortLevel | null
  /** The model the step runs on, by its role (ROLE_MODEL): the ticket agent's own steps are Haiku too. */
  model: RoutedModel
  /** Null on every step but the review. */
  review: ResolvedReview | null
  /**
   * The Team agent that runs it (`agent` stays its role: spans, run reports and the board's checks name the
   * role); null when the ticket agent runs the step itself.
   */
  teamAgent: TeamAgentRef | null
  /** The step's `start_span` phase, and whether it carries the review round. */
  span: { phase: string; round: boolean } | null
  /** What the human changed on it. */
  edited: { enabled: boolean; effort: boolean; agent: boolean; moved: boolean; any: boolean }
  /** Why a move is refused (words naming the pair), null when it is allowed. */
  moveBlocked: { up: string | null; down: string | null }
}

export interface ResolvedWorkflow {
  /** The workflow's id: a preset's, or a custom workflow's. */
  preset: string
  /** The built-in level that supplies the review plan and the wording: the level itself for a level. */
  base: WorkflowPresetId
  /** The kind the level is the version of: software, or the kind without git whose steps and words it has. */
  kind: KindId
  /** A project's own workflow, not one of the presets. */
  custom: boolean
  label: string
  description: string
  /** The ticket's complexity this was resolved for; null for the preset as such. */
  complexity: Complexity | null
  /** The saved tweak in force, as it is stored (normalized); null when the preset is as shipped. */
  tweak: PresetTweak | null
  tweaked: boolean
  /** The order in force, and the preset's own (a custom workflow's: the one it was created with). */
  order: WorkflowStepId[]
  defaultOrder: WorkflowStepId[]
  /** Every step in order, the skipped ones included (they carry `skipped` and no number). */
  steps: ResolvedStep[]
  /** How many steps run for this ticket. */
  numbered: number
  /** The review's rounds per complexity, and the preset's own. */
  rounds: Record<Complexity, number>
  defaultRounds: Record<Complexity, number>
  /** What runs for this ticket: the served text is built from it. */
  flow: FlowState
}

/** Which Team agent each node runs: the preset's picks against the names of the project's Team. */
type TeamOf = (nodeId: string, role: WorkflowAgent) => TeamAgentRef | null

function resolveSub(
  def: ReviewSubStepDef,
  parent: string | null,
  at: number,
  teamOf: TeamOf,
): ResolvedSubStep {
  const number = parent === null ? null : `${parent}.${at + 1}`
  return {
    id: def.id,
    label: def.label,
    what: def.what,
    agent: def.agent,
    agentLabel: AGENT_LABELS[def.agent],
    model: ROLE_MODEL[def.agent],
    effort: def.effort,
    phase: def.phase,
    parallel: def.parallel,
    number,
    teamAgent: def.children.length ? null : teamOf(def.id, def.agent),
    children: def.children.map((child, i) => resolveSub(child, number, i, teamOf)),
  }
}

/** The phase kinds of a plan's sub-steps, in the order the board's checks list them. */
function phaseCounts(defs: readonly ReviewSubStepDef[]): Map<ReviewPhaseKind, number> {
  const counts = new Map<ReviewPhaseKind, number>()
  const walk = (list: readonly ReviewSubStepDef[]) => {
    for (const d of list) {
      if (d.phase) counts.set(d.phase, (counts.get(d.phase) ?? 0) + 1)
      walk(d.children)
    }
  }
  walk(defs)
  return counts
}

function resolveReview(
  preset: WorkflowPresetDef,
  number: number | null,
  rounds: Record<Complexity, number>,
  complexity: Complexity | null,
  intentRuns: boolean,
  teamOf: TeamOf,
): ResolvedReview {
  const at = number === null ? null : String(number)
  // The round-end intent check is a phase of the round only while the intent step runs for the ticket.
  const defs = preset.review.phases.filter((d) => intentRuns || d.id !== ROUND_INTENT_ID)
  const counts = phaseCounts(defs)
  const phases = defs.map((d, i) => resolveSub(d, at, i, teamOf))
  const perRound = REVIEW_PHASE_KINDS.flatMap((phase) => {
    const expected = counts.get(phase)
    return expected ? [{ phase, expected }] : []
  })
  // A delta round follows a round whose findings refute rated all `minor`: a review with no refute (Light's
  // single reviewer) rates nothing, so it has none.
  const hasDelta = counts.has('refute') && counts.has('verify')
  return {
    rounds: complexity ? rounds[complexity] : null,
    roundsByComplexity: rounds,
    defaultRounds: { ...preset.rounds },
    survival: preset.review.survival(
      intentRuns && preset.review.phases.some((d) => d.id === ROUND_INTENT_ID),
      counts.has('merge'),
    ),
    phases,
    between: preset.review.between.map((d) => resolveSub(d, null, 0, teamOf)),
    runs: preset.review.runs.map((r) => {
      // A run's phases are the top-level ones, or the children of its own full review (Maximum's two).
      const own = r.agentSuffix === null ? phases : (phases.find((p) => p.id === r.id)?.children ?? [])
      const names = own.filter((p) => p.phase !== null).map((p) => p.teamAgent?.name ?? '')
      // The tokens of a narrower round, with the Team agent at each token's place.
      const keep = (wanted: (token: string, at: number) => boolean) => {
        const at = r.phases.flatMap((token, i) => (wanted(token, i) ? [i] : []))
        return {
          phasesArg: at.map((i) => r.phases[i]).join(','),
          agentsArg: at.map((i) => names[i] ?? '').join(','),
        }
      }
      const firstHunt = r.phases.indexOf('hunt')
      return {
        ...r,
        phasesArg: r.phases.join(','),
        agentsArg: names.join(','),
        later: keep((token) => token !== 'spec'),
        delta: hasDelta
          ? keep((token, i) => DELTA_TOKENS.has(token) || (token === 'hunt' && i === firstHunt))
          : null,
      }
    }),
    perRound,
    perLaterRound: perRound.filter((p) => p.phase !== 'spec'),
    perDeltaRound: hasDelta
      ? [
          { phase: 'verify', expected: preset.review.runs.length },
          { phase: 'hunt', expected: preset.review.runs.length },
        ]
      : null,
  }
}

/** The tokens of a delta round besides its one hunt: refute rates what verify and the hunt raise, a merge check runs as in any round. */
const DELTA_TOKENS = new Set(['verify', 'refute', 'merge'])

/**
 * A preset and its saved tweaks as the graph a ticket of `complexity` goes through: every step in order
 * with its number (skipped ones with the reason and no number), agent, effort, hand-off text, lock,
 * what the human edited and where it can move; the review with its rounds, its phases per round, what
 * happens between rounds and the `/feature-review` runs a round makes. With no complexity nothing is
 * skipped for being low (steps that skip a low ticket say so in `skipsOnLow`) and the rounds are the table.
 *
 * `tweak` is the preset's own tweak as stored (`projectTweaks[preset]`); it is read leniently, never
 * thrown on: what the catalogue no longer has is ignored and a broken order falls back to the default.
 * `team` is the names of the project's Team agents, which only the caller knows (this module reads no
 * database): each node's `teamAgent` is the stored pick when the Team has that agent, else the role's holder
 * (`holders`, see `TeamHolders`) when the Team has it, else the Team agent named like the node's role, else the
 * built-in agent of that role. With no `team` nothing is in the Team.
 */
/** Content's summary Does when a custom copy of Content has an intent check: its push-backs go at the top. */
const CONTENT_SUMMARY_CHECK_FIRST =
  "Writes the ticket's summary, the one post the human reads on top of Main: Check these first, right after Readings I chose (the intent check's likely push-backs, up to three, each with its evidence: a screenshot when the draft renders visually, a file line or excerpt otherwise), what the draft says and its current state, what the human changed in the rounds, and how it was checked. Then answers each of the human's posts it had answered with a plan."

/** The preview's hand-off where the intent check does not come after it: the link goes to the human's review. */
const PREVIEW_TO_REVIEW_HANDOFF =
  "The preview link and its screenshots go to the human's review and into the summary. A change with nothing to try has no preview, and the summary says why."

export function resolveWorkflow(
  ref: WorkflowRef,
  tweak?: unknown,
  complexity: Complexity | null = null,
  team: readonly string[] = [],
  holders: TeamHolders = {},
): ResolvedWorkflow {
  const source = sourceOf(ref)
  const preset = source.base
  const id = source.id
  const saved = readSaved(source, tweak)
  const order = saved?.order ? [...saved.order] : [...source.steps]
  const defaultOrder = [...source.steps]
  const rounds = { ...preset.rounds, ...saved?.rounds }
  const teamOf: TeamOf = (nodeId, role) =>
    role === 'you' ? null : teamAgentFor(role, saved?.agents?.[nodeId], team, holders)
  const skipOf = (stepId: WorkflowStepId): ResolvedStep['skipped'] => {
    const def = WORKFLOW_STEPS[stepId]
    const own = saved?.steps?.[stepId]
    const enabled = def.lock === 'always' ? true : own?.enabled !== false
    const roundsHere = stepId === 'review' && complexity ? rounds[complexity] : null
    if (def.aboveLow && complexity === 'low') return { reason: 'low', note: 'skipped: low ticket' }
    if (!enabled && (def.lock !== 'above-low' || complexity === 'low'))
      return {
        reason: 'off',
        note:
          def.lock === 'above-low'
            ? 'skipped: turned off for low tickets on the Workflow page'
            : 'skipped: turned off on the Workflow page',
      }
    if (roundsHere === 0)
      return complexity === 'low'
        ? { reason: 'low', note: 'skipped: low ticket (no review rounds)' }
        : { reason: 'rounds', note: `skipped: no review rounds for a ${complexity} ticket` }
    return null
  }
  const runs = (stepId: WorkflowStepId) => order.includes(stepId) && !skipOf(stepId)
  const flow: FlowState = {
    spec: runs('spec') || runs('spec2'),
    firstSpec: runs('spec'),
    secondSpec: runs('spec2'),
    tests: runs('tests'),
    review: runs('review'),
    mergeCheck: runs('review') && phaseCounts(preset.review.phases).has('merge'),
    roundIntent:
      runs('review') && runs('intent') && preset.review.phases.some((d) => d.id === ROUND_INTENT_ID),
    preview: runs('preview'),
    intent: runs('intent'),
    intentFirst:
      runs('intent') && order.includes('preview') && order.indexOf('intent') < order.indexOf('preview'),
    ci: runs('ci'),
    git: order.some((id) => GIT_STEP_IDS.includes(id)),
    brief: runs('brief'),
  }
  let counter = 0
  const steps: ResolvedStep[] = order.map((stepId, position) => {
    const def = WORKFLOW_STEPS[stepId]
    const role = roleOf(source, stepId)
    const own = saved?.steps?.[stepId]
    const enabled = def.lock === 'always' ? true : own?.enabled !== false
    const skipped = skipOf(stepId)
    const number = skipped ? null : ++counter
    const effortDefaultValue = defaultEffort(source, stepId)
    const effort = effortDefaultValue === null ? null : (own?.effort ?? effortDefaultValue)
    // A kind's own wording is kept as it is, except the software gate a git step brings: its hand-off says what a
    // review round does, so it reads as the flow says (no review, no review round).
    // The wording the steps run with: a kind's own, or the software one where a git step is among the resolved steps.
    const wording = wordingFor(preset, order)
    // The software gate, and an intent check the kind has no wording for, read as the flow says (what a review round or
    // a preview there is): a kind's own wording is kept as it is.
    const softwareStep =
      stepId === 'gate'
        ? wording.gate?.handoff === WORKFLOW_STEPS.gate.handoff
        : stepId === 'handoff'
          ? wording.handoff?.handoff === WORKFLOW_STEPS.handoff.handoff
          : stepId === 'intent' && wording.intent === undefined
    const flowOwn =
      preset.ownWording && !softwareStep
        ? null
        : flowText(stepId, flow, wording.intent?.handoff === INTENT_COUNTS_AS_ROUND)
    // A mixed default's intent check may come before its preview: then the preview's link goes to the human's review.
    const intentAfterPreview =
      runs('intent') && order.includes('preview') && order.indexOf('intent') > order.indexOf('preview')
    const handoff =
      stepId === 'preview' && preset.ownWording && !intentAfterPreview
        ? PREVIEW_TO_REVIEW_HANDOFF
        : (flowOwn?.handoff ?? wording[stepId]?.handoff ?? WORKFLOW_STEPS[stepId].handoff)
    // Moved: its place among the steps both orders have differs from the default's.
    const moved =
      defaultOrder.includes(stepId) &&
      order.filter((x) => defaultOrder.includes(x)).indexOf(stepId) !==
        defaultOrder.filter((x) => order.includes(x)).indexOf(stepId)
    const edited = {
      enabled: own?.enabled === false,
      effort: own?.effort !== undefined,
      agent: saved?.agents?.[stepId] !== undefined,
      moved,
      any: false,
    }
    edited.any = edited.enabled || edited.effort || edited.agent || edited.moved
    const up = moveStep(source, order, stepId, 'up')
    const down = moveStep(source, order, stepId, 'down')
    return {
      id: stepId,
      label: def.label,
      what:
        flowOwn?.what ??
        (preset.id === 'content' && stepId === 'summary' && flow.intent
          ? CONTENT_SUMMARY_CHECK_FIRST
          : undefined) ??
        wording[stepId]?.what ??
        WORKFLOW_STEPS[stepId].what,
      agent: role,
      agentLabel: AGENT_LABELS[role],
      handoff,
      lock: def.lock,
      lockReason: def.lockReason,
      position,
      number,
      enabled,
      skipped,
      skipsOnLow:
        def.aboveLow || (def.lock === 'above-low' && !enabled) || (stepId === 'review' && rounds.low === 0),
      effort,
      effortDefault: effortDefaultValue,
      effortLevel: effort === null ? null : effortLevel(effort, complexity),
      model: ROLE_MODEL[role],
      review:
        stepId === 'review' ? resolveReview(preset, number, rounds, complexity, flow.intent, teamOf) : null,
      teamAgent: stepNamesTeamAgent(role) ? teamOf(stepId, role) : null,
      span: def.span,
      edited,
      moveBlocked: { up: up.ok ? null : up.reason, down: down.ok ? null : down.reason },
    }
  })
  const normalized = normalizeTweaks(source, saved)
  // A custom workflow always has its step list stored: it is tweaked when it differs from the one it was created with.
  const tweaked = source.custom
    ? stableJson(normalized) !== stableJson(normalizeTweaks(source, source.seed ?? { order: defaultOrder }))
    : normalized !== null
  return {
    preset: id,
    base: preset.id,
    kind: preset.kind,
    custom: source.custom,
    label: source.label,
    description: source.description,
    complexity,
    tweak: normalized,
    tweaked,
    order,
    defaultOrder,
    steps,
    numbered: counter,
    rounds,
    defaultRounds: { ...preset.rounds },
    flow,
  }
}

/**
 * The runs of each kind one review round needs under this workflow, in the order the board's checks list
 * them (`REVIEW_PHASE_KINDS`): in round 1 (`first`) Standard one each and two
 * hunts, Light one hunt, Thorough three hunts, Maximum twice Thorough's; a full later round (`later`) the same
 * without the spec; a delta round (`delta`) one `verify` and one `hunt` per run of the round (two of each under
 * Maximum), or the full later round where the review has no delta round (Light). Empty when the workflow has no
 * review for the ticket (low, a review switched off, no rounds).
 */
export function reviewPhaseRuns(
  workflow: ResolvedWorkflow,
  shape: ReviewRoundShape = 'first',
): { phase: ReviewPhaseKind; expected: number }[] {
  const review = workflow.steps.find((s) => s.id === 'review')
  if (!review || review.skipped || !review.review) return []
  const r = review.review
  const list =
    shape === 'first' ? r.perRound : shape === 'delta' && r.perDeltaRound ? r.perDeltaRound : r.perLaterRound
  return list.map((p) => ({ ...p }))
}

// --- the tag map ---

/** The most tags a project's tag map holds: the server refuses more. */
export const WORKFLOW_TAGS_MAX = 50

/** A project's tag map as stored: each tag (as the human or an agent spelled it) to the workflow id it follows. */
export type WorkflowTags = Record<string, string>

/** The tag map as stored: an entry with no string value or no tag is dropped; a value that is no longer a workflow stays, and is skipped when read. */
export function readWorkflowTags(saved: unknown): WorkflowTags {
  const out: WorkflowTags = {}
  if (!isRecord(saved)) return out
  for (const [tag, id] of Object.entries(saved))
    if (normalizeTag(tag) !== '' && typeof id === 'string') out[tag] = presetIdAsRead(id) as string
  return out
}

/**
 * The tag map after a patch (`tags`: a tag set to a workflow id, or to null to remove it; the tags it does not name are
 * left as they are), checked. A tag is trimmed and 1 to `MAX_TAG_LENGTH` characters, one entry per tag in any casing (a tag the map
 * already has keeps its spelling), at most `WORKFLOW_TAGS_MAX` entries, and a value is null or one of `valid`, the workflow
 * ids of the project. Every problem is listed; nothing is applied when one is.
 */
export function applyTagPatch(
  stored: WorkflowTags,
  patch: unknown,
  valid: readonly string[],
): { ok: true; tags: WorkflowTags } | { ok: false; errors: string[] } {
  if (!isRecord(patch))
    return { ok: false, errors: ['tags: an object of tag -> workflow id (null removes a tag)'] }
  // A patch names at most as many tags as a map holds: a longer one is refused before any entry is read, so the work stays linear in its size.
  if (Object.keys(patch).length > WORKFLOW_TAGS_MAX)
    return { ok: false, errors: [`tags: a patch names at most ${WORKFLOW_TAGS_MAX} tags`] }
  const tags: WorkflowTags = { ...stored }
  const errors: string[] = []
  const sent = new Set<string>()
  for (const [raw, value] of Object.entries(patch)) {
    const tag = normalizeTag(raw)
    if (!tag || tag.length > MAX_TAG_LENGTH) {
      errors.push(`tags: "${raw}" must be 1 to ${MAX_TAG_LENGTH} characters`)
      continue
    }
    // `__proto__` is no key of a plain object: assigning it would set the prototype, not a tag.
    if (tag === '__proto__') {
      errors.push(`tags: "${tag}" is not a tag name`)
      continue
    }
    const key = tag.toLowerCase()
    if (sent.has(key)) {
      errors.push(`tags: "${tag}" is given twice`)
      continue
    }
    sent.add(key)
    const target = typeof value === 'string' ? (presetIdAsRead(value) as string) : value
    if (target !== null && !(typeof target === 'string' && valid.includes(target))) {
      errors.push(`tags: "${tag}" maps to ${JSON.stringify(value)}: give null or one of ${valid.join(', ')}`)
      continue
    }
    const existing = Object.keys(tags).find((k) => normalizeTag(k).toLowerCase() === key)
    if (value === null) {
      if (existing !== undefined) delete tags[existing]
    } else tags[existing ?? tag] = target as string
  }
  if (!errors.length && Object.keys(tags).length > WORKFLOW_TAGS_MAX)
    errors.push(`tags: a project has at most ${WORKFLOW_TAGS_MAX} tags`)
  return errors.length ? { ok: false, errors } : { ok: true, tags }
}

/** Which rule picked a ticket's workflow: its own, the first of its tags the map names, or the project's. */
export interface WorkflowPick {
  id: string
  source: 'own' | 'tag' | 'project'
  /** The ticket's spelling of the tag that matched; null unless `source` is `tag`. */
  tag: string | null
  /** The ticket's own workflow that is no longer one of the project's (it is skipped); null otherwise. */
  fellBack: string | null
}

/**
 * The workflow a ticket follows, by the rules in order: (1) its own workflow when `live` says it is one of the
 * project's; (2) else the first of its tags, in the ticket's own order and compared without case, that the tag map
 * names with a live workflow; (3) else the project's active workflow `project`. A tag whose value is no longer live is skipped.
 */
export function pickWorkflow(input: {
  own: string | null | undefined
  tags: readonly string[]
  tagMap: Readonly<WorkflowTags> | null | undefined
  live: (id: string) => boolean
  project: string
}): WorkflowPick {
  const own = input.own ?? null
  if (own !== null && input.live(own)) return { id: own, source: 'own', tag: null, fellBack: null }
  const map = input.tagMap ?? {}
  for (const raw of input.tags) {
    const tag = normalizeTag(raw)
    const key = Object.keys(map).find((k) => normalizeTag(k).toLowerCase() === tag.toLowerCase())
    if (key === undefined || !input.live(map[key]!)) continue
    return { id: map[key]!, source: 'tag', tag, fellBack: own }
  }
  return { id: input.project, source: 'project', tag: null, fellBack: own }
}
