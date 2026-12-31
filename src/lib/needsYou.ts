import { useCallback, useEffect, useState } from 'react'

import type { ProjectSummary } from '#/lib/api'
import type { StageKind } from './constants'

/**
 * The Needs you entries this browser has already opened, so what the human has seen stops asking for
 * them: the smallest sound place for it, beside the board's other client-only choices (onboarding.ts,
 * HostToolsBanner.tsx). It is kept in localStorage per actor (another human signed in on the same
 * browser keeps their own) and per entry, never by list position.
 *
 * A key names the entry and the fact it showed (`thread:<parent>:<last post>`, `stalled:<ticket>:<silent
 * since>`): the same fact stays hidden across reloads and pages, and a changed one (a new reply, another
 * decision, a fresh stall) is a new key that shows again. Nothing is hidden but what was clicked.
 */

export type NeedsYou = ProjectSummary['needsYou']
type Decision = NeedsYou['decisions'][number]
type PrToReview = NeedsYou['prs'][number]
type Thread = NeedsYou['threads'][number]
type Review = NeedsYou['reviews'][number]
type WaitingLong = NeedsYou['waitingLong'][number]
type HumanWait = NeedsYou['humanWaits'][number]
type BlockedTask = NeedsYou['blockedTasks'][number]
type InstructionChange = NeedsYou['instructionChanges'][number]
type WorkflowChange = NeedsYou['workflowChanges'][number]
type Stalled = NeedsYou['stalled'][number]

/**
 * The stage kinds whose tickets can ask the human for something: work going on, handed off for a look,
 * or stopped on them. A ticket still lined up (`open`), finished or dropped asks nothing.
 */
export const ASKING_KINDS: readonly StageKind[] = ['active', 'review', 'approved', 'blocked']

/** Whether a ticket in a stage of this kind asks the human; a status no stage has (no kind) does not. */
export const asksHuman = (kind: StageKind | undefined) => kind !== undefined && ASKING_KINDS.includes(kind)

/**
 * The entries of a Needs you list bound to a ticket asking the human: the stage's kind says so, read by
 * `kindOf`, the caller's own stage lookup, so a stage's name never matters. An entry bound to no ticket
 * (a review thread) has no stage to judge and stays. `keep` takes an entry whatever its ticket's stage:
 * an archive request, posted on a ticket already done, must stay answerable.
 */
export function askingHuman<T extends { ticketId: number | null }>(
  entries: T[],
  kindOf: (ticketId: number) => StageKind | undefined,
  keep: (entry: T) => boolean = () => false,
): T[] {
  return entries.filter(
    (entry) => entry.ticketId === null || keep(entry) || asksHuman(kindOf(entry.ticketId)),
  )
}

/**
 * One key per entry: what it is, plus the fact it shows where the fact can change on its own. A review
 * and a blocked step are keyed by the ticket and the step (their update leaves the list or ticks the
 * step); a stall by when silence began, so the next stall asks again.
 */
export const needKeys = {
  decision: (d: Decision) => `decision:${d.postId}`,
  humanWait: (w: HumanWait) => `humanwait:${w.waitId}:${w.since}`,
  pr: (pr: PrToReview) => `pr:${pr.id}:${pr.updatedAt}`,
  thread: (th: Thread) => `thread:${th.parentType}:${th.parentId}:${th.last.id}`,
  review: (t: Review) => `review:${t.id}:${t.updatedAt}`,
  // By the stage entered: the next stage the ticket enters (and waits in) shows again.
  waitingLong: (w: WaitingLong) => `waiting:${w.ticketId}:${w.since}`,
  blockedTask: (task: BlockedTask) => `blocked:${task.taskId}`,
  instructionChange: (c: InstructionChange) => `instruction:${c.changeId}`,
  workflowChange: (c: WorkflowChange) => `workflow:${c.changeId}`,
  stalled: (s: Stalled) => `stalled:${s.ticketId}:${s.lastSignalAt}`,
}

/**
 * The posts shown in a row their ticket already has, by ticket. A ticket in review, or one that waited too long,
 * whose agent wrote on it since the human last did is one thing to look at, not two: its newest post goes in that
 * row and has none of its own. An answer under a post keeps its row, and so does a post on a ticket with no other
 * row, or on one whose row speaks of a lane.
 */
export function carriedPosts(n: NeedsYou): ReadonlyMap<number, Thread> {
  const rows = new Set([
    ...n.reviews.flatMap((t) => (t.lane ? [] : [t.id])),
    ...n.waitingLong.flatMap((w) => (w.lane ? [] : [w.ticketId])),
  ])
  return new Map(
    n.threads.flatMap((th) =>
      th.parentType === 'ticket' && th.ticketId !== null && rows.has(th.ticketId) ? [[th.ticketId, th]] : [],
    ),
  )
}

