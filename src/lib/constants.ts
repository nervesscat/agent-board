// Shared by the schema, the API validators and the UI; kept dependency-free so the client bundle stays small.

/**
 * What a stage means to the board's rules, whatever the project calls it: `open` waits to be picked up
 * (claiming moves it to the first `active` stage), `blocked` waits on the human, `review` is handed off,
 * `approved` is the human's go-ahead to merge (nothing but the human moves a ticket there), `done` and `cancelled` are closed (a cancelled lane's tasks leave the rolled-up progress, and
 * disapproving moves a ticket to the first `cancelled` stage).
 */
export const STAGE_KINDS = ['open', 'active', 'blocked', 'review', 'approved', 'done', 'cancelled'] as const
export type StageKind = (typeof STAGE_KINDS)[number]

/**
 * How much review a ticket gets: the review rounds the project's workflow sets for its level (the Standard
 * workflow: `low` none, the builder verifying itself, `mid` one, `high` three, `max` up to ten for work built
 * from scratch: a whole site or app, a new product or service; a feature in an existing codebase is never
 * `max`). Chosen when the ticket is created, and changeable after.
 */
export const COMPLEXITIES = ['low', 'mid', 'high', 'max'] as const
export type Complexity = (typeof COMPLEXITIES)[number]
/** The level of a ticket created without one, and of every ticket stored before levels existed. */
export const DEFAULT_COMPLEXITY: Complexity = 'mid'
/**
 * The thinking effort of every agent the review cycle starts for a ticket (the ticket agent, the spec
 * agent, the builder, the review's phase agents): the orchestrator passes it as the Agent tool's `effort`.
 */
export const COMPLEXITY_EFFORT = {
  low: 'low',
  mid: 'medium',
  high: 'medium',
  max: 'high',
} as const satisfies Record<Complexity, 'low' | 'medium' | 'high'>

export const STAGE_COLORS = [
  'gray',
  'slate',
  'sky',
  'blue',
  'teal',
  'emerald',
  'lime',
  'amber',
  'orange',
  'rose',
  'pink',
  'violet',
] as const
export type StageColor = (typeof STAGE_COLORS)[number]

/** The stages every project starts with; their keys are what tickets stored before stages were editable. */
export const DEFAULT_STAGES: { key: string; name: string; kind: StageKind; color: StageColor }[] = [
  { key: 'backlog', name: 'Backlog', kind: 'open', color: 'slate' },
  { key: 'todo', name: 'To do', kind: 'open', color: 'gray' },
  { key: 'in_progress', name: 'In progress', kind: 'active', color: 'sky' },
  { key: 'blocked', name: 'Blocked', kind: 'blocked', color: 'amber' },
  { key: 'review', name: 'In review', kind: 'review', color: 'violet' },
  /**
   * The human approved it and the merge is left: its own kind, so no agent moves a ticket into it
   * (only the human's verdict or a move does), and moving it there is the go-ahead: an
   * orchestrator merges the PR without asking again.
   */
  { key: 'approved', name: 'Approved', kind: 'approved', color: 'teal' },
  { key: 'done', name: 'Done', kind: 'done', color: 'emerald' },
  { key: 'cancelled', name: 'Cancelled', kind: 'cancelled', color: 'slate' },
]

/**
 * How many previews the board builds or runs at once, board-wide: the human's setting (`previewLimit`),
 * within these. Each is a whole board with its own copy of the data, on a port from 47101 to 47199.
 */
export const PREVIEW_LIMIT = { default: 8, min: 1, max: 32 } as const

/** A stored preview limit, or the default for anything that is not a whole number within the range. */
export const readPreviewLimit = (value: unknown): number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= PREVIEW_LIMIT.min &&
  value <= PREVIEW_LIMIT.max
    ? value
    : PREVIEW_LIMIT.default

/** The agent CLIs the Connect an agent page has setup for; the first is the default until one is picked. */
export const AGENT_CLIENTS = ['claude', 'codex', 'opencode'] as const
export type AgentClient = (typeof AGENT_CLIENTS)[number]

/**
 * Which copy of the review skills the Connect an agent page tracks: the user-wide `~/.claude` on the board's
 * machine (the first, the default until one is picked), or each repo's own `.claude`.
 */
export const SKILLS_TRACKING = ['global', 'repo'] as const
export type SkillsTracking = (typeof SKILLS_TRACKING)[number]

/** The default agents of a project with no software kind: its maker (the server's FILES_AGENTS). */
export const FILES_AGENT_NAMES = ['maker'] as const

/**
 * The default agents (the build and review cycle of the feature-review, review-queue and todo-review skills), in
 * the order the cycle uses them. Their texts live on the server (defaultAgents.ts).
 */
