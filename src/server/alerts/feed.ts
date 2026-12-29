import { and, eq, isNull, or } from 'drizzle-orm'

import { db, schema } from '#/db'
import { CLEANUP_DELETE_JOB } from '#/lib/cleanupResults'
import type { AreaId } from '#/lib/layout'
import { listCards, type AgentCard } from '../agentCards'
import { listJobs, type JobState } from '../jobs'
import { moduleOn } from '../modules'
import { getProject } from '../projects'
import type { Combined, Picked, ProjectName } from '../scope'
import {
  applies,
  findAlertType,
  snoozeOptionsOf,
  type AlertButton,
  type AlertGroup,
  type AlertSeverity,
} from './registry'

/**
 * The notification feed of one project: the board's jobs, the agent cards (tracked requests and
 * notices) and the active alerts, all as one list of the same item shape, newest first. The old
 * endpoints for jobs and cards stay as they are; this one merges them for the top bar.
 */

export type FeedSource = 'job' | 'tracked' | 'notice' | 'alert'

export interface FeedItem {
  /** Stable across polls: `job-3`, `card-7`, `alert-12`. */
  key: string
  source: FeedSource
  id: number
  /** The alert type, on an alert. */
  type?: string
  severity: AlertSeverity
  title: string
  body?: string
  /** Where the item happened: a board path or an absolute http(s) URL. */
  href?: string
  /** When it started (an alert: when it was raised). */
  at: string
  /** An alert the human has not seen yet; jobs and cards are never "new" in this sense. */
  isNew: boolean
  buttons: AlertButton[]
  progress?: { done: number; total: number }
  /** A job's or tracked card's state; `notice` on a notice. */
  state?: 'running' | 'succeeded' | 'failed' | 'notice'
  /** An alert's group. */
  group?: AlertGroup
  /** Extra lines under an alert's body. */
  details?: string[]
  /** Whether the human can dismiss it (an alert type may refuse). */
  dismissible: boolean
  /** The snooze menu in milliseconds; empty when the item cannot be snoozed. */
  snoozeOptions: number[]
  /** Whether this kind can be muted for the project. */
  mutable: boolean
  /** The alert type's label, for the "mute" item. */
  typeLabel?: string
  /** In the feed of several projects: whose it is. None on an alert about the board itself, which is every project's. */
  project?: ProjectName
  /** The job or card itself, for what only they show ("You asked: …", a cleanup's kept items). */
  job?: JobState
  card?: AgentCard
}

export interface FeedCaller {
  /** An agent's name: it sees its own jobs and cards and no alerts; absent for the human. */
  agent?: string | null
}

const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/** The menu page whose module raises a job of each kind; a job of another kind is no page's. */
const JOB_MODULE: Record<string, AreaId<'nav'>> = { [CLEANUP_DELETE_JOB]: 'nav.cleanup' }

/**
 * Whether an alert row is on show: not resolved, dismissed or snoozed, its type not muted here, and its
 * module (a menu page) not hidden by the project's layout.
 */
export function visibleAlerts(projectId: number, at = Date.now()) {
  const muted = new Set(
    db
      .select()
      .from(schema.alertMutes)
      .where(eq(schema.alertMutes.projectId, projectId))
      .all()
      .map((m) => m.type),
  )
  return db
    .select()
    .from(schema.alerts)
    .where(
      and(
        isNull(schema.alerts.resolvedAt),
        isNull(schema.alerts.dismissedAt),
        or(isNull(schema.alerts.projectId), eq(schema.alerts.projectId, projectId)),
      ),
    )
    .all()
    .filter((row) => !row.snoozedUntil || Date.parse(row.snoozedUntil) <= at)
    .filter((row) => !muted.has(row.type))
    .flatMap((row) => {
      const type = findAlertType(row.type)
      if (!type || !applies(type) || (type.module !== null && !moduleOn(projectId, type.module))) return []
      return [{ row, type }]
    })
}

export function notificationFeed(projectId: number, caller: FeedCaller = {}, at = Date.now()): FeedItem[] {
  getProject(projectId)
  const agent = caller.agent ?? null
  const items: FeedItem[] = []
  const plain = { buttons: [], isNew: false, dismissible: true, snoozeOptions: [], mutable: false }

  const moduleShown = new Map<AreaId<'nav'>, boolean>()
  const shown = (module: AreaId<'nav'>) => {
    let on = moduleShown.get(module)
    if (on === undefined) moduleShown.set(module, (on = moduleOn(projectId, module)))
    return on
  }
  for (const job of listJobs(projectId, { agent })) {
    const module = JOB_MODULE[job.kind]
    if (module && !shown(module)) continue
    items.push({
      ...plain,
      key: `job-${job.id}`,
      source: 'job',
      id: job.id,
      severity: job.state === 'failed' ? 'problem' : 'info',
      title: job.title,
      body: job.state === 'failed' ? (job.reason ?? undefined) : (job.step ?? undefined),
      href: job.href ?? undefined,
      at: job.startedAt,
      progress: { done: job.done, total: job.total },
      state: job.state,
      job,
    })
  }
  for (const card of listCards(projectId, { agent })) {
    if (card.kind === 'notice')
      items.push({
        ...plain,
        key: `card-${card.id}`,
        source: 'notice',
        id: card.id,
        severity: 'warning',
        title: card.title,
        body: card.body,
        href: card.href ?? undefined,
        at: card.startedAt,
        state: 'notice',
        card,
      })
    else
      items.push({
        ...plain,
        key: `card-${card.id}`,
        source: 'tracked',
        id: card.id,
        severity: card.state === 'failed' ? 'problem' : card.stale ? 'warning' : 'info',
        title: card.title,
        body: card.state === 'failed' ? (card.reason ?? undefined) : (card.result ?? card.step ?? undefined),
        href: card.href ?? undefined,
        at: card.startedAt,
        progress: card.total > 0 ? { done: card.done, total: card.total } : undefined,
        state: card.state,
        card,
      })
  }
  if (agent === null)
    for (const { row, type } of visibleAlerts(projectId, at)) {
      items.push({
        key: `alert-${row.id}`,
        source: 'alert',
        id: row.id,
        type: row.type,
        severity: row.severity,
        title: row.title,
        body: row.body || undefined,
        at: row.createdAt,
        isNew: row.seenAt === null,
        buttons: parse<AlertButton[]>(row.buttons, []),
        group: type.group,
        details: parse<{ details?: string[] }>(row.data, {}).details ?? [],
        dismissible: type.dismissible ?? true,
        snoozeOptions: snoozeOptionsOf(type),
        mutable: true,
        typeLabel: type.label,
      })
    }
  return items.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
}

/**
 * The feeds of several projects as one, newest first. An alert about the board itself is in each project's
 * feed, and here once; every other item says whose it is.
 */
export function combinedFeed({ projects, leftOut }: Picked, caller: FeedCaller = {}): Combined<FeedItem> {
  const ofBoard = new Set(
    db
      .select({ id: schema.alerts.id })
      .from(schema.alerts)
      .where(isNull(schema.alerts.projectId))
      .all()
      .map((a) => `alert-${a.id}`),
  )
  const items = new Map<string, FeedItem>()
  const at = Date.now()
  for (const project of projects)
    for (const item of notificationFeed(project.id, caller, at))
      items.set(item.key, ofBoard.has(item.key) ? item : { ...item, project })
  return {
    items: [...items.values()].sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key)),
    projects,
    leftOut,
    errors: [],
  }
}
