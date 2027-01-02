/**
 * JSON client for /api. The board's session cookie does the auth; a 401 on a page means the session is
 * gone, and the reload lands on /login.
 */

import type {
  Attachment,
  Comment,
  ProjectInstructionChange,
  Repo,
  RunConfig,
  ReportSettingsChange,
  ReviewResult,
  Task,
  Ticket,
  Update,
  Workspace,
  Activity,
} from '#/db/schema'
import { shared } from '#/i18n'
import type { Language } from '#/i18n/languages'
import type { AnnotationDoc } from '#/lib/annotations'
import { annotationsOf } from '#/lib/annotations'
import { formatNumber } from '#/lib/format'
import { hostToolError } from '#/lib/hostToolText'
import type { ReportStatus } from '#/lib/reports'
import type { PushedToday } from '#/server/pushedToday'
import type { ReportDue } from '#/server/reportDue'
import type { ReportList, ReportPeriod, ReportSettingsView, ReportView } from '#/server/reports'
import type { ReportRow, ReportsOverview } from '#/server/reportsOverview'
import type { Need, NeededBy, TicketListRow as TicketRow, TicketView as TicketFull } from '#/server/needs'
import type { WorkspacePreview, summaryHistory } from '#/server/features'
import type { RoadmapTicket } from '#/server/roadmap'
import type { CleanupReport } from '#/server/cleanup'
import type { DeleteItem, DeleteKind, DeleteResult } from '#/server/cleanupActions'
import type { BranchInfo, Reach, Worktree } from '#/server/git'
import type { DirListing } from '#/server/fs'
import type { Gallery, GalleryFile } from '#/server/gallery'
import type { HostTool, HostTools } from '#/server/hostTools'
import type { JobState } from '#/server/jobs'
import type { AgentCard, NoticeCard, TrackedCard } from '#/server/agentCards'
import type { AlertTypeView } from '#/server/alerts/actions'
import type { FeedItem } from '#/server/alerts/feed'
import type { AlertGroup, AlertSeverity } from '#/lib/alerts'
import type { AlertButton } from '#/server/alerts/registry'
import type { LeftoverProcess, Leftovers, LeftoverStop } from '#/server/leftovers'
import type { ManagedPreview } from '#/server/managedPreview'
import type { OpencodeConfig } from '#/server/opencodeConfig'
import type { ResumeView, ticketResume } from '#/server/resume'
import type { RunState } from '#/server/runs'
import type {
  AlsoRunning,
  OrphanedRun,
  RunOutcome,
  TicketRun,
  TicketRuns,
  TicketRunsRepo,
} from '#/server/ticketRuns'
import type { PreviewState } from '#/server/preview'
import type { LinkStopped, StopAll } from '#/server/linkPreview'
import type { ProjectPreview, ProjectPreviews } from '#/server/projectPreviews'
import type { ProjectFull, ProjectHoldings, listProjectsWithStages } from '#/server/projects'
import type { CombinedPrs, PrRow } from '#/server/prs'
import type { Combined, CombinedHead, ProjectError, ProjectName } from '#/server/scope'
import type { CombinedDaily } from '#/server/daily'
import type { ProjectPush, Push } from '#/server/push'
import type { ProjectAgent } from '#/server/projectAgents'
import type { ProjectNote } from '#/server/notes'
import type { CarryOver, ProjectSummary, Summary } from '#/server/summary'
import type { ActorRole, ActorRow } from '#/server/actors'
import type { AgentTokenRow } from '#/server/tokens'
import type { LiveWork } from '#/server/liveWork'
import type { ProjectWork, TicketEvent } from '#/server/workTimeline'
import type { effectiveWorkflow, workflowOverview } from '#/server/workflow'
import type { WorkTimeline } from './workTimeline'

/** `/api/projects/:id/workflow`: the active preset and every preset with its tweaks and steps as a tree. */
export type WorkflowOverview = ReturnType<typeof workflowOverview>
/** `/api/projects/:id/workflow/effective`: the workflow a ticket (or a preset and complexity) follows, with its text. */
export type WorkflowEffective = ReturnType<typeof effectiveWorkflow>
/** What the ticket's Resume card reads: whether resuming is on, the resume in hand with its log tail, the earlier ones. */
export type TicketResume = ReturnType<typeof ticketResume>
export type TicketResumeRow = ResumeView

/** A project as the API returns it: always with its repos. */
export type Project = ProjectFull
/**
 * `/api/summary`: the summary, and the name of the actor who asked for it. This browser remembers
 * which Needs you entries that actor has opened (`needsYou.ts`), per actor.
 */