export const DEFAULT_AGENT_NAMES = [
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

export const COMMENT_PARENTS = ['ticket', 'update', 'review'] as const
export type CommentParent = (typeof COMMENT_PARENTS)[number]

/**
 * The two tabs of a ticket's feed. main is the human's: their posts with the agents' replies under them,
 * decision cards, questions to the human and the summary. agents is the agents' working record: progress
 * posts, posts made as one of the project's agents (the review phases, the builder). Each post has
 * one, picked when it is posted (`tabOf` in the server's features).
 */
export const FEED_TABS = ['main', 'agents'] as const
export type FeedTab = (typeof FEED_TABS)[number]

/** One CI check on a PR's head commit, sorted into the buckets `gh pr checks` uses. */
export type PrCheck = { name: string; state: 'pass' | 'fail' | 'pending' | 'skipped'; url: string | null }

/**
 * How often a project's report is due: every day, or once a week on a set weekday. Whether it is tracked
 * at all is the report's own on/off (`enabled`), not a cadence.
 */
export const REPORT_CADENCES = ['daily', 'weekly'] as const
export type ReportCadence = (typeof REPORT_CADENCES)[number]
/** What a report is: written on the board, or a file an agent attaches (a PDF, say). */
export const REPORT_FORMATS = ['text', 'file'] as const
export type ReportFormat = (typeof REPORT_FORMATS)[number]

/**
 * The work timeline of a ticket (src/lib/workTimeline.ts): what its agents record as they go, through the
 * MCP tools and the REST endpoint — a phase's span, a hand-off to another agent (a sub-agent too), a wait
 * and its reason, a heartbeat — and what the board sees itself (a push to the ticket's branch, its PR
 * being set or merged, its preview's state, a move between stages).
 */
export const AGENT_EVENT_KINDS = [
  'span_start',
  'span_end',
  'handoff',
  'wait_start',
  'wait_end',
  'heartbeat',
] as const
export type AgentEventKind = (typeof AGENT_EVENT_KINDS)[number]
export const BOARD_EVENT_KINDS = ['push', 'pr', 'preview', 'merge', 'stage'] as const
export type BoardEventKind = (typeof BOARD_EVENT_KINDS)[number]
export const EVENT_KINDS = [...AGENT_EVENT_KINDS, ...BOARD_EVENT_KINDS] as const
export type EventKind = (typeof EVENT_KINDS)[number]
/**
 * How a ticket's stage changed, on its stage events: the human moved it (`drag`: a drag on the board, a
 * status change), the human's verdict moved it (`verdict`: approve, disapprove, or take the call back),
 * an agent moved it (`agent`: `update_ticket`, `claim_ticket`, `create_ticket`), or the board did on its
 * own (`board`: a decision card, a resume, a PR's own ticket following its PR, a deleted stage's tickets).
 */
export const STAGE_HOWS = ['drag', 'verdict', 'agent', 'board'] as const
export type StageHow = (typeof STAGE_HOWS)[number]
/**
 * Why the human sent a ticket back from review: a defect visible at first look, an ask read too
 * narrowly, or a new ask made after seeing the result.
 */
export const SEND_BACK_REASONS = ['defect', 'misread', 'new-ask'] as const
export type SendBackReason = (typeof SEND_BACK_REASONS)[number]
/**
 * Whether a check had flagged the point of a send-back: the last intent check and the last review
 * round, recorded next to it ('' on a row whose checks were not recorded).
 */
export const SEND_BACK_CHECKS = ['flagged', 'not-flagged'] as const
export type SendBackCheck = (typeof SEND_BACK_CHECKS)[number]
/** What an agent waits on: the test lock, the builder, the MCP server being down, the human, or else. */
export const WAIT_REASONS = ['lock', 'builder', 'mcp', 'human', 'other'] as const
export type WaitReason = (typeof WAIT_REASONS)[number]
/** The phases a span is usually of; any other phase is free text. These are stored lowercased. */
export const KNOWN_PHASES = ['spec', 'build', 'review', 'verify', 'pr', 'preview', 'merge'] as const
/** How long an active ticket may go without an event before it reads as stalled, unless its project says. */
export const STALL_MINUTES = { default: 30, min: 1, max: 1440 } as const
/**
 * How many days a ticket may wait in a review stage, or in To do, before Needs you lists it as waiting long,
 * unless its project says. Only the human sets it.
 */
export const WAITING_LONG_DAYS = { default: 3, min: 1, max: 365 } as const
/** The tags that make a To do ticket resurface in Needs you after this many days, whatever the project's setting. */
export const URGENT_TODO_TAGS = ['Bug', 'Security'] as const
export const URGENT_TODO_DAYS = 1
/**
 * How long a ticket's lease lasts: a heartbeat, a post, a span or hand-off event, or the board's own
 * event keeps the ticket `working` for this long. Past it, an open span reads as `lost` contact (the
 * agent is gone) and a ticket with nothing open waits for `stallMinutes` before it reads as stalled.
 * A few beat intervals: the runtime beats every couple of minutes, so ten minutes leaves room for a
 * slow tool call between beats. One constant, so every read expires the lease the same way.
 */
export const LEASE_TTL_MINUTES = 10