/**
 * The project's summary with the entries already opened filed away, and `needsYou.total` counting the rows that
 * are left (a post its ticket's row carries is not one), so the card, its count and Home's headline agree. The
 * same summary object when nothing is dismissed and nothing is carried.
 */
export function undismissed(p: ProjectSummary, dismissed: ReadonlySet<string>): ProjectSummary {
  const n = p.needsYou
  const decisions = n.decisions.filter((d) => !dismissed.has(needKeys.decision(d)))
  const humanWaits = n.humanWaits.filter((w) => !dismissed.has(needKeys.humanWait(w)))
  const prs = n.prs.filter((pr) => !dismissed.has(needKeys.pr(pr)))
  const threads = n.threads.filter((th) => !dismissed.has(needKeys.thread(th)))
  const reviews = n.reviews.filter((t) => !dismissed.has(needKeys.review(t)))
  const waitingLong = n.waitingLong.filter((w) => !dismissed.has(needKeys.waitingLong(w)))
  const blockedTasks = n.blockedTasks.filter((task) => !dismissed.has(needKeys.blockedTask(task)))
  const instructionChanges = n.instructionChanges.filter((c) => !dismissed.has(needKeys.instructionChange(c)))
  const workflowChanges = n.workflowChanges.filter((c) => !dismissed.has(needKeys.workflowChange(c)))
  const stalled = n.stalled.filter((s) => !dismissed.has(needKeys.stalled(s)))
  // A chart stays until it is approved, opened or not: nothing of its ticket is built before that.
  const { charts } = n
  const left = {
    decisions,
    humanWaits,
    prs,
    threads,
    reviews,
    waitingLong,
    blockedTasks,
    instructionChanges,
    workflowChanges,
    stalled,
    charts,
  }
  const total =
    decisions.length +
    humanWaits.length +
    prs.length +
    threads.length +
    reviews.length +
    waitingLong.length +
    blockedTasks.length +
    instructionChanges.length +
    workflowChanges.length +
    stalled.length +
    charts.length -
    carriedPosts({ ...n, ...left }).size
  if (total === n.total) return p
  return { ...p, needsYou: { ...left, total } }
}

/** How many entries the browser remembers per actor; the oldest go first. */
const KEPT = 200

const storageKey = (actor: string) => `needs-you-dismissed:${actor}`

function read(actor: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(actor)) ?? '[]')
    return Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

/** The entries this browser has already opened for `actor`. */
export function recallDismissed(actor: string): ReadonlySet<string> {
  return new Set(read(actor))
}

/** Remembers `key` as opened for `actor`, and returns every key now: in memory alone when storage fails. */
export function rememberDismissed(actor: string, key: string): ReadonlySet<string> {
  const keys = read(actor).filter((k) => k !== key)
  keys.push(key)
  const kept = keys.slice(-KEPT)
  try {
    localStorage.setItem(storageKey(actor), JSON.stringify(kept))
  } catch {
    // Kept in memory, for this page only.
  }
  return new Set(kept)
}

/** The key prefixes of the entries each menu page lists: a page the layout shows again forgets them. */
const PAGE_ENTRY_PREFIXES: Record<string, readonly string[]> = {
  'nav.prs': ['pr:'],
  'nav.instructions': ['instruction:'],
  'nav.workflow': ['workflow:'],
}

/**
 * The keys left once the menu pages in `shown` (hidden until a layout save shows them again) forget the
 * entries they list: an entry opened while its page was hidden shows again, as it would as a new one.
 * The keys of every other entry, and of the pages that stay as they were, are kept as they are.
 */
export function keysAfterShown(keys: readonly string[], shown: readonly string[]): string[] {
  const prefixes = shown.flatMap((page) => PAGE_ENTRY_PREFIXES[page] ?? [])
  return keys.filter((key) => !prefixes.some((prefix) => key.startsWith(prefix)))
}

/** Forgets, for `actor`, the opened entries of the menu pages `shown` (see keysAfterShown). */
export function forgetShownPages(actor: string, shown: readonly string[]) {
  const keys = read(actor)
  const kept = keysAfterShown(keys, shown)
  if (kept.length === keys.length) return
  try {
    localStorage.setItem(storageKey(actor), JSON.stringify(kept))
  } catch {
    // Storage failed: the keys stay as they were.
  }
}

const NOTHING: ReadonlySet<string> = new Set()

/**
 * What this browser remembers as opened for the actor signed in, in state so a click redraws at once.
 * Read after mount only: read while rendering, the browser's first render would disagree with the
 * server's (which has no storage), exactly as onboarding.ts does it.
 */
export function useDismissedNeeds(actor: string | undefined) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(NOTHING)
  useEffect(() => {
    setDismissed(actor ? recallDismissed(actor) : NOTHING)
  }, [actor])
  const dismiss = useCallback(
    (key: string) => {
      if (actor) setDismissed(rememberDismissed(actor, key))
    },
    [actor],
  )
  return [dismissed, dismiss] as const
}