export type SummaryPayload = Summary & {
  actor: string
  /** With several projects or all: the ones whose block could not be made. */
  errors?: ProjectError[]
}
/** `/api/projects/:id/live-work`: who is on which ticket right now, and how long since each was heard. */
export type LiveWorkPayload = LiveWork
/** A row of `/api/projects`: the project, its repos, and how many tickets and open PRs it holds. */
export type ProjectRow = ReturnType<typeof listProjectsWithStages>[number]

export type {
  RoadmapTicket,
  ProjectWork,
  TicketEvent,
  WorkTimeline,
  CarryOver,
  DirListing,
  Gallery,
  GalleryFile,
  HostTool,
  HostTools,
  JobState,
  LeftoverProcess,
  Leftovers,
  LeftoverStop,
  ManagedPreview,
  OpencodeConfig,
  PreviewState,
  ProjectAgent,
  ProjectNote,
  RunConfig,
  RunOutcome,
  RunState,
  OrphanedRun,
  AlsoRunning,
  TicketRun,
  TicketRuns,
  TicketRunsRepo,
  LinkStopped,
  ProjectPreview,
  ProjectPreviews,
  ProjectSummary,
  StopAll,
  Summary,
  WorkspacePreview,
}
// Reads of several projects (`#/lib/scope`): one project's bare list is `Combined`, its object also `CombinedHead`.
export type {
  Combined,
  CombinedDaily,
  CombinedHead,
  CombinedPrs,
  ProjectError,
  ProjectHoldings,
  ProjectName,
  ReportRow,
}
export type { ActorRole, ActorRow, AgentTokenRow, ProjectInstructionChange }
export type { RunReport } from './runReports'
export type {
  PushedToday,
  ReportDue,
  ReportList,
  ReportPeriod,
  ReportSettingsChange,
  ReportSettingsView,
  ReportStatus,
  ReportsOverview,
  ReportView,
}

export type {
  AgentCard,
  AlertButton,
  AlertGroup,
  AlertSeverity,
  AlertTypeView,
  FeedItem,
  NoticeCard,
  TrackedCard,
  Attachment,
  Comment,
  Repo,
  ReviewResult,
  Task,
  Ticket,
  Update,
  Workspace,
  Activity,
  TicketFull,
  TicketRow,
  Need,
  NeededBy,
  PrRow,
  BranchInfo,
  Worktree,
  Reach,
  CleanupReport,
  DeleteItem,
  DeleteKind,
  DeleteResult,
  Push,
  ProjectPush,
}

export class ApiError extends Error {
  status: number
  /** Which refusal it is, when the server names it (`needs`: a need is not merged yet). */
  code?: string
  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** The server's answer to a read by id that names nothing it has: an id that is gone, or one that is no id. */
export const isMissing = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 404 || error.status === 400)

/** A request that got no answer: the board is down or starting again, or this device is off its network. */
export class NoAnswerError extends Error {
  constructor() {
    super(shared.t('connection.lost'))
    this.name = 'NoAnswerError'
  }
}

/** What a server in front of the board answers while the board behind it does not. */
const GATEWAY = [502, 503, 504]

let saved = false
/** Whether anything was saved from this page since it was loaded: what the browser kept from before may show it undone. */
export const savedHere = () => saved

async function request<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response
  let text: string
  try {
    res = await fetch(url, { credentials: 'same-origin', ...init })
    text = await res.text()
  } catch {
    throw new NoAnswerError()
  }
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    // The board's own refusals are JSON.
    if (data === null && GATEWAY.includes(res.status)) throw new NoAnswerError()
    if (res.status === 401) window.location.reload()
    // A text over its limit is said in the reader's language; agents read the schema's own words.
    const long = (data as { tooLong?: { length: number; max: number } } | null)?.tooLong
    const message = long
      ? shared.t('common.tooLong', { length: formatNumber(long.length), max: formatNumber(long.max) })
      : data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `${res.status} ${res.statusText}`
    const code =
      data && typeof data === 'object' && 'code' in data && typeof data.code === 'string'
        ? data.code
        : undefined
    // The board has no account yet (its data was replaced under the page): the reload lands on /setup.
    if (res.status === 409 && code === 'setup') window.location.reload()
    throw new ApiError(message, res.status, code)
  }
  if (init.method !== 'GET') saved = true
  return data as T
}

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: {
    Accept: 'application/json',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  },
  body: body === undefined ? undefined : JSON.stringify(body),
})

export const get = <T>(url: string, signal?: AbortSignal, cache?: RequestCache) =>
  request<T>(url, { ...jsonInit('GET'), signal, cache })
export const post = <T>(url: string, body?: unknown) => request<T>(url, jsonInit('POST', body))
export const patch = <T>(url: string, body?: unknown) => request<T>(url, jsonInit('PATCH', body))
export const put = <T>(url: string, body?: unknown) => request<T>(url, jsonInit('PUT', body))
// Goes through even as the page is closed: what was removed a moment before (undoable) is asked for then.
export const del = <T>(url: string) => request<T>(url, { ...jsonInit('DELETE'), keepalive: true })

/**
 * Sends a file; with `annotations`, the document the canvas drew on it, so the attachment keeps both
 * the flattened picture and the notes that explain it.
 */
export function upload(
  file: File,
  annotations?: AnnotationDoc | null,
): Promise<Attachment & { url: string }> {
  const form = new FormData()
  form.append('file', file)
  if (annotations) form.append('annotations', JSON.stringify(annotations))
  return request('/api/uploads', { method: 'POST', body: form })
}

/**
 * Uploads a batch one file after another, so the board numbers its rows in the order the files were
 * picked: the attachments of a ticket, a post or a reply are listed by when they arrived, and uploads
 * sent at once would arrive in whichever order they finished.
 */
export async function uploadAll(files: File[]): Promise<number[]> {
  const ids: number[] = []
  for (const file of files) ids.push((await upload(file, annotationsOf(file))).id)
  return ids
}

export function errorMessage(err: unknown, fallback = 'something went wrong'): string {
  if (err instanceof Error && err.message) return hostToolError(err.message) ?? err.message
  return fallback
}

// --- payload shapes the server composes ---

/** `/api/me`: who you are, and whether this board runs with sign-in off (never the live one). */
export interface Me {
  actor: string
  agent: boolean
  /** human, orchestrator or worker. */
  role: ActorRole
  /** The name a sub-identity works under; '' for none. */
  parent: string
  boardEnv: 'production' | 'development' | 'test'
  authOff: boolean
  /** The time zone of the machine the board runs on. */
  timeZone: string
  /** The language of the interface this person picked, kept on the board; null until they pick one. */
  language: Language | null
}

export type CommentRow = Comment & { attachments: (Attachment & { url: string })[] }
export type UpdateRow = TicketFull['updates'][number]
export type LaneRow = TicketFull['lanes'][number]
/** GET /api/tickets/:id/summary: the summary as the ticket shows it, and every version, newest first. */
export interface SummaryHistory {
  summary: TicketFull['summary']
  versions: ReturnType<typeof summaryHistory>
}

export type GitInfo = BranchInfo & { reach: Reach | null; push: Push }

/** GET /api/tickets/:id/events: every event of the ticket, newest first, and its work timeline. */
export interface TicketEvents {
  events: TicketEvent[]
  timeline: WorkTimeline
}

export interface TicketGit {
  /** The primary repo, its branch and base, and that branch's state. */
  repo: { id: number; name: string } | null
  branch: string
  baseBranch: string
  info: GitInfo
  /** Every repo the ticket spans, the primary first, each with its branch, its state and its PR. */
  repos: {
    repo: { id: number; name: string }
    primary: boolean
    branch: string
    baseBranch: string
    info: GitInfo
    pr: TicketFull['pr']
  }[]
  workspaces: (Workspace & {
    /** The repo it is a worktree of. */
    repo: { id: number; name: string } | null
    info: BranchInfo & { reach: Reach | null; push: Push }
    worktree: Worktree | null
    lane: { id: number; title: string } | null
  })[]
  /** Open tickets whose unmerged work the ticket's branch holds, that the board could not tell for sure and added no need for. Only there with `?includes=1`. */
  includes?: number[]
}

/** `/api/daily`: a day's activity, every write in order, with its project's name. */
export interface DailyPayload {
  date: string
  projects: { id: number; name: string }[]
  /** `ticket`: the one a line is about (its `refId`), as it is now; null when there is none to open. */
  activity: (Activity & { project: string | null; ticket: { projectId: number; title: string } | null })[]
}

/** `/api/report-due`: the projects whose report the board is reminding about right now. */
export interface ReportDueList {
  items: ReportDue[]
}

/** `POST /api/report-settings/changes/:id/revert`: the change, now reverted, and the settings after it. */
export interface RevertedChange {
  change: ReportSettingsChange
  settings: ReportSettingsView
}

/** `PUT /api/projects/:id/instructions`: the text now, and the change it recorded (null: it was that already). */
export interface InstructionsSet {
  instructions: string
  change: ProjectInstructionChange | null
}

/** `POST /api/instructions/changes/:id/revert`: the change, now reverted, the revert's own record and the text after it. */
export interface RevertedInstructions {
  change: ProjectInstructionChange
  revert: ProjectInstructionChange
  instructions: string
}
