import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm'

import { db, schema } from '#/db'
import { retryWhileLocked } from '#/db/busy'
import {
  COMMENT_PARENTS,
  type Complexity,
  DEFAULT_COMPLEXITY,
  type FeedTab,
  type SendBackReason,
} from '#/lib/constants'
import { hasGitSide } from '#/lib/kinds'
import { judgedByStage } from '#/lib/lanes'
import { AUTO_PHASE_RULE, autoPhaseOf } from '#/lib/autoPhases'
import { type Beside, columnOrder, isClosed, placeInColumn, positionBy, stageColumn } from '#/lib/stages'
import { nextTask, treeTasks } from '#/lib/tasks'
import { MAX_TAG_LENGTH, MAX_TAGS } from '#/lib/tags'
import { escapeMarkdown, plainText } from '#/lib/markdownPlain'
import { BOARD_NAME } from '#/lib/roles'
import { excerptMarkdown, markdownWindow } from '#/lib/markdownExcerpt'
import { logActivity } from './activity'
import { reconcileTicket } from './autoPhases'
import { isHumanName, lastHuman, listActors } from './actors'
import { baseChain, gitCache, type GitCache, infoOf, reachOf } from './cleanup'
import { NO_BRANCH } from './git'
import { HttpError, notFound } from './http'
import { moduleOn } from './modules'
import { assertFolderOfProject, assertNoFolderInSoftware, ticketFolderOf } from './projectFolders'
import { getProject } from './projects'
import { deleteThreadsOf } from './threadRemoval'
import { actingAs, findAgent, listAgents, mentions } from './projectAgents'
import {
  cannotStart,
  forgetPreview,
  managedPreview,
  previewToolProblem,
  stopPreviewsFor,
} from './managedPreview'
import { previewState, previewUrl, type PreviewState } from './preview'
import { cancelSupersededPrTickets, prTicketStage } from './prTickets'
import {
  prForTicket,
  prStatus,
  refreshPrsInBackground,
  relinkMergeTime,
  stampLinkedMerges,
  withMergeCheck,
} from './prs'
import { NO_PUSH, pushStates } from './push'
import {
  addRepoDirect,
  getRepo,
  insertRequestedRepo,
  repoRequestProblem,
  requestedRepo,
  requestOrigin,
  resolveRepo,
  ticketRepo,
} from './repos'
import { reportDueFor } from './reportDue'
import { stopRunsFor } from './runs'
import { idsIn, type Picked, projectError, type ProjectError } from './scope'
import {
  resolveTicketRepos,
  syncPrimaryRow,
  ticketRepoList,
  type TicketRepoInput,
  workspaceRepo,
  writeOtherRepos,
} from './ticketRepos'
import {
  firstOfKind,
  lastOfKind,
  kindOf,
  listStages,
  matchStages,
  stagesOfProjects,
  approvalPatch,
  movePatch,
  projectWorkStage,
  resolveStage,
  startStage,
  startedPatch,
  stageOf,
} from './stages'
import { slices } from './turns'
import { assertUnattached, attachTo, attachmentView } from './uploads'
import { removeFilesOf, repliesUnder } from './unattached'
import { answerLanded, cardRemoved } from './answerWait'
import { ANSWERED_CHAT, captureSession, resumeAfterAnswer, resumeAfterMove, settleCaptured } from './resume'
import { BOARD_MOVE, noteBoardEvent, noteStageMove, ticketTimeline } from './workTimeline'
import { isSendBack, recordSendBack, sendBacksOf } from './stageHistory'
import { assertWorkflowId } from './workflow'
import { assertMayChangeWorkflow, recordWorkflowWrite, snapshotOf } from './workflowHistory'
import type { Changer } from './instructionsHistory'

// --- tickets ---

type Progress = { done: number; total: number }
export type LaneCounts = {
  total: number
  /** Lanes per stage key. */
  byStage: Record<string, number>
}

/**
 * Every ticket of these projects with its own task progress, the progress rolled up over its lanes (and
 * theirs), how many of those tasks are blocked on the human and whether one of them is the step the
 * ticket (or a lane of it) works next, and how many lanes it has in each stage. One pass over the
 * projects keeps this cheap. A PR's own ticket is left out unless `prTickets` (a ticket's own page
 * reads it that way): it lives in the PR queue, not on the features board.
 */
function projectTickets(projectIds: readonly number[], opts: { prTickets?: boolean } = {}) {
  const stagesOf = stagesOfProjects(projectIds)
  const stageKind = (t: schema.Ticket) => kindOf(stagesOf.get(t.projectId)!, t.status)
  const rows = db
    .select()
    .from(schema.tickets)
    .where(
      and(
        idsIn(schema.tickets.projectId, projectIds),
        opts.prTickets ? undefined : isNull(schema.tickets.prId),
      ),
    )
    .orderBy(desc(schema.tickets.updatedAt))
    .all()
  const ids = rows.map((t) => t.id)
  const allTasks = ids.length
    ? db.select().from(schema.tasks).where(idsIn(schema.tasks.ticketId, ids)).all()
    : []
  const own = new Map<number, Progress>(rows.map((t) => [t.id, { done: 0, total: 0 }]))
  const ownTasks = new Map<number, schema.Task[]>()
  for (const task of allTasks) ownTasks.set(task.ticketId, [...(ownTasks.get(task.ticketId) ?? []), task])
  const ownBlocked = new Map<number, number>()
  for (const task of allTasks) {
    const p = own.get(task.ticketId)!
    p.total++
    if (task.done) p.done++
    else if (task.blocked) ownBlocked.set(task.ticketId, (ownBlocked.get(task.ticketId) ?? 0) + 1)
  }
  const isAgent = agentsOf(projectIds)
  // Decisions still waiting on the human, per ticket.
  const openDecisions = new Map<number, number>()
  if (ids.length)
    for (const u of db
      .select({ ticketId: schema.updates.ticketId })
      .from(schema.updates)
      .where(
        and(
          idsIn(schema.updates.ticketId, ids),
          isNotNull(schema.updates.decision),
          isNull(schema.updates.decidedAt),
        ),
      )
      .all())
      openDecisions.set(u.ticketId, (openDecisions.get(u.ticketId) ?? 0) + 1)
  const children = new Map<number, schema.Ticket[]>()
  for (const t of rows) if (t.parentId) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t])
  // A lane that finished or was dropped is no longer part of the work: the same scope the liveness
  // roll-up (a closed lane's blocked step is not the step it works next) and the summary's blocked
  // tasks use, so a card's badge, its count and its progress cannot say what the one line does not.
  const workingLanes = (id: number) => (children.get(id) ?? []).filter((lane) => !isClosed(stageKind(lane)))
  const rollup = (id: number): Progress =>
    workingLanes(id).reduce(
      (acc, lane) => {
        const p = rollup(lane.id)
        return { done: acc.done + p.done, total: acc.total + p.total }
      },
      { ...own.get(id)! },
    )
  // Its open tasks and subtasks tagged blocked, its lanes' with them: the same scope as the rollup.
  const blockedTasks = (id: number): number =>
    workingLanes(id).reduce((n, lane) => n + blockedTasks(lane.id), ownBlocked.get(id) ?? 0)
  // Whether a blocked step is the one the ticket (or a lane of it) works next, which is what makes it
  // something the human is actually stopped by. The count above stays every blocked step.
  const nextBlocked = new Map(rows.map((t) => [t.id, nextTask(ownTasks.get(t.id) ?? [])?.blocked === true]))
  const blockedNext = (id: number): boolean =>
    workingLanes(id).some((lane) => blockedNext(lane.id)) || nextBlocked.get(id) === true
  const showFolder = new Set(
    db
      .select({ id: schema.projects.id, kinds: schema.projects.kinds })
      .from(schema.projects)
      .where(idsIn(schema.projects.id, projectIds))
      .all()
      .flatMap((p) => (hasGitSide(p.kinds) ? [] : [p.id])),
  )
  return rows.map((t) => {
    const lanes: LaneCounts = { total: 0, byStage: {} }
    for (const lane of children.get(t.id) ?? []) {
      lanes.total++
      lanes.byStage[lane.status] = (lanes.byStage[lane.status] ?? 0) + 1
    }
    // Assigned to one of the project's agents: only that agent works it.
    const reserved = isAgent(t.projectId, t.assignee)
    const decisions = openDecisions.get(t.id) ?? 0
    return {
      ...t,
      folderId: showFolder.has(t.projectId) ? t.folderId : null,
      reserved,
      decisions,
      blockedTasks: blockedTasks(t.id),
      blockedNext: blockedNext(t.id),
      progress: own.get(t.id)!,
      rollup: rollup(t.id),
      lanes,
    }
  })
}

/** Whether a name is one of a project's agents, in any casing, for the projects given. */
function agentsOf(projectIds: readonly number[]) {
  const key = (projectId: number, name: string) => `${projectId}:${name.toLowerCase()}`
  const names = new Set(
    db
      .select({ projectId: schema.agents.projectId, name: schema.agents.name })
      .from(schema.agents)
      .where(idsIn(schema.agents.projectId, projectIds))
      .all()
      .map((a) => key(a.projectId, a.name)),
  )
  return (projectId: number, name: string) => names.has(key(projectId, name))
}

/** The project agent a ticket is reserved for, or null when it is shared. */
export const reservedFor = (t: Pick<schema.Ticket, 'projectId' | 'assignee'>) =>
  findAgent(t.projectId, t.assignee)

/** A row of a ticket list as reads hand it out. */
export type TicketRow = ReturnType<typeof projectTickets>[number]

/** The lanes under a ticket, all the way down, nearest first. */
export function laneTree<T extends Pick<schema.Ticket, 'id' | 'parentId'>>(all: T[], id: number): T[] {
  const out: T[] = []
  for (let queue = all.filter((t) => t.parentId === id); queue.length; ) {
    const next = queue.shift()!
    out.push(next)
    queue.push(...all.filter((t) => t.parentId === next.id))
  }
  return out
}

export interface TicketFilter {
  parentId?: number | null
  tag?: string
  /** Stage keys, names or kinds (`review` takes in every stage of that kind). */
  status?: string[]
  assignee?: string
  /** Text found in the ticket's number, title, instructions or thread (`searchTickets`). */
  q?: string
  /** Archived tickets are left out unless `include` (with the rest) or `only` (just those). */
  archived?: 'include' | 'only'
}

/**
 * Where a search found a ticket, best first: its number (`#12` or `12`) or its title, which make up its
 * name, then its instructions, one of its posts, or a reply under one of them, which are its content.
 */
export type TicketMatch = 'id' | 'title' | 'body' | 'post' | 'reply'
/** A row found by a search: where, and for a content match the words around the first hit. */
export type TicketHit = { match: TicketMatch; snippet: string | null }

type ListedTicket = ReturnType<typeof projectTickets>[number] & Partial<TicketHit>

/**
 * Whether a project's tickets show their folder: a project with a software kind shows none (its folders
 * stay in the database, and come back if its kind does). Every read and the write of a ticket use this.
 */
const folderShownIn = (projectId: number): boolean => !hasGitSide(getProject(projectId).kinds)

/**
 * A ticket row as the API hands it out: the one shaping every response that carries a ticket goes
 * through (reads, writes, claim, place, archive, restore, verdicts, create). The folder it names is
 * masked by `folderShownIn`, so a project with a software kind answers no folder on any of them, and
 * the stored folderId stays, to come back if its kind does. `getTicket` returns the stored row for the
 * work inside a write, which is not a response.
 */
export function shownTicket<T extends schema.Ticket>(t: T) {
  const shown = folderShownIn(t.projectId)
  return { ...t, folderId: shown ? t.folderId : null, folder: shown ? ticketFolderOf(t.folderId) : null }
}

/**
 * A project's tickets; `parentId` narrows to the lanes of one ticket (`null` to the top level), `tag`
 * to those carrying it (any casing), `status` to those stages, `assignee` to one name (`''` for
 * unassigned). Archived tickets only with `archived`. `q` keeps the tickets it is found in, those found
 * by name first, each row saying where (`searchTickets`). Last updated first, except that the tickets
 * of one column (same stage, same parent) come in the column's order among themselves: the ones placed
 * there first.
 */
export function listTickets(projectId: number, filter: TicketFilter = {}): ListedTicket[] {
  getProject(projectId)
  return listTicketsOf([projectId], filter)
}

/**
 * `listTickets` over several projects as one list: a search finds in all of them by name first, and a status
 * or an assignee is read against each ticket's own project.
 */
export function listTicketsOf(projectIds: readonly number[], filter: TicketFilter = {}): ListedTicket[] {
  const steps = ticketsFound(projectIds, filter)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/**
 * `listTicketsOf`, giving the event loop its turn while a search reads the threads: over the posts and replies
 * of every project that takes seconds, in which nothing else would be answered.
 */
export async function listTicketsInTurns(
  projectIds: readonly number[],
  filter: TicketFilter = {},
): Promise<ListedTicket[]> {
  const steps = ticketsFound(projectIds, filter)
  const pause = slices()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    await pause()
  }
}

/** The tickets a filter leaves, in steps: a search yields after each text it read. */
function* ticketsFound(projectIds: readonly number[], filter: TicketFilter): Generator<void, ListedTicket[]> {
  const tag = filter.tag?.trim().toLowerCase()
  const q = filter.q?.trim()
  const { status, assignee } = filter
  const stages = status?.length
    ? new Map([...stagesOfProjects(projectIds)].map(([id, list]) => [id, matchStages(list, status)]))
    : null
  // A project agent's name is one name in any casing, as `reservedFor` reads it.
  const agent = assignee?.trim().toLowerCase()
  const isAgent = agent ? agentsOf(projectIds) : () => false
  const rows = inColumnOrder(projectTickets(projectIds)).filter(
    (t) =>
      (filter.parentId === undefined || t.parentId === filter.parentId) &&
      (!tag || t.tags.some((x) => x.toLowerCase() === tag)) &&
      (!stages || stages.get(t.projectId)!.has(t.status)) &&
      (assignee === undefined ||
        t.assignee === assignee ||
        (t.assignee.toLowerCase() === agent && isAgent(t.projectId, t.assignee))) &&
      (filter.archived === 'include' || (filter.archived === 'only') === Boolean(t.archivedAt)),
  )
  return q ? yield* searchTickets(rows, q) : rows
}

/**
 * `rows` with each column's tickets (same project, same parent, same stage) put in the column's order, in the places
 * that column's tickets held: a list where nothing was placed comes back as it was.
 */
function inColumnOrder<T extends schema.Ticket>(rows: T[]): T[] {
  const column = (t: T) => `${t.projectId}:${t.parentId ?? ''}:${t.status}`
  const columns = new Map<string, T[]>()
  for (const t of rows) columns.set(column(t), [...(columns.get(column(t)) ?? []), t])
  for (const list of columns.values()) list.sort(columnOrder)
  return rows.map((t) => columns.get(column(t))!.shift()!)
}

/**
 * The tickets among `rows` that `q` is found in, as a literal piece of text in any casing: by name (its
 * number, `#12` or `12`, or in its title) first, then by content (its instructions, or the current text
 * of one of its own posts or of a reply under one), each group in the order `rows` had. A lane's
 * thread is its own: it does not bring up its parent. Only the words around a hit leave the server.
 */
function* searchTickets<T extends schema.Ticket>(rows: T[], q: string): Generator<void, (T & TicketHit)[]> {
  const needle = q.toLowerCase()
  const number = /^#?(\d+)$/.exec(q)?.[1]
  const hits = new Map<number, TicketHit>()
  for (const t of rows) {
    if (number !== undefined && t.id === Number(number)) hits.set(t.id, { match: 'id', snippet: null })
    else if (t.title.toLowerCase().includes(needle)) hits.set(t.id, { match: 'title', snippet: null })
    else {
      const snippet = snippetOf(t.body, needle)
      if (snippet !== null) hits.set(t.id, { match: 'body', snippet })
      yield
    }
  }
  // The thread, newest first, read only for the tickets not found yet.
  const unfound = () => rows.filter((t) => !hits.has(t.id)).map((t) => t.id)
  let ids = unfound()
  if (ids.length)
    for (const p of db
      .select({ ticketId: schema.updates.ticketId, body: schema.updates.body })
      .from(schema.updates)
      .where(idsIn(schema.updates.ticketId, ids))
      .orderBy(desc(schema.updates.createdAt), desc(schema.updates.id))
      .all()) {
      if (hits.has(p.ticketId)) continue
      const snippet = snippetOf(p.body, needle)
      if (snippet !== null) hits.set(p.ticketId, { match: 'post', snippet })
      yield
    }
  ids = unfound()
  if (ids.length)
    for (const r of db
      .select({ ticketId: schema.updates.ticketId, body: schema.comments.body })
      .from(schema.comments)
      .innerJoin(
        schema.updates,
        and(eq(schema.comments.parentType, 'update'), eq(schema.comments.parentId, schema.updates.id)),
      )
      .where(idsIn(schema.updates.ticketId, ids))
      .orderBy(desc(schema.comments.createdAt), desc(schema.comments.id))
      .all()) {
      if (hits.has(r.ticketId)) continue
      const snippet = snippetOf(r.body, needle)
      if (snippet !== null) hits.set(r.ticketId, { match: 'reply', snippet })
      yield
    }
  const found = rows.flatMap((t) => {
    const hit = hits.get(t.id)
    return hit ? [{ ...t, ...hit }] : []
  })
  const byName = (t: TicketHit) => t.match === 'id' || t.match === 'title'
  return [...found.filter(byName), ...found.filter((t) => !byName(t))]
}

const SNIPPET = 120

/**
 * What takes words out of, or puts words into, the plain text: a link or a definition (its target is not text, but
 * it sits in the raw body), an entity, a code fence or span, a list number. A body with none of these keeps its
 * words in order, so the check on the words below decides it without the parser.
 */
const WORD_CHANGER = /[[&`~]|\d[.)]/

/** The ASCII letters and digits of `s`, lower case: the words `plainText` keeps, whatever the markup around them. */
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Whether `needle` can be in the plain text of `body` at all. A needle with a character outside ASCII, or a body
 * that WORD_CHANGER finds in, goes to the parser. Any other body is ruled out when its words lack the needle's:
 * the parser keeps the letters and digits in order and only removes markup, so a needle it finds is in the body's
 * words too.
 */
function mayMatch(body: string, needle: string): boolean {
  if (WORD_CHANGER.test(body) || /[^\p{ASCII}]/u.test(needle)) return true
  return words(body).includes(words(needle))
}

/** Markdown characters that can change the words or their formatting: such a body goes through the parser. */
const MARKUP = /[[\]`*_~#\\&>|]|^[ \t]*(?:[-+]|\d+[.)])[ \t]/m

/** A window of plain text around `needle` (lowercased), with ellipses where it was cut. */
function plainWindow(text: string, needle: string): string | null {
  const lower = text.toLowerCase()
  const at = lower.indexOf(needle)
  if (at < 0) return null
  let start = at
  let end = at + needle.length
  // Lowercasing makes a few characters longer (İ): find where the hit sits in the text itself.
  if (lower.length !== text.length) {
    let pos = 0
    let i = 0
    for (const ch of text) {
      if (pos <= at) start = i
      pos += ch.toLowerCase().length
      i += ch.length
      if (pos >= at + needle.length) {
        end = i
        break
      }
    }
  }
  let from = Math.max(0, Math.min(start - 40, text.length - SNIPPET))
  if (end - start >= SNIPPET) from = start
  else if (end > from + SNIPPET) from = end - SNIPPET
  let to = Math.min(text.length, from + SNIPPET)
  // Never half of a character written as two.
  if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from]!)) from++
  if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1]!)) to--
  const words = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${words}${to < text.length ? '…' : ''}`
}

/**
 * The words around the first place `needle` (lowercased) is in `body`, in any casing: one line of at
 * most 120 visible characters, `…` where it was cut, as inline markdown so the hit renders as the body
 * does. The window is cut on the parsed text, so it never starts or ends inside a marker; a needle only
 * in a link target still counts, and is read with the target as literal words.
 */
export function snippetOf(body: string, query: string): string | null {
  // A run of spaces between two words reads as one, in the body (a code block too) and in the needle, as it is
  // drawn. Indentation and the spaces before a line break stay: they are markdown's.
  const text = body.replace(/(?<=\S)[ \t]{2,}(?=\S)/g, ' ')
  const needle = query.replace(/[ \t]+/g, ' ')
  if (!mayMatch(text, needle)) return null
  if (!MARKUP.test(text)) return plainWindow(text.replace(/\s+/g, ' ').trim(), needle)
  const md = markdownWindow(text, needle, SNIPPET)
  if (md !== null) return md
  const plain = plainText(
    text.replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, '$1 $2').replace(/^(\s*)\[[^\]\n]+\]:\s*(\S+)/gm, '$1$2'),
  )
  const window = plainWindow(plain, needle)
  return window === null ? null : escapeMarkdown(window)
}

export function getTicket(id: number) {
  const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get()
  if (!t) throw notFound('ticket')
  return t
}

/**
 * The whole ticket page in one read: tasks, workspaces, the parent chain, its lanes with their last
 * update, and the update feed with attachments (with `laneUpdates`, the lanes' updates too, all the way
 * down).
 */
export function getTicketFull(id: number, opts: { laneUpdates?: boolean } = {}) {
  const ticket = getTicket(id)
  const all = projectTickets([ticket.projectId], { prTickets: true })
  const byId = new Map(all.map((t) => [t.id, t]))
  const self = byId.get(id)!
  const ancestors: { id: number; title: string }[] = []
  for (let p = ticket.parentId; p; p = byId.get(p)?.parentId ?? null) {
    const parent = byId.get(p)
    if (!parent) break
    ancestors.unshift({ id: parent.id, title: parent.title })
  }
  const lanes = all.filter((t) => t.parentId === id)
  const descendants = laneTree(all, id).map((t) => t.id)

  const taskRows = db
    .select()
    .from(schema.tasks)
    .where(eq(schema.tasks.ticketId, id))
    .orderBy(asc(schema.tasks.position), asc(schema.tasks.id))
    .all()
  // One flat list in tree order: each top-level task, then its subtasks. `auto`: a phase the board
  // ticks itself (#/lib/autoPhases), which nobody ticks by hand.
  const tasks = treeTasks(taskRows).map((task) => ({ ...task, auto: autoPhaseOf(task) !== null }))
  const workspaces = db.select().from(schema.workspaces).where(eq(schema.workspaces.ticketId, id)).all()
  const updates = db
    .select()
    .from(schema.updates)
    .where(inArray(schema.updates.ticketId, [id, ...descendants]))
    .orderBy(desc(schema.updates.createdAt), desc(schema.updates.id))
    .all()
  // Each lane's newest progress post from anywhere under it, its own lanes included.
  const laneOf = (ticketId: number) => {
    let t = byId.get(ticketId)
    while (t && t.parentId !== id) t = t.parentId ? byId.get(t.parentId) : undefined
    return t?.id
  }
  const lastUpdate = new Map<number, (typeof updates)[number]>()
  for (const u of updates) {
    const lane = u.ticketId === id ? undefined : laneOf(u.ticketId)
    if (lane && u.progress && !lastUpdate.has(lane)) lastUpdate.set(lane, u)
  }
  const feed = opts.laneUpdates ? updates : updates.filter((u) => u.ticketId === id)
  const updateIds = feed.map((u) => u.id)
  const files = updateIds.length
    ? db.select().from(schema.attachments).where(inArray(schema.attachments.updateId, updateIds)).all()
    : []
  // The ticket's conversation is its own posts: how many, and who posted last.
  const own = updates.filter((u) => u.ticketId === id)
  const ticketThread: ThreadStats = own.length
    ? { count: own.length, lastAuthor: own[0]!.author, lastAt: own[0]!.createdAt }
    : NO_THREAD
  const updateThreads = threadStats('update', updateIds)
  const instructionFiles = db
    .select()
    .from(schema.attachments)
    .where(eq(schema.attachments.ticketId, id))
    .orderBy(asc(schema.attachments.createdAt), asc(schema.attachments.id))
    .all()
  const agent = reservedFor(ticket)
  const humans = listActors().flatMap((a) => (a.kind === 'human' ? [a.name] : []))
  return {
    ...shownTicket(ticket),
    reserved: self.reserved,
    // The ticket's summary at the top of the feed's main tab: the newest version, or until there is one,
    // the post that stands in for it. Null when there is neither.
    summary: summaryOf(own, humans, files),
    // Set when the ticket is reserved for one of the project's agents: who to brief, and with what.
    agent: agent
      ? { id: agent.id, name: agent.name, instructions: agent.instructions, avatarUrl: agent.avatarUrl }
      : null,
    // Files that go with the instructions, each with a local path.
    attachments: instructionFiles.map((f) => attachmentView(f)),
    // The ticket's own posts (count, who posted last); each post carries the thread of its replies below.
    thread: ticketThread,
    pr: prForTicket(ticket),
    // The repos its work spans, the primary (its repoId, branch, baseBranch, prNumber) first.
    repos: ticketRepoList(ticket),
    tasks,
    // managedPreview: the preview the board builds and runs from the workspace, if it ever ran one.
    workspaces: workspaces.map((w) => ({ ...w, managedPreview: managedPreview(w.id) })),
    progress: self.progress,
    rollup: self.rollup,
    blockedTasks: self.blockedTasks,
    ancestors,
    // A lane is judged by its stage, so its entry carries no approval or disapproval.
    lanes: lanes.map(({ approvedAt: _a, approvedBy: _b, disapprovedAt: _c, disapprovedBy: _d, ...l }) => {
      const u = lastUpdate.get(l.id)
      return {
        ...l,
        lastUpdate: u ? { author: u.author, text: gist(u.body), createdAt: u.createdAt } : null,
      }
    }),
    updates: feed.map((u) => ({
      ...u,
      // Set on a lane's post shown in its parent's feed.
      lane: u.ticketId === id ? null : { id: u.ticketId, title: byId.get(u.ticketId)?.title ?? '' },
      attachments: files.filter((f) => f.updateId === u.id).map((f) => attachmentView(f)),
      thread: updateThreads.get(u.id) ?? NO_THREAD,
    })),
  }
}

type Post = schema.Update

/** One version of a ticket's summary, as reads hand it out. */
function summaryVersion(u: Post, files: schema.Attachment[]) {
  return {
    postId: u.id,
    body: u.body,
    change: u.summaryChange,
    at: u.createdAt,
    by: u.author,
    via: u.via,
    attachments: files.filter((f) => f.updateId === u.id).map((f) => attachmentView(f)),
  }
}

/**
 * The summary of a ticket, from its own posts newest first: the newest summary version, with how many
 * there are. Until one is written, the post that stands in for it (`fallback`, summaryStandIn), read as
 * it is and never copied. Null with neither.
 */
function summaryOf(own: Post[], humans: string[], files: schema.Attachment[]) {
  const versions = own.filter((u) => u.summary)
  const current = versions[0] ?? summaryStandIn(own, humans)
  if (!current) return null
  return { ...summaryVersion(current, files), versions: versions.length, fallback: !current.summary }
}

/**
 * The post shown as the summary of a ticket that has none yet, from its posts newest first: the newest
 * progress post by an agent. The Summary phase goes by the same post until a summary is written.
 */
export const summaryStandIn = <T extends Pick<Post, 'author' | 'progress' | 'summary'>>(
  own: T[],
  humans: string[],
) => own.find((u) => u.progress && !u.summary && !humans.includes(u.author))

export type TicketSummary = NonNullable<ReturnType<typeof summaryOf>>

/** Every version of a ticket's summary, newest first, each with its files: its history. */
export function summaryHistory(ticketId: number) {
  getTicket(ticketId)
  const rows = db
    .select()
    .from(schema.updates)
    .where(and(eq(schema.updates.ticketId, ticketId), eq(schema.updates.summary, true)))
    .orderBy(desc(schema.updates.createdAt), desc(schema.updates.id))
    .all()
  const ids = rows.map((r) => r.id)
  const files = ids.length
    ? db.select().from(schema.attachments).where(inArray(schema.attachments.updateId, ids)).all()
    : []
  return rows.map((u) => summaryVersion(u, files))
}

/** A ticket in full as reads hand it out. */
export type TicketFull = ReturnType<typeof getTicketFull>

/** Where a new ticket goes: its parent (in the same project), its repo, and the branch it starts from. */
export function placement(
  projectId: number,
  input: { repoId?: number | null; parentId?: number | null; baseBranch?: string },
) {
  const project = getProject(projectId)
  const parent = input.parentId ? getTicket(input.parentId) : null
  if (parent && parent.projectId !== projectId)
    throw new HttpError(400, `ticket ${parent.id} is not in project ${projectId}`)
  // A lane takes its parent's repo; a parent with none (a project with no software kind) gives it none.
  const inherited = parent
    ? (parent.repoId ?? (hasGitSide(project.kinds) ? ticketRepo(parent)?.id : null))
    : null
  const given = input.repoId ?? inherited
  // A project with no software kind has no git side: its tickets need no repo, and the repos it may
  // still hold stay out of it unless one is named.
  const repo = !given && !hasGitSide(project.kinds) ? null : resolveRepo(projectId, given)
  // A lane branches off its parent's branch when they share a repo, so its PR goes back into it.
  const parentBase = parent && ticketRepo(parent)?.id === repo?.id ? parent.branch || parent.baseBranch : ''
  return { parent, repo, baseBranch: input.baseBranch || parentBase || repo?.baseBranch || '' }
}

/**
 * Whether a task of `t` was ticked, unticked, added or removed since it was read: the project's own pass can
 * follow the same facts while this read waits for git, and leaves it nothing to change itself.
 */
function tickedSince(t: { id: number; tasks: { id: number; done: boolean }[] }): boolean {
  const read = new Map(t.tasks.map((task) => [task.id, task.done]))
  const now = db
    .select({ id: schema.tasks.id, done: schema.tasks.done })
    .from(schema.tasks)
    .where(eq(schema.tasks.ticketId, t.id))
    .all()
  return now.length !== read.size || now.some((task) => read.get(task.id) !== task.done)
}

/**
 * `getTicketFull` with whether each branch is on origin: `push` on the ticket (its branch) and on each
 * of its workspaces, from one batch of git in the ticket's checkout. A branch gone from origin counts
 * as merged once it is in the ticket's base. Its PR's merge state is checked in the checkout against
 * origin's base as just read, and the project's PRs are refreshed in the background when they are as
 * stale as the queue would refresh them.
 */
export async function getTicketWithPush(id: number, opts: { laneUpdates?: boolean } = {}) {
  let t = getTicketFull(id, opts)
  const repo = ticketRepo(t)
  const branches = [t.branch, ...t.workspaces.map((w) => w.branch)]
  const push = repo
    ? await pushStates(repo.repoPath, branches, new Map(branches.map((b) => [b, t.baseBranch])))
    : null
  if (t.prNumber || t.branch) refreshPrsInBackground(t.projectId)
  // The phases the board ticks follow what was just read, before the tasks are handed out (and a ticket
  // seeded before Merged was built in is looked at for it once).
  if (
    (t.tasks.some((task) => task.auto) || !t.mergedPhaseChecked) &&
    ((await reconcileTicket(t, push ? (push.get(t.branch) ?? null) : null, t.workspaces)) || tickedSince(t))
  )
    t = getTicketFull(id, opts)
  return {
    ...t,
    pr: await withMergeCheck(t.pr),
    push: push?.get(t.branch) ?? NO_PUSH,
    workspaces: t.workspaces.map((w) => ({ ...w, push: push?.get(w.branch) ?? NO_PUSH })),
  }
}

/**
 * A new ticket's own fields as `createTicket` stores them: with `repos`, the first is the primary (or the
 * one its repoId names), its repo, and its branch, base and PR where the input gives none. What a create into a done stage
 * judges its needs against too.
 */
export function newTicketPrimary<
  T extends {
    repoId?: number | null
    branch?: string
    baseBranch?: string
    prNumber?: number | null
    repos?: TicketRepoInput[]
  },
>(input: T): T {
  if (input.repos && !input.repos.length) throw new HttpError(400, 'repos: a ticket has at least one repo')
  if (!input.repos) return input
  // A repoId given with the list names its primary: that entry goes first, the rest keep their order.
  const at = input.repoId == null ? 0 : input.repos.findIndex((e) => e.repoId === input.repoId)
  if (at < 0) throw new HttpError(400, `repoId: repo ${input.repoId} is not one of the repos listed`)
  const repos = [input.repos[at]!, ...input.repos.filter((_, i) => i !== at)]
  const first = repos[0]!
  return {
    ...input,
    repos,
    repoId: first.repoId,
    branch: input.branch || first.branch,
    baseBranch: input.baseBranch || first.baseBranch,
    prNumber: input.prNumber !== undefined ? input.prNumber : first.prNumber,
  }
}

export function createTicket(
  projectId: number,
  input: {
    title: string
    body?: string
    /** A stage key, name or kind; the project's last open stage when left out. */
    status?: string
    /** How much review it gets; a lane's parent's when left out, else the default. */
    complexity?: Complexity
    /** The workflow (a preset's id or one of the project's own) it follows instead of its project's; a lane's parent's when left out, null follows the project's. */
    workflowPreset?: string | null
    assignee?: string
    branch?: string
    baseBranch?: string
    repoId?: number | null
    /** The project folder its work is in (a project with no software kind); none when left out. */
    folderId?: number | null
    parentId?: number | null
    tags?: string[]
    /** Top-level tasks, each with its subtasks when given as `{ text, subtasks }`. */
    tasks?: NewTask[]
    prNumber?: number | null
    /** Uploads (POST /api/uploads) that go with the instructions. */
    attachmentIds?: number[]
    /** The repos its work spans, each with its branch; the first is the primary (repoId, branch…). */
    repos?: TicketRepoInput[]
  },
  actor: string,
  opts: {
    agent?: boolean
    /** Who creates it: a worker may not name a workflow (assertMayChangeWorkflow). */
    who?: Changer
  } = {},
) {
  input = newTicketPrimary(input)
  const { parent, repo, baseBranch } = placement(projectId, input)
  // A lane takes its parent's folder when it names none, as it takes the parent's repo. A software project's
  // tickets have no folder, so an inherited one is not written there (a named one is refused below).
  assertNoFolderInSoftware(projectId, input.folderId)
  const folderId =
    input.folderId === undefined && !hasGitSide(getProject(projectId).kinds)
      ? (parent?.folderId ?? null)
      : (input.folderId ?? null)
  // Checked before the ticket exists: a bad repo does not leave a ticket behind without them.
  if (input.repos)
    resolveTicketRepos(
      { id: 0, projectId, repoId: repo?.id ?? null, branch: '', baseBranch, prNumber: null },
      input.repos,
    )
  if (parent?.prId) throw new HttpError(400, `ticket ${parent.id} is a PR's: it has no lanes`)
  // A lane is archived with its ticket: one opened under an archived ticket would be on no list, and never archived.
  if (parent?.archivedAt) throw new HttpError(400, `ticket ${parent.id} is archived`)
  // Likewise the workflow it names: a level, or one of this project's own (a retired kind id is stored as Standard).
  if (input.workflowPreset !== undefined && opts.who) assertMayChangeWorkflow(opts.who)
  const workflowPreset = assertWorkflowId(projectId, input.workflowPreset)
  assertFolderOfProject(projectId, folderId)
  // Checked before the ticket exists, so a bad file does not leave a ticket behind without its files.
  const attachmentIds = input.attachmentIds ?? []
  assertUnattached(attachmentIds)
  // So is each task's tag: a bad one would otherwise leave the ticket behind without its tasks.
  if (input.tasks) newTaskTags(input.tasks)
  const stages = listStages(projectId)
  const status = (
    input.status
      ? resolveStage(stages, input.status, projectWorkStage(projectId, stages))
      : startStage(stages)
  ).key
  // The ticket and everything a create writes with it land together, and a create that lost the
  // database's write lock to another connection tries again rather than answering a 500: neither a
  // burst of creates nor a failed one leaves a ticket without its rows or its rows without a ticket.
  // `IMMEDIATE` takes the lock before the first read, so a competing writer is waited out instead of
  // making the transaction's snapshot stale.
  return retryWhileLocked(() =>
    db.transaction(
      () => {
        const row = db
          .insert(schema.tickets)
          .values({
            projectId,
            repoId: repo?.id ?? null,
            folderId,
            parentId: parent?.id ?? null,
            title: input.title,
            body: input.body ?? '',
            status,
            ...startedPatch(stages, null, status),
            // Created straight into Approved (the human only): that is the go-ahead, by whoever created it.
            ...approvalPatch(stages, null, status, actor, { noCall: !!parent }),
            // A lane copies its parent's level as it is now; a later change to the parent does not reach it.
            // Work with no repo (a project with no software kind) has no review rounds: low, the builder's own check.
            complexity: input.complexity ?? parent?.complexity ?? (repo ? DEFAULT_COMPLEXITY : 'low'),
            // Likewise copied from the parent once, and null (the project's) for a top-level ticket.
            workflowPreset:
              input.workflowPreset !== undefined ? workflowPreset : (parent?.workflowPreset ?? null),
            // An agent of the project's is stored under its name, in whatever casing it was given, as updateTicket does.
            assignee: findAgent(projectId, input.assignee ?? '')?.name ?? input.assignee ?? '',
            branch: input.branch ?? '',
            baseBranch,
            tags: cleanTags(input.tags ?? []),
            prNumber: input.prNumber ?? null,
            createdBy: actor,
            // Seeded with the phases in effect now: Merged is not added to it later.
            mergedPhaseChecked: true,
          })
          .returning()
          .get()
        syncPrimaryRow(row)
        if (input.workflowPreset !== undefined && opts.who)
          recordWorkflowWrite(
            { projectId, ticketId: row.id },
            JSON.stringify({ workflowPreset: null }),
            opts.who,
            `set the workflow of ticket ${row.id} to ${row.workflowPreset ?? "the project's"}`,
          )
        if (input.repos) writeOtherRepos(row.id, resolveTicketRepos(row, input.repos))
        if (row.prNumber || row.branch || input.repos) stampLinkedMerges(row)
        noteStageMove(row.id, null, row.status, { by: actor, how: opts.agent ? 'agent' : 'drag' })
        if (row.prNumber) noteBoardEvent(row.id, 'pr', { note: `PR #${row.prNumber}` })
        if (input.tasks?.length) addTasks(row.id, input.tasks, actor, { quiet: true })
        if (attachmentIds.length) attachTo(attachmentIds, { ticketId: row.id })
        if (parent) touch(parent.id)
        logActivity({
          projectId,
          actor,
          kind: 'ticket',
          text: parent
            ? `opened lane #${row.id} ${escapeMarkdown(row.title)} under #${parent.id} ${escapeMarkdown(parent.title)}`
            : `created ticket #${row.id} ${escapeMarkdown(row.title)}`,
          refType: 'ticket',
          refId: row.id,
        })
        if (row.prNumber || row.branch || input.repos) takeOverPrTickets(row, actor)
        return shownTicket(row)
      },
      { behavior: 'immediate' },
    ),
  )
}

/**
 * A feature ticket that names a PR (by its number, or its branch as the PR's head) takes the PR over from the
 * PR's own ticket: that one is cancelled, and its feed says where the PR went.
 */
function takeOverPrTickets(t: schema.Ticket, actor: string) {
  for (const own of cancelSupersededPrTickets(t, actor))
    postUpdate(
      own.id,
      `PR #${own.number} has a feature ticket now, #${t.id} ${escapeMarkdown(t.title)}, so this ticket is cancelled.`,
      [],
      actor,
    )
}

/** Bump a ticket and its parents, so a busy lane keeps its parent near the top of the board. */
function touch(ticketId: number) {
  const row = db
    .update(schema.tickets)
    .set({ updatedAt: new Date().toISOString() })
    .where(eq(schema.tickets.id, ticketId))
    .returning({ parentId: schema.tickets.parentId })
    .get()
  if (row?.parentId) touch(row.parentId)
}

/** Trimmed, cut to `MAX_TAG_LENGTH` units each (never inside a character), no repeats in any casing, at most `MAX_TAGS`. */
export function cleanTags(tags: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags) {
    // Cut to MAX_TAG_LENGTH UTF-16 units, as the page and the tag check count them, but never inside a character (an
    // emoji is two units, and is dropped whole when it does not fit); trimmed after the cut, which may end in a space.
    let cut = ''
    for (const ch of raw.replace(/\s+/g, ' ').trim()) {
      if (cut.length + ch.length > MAX_TAG_LENGTH) break
      cut += ch
    }
    const tag = cut.trim()
    if (!tag || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    out.push(tag)
  }
  return out.slice(0, MAX_TAGS)
}

type TicketFieldsPatch = Partial<
  Pick<
    schema.Ticket,
    | 'title'
    | 'body'
    | 'status'
    | 'complexity'
    | 'workflowPreset'
    | 'assignee'
    | 'branch'
    | 'baseBranch'
    | 'repoId'
    | 'folderId'
    | 'tags'
    | 'prNumber'
  >
>

/**
 * What an update writes to a ticket's primary: the repos list it produces (null when its repos stay as
 * they are) and the fields with the new primary's own repo, branch, base and PR filled in. The needs
 * check judges a ticket against the same primary the write produces.
 */
export function plannedPrimary(
  before: schema.Ticket,
  reposGiven: TicketRepoInput[] | undefined,
  fields: TicketFieldsPatch,
): { repos: ReturnType<typeof resolveTicketRepos> | null; patch: TicketFieldsPatch } {
  const reposBefore = ticketRepoList(before)
  // A repoId alone naming another repo the ticket spans makes that one the primary, with its own
  // branch, base and PR; the old primary stays as one of its other repos, with its own. Any other
  // repoId replaces the primary's repo, keeping the ticket's branch.
  const reposInput =
    reposGiven ??
    (fields.repoId != null && !before.prId && reposBefore.slice(1).some((e) => e.repoId === fields.repoId)
      ? reposBefore.map((e) => ({ repoId: e.repoId }))
      : undefined)
  let repos: ReturnType<typeof resolveTicketRepos> | null = null
  let patch = fields
  if (reposInput) {
    if (before.prId)
      throw new HttpError(400, `ticket ${before.id} is PR #${before.prNumber}'s: its repos cannot change`)
    // Refused as such before a repoId given with it is looked for in it.
    if (!reposInput.length) throw new HttpError(400, 'repos: a ticket has at least one repo')
    // A repoId given with the list names its primary: that entry goes first, the rest keep their order.
    let ordered = reposInput
    if (fields.repoId !== undefined) {
      const at = reposInput.findIndex((e) => e.repoId === fields.repoId)
      if (at < 0) throw new HttpError(400, `repoId: repo ${fields.repoId} is not one of the repos listed`)
      ordered = [reposInput[at]!, ...reposInput.filter((_, i) => i !== at)]
    }
    repos = resolveTicketRepos(before, ordered)
    const primary = repos[0]!
    // The list says what the primary is; a field given alongside it still has the last word.
    patch = {
      repoId: primary.repoId,
      branch: primary.branch,
      baseBranch: primary.baseBranch,
      prNumber: primary.prNumber,
      ...patch,
    }
  }
  return { repos, patch }
}

export function updateTicket(
  id: number,
  patch: TicketFieldsPatch & {
    /** Replaces the ticket's repos; the first is the primary, which the fields above also write. */
    repos?: TicketRepoInput[]
  },
  actor: string,
  opts: {
    agent?: boolean
    /** The human's reason for a send-back this move makes (a review stage back to work). */
    sendBackReason?: SendBackReason
    /**
     * The orchestrator's relay of the human's send-back from the chat: the human it is recorded for, the
     * connected agent that relays it, and the human's words as they gave them.
     */
    relayedBack?: { byHuman: string; relayedBy: string; relayedText: string }
    /** Who makes the change: a worker may not set the ticket's workflow, an orchestrator's is kept as a change. */
    who?: Changer
  } = {},
) {
  const before = getTicket(id)
  const { repos: reposGiven, ...fields } = patch
  const reposBefore = ticketRepoList(before)
  const planned = plannedPrimary(before, reposGiven, fields)
  const repos = planned.repos
  patch = planned.patch
  if (before.prId) {
    // A PR's own ticket is for that PR, in that repo, and has no branch of its own.
    if (
      (patch.prNumber !== undefined && patch.prNumber !== before.prNumber) ||
      (patch.repoId !== undefined && patch.repoId !== before.repoId)
    )
      throw new HttpError(400, `ticket ${id} is PR #${before.prNumber}'s: its PR and repo cannot change`)
    if (patch.branch !== undefined && patch.branch !== before.branch)
      throw new HttpError(400, `ticket ${id} is PR #${before.prNumber}'s: it has no branch of its own`)
  }
  if (patch.assignee !== undefined && patch.assignee !== before.assignee) {
    // Tickets are shared between agents, except one the human reserved for one of the project's agents.
    const holder = opts.agent ? reservedFor(before) : null
    if (holder)
      throw new HttpError(409, `ticket ${id} is reserved for ${holder.name}; only the human reassigns it`)
    const agent = findAgent(before.projectId, patch.assignee)
    if (agent) patch = { ...patch, assignee: agent.name }
  }
  if (patch.repoId) resolveRepo(before.projectId, patch.repoId)
  assertFolderOfProject(before.projectId, patch.folderId)
  assertNoFolderInSoftware(before.projectId, patch.folderId)
  if (patch.workflowPreset !== undefined && opts.who) assertMayChangeWorkflow(opts.who)
  if (patch.workflowPreset !== undefined)
    patch = { ...patch, workflowPreset: assertWorkflowId(before.projectId, patch.workflowPreset) }
  const workflowBefore =
    patch.workflowPreset !== undefined && opts.who
      ? snapshotOf({ projectId: before.projectId, ticketId: id })
      : null
  if (patch.tags) patch = { ...patch, tags: cleanTags(patch.tags) }
  const stages = listStages(before.projectId)
  if (patch.status)
    patch = {
      ...patch,
      status: resolveStage(stages, patch.status, projectWorkStage(before.projectId, stages)).key,
    }
  // Only the human sends a ticket back from review, or the orchestrator relaying the human's send-back
  // from the chat; an agent's or the board's move over the same stages is not one.
  const sendBack =
    (!opts.agent || !!opts.relayedBack) &&
    !!patch.status &&
    patch.status !== before.status &&
    isSendBack(stages, before.status, patch.status)
  if (opts.sendBackReason && !sendBack)
    throw new HttpError(
      400,
      "sendBackReason goes with the human's move of a ticket from a review or approved stage back to an active or open one",
    )
  if (opts.relayedBack && !sendBack)
    throw new HttpError(
      400,
      'relayedBack goes with a move of a ticket from a review or approved stage back to an active or open one',
    )
  const row = db
    .update(schema.tickets)
    .set({
      ...patch,
      ...(patch.status ? movePatch(stages, before.status, patch.status, before.startedAt) : {}),
      ...(patch.status
        ? approvalPatch(stages, before.status, patch.status, actor, {
            noCall: before.parentId !== null || before.prId !== null,
          })
        : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.tickets.id, id))
    .returning()
    .get()!
  const moved = noteStageMove(id, before.status, row.status, {
    by: actor,
    how: opts.agent ? 'agent' : 'drag',
  })
  if (sendBack)
    recordSendBack(row, {
      eventId: moved?.id ?? null,
      from: before.status,
      to: row.status,
      by: opts.relayedBack?.byHuman ?? actor,
      reason: opts.sendBackReason,
      relayedBy: opts.relayedBack?.relayedBy,
      relayedText: opts.relayedBack?.relayedText,
    })
  if (workflowBefore !== null && opts.who)
    recordWorkflowWrite(
      { projectId: before.projectId, ticketId: id },
      workflowBefore,
      opts.who,
      `set the workflow of ticket ${id} to ${row.workflowPreset ?? "the project's"}`,
    )
  if (row.prNumber !== null && row.prNumber !== before.prNumber)
    noteBoardEvent(id, 'pr', { note: `PR #${row.prNumber}` })
  const changes: string[] = []
  if (patch.status && patch.status !== before.status) {
    changes.push(
      `status ${escapeMarkdown(stageOf(stages, before.status).name)} → ${escapeMarkdown(stageOf(stages, patch.status).name)}`,
    )
    stopIfClosed(row, stages, actor)
  }
  // The human's move of a parent into Approved is its approval: it settles the family's lanes too.
  if (
    !opts.agent &&
    before.parentId === null &&
    patch.status !== undefined &&
    patch.status !== before.status &&
    kindOf(stages, before.status) !== 'approved' &&
    kindOf(stages, row.status) === 'approved'
  )
    settleLanes(row, actor, stages)
  if (patch.assignee !== undefined && patch.assignee !== before.assignee)
    changes.push(`assignee → ${escapeMarkdown(patch.assignee || 'nobody')}`)
  if (patch.branch !== undefined && patch.branch !== before.branch)
    changes.push(`branch → ${escapeMarkdown(patch.branch || 'none')}`)
  if (patch.prNumber !== undefined && patch.prNumber !== before.prNumber)
    changes.push(`PR → ${patch.prNumber ? `#${patch.prNumber}` : 'none'}`)
  if (patch.repoId && patch.repoId !== before.repoId) {
    const from = ticketRepo(before)
    if (from?.id !== patch.repoId)
      changes.push(
        `moved to repo ${escapeMarkdown(getRepo(patch.repoId).name)} from ${escapeMarkdown(from?.name ?? 'none')}`,
      )
  }
  if (patch.folderId !== undefined && patch.folderId !== before.folderId)
    changes.push(`folder → ${escapeMarkdown(ticketFolderOf(patch.folderId)?.name ?? 'none')}`)
  if (patch.baseBranch !== undefined && patch.baseBranch !== before.baseBranch)
    changes.push(`base branch → ${escapeMarkdown(patch.baseBranch)}`)
  if (patch.tags && patch.tags.join('\n') !== before.tags.join('\n'))
    changes.push(`tags → ${escapeMarkdown(patch.tags.join(', ') || 'none')}`)
  if (
    repos ||
    patch.repoId !== undefined ||
    patch.branch !== undefined ||
    patch.baseBranch !== undefined ||
    patch.prNumber !== undefined
  )
    syncPrimaryRow(row)
  if (repos) writeOtherRepos(id, repos)
  if (repos || patch.prNumber !== undefined || patch.repoId !== undefined || patch.branch !== undefined)
    relinkMergeTime(row)
  const reposAfter = ticketRepoList(row)
  const names = (list: typeof reposAfter) => list.map((r) => r.name).join(', ')
  if (names(reposAfter) !== names(reposBefore)) changes.push(`repos → ${escapeMarkdown(names(reposAfter))}`)
  // A repo the ticket no longer spans has nothing of its left to run for it.
  for (const gone of reposBefore.filter((b) => !reposAfter.some((a) => a.repoId === b.repoId)))
    stopRunsFor([id], `${gone.name} was removed from the ticket`, actor, {
      repoId: gone.repoId,
      lanes: false,
    })
  if (patch.title && patch.title !== before.title) changes.push('renamed')
  if (patch.body !== undefined && patch.body !== before.body) changes.push('edited the instructions')
  logActivity({
    projectId: row.projectId,
    actor,
    kind: 'ticket',
    text: `updated ticket #${id} ${escapeMarkdown(row.title)}${changes.length ? ` (${changes.join(', ')})` : ''}`,
    refType: 'ticket',
    refId: id,
  })
  if (
    !row.prId &&
    (patch.prNumber !== undefined || patch.branch !== undefined || patch.repoId !== undefined || repos)
  )
    takeOverPrTickets(row, actor)
  // The human sends a blocked or review ticket back to work: the board continues it (resume.ts). A
  // relayed send-back is the human's too.
  if ((!opts.agent || !!opts.relayedBack) && row.status !== before.status)
    resumeAfterMove(id, before.status, row.status)
  return shownTicket(row)
}

/**
 * Put a ticket at `position` (1-based; past the end is last) in its stage's column: the tickets on the
 * board in its stage with the same parent (top-level tickets are the board's columns). The tickets
 * above it are placed with it, so the column reads back with it there and every other ticket in the
 * order it had (`placeInColumn`). In a review stage this is the merge order, top first; nothing
 * enforces it. A change of stage clears it. Any caller may place any ticket of the project; logged.
 * Only the ranks are written: a placement is not an edit of the ticket.
 * `beside` names the card it goes right above or below, for a position counted in a column that may have
 * changed since: it goes beside that card where it is now, and at `position` once that card has left.
 */
export function placeTicket(id: number, position: number, actor: string, beside?: Beside) {
  const t = getTicket(id)
  checkPlacement(t, position)
  const placed = db.transaction(() => {
    const siblings = listTickets(t.projectId, { parentId: t.parentId })
    const column = stageColumn(siblings, t.status)
    const next = beside && positionBy(column, id, beside.ticketId, beside.side)
    const ranks = placeInColumn(column, id, next ?? position)
    const at = ranks.findIndex((r) => r.id === id)
    // Already placed right there: nothing changes.
    if (column[at]?.id === id && column[at].rank !== null) return null
    for (const r of ranks)
      db.update(schema.tickets).set({ rank: r.rank }).where(eq(schema.tickets.id, r.id)).run()
    return { at: at + 1, of: column.length }
  })
  if (placed) {
    const stage = stageOf(listStages(t.projectId), t.status)
    logActivity({
      projectId: t.projectId,
      actor,
      kind: 'ticket',
      text: `moved ${t.parentId ? 'lane' : 'ticket'} #${id} ${escapeMarkdown(t.title)} to ${placed.at} of ${placed.of} in ${escapeMarkdown(stage.name)}`,
      refType: 'ticket',
      refId: id,
    })
  }
  return shownTicket(getTicket(id))
}

/**
 * Refuse a position that is not a whole number from 1, or a ticket with no column on the board: one
 * archived, or a PR's own ticket (it lives in the PR queue).
 */
export function checkPlacement(t: Pick<schema.Ticket, 'id' | 'archivedAt' | 'prId'>, position: number) {
  if (!Number.isInteger(position) || position < 1)
    throw new HttpError(400, 'position is a whole number from 1 (the top of the column)')
  if (t.archivedAt) throw new HttpError(409, `ticket ${t.id} is archived: it has no place on the board`)
  if (t.prId) throw new HttpError(409, `ticket ${t.id} is a PR's: it has no place on the board`)
}

/**
 * A ticket moved onto another repo of its own project, at once: its branch is then looked for in that
 * checkout, and its base branch becomes that repo's (or `baseBranch`, when given; it stays as it is when
 * the repo does not change). A repo the ticket already spans as one of its other repos becomes its
 * primary instead, with that repo's own branch, base and PR (updateTicket's plannedPrimary), the old
 * primary staying as one of its other repos. A repo of another project is refused (resolveRepo), and so
 * is a PR's own ticket, as updateTicket refuses it. Its lanes keep their own repos.
 */
export function setTicketRepo(
  id: number,
  input: { repoId: number; baseBranch?: string },
  actor: string,
  opts: { agent?: boolean } = {},
) {
  const before = getTicket(id)
  const repo = resolveRepo(before.projectId, input.repoId)
  const same = ticketRepo(before)?.id === repo.id
  const spanned = !same && ticketRepoList(before).some((e) => !e.primary && e.repoId === repo.id)
  const given = input.baseBranch?.trim()
  // An other repo of the ticket keeps its own base when none is given; a new one starts on the repo's.
  const baseBranch = given || (same ? before.baseBranch : spanned ? undefined : repo.baseBranch)
  return updateTicket(id, { repoId: repo.id, ...(baseBranch ? { baseBranch } : {}) }, actor, opts)
}

/** A ticket that reached a done or cancelled stage has nothing left to preview. */
export function stopIfClosed(t: schema.Ticket, stages: ReturnType<typeof listStages>, actor: string) {
  const stage = stageOf(stages, t.status)
  if (stage.kind === 'done' || stage.kind === 'cancelled')
    stopPreviewsFor([t.id], `the ticket moved to ${stage.name}`, actor)
}

/**
 * A parent's approval settles its family: every lane under it, all the way down, that is not already in a
 * done or cancelled stage moves to the project's last done stage (Done where the project has a release
 * close before it). Lanes are judged by their stage, so no verdict is written; a lane already done or
 * cancelled, or archived, stays as it is. Each move is recorded as the board's, for the human whose
 * approval made it, and the lane's previews stop.
 */
export function settleLanes(
  parent: schema.Ticket,
  actor: string,
  stages: ReturnType<typeof listStages>,
): number[] {
  if (parent.parentId !== null) return []
  const done = lastOfKind(stages, 'done')
  if (!done) return []
  const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, parent.projectId)).all()
  const closed: number[] = []
  const now = new Date().toISOString()
  for (const lane of laneTree(all, parent.id)) {
    if (lane.archivedAt) continue
    const kind = kindOf(stages, lane.status)
    if (kind === 'done' || kind === 'cancelled') continue
    const row = db
      .update(schema.tickets)
      .set({
        status: done.key,
        ...movePatch(stages, lane.status, done.key, lane.startedAt),
        updatedAt: now,
        approvedAt: null,
        approvedBy: '',
        closedByApproval: false,
        disapprovedAt: null,
        disapprovedBy: '',
      })
      .where(eq(schema.tickets.id, lane.id))
      .returning()
      .get()!
    noteStageMove(lane.id, lane.status, row.status, { by: actor, how: 'board' })
    stopIfClosed(row, stages, actor)
    logActivity({
      projectId: row.projectId,
      actor,
      kind: 'ticket',
      text: `closed lane #${lane.id} ${escapeMarkdown(lane.title)} with its parent #${parent.id} ${escapeMarkdown(parent.title)} (status ${escapeMarkdown(stageOf(stages, lane.status).name)} → ${escapeMarkdown(done.name)})`,
      refType: 'ticket',
      refId: lane.id,
    })
    closed.push(lane.id)
  }
  return closed
}

/**
 * Take a ticket, for `actor` or, with `as`, for one of the project's agents that `actor` works it as. A
 * shared ticket can be taken over from whoever holds it; one reserved for a project agent only by acting
 * as that agent. A session signed in under a project agent's name is that agent, with no `as`; a worker of
 * it (`<name>/<worker>`) is too on a ticket reserved for the agent, and itself on a shared one. Not in a
 * done or cancelled stage, nor archived. The write only lands if nobody reassigned the ticket since it was read, so two agents claiming at once cannot both win. A ticket waiting in an open or
 * blocked stage moves to the project's work stage (`workStage`), if it has an active one.
 */
export function claimTicket(
  id: number,
  actor: string,
  opts: {
    branch?: string
    as?: string
    repos?: { repoId: number; branch: string }[]
    /** false when the human claims it; an agent's claim otherwise. */
    agent?: boolean
  } = {},
) {
  const before = getTicket(id)
  // Each repo's branch, the primary's as `branch` (which wins when both name it); a repo of the project
  // the ticket does not span yet is added to it.
  const listed = ticketRepoList(before)
  const primaryId = listed[0]?.repoId
  if (opts.repos?.length) {
    if (before.prId)
      throw new HttpError(400, `ticket ${id} is PR #${before.prNumber}'s: its repos cannot change`)
    resolveTicketRepos(before, [
      ...listed,
      ...opts.repos.filter((r) => !listed.some((l) => l.repoId === r.repoId)),
    ])
    const own = opts.repos.find((r) => r.repoId === primaryId)
    if (own && opts.branch === undefined) opts = { ...opts, branch: own.branch }
  }
  const stages = listStages(before.projectId)
  const from = stageOf(stages, before.status)
  if (from.kind === 'done' || from.kind === 'cancelled')
    throw new HttpError(409, `ticket ${id} is ${from.kind} (${from.name})`)
  if (before.archivedAt) throw new HttpError(409, `ticket ${id} is archived`)
  const as = opts.as ? actingAs(before.projectId, opts.as) : null
  const holder = reservedFor(before)
  // The session is the holder itself when its name is: a token may be named like a project agent.
  const session = actor.split('/')[0]!.toLowerCase()
  const itself = !as && opts.agent !== false && holder?.name.toLowerCase() === session
  if (holder && holder.id !== as?.id && !itself)
    throw new HttpError(
      409,
      as
        ? `ticket ${id} is reserved for ${holder.name}, not ${as.name}`
        : `ticket ${id} is reserved for ${holder.name}: claim it with as: "${holder.name}" and work it as that agent, briefed with its instructions`,
    )
  if (before.prId && opts.branch !== undefined && opts.branch !== before.branch)
    throw new HttpError(400, `ticket ${id} is PR #${before.prNumber}'s: it has no branch of its own`)
  // A worker of the holder's session takes it for the holder; the session itself keeps its own spelling.
  const assignee = as?.name ?? (itself && actor.includes('/') ? before.assignee : actor)
  const active = projectWorkStage(before.projectId, stages)
  // A PR's own ticket keeps its stage: its PR's status is what sets it.
  const start = !before.prId && (from.kind === 'open' || from.kind === 'blocked') && active ? active : null
  const row = db
    .update(schema.tickets)
    .set({
      assignee,
      ...(start ? { status: start.key } : {}),
      ...movePatch(stages, before.status, start?.key ?? before.status, before.startedAt),
      ...(opts.branch !== undefined ? { branch: opts.branch } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(schema.tickets.id, id), eq(schema.tickets.assignee, before.assignee)))
    .returning()
    .get()
  if (!row) throw new HttpError(409, `ticket ${id} was reassigned while claiming it; read it again`)
  if (opts.branch !== undefined) syncPrimaryRow(row)
  const others = (opts.repos ?? []).filter((r) => r.repoId !== primaryId)
  if (others.length) {
    const next = ticketRepoList(row).map((e) => ({
      ...e,
      branch: others.find((r) => r.repoId === e.repoId)?.branch ?? e.branch,
    }))
    for (const r of others)
      if (!next.some((e) => e.repoId === r.repoId))
        next.push({ ...r, name: '', baseBranch: '', prNumber: null, primary: false })
    writeOtherRepos(id, resolveTicketRepos(row, next))
  }
  if (opts.branch !== undefined || others.length) relinkMergeTime(row)
  noteStageMove(id, before.status, row.status, {
    by: assignee,
    how: opts.agent === false ? 'drag' : 'agent',
  })
  if (row.parentId) touch(row.parentId)
  const tookOver =
    before.assignee && !itself && before.assignee !== assignee ? ` from ${before.assignee}` : ''
  if (before.assignee !== assignee || start)
    logActivity({
      projectId: row.projectId,
      actor: assignee,
      kind: 'ticket',
      text: `${tookOver ? 'took over' : 'claimed'} ${row.parentId ? 'lane' : 'ticket'} #${id} ${escapeMarkdown(row.title)}${escapeMarkdown(tookOver)}${as || assignee !== actor ? ` (via ${escapeMarkdown(actor)})` : ''}${start ? ` (status ${escapeMarkdown(from.name)} → ${escapeMarkdown(start.name)})` : ''}`,
      refType: 'ticket',
      refId: id,
    })
  if (!row.prId && (opts.branch !== undefined || others.length)) takeOverPrTickets(row, assignee)
  return shownTicket(row)
}

export type Verdict = 'approved' | 'disapproved' | null

export const verdictOf = (t: Pick<schema.Ticket, 'approvedAt' | 'disapprovedAt'>): Verdict =>
  t.approvedAt ? 'approved' : t.disapprovedAt ? 'disapproved' : null

/**
 * Whether approving this ticket closes it (to the last done stage): a PR review at any stage, and the
 * hand-off of work in a project with no software kind from its review stage, where the human's approval
 * is the review.
 */
export function approvalCloses(
  t: Pick<schema.Ticket, 'projectId' | 'status' | 'tags' | 'repoId'>,
  stages: ReturnType<typeof listStages>,
) {
  if (t.tags.some((tag) => tag.toLowerCase() === 'pr')) return true
  // A hand-off is a ticket with no repo in a project with no software kind. A ticket that names a repo
  // keeps its approval as the human's call only, so taking it back never has to reopen it.
  return (
    t.repoId === null &&
    !hasGitSide(getProject(t.projectId).kinds) &&
    ['review', 'approved'].includes(kindOf(stages, t.status))
  )
}

/**
 * A lane has no call of its own: the human judges it by its stage. Thrown for any call on one (a PR
 * review, which sits under the review queue, keeps its approval).
 */
export function refuseLaneVerdict(t: Pick<schema.Ticket, 'id' | 'parentId' | 'tags'>) {
  if (judgedByStage(t))
    throw new HttpError(
      409,
      `lane #${t.id} is judged by its stage, not approved or disapproved: move it to Approved, Done or Cancelled instead`,
    )
}

/**
 * The human's call on a ticket: approve it, disapprove it (which moves it to the project's
 * first cancelled stage), or clear the call. Approving a ticket in a review stage moves it to Approved
 * (the first stage of kind `approved`, which the default layout puts after In review), where an orchestrator merges the PR
 * without asking again, the move there being the human's go-ahead; approving a PR review (a ticket tagged `PR`) finishes it in the last
 * done stage instead. Taking that back returns it to `reopenTo` or the first review stage. Taking back
 * a disapproval puts a cancelled ticket back to `reopenTo` (the stage it had, when an undo knows it) or
 * the stage new tickets start in. Callers make sure the actor is the human.
 *
 * Only the verdict and a move put a ticket in Approved: a status given as a kind never names it by
 * accident, since it has a kind of its own (`approved`), apart from `review`.
 */
export function setVerdict(
  id: number,
  verdict: Verdict,
  actor: string,
  opts: { reopenTo?: string; sendBackReason?: SendBackReason } = {},
) {
  const t = getTicket(id)
  refuseLaneVerdict(t)
  if (t.prId && verdict !== null)
    throw new HttpError(
      409,
      `ticket ${id} is PR #${t.prNumber}'s: a PR is reviewed on the PR queue, not approved`,
    )
  const before = verdictOf(t)
  const now = new Date().toISOString()
  const stages = listStages(t.projectId)
  // The project's Approved stage: its first stage of kind `approved`, whatever its key.
  const approved = firstOfKind(stages, 'approved')
  // Approving again a ticket that a move took out of Approved puts it back there: the approval is the go-ahead.
  const reapprove =
    verdict === 'approved' &&
    before === 'approved' &&
    !!approved &&
    t.status !== approved.key &&
    kindOf(stages, t.status) === 'review'
  if (before === verdict && !reapprove) return shownTicket(t)
  const cancel = firstOfKind(stages, 'cancelled')
  // A PR review (tagged PR) is finished by the call: approving it closes it as done, in the last done stage. So is the hand-off
  // of work in a project with no software kind: the files are the deliverable, and the human's approval
  // is its review.
  const pr = t.tags.some((tag) => tag.toLowerCase() === 'pr')
  const kind = kindOf(stages, t.status)
  const finish = verdict === 'approved' && approvalCloses(t, stages) ? lastOfKind(stages, 'done') : undefined
  const approve = verdict === 'approved' && kind === 'review' && approved ? approved : undefined
  const reopen =
    (before === 'disapproved' && kind === 'cancelled') ||
    // Taking back the approval of a ticket that closed on it: a PR review, or a hand-off (closedByApproval).
    (before === 'approved' && (pr || t.closedByApproval) && kind === 'done' && verdict === null) ||
    // Taking back an approval returns a ticket in Approved to the review column it came from.
    (before === 'approved' && verdict === null && kind === 'approved')
  const reopenTo = opts.reopenTo
    ? resolveStage(stages, opts.reopenTo, projectWorkStage(t.projectId, stages))
    : before === 'approved'
      ? (firstOfKind(stages, 'review') ?? startStage(stages))
      : startStage(stages)
  const status =
    verdict === 'disapproved' && cancel
      ? cancel.key
      : finish
        ? finish.key
        : approve
          ? approve.key
          : reopen
            ? reopenTo.key
            : t.status
  // A move into an approved-kind stage (a take-back reopening into Approved included) writes the approval the move gives.
  const granted = status !== t.status ? approvalPatch(stages, t.status, status, actor) : {}
  // The human's take-back into work is a send-back, as the same move by PATCH is (updateTicket). Only the
  // human's approval route reaches here, so the actor is the human.
  const sendBack = verdict === null && status !== t.status && isSendBack(stages, t.status, status)
  if (opts.sendBackReason && !sendBack)
    throw new HttpError(
      400,
      "sendBackReason goes with the human's move of a ticket from a review or approved stage back to an active or open one",
    )
  const row = db
    .update(schema.tickets)
    .set({
      approvedAt: verdict === 'approved' ? now : null,
      approvedBy: verdict === 'approved' ? actor : '',
      closedByApproval: verdict === 'approved' && finish !== undefined,
      disapprovedAt: verdict === 'disapproved' ? now : null,
      disapprovedBy: verdict === 'disapproved' ? actor : '',
      status,
      ...movePatch(stages, t.status, status, t.startedAt),
      ...granted,
      updatedAt: now,
    })
    .where(eq(schema.tickets.id, id))
    .returning()
    .get()!
  const moved = noteStageMove(id, t.status, row.status, { by: actor, how: 'verdict' })
  if (sendBack)
    recordSendBack(row, {
      eventId: moved?.id ?? null,
      from: t.status,
      to: row.status,
      by: actor,
      reason: opts.sendBackReason,
    })
  if (row.status !== t.status) stopIfClosed(row, stages, actor)
  // Approving a parent approves the family: its lanes not already closed move to the last done stage.
  if (verdict === 'approved') settleLanes(row, actor, stages)
  const what = `ticket #${id} ${escapeMarkdown(t.title)}`
  logActivity({
    projectId: t.projectId,
    actor,
    kind: 'ticket',
    text:
      verdict === 'approved'
        ? `approved ${what}${finish ? ` (${escapeMarkdown(finish.name)})` : approve ? ` (${escapeMarkdown(approve.name)})` : ''}`
        : verdict === 'disapproved'
          ? `disapproved ${what}${cancel ? ` (${escapeMarkdown(cancel.name)})` : ''}`
          : `withdrew the ${before === 'approved' ? 'approval' : 'disapproval'} of ${what}${reopen ? ` (back to ${escapeMarkdown(reopenTo.name)})` : ''}`,
    refType: 'ticket',
    refId: id,
  })
  return shownTicket(row)
}

/** Lanes go with the ticket unless `keepLanes`, which moves them up to the ticket's own parent. */
export async function deleteTicket(id: number, actor: string, opts: { keepLanes?: boolean } = {}) {
  const t = getTicket(id)
  // A PR's ticket is kept, not deleted: while its PR is open the next refresh would open it again, and the
  // human archives it like any finished ticket.
  if (t.prId) throw new HttpError(409, `PR #${t.prNumber}'s ticket cannot be deleted: archive it instead`)
  // Its workspaces go with it (and its lanes', unless they are kept).
  const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, t.projectId)).all()
  const gone = [id, ...(opts.keepLanes ? [] : laneTree(all, id).map((l) => l.id))]
  // Its files, its posts' files and the files of the replies under those posts go with it.
  await removeFiles(
    or(
      inArray(schema.attachments.ticketId, gone),
      inArray(
        schema.attachments.updateId,
        db
          .select({ id: schema.updates.id })
          .from(schema.updates)
          .where(inArray(schema.updates.ticketId, gone)),
      ),
      inArray(schema.attachments.commentId, repliesUnder(gone)),
    ),
  )
  for (const w of db.select().from(schema.workspaces).where(inArray(schema.workspaces.ticketId, gone)).all())
    forgetPreview(w.id, actor)
  if (opts.keepLanes)
    // In their new column (the ticket's siblings) they arrive unplaced.
    db.update(schema.tickets)
      .set({ parentId: t.parentId, rank: null })
      .where(eq(schema.tickets.parentId, id))
      .run()
  // The replies under the posts go with them: a comment has no foreign key to its post, so the cascade does not reach it.
  deleteThreadsOf(db, inArray(schema.tickets.id, gone))
  db.delete(schema.tickets).where(eq(schema.tickets.id, id)).run()
  logActivity({
    projectId: t.projectId,
    actor,
    kind: 'ticket',
    text: `deleted ticket #${id} ${escapeMarkdown(t.title)}`,
  })
}

export type MergeInput = {
  projectId: number
  /** An existing ticket of the project, to be the parent. */
  parentId?: number
  /** Or a new parent with this title, created in the same call. */
  title?: string
  body?: string
  status?: string
  complexity?: Complexity
  tags?: string[]
  ticketIds: number[]
}

/**
 * Makes the tickets in `ticketIds` the lanes of one parent: an existing ticket (`parentId`) or a new one
 * (`title`, with the first merged ticket's repo and the project's default phases). Nothing is copied or
 * deleted: each merged ticket keeps its id and everything on it, and only its parentId is set (its rank
 * is cleared, so it lands last among the parent's lanes). Every refusal is checked before anything is
 * written; the moves, the new parent and the post on the parent land in one transaction, so a failure
 * part way leaves nothing behind. Each merged ticket gets an activity line naming the parent.
 */
export function mergeTickets(input: MergeInput, actor: string, opts: { agent?: boolean } = { agent: true }) {
  const { projectId, ticketIds } = input
  getProject(projectId)
  if (!ticketIds.length) throw new HttpError(400, 'ticketIds: give one or more tickets')
  if (ticketIds.length > MAX_ARCHIVE_REQUEST)
    throw new HttpError(400, `ticketIds: merge at most ${MAX_ARCHIVE_REQUEST} tickets at once`)
  if (new Set(ticketIds).size !== ticketIds.length)
    throw new HttpError(400, 'ticketIds: a ticket is given once')
  if ((input.parentId === undefined) === (input.title === undefined))
    throw new HttpError(
      400,
      'give parentId (an existing ticket) or title (a new one), not both and not neither',
    )
  if (input.title !== undefined && !input.title.trim())
    throw new HttpError(400, 'title: a new parent needs a title')
  const parent = input.parentId !== undefined ? getTicket(input.parentId) : null
  if (parent && parent.projectId !== projectId)
    throw new HttpError(400, `ticket ${parent.id} is not in project ${projectId}`)
  if (parent?.archivedAt) throw new HttpError(400, `ticket ${parent.id} is archived`)
  if (parent?.prId) throw new HttpError(400, `ticket ${parent.id} is a PR's: it has no lanes`)
  const merged = db.select().from(schema.tickets).where(inArray(schema.tickets.id, ticketIds)).all()
  const mergedById = new Map(merged.map((t) => [t.id, t]))
  // The project's tickets: the lanes already under each one, and the parent's own ancestors (a merged
  // ticket among them would become a lane of its own lane).
  const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, projectId)).all()
  const byId = new Map(all.map((t) => [t.id, t]))
  const above = new Set<number>()
  for (let p = parent ? byId.get(parent.id)?.parentId : null; p && !above.has(p); p = byId.get(p)?.parentId)
    above.add(p)
  for (const id of ticketIds) {
    const t = mergedById.get(id)
    if (!t) throw new HttpError(400, `ticket ${id} does not exist`)
    if (t.projectId !== projectId) throw new HttpError(400, `ticket ${id} is not in project ${projectId}`)
    if (t.archivedAt) throw new HttpError(400, `ticket ${id} is archived`)
    if (t.prId) throw new HttpError(400, `ticket ${id} is a PR's own ticket: it cannot be a lane`)
    if (parent && (id === parent.id || above.has(id)))
      throw new HttpError(400, `ticket ${id} is the parent or above it: it cannot be a lane of its own lane`)
    if (t.parentId) throw new HttpError(400, `ticket ${id} is already a lane of ticket ${t.parentId}`)
    if (all.some((lane) => lane.parentId === id))
      throw new HttpError(400, `ticket ${id} has lanes of its own: it cannot be merged as a lane`)
  }
  const first = mergedById.get(ticketIds[0]!)!
  return retryWhileLocked(() =>
    db.transaction(
      () => {
        // A new parent is created as an agent creates a ticket (no Approved, the project's default phases).
        const target =
          parent ??
          createTicket(
            projectId,
            {
              title: input.title!.trim(),
              body: input.body,
              status: input.status,
              complexity: input.complexity,
              tags: input.tags,
              repoId: first.repoId ?? ticketRepo(first)?.id ?? null,
              tasks: getProject(projectId).defaultPhases,
            },
            actor,
            { agent: opts.agent ?? true },
          )
        for (const id of ticketIds) {
          const t = mergedById.get(id)!
          db.update(schema.tickets)
            .set({ parentId: target.id, rank: null })
            .where(eq(schema.tickets.id, id))
            .run()
          logActivity({
            projectId,
            actor,
            kind: 'ticket',
            text: `made ticket #${id} ${escapeMarkdown(t.title)} a lane of #${target.id} ${escapeMarkdown(target.title)}`,
            refType: 'ticket',
            refId: id,
          })
        }
        postUpdate(
          target.id,
          `Merged ${ticketIds.map((id) => `#${id}`).join(', ')} into this ticket as ${ticketIds.length === 1 ? 'its lane' : 'its lanes'}.`,
          [],
          actor,
          { progress: false },
        )
        return getTicket(target.id)
      },
      { behavior: 'immediate' },
    ),
  )
}

// --- archive (the human puts finished tickets away, or answers an agent's request to; lanes go with them) ---

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Set or clear the archive mark on these tickets and every lane under them, in one write. Off the board
 * they keep no place in their column: one restored comes back unplaced.
 */
function markArchived(projectId: number, roots: number[], archivedAt: string | null, actor: string) {
  const all = db
    .select({ id: schema.tickets.id, parentId: schema.tickets.parentId })
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, projectId))
    .all()
  const lanes = roots.flatMap((id) => laneTree(all, id).map((t) => t.id))
  const ids = [...roots, ...lanes]
  if (ids.length)
    db.update(schema.tickets)
      .set({ archivedAt, archivedBy: archivedAt ? actor : '', ...(archivedAt ? { rank: null } : {}) })
      .where(inArray(schema.tickets.id, ids))
      .run()
  return lanes.length
}

/** A top-level ticket, as archive and restore take them; a lane follows its ticket. */
function topLevel(id: number) {
  const t = getTicket(id)
  if (t.parentId)
    throw new HttpError(400, `#${id} is a lane: it is archived and restored with its ticket #${t.parentId}`)
  return t
}

/**
 * Take a finished ticket (in a done or cancelled stage) off the board and out of the default lists,
 * its lanes with it. Its page still opens. Callers make sure the actor is the human.
 */
export function archiveTicket(id: number, actor: string) {
  const t = topLevel(id)
  if (t.archivedAt) return shownTicket(t)
  const stage = stageOf(listStages(t.projectId), t.status)
  if (stage.kind !== 'done' && stage.kind !== 'cancelled')
    throw new HttpError(409, `ticket ${id} is in ${stage.name}; only done or cancelled tickets are archived`)
  const lanes = markArchived(t.projectId, [id], new Date().toISOString(), actor)
  stopPreviewsFor([id], 'the ticket was archived', actor)
  logActivity({
    projectId: t.projectId,
    actor,
    kind: 'ticket',
    text: `archived ticket #${id} ${escapeMarkdown(t.title)}${lanes ? ` (with ${plural(lanes, 'lane')})` : ''}`,
    refType: 'ticket',
    refId: id,
  })
  return shownTicket(getTicket(id))
}

/**
 * Archive every top-level ticket in one done or cancelled stage (a key, name or kind), lanes included.
 * Callers make sure the actor is the human.
 */
export function archiveStage(projectId: number, status: string, actor: string, only?: number[]) {
  getProject(projectId)
  const stages = listStages(projectId)
  const stage = resolveStage(stages, status, projectWorkStage(projectId, stages))
  if (stage.kind !== 'done' && stage.kind !== 'cancelled')
    throw new HttpError(409, `${stage.name} is not a done or cancelled stage`)
  // Given ids (the tickets the board shows under its filters), only those of the stage go.
  if (only && !only.length) return { stage: stage.key, ids: [] as number[] }
  const ids = db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(
      and(
        eq(schema.tickets.projectId, projectId),
        eq(schema.tickets.status, stage.key),
        isNull(schema.tickets.parentId),
        isNull(schema.tickets.archivedAt),
        ...(only ? [idsIn(schema.tickets.id, only)] : []),
      ),
    )
    .all()
    .map((t) => t.id)
  if (!ids.length) return { stage: stage.key, ids }
  const lanes = markArchived(projectId, ids, new Date().toISOString(), actor)
  stopPreviewsFor(ids, 'the ticket was archived', actor)
  logActivity({
    projectId,
    actor,
    kind: 'ticket',
    text: `archived ${plural(ids.length, 'ticket')} from ${escapeMarkdown(stage.name)} (${ids.map((id) => `#${id}`).join(', ')})${lanes ? `, with ${plural(lanes, 'lane')}` : ''}`,
    refType: 'project',
    refId: projectId,
  })
  return { stage: stage.key, ids }
}

/** One project's part of an Archive all over several: its stage of the column, and its tickets that were counted. */
export interface ArchivePart {
  projectId: number
  status: string
  ids: number[]
}

/**
 * Archive the tickets counted in a column of several projects' board, each in its own project and only while
 * it is still in the stage it was counted in. A project that refuses is named, and the others' are archived.
 * Callers make sure the actor is the human.
 */
export function archiveStages({ projects, leftOut }: Picked, parts: ArchivePart[], actor: string) {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const other = parts.find((part) => !byId.has(part.projectId))
  if (other)
    throw new HttpError(400, `parts: project ${other.projectId} is not one of the projects asked for`)
  const ids: number[] = []
  const errors: ProjectError[] = []
  for (const part of parts)
    try {
      ids.push(...archiveStage(part.projectId, part.status, actor, part.ids).ids)
    } catch (err) {
      errors.push(projectError(byId.get(part.projectId)!, err))
    }
  return { ids, projects, leftOut, errors }
}

/** Put an archived ticket back on the board, its lanes with it. Callers make sure the actor is the human. */
export function restoreTicket(id: number, actor: string) {
  const t = topLevel(id)
  if (!t.archivedAt) return shownTicket(t)
  const lanes = markArchived(t.projectId, [id], null, actor)
  logActivity({
    projectId: t.projectId,
    actor,
    kind: 'ticket',
    text: `restored ticket #${id} ${escapeMarkdown(t.title)} from the archive${lanes ? ` (with ${plural(lanes, 'lane')})` : ''}`,
    refType: 'ticket',
    refId: id,
  })
  return shownTicket(getTicket(id))
}

/** How many tickets one archive request names at most. */
export const MAX_ARCHIVE_REQUEST = 50
/** The options of an archive request's card, in order: answering the first archives. */
const ARCHIVE_OPTIONS: schema.DecisionOption[] = [
  { label: 'Archive', detail: 'Take them off the board, their lanes with them' },
  { label: 'Keep', detail: 'Leave them where they are' },
]

/**
 * Why `t` cannot be archived now, or null when it can: a top-level ticket in a done or cancelled stage,
 * not archived yet. A lane goes with its ticket.
 */
function notArchivable(t: schema.Ticket, stages: schema.Stage[]): string | null {
  if (t.archivedAt) return `#${t.id} is already archived`
  if (t.parentId) {
    const parent = db.select().from(schema.tickets).where(eq(schema.tickets.id, t.parentId)).get()
    const kind = parent && kindOf(stages, parent.status)
    if (parent && kind !== 'done' && kind !== 'cancelled')
      return `#${t.id} is a lane of #${parent.id}, which is still open (${stageOf(stages, parent.status).name}): a lane is archived with its ticket`
    return `#${t.id} is a lane: it is archived with its ticket #${t.parentId}, so ask for #${t.parentId} instead`
  }
  const stage = stageOf(stages, t.status)
  if (stage.kind !== 'done' && stage.kind !== 'cancelled')
    return `#${t.id} is in ${stage.name}; only done or cancelled tickets are archived`
  return null
}

/**
 * An agent's request to archive finished tickets: a decision card for the human, "Archive #12, #15?"
 * with Archive and Keep, on the first ticket named (in its Main tab; it does not block). Nothing is
 * archived until the human answers Archive (decide, or the orchestrator's relay of their chat answer).
 * Every ticket must be in one project, top-level, in a done or cancelled stage and not archived yet; one
 * that is not refuses the whole request, naming each failing ticket and why.
 */
export function requestArchive(
  ticketIds: number[],
  input: { as?: string; projectId?: number },
  actor: string,
) {
  if (input.projectId !== undefined) getProject(input.projectId)
  const ids = [...new Set(ticketIds)]
  if (!ids.length || ids.length > MAX_ARCHIVE_REQUEST)
    throw new HttpError(400, `name 1 to ${MAX_ARCHIVE_REQUEST} tickets to archive`)
  const tickets = ids.map(getTicket)
  const projectId = tickets[0]!.projectId
  if (tickets.some((t) => t.projectId !== (input.projectId ?? projectId)))
    throw new HttpError(
      400,
      input.projectId === undefined
        ? 'an archive request names tickets of one project'
        : `an archive request names tickets of project ${input.projectId} only`,
    )
  const stages = listStages(projectId)
  const refused = tickets.map((t) => notArchivable(t, stages)).filter((why) => why !== null)
  if (refused.length) throw new HttpError(409, `nothing was asked: ${refused.join('; ')}`)
  const body = [
    `Archive ${ids.map((id) => `#${id}`).join(', ')}?`,
    '',
    ...tickets.map(
      (t) => `- #${t.id} ${escapeMarkdown(t.title)} (${escapeMarkdown(stageOf(stages, t.status).name)})`,
    ),
    '',
    'Archive takes them off the board, their lanes with them; any of them can be restored from the Archived tab.',
  ].join('\n')
  return postDecision(
    ids[0]!,
    { body, options: ARCHIVE_OPTIONS, as: input.as, block: false, tab: 'main' },
    actor,
    {
      archiveTickets: ids,
      did: `asked to archive ${tickets.map((t) => `#${t.id} ${escapeMarkdown(t.title)}`).join(', ')}`,
    },
  )
}

/**
 * An archive request answered Archive: the tickets it names that can still be archived are, by `human`
 * (who confirmed it), as archiveTicket does it, lanes and previews included; the activity says which
 * agent asked (and who relayed the answer from the chat). One archived already (by an earlier Archive
 * on this card, or by the human meanwhile) is as asked: `already`, not an error. The others (reopened,
 * gone) are skipped, each with why.
 */
function archiveRequested(post: schema.Update, human: string, relayedBy = '') {
  const archived: number[] = []
  const already: number[] = []
  const skipped: { id: number; why: string }[] = []
  const at = new Date().toISOString()
  for (const id of post.archiveTickets ?? []) {
    const t = db.select().from(schema.tickets).where(eq(schema.tickets.id, id)).get()
    if (!t) {
      skipped.push({ id, why: `#${id} no longer exists` })
      continue
    }
    if (t.archivedAt) {
      already.push(id)
      continue
    }
    const why = notArchivable(t, listStages(t.projectId))
    if (why) {
      skipped.push({ id, why })
      continue
    }
    const lanes = markArchived(t.projectId, [id], at, human)
    archived.push(id)
    logActivity({
      projectId: t.projectId,
      actor: human,
      kind: 'ticket',
      text: `archived ticket #${id} ${escapeMarkdown(t.title)}${lanes ? ` (with ${plural(lanes, 'lane')})` : ''}, as ${escapeMarkdown(post.author)} asked${relayedBy ? ` (answered in chat, relayed by ${escapeMarkdown(relayedBy)})` : ''}`,
      refType: 'ticket',
      refId: id,
    })
  }
  if (archived.length) stopPreviewsFor(archived, 'the ticket was archived', human)
  return { archived, already, skipped }
}

type ArchiveResult = ReturnType<typeof archiveRequested>

/** What an answered archive request did, for the reply under its card. */
function archiveWords(result: ArchiveResult | null) {
  if (!result) return ''
  const done = result.archived.length
    ? `\n\nArchived ${result.archived.map((id) => `#${id}`).join(', ')}.`
    : ''
  const already = result.already.length
    ? `\n\nAlready archived: ${result.already.map((id) => `#${id}`).join(', ')}.`
    : ''
  const not = result.skipped.length
    ? `\n\nNot archived: ${result.skipped.map((s) => escapeMarkdown(s.why)).join('; ')}.`
    : ''
  return done + already + not
}

/**
 * An agent adds a repo to the project of the ticket it names, at once (`addRepoDirect`: the checks of an
 * add, nothing added when one fails). `as` must be one of the project's agents.
 */
export async function addProjectRepo(
  ticketId: number,
  input: { name: string; repoPath: string; githubRepo: string; baseBranch?: string; as?: string },
  actor: string,
) {
  const ticket = getTicket(ticketId)
  if (input.as !== undefined) actingAs(ticket.projectId, input.as)
  return addRepoDirect(ticket.projectId, input, actor)
}

/**
 * What a repo request's Add has to read before it is answered: the checkout's origin (git answers
 * asynchronously), for decide and relayDecision to check the request against. Undefined for any other
 * post or option, or a post that does not exist (the answer then says so itself).
 */
export async function answerOrigin(postId: number, option: number): Promise<string | null | undefined> {
  const post = db.select().from(schema.updates).where(eq(schema.updates.id, postId)).get()
  if (!post?.repoRequest || option !== 0) return undefined
  return requestOrigin(post.repoRequest.repoPath)
}

/**
 * A repo request answered Add: the repo is created as asked, by `human` (who confirmed it), once it passes
 * the request's checks again (`origin` is the checkout's origin as read just before: answerOrigin); the
 * activity says which agent asked (and who relayed the answer from the chat). A repo this card added
 * already (the same name and path in the project) is as asked: `already`, not an error. A check that
 * fails now adds nothing, and `refused` says why.
 */
function repoRequested(
  post: schema.Update,
  human: string,
  origin: string | null | undefined,
  relayedBy = '',
) {
  const req = post.repoRequest!
  const already = requestedRepo(req)
  if (already) return { added: null, already, refused: '' }
  const problem =
    origin === undefined
      ? new HttpError(500, "the checkout's origin was not read")
      : repoRequestProblem(req, origin)
  if (problem) return { added: null, already: null, refused: problem.message }
  const added = insertRequestedRepo(req)
  logActivity({
    projectId: req.projectId,
    actor: human,
    kind: 'project',
    text: `added repo ${escapeMarkdown(added.name)} (${escapeMarkdown(added.githubRepo ?? '')}), as ${escapeMarkdown(post.author)} asked${relayedBy ? ` (answered in chat, relayed by ${escapeMarkdown(relayedBy)})` : ''}`,
    refType: 'ticket',
    refId: post.ticketId,
  })
  return { added, already: null, refused: '' }
}

type RepoResult = ReturnType<typeof repoRequested>

/** What an answered repo request did, for the reply under its card. */
function repoWords(result: RepoResult | null) {
  if (!result) return ''
  if (result.added) return `\n\nAdded repo ${escapeMarkdown(result.added.name)} (repo ${result.added.id}).`
  if (result.already)
    return `\n\nAlready added: repo ${escapeMarkdown(result.already.name)} (repo ${result.already.id}).`
  return `\n\nNot added: ${escapeMarkdown(result.refused)}.`
}

// --- tasks ---

/**
 * A task to add: its text, or a top-level task with the subtasks that go under it. `blocked` tags it
 * as waiting on the human, `blockedReason` says what they must do.
 */
export type NewTask =
  | string
  | { text: string; subtasks?: string[]; blocked?: boolean; blockedReason?: string }

/** How long a blocked task's reason can be, as long as a task's text. */
export const MAX_BLOCKED_REASON = 500

/** A task's tag as a write asks for it: whether it waits on the human, and what for. */
type BlockedTag = { blocked?: boolean; blockedReason?: string }

/**
 * The tag a write leaves on a task (`current`, null for a new one), or null when it does not touch it.
 * `blocked: false` clears the reason with the tag; a reason goes only on a task that is or becomes
 * blocked, and replaces the one it had; `blocked: true` alone keeps the one it had.
 */
function blockedTag(
  input: BlockedTag,
  current: Pick<schema.Task, 'blocked' | 'blockedReason' | 'blockedAt'> | null,
): { blocked: boolean; blockedReason: string; blockedAt: string | null } | null {
  const reason = input.blockedReason?.trim()
  if (reason !== undefined && reason.length > MAX_BLOCKED_REASON)
    throw new HttpError(400, `blockedReason is longer than ${MAX_BLOCKED_REASON} characters`)
  if (input.blocked === false) return { blocked: false, blockedReason: '', blockedAt: null }
  const blocked = input.blocked ?? current?.blocked ?? false
  if (reason && !blocked) throw new HttpError(400, 'blockedReason goes with blocked: true')
  if (!blocked || (input.blocked === undefined && reason === undefined)) return null
  return {
    blocked: true,
    blockedReason: reason ?? (current?.blocked ? current.blockedReason : ''),
    // The wait began when the tag first went on: a reworded reason keeps it.
    blockedAt: (current?.blocked && current.blockedAt) || new Date().toISOString(),
  }
}

/** What a tick writes besides `done`: a done task waits on nobody, so its tag goes. */
const ticked = (done: boolean) =>
  done ? { done, blocked: false, blockedReason: '', blockedAt: null } : { done }

/** Each new task's tag, null for a plain text; one bad tag refuses them all. */
function newTaskTags(items: NewTask[]) {
  return items.map((i) => (typeof i === 'string' ? null : blockedTag(i, null)))
}

function getTask(id: number) {
  const task = db.select().from(schema.tasks).where(eq(schema.tasks.id, id)).get()
  if (!task) throw notFound('task')
  return task
}

/**
 * A task with subtasks is done exactly when all of them are; one whose last subtask went keeps its
 * own tick. A phase the board ticks follows its own fact, never its subtasks. Run inside the
 * transaction that changed the subtasks.
 */
function settleParent(parentId: number) {
  const parent = db.select().from(schema.tasks).where(eq(schema.tasks.id, parentId)).get()
  if (!parent || autoPhaseOf(parent)) return
  const subtasks = db
    .select({ done: schema.tasks.done })
    .from(schema.tasks)
    .where(eq(schema.tasks.parentId, parentId))
    .all()
  if (subtasks.length)
    db.update(schema.tasks)
      .set(ticked(subtasks.every((s) => s.done)))
      .where(eq(schema.tasks.id, parentId))
      .run()
}

/**
 * Append tasks to a ticket: top-level ones (each with its subtasks, given as `{ text, subtasks }`), or
 * with `parentTaskId` subtasks of that top-level task of the ticket. Tasks go two levels deep, so a
 * subtask takes no subtasks of its own; a refused call writes nothing. A done parent that gains an open
 * subtask is open again. An item given as an object can come tagged blocked, with its reason. Returns
 * the new rows, each followed by its subtasks.
 */
export function addTasks(
  ticketId: number,
  items: NewTask[],
  actor: string,
  opts: { quiet?: boolean; parentTaskId?: number | null } = {},
) {
  const ticket = getTicket(ticketId)
  const parent = opts.parentTaskId ? getTask(opts.parentTaskId) : null
  if (parent && parent.ticketId !== ticketId)
    throw new HttpError(400, `task ${parent.id} is not a task of ticket ${ticketId}`)
  if (parent && (parent.parentId || items.some((i) => typeof i !== 'string' && i.subtasks?.length)))
    throw new HttpError(400, 'a subtask cannot have subtasks: tasks go two levels deep')
  const tags = newTaskTags(items)
  const rows = db.transaction(() => {
    const last = db
      .select({ position: schema.tasks.position })
      .from(schema.tasks)
      .where(eq(schema.tasks.ticketId, ticketId))
      .orderBy(desc(schema.tasks.position))
      .get()
    let position = (last?.position ?? -1) + 1
    const insert = (texts: string[], parentId: number | null, tag: BlockedTag | null = null) =>
      texts.length
        ? db
            .insert(schema.tasks)
            .values(texts.map((text) => ({ ticketId, parentId, text, position: position++, ...tag })))
            .returning()
            .all()
        : []
    const out: schema.Task[] = []
    items.forEach((item, i) => {
      const { text, subtasks = [] } = typeof item === 'string' ? { text: item } : item
      const [row] = insert([text], parent?.id ?? null, tags[i])
      out.push(row!, ...insert(subtasks, row!.id))
    })
    if (parent) settleParent(parent.id)
    return out
  })
  touch(ticketId)
  const blocked = rows.filter((r) => r.blocked).length
  const tagged = blocked ? ` (${blocked} blocked)` : ''
  if (!opts.quiet)
    logActivity({
      projectId: ticket.projectId,
      actor,
      kind: 'task',
      text: parent
        ? `added ${plural(rows.length, 'subtask')}${tagged} to "${escapeMarkdown(parent.text)}" on #${ticketId} ${escapeMarkdown(ticket.title)}`
        : `added ${plural(rows.length, 'task')}${tagged} to #${ticketId} ${escapeMarkdown(ticket.title)}`,
      refType: 'ticket',
      refId: ticketId,
    })
  return rows
}

/**
 * Reword a task, tick or untick it, or tag it blocked on the human (with what they must do) or clear
 * that. A tick keeps each parent equal to "all its subtasks done": ticking or unticking a task does the
 * same to its subtasks, and ticking a subtask settles its parent. A done task waits on nobody: ticking
 * clears the tag (on the subtasks it ticks, and on a parent its last subtask ticks, too), and tagging a
 * done task reopens it as unticking would. A patch that both ticks and tags is refused.
 */
export function updateTask(id: number, patch: { done?: boolean; text?: string } & BlockedTag, actor: string) {
  const task = getTask(id)
  const tag = blockedTag(patch, task)
  // An automatic phase, or a task this patch rewords into one.
  const phase =
    autoPhaseOf(task) ?? (patch.text === undefined ? null : autoPhaseOf({ ...task, text: patch.text }))
  if (phase && (patch.done !== undefined || (tag?.blocked && task.done)))
    throw new HttpError(
      400,
      `"${phase}" is ticked by the board ${AUTO_PHASE_RULE[phase]}; it cannot be ticked by hand${patch.done === undefined ? ', or reopened by tagging it blocked' : ''}`,
    )
  if (patch.done && tag?.blocked)
    throw new HttpError(400, 'a done task cannot be blocked: tick it once the human has done their part')
  const done = patch.done ?? (tag?.blocked && task.done ? false : undefined)
  // Nothing to write (an empty reason on a task that is not blocked): the task as it is.
  if (patch.text === undefined && !tag && done === undefined) return task
  const row = db.transaction(() => {
    const r = db
      .update(schema.tasks)
      .set({ text: patch.text, ...tag, ...(done === undefined ? {} : ticked(done)) })
      .where(eq(schema.tasks.id, id))
      .returning()
      .get()!
    if (done !== undefined) {
      if (task.parentId) settleParent(task.parentId)
      else db.update(schema.tasks).set(ticked(done)).where(eq(schema.tasks.parentId, id)).run()
    } else if (patch.text !== undefined && !task.parentId && autoPhaseOf(task) && !autoPhaseOf(r)) {
      // Reworded out of a phase's name, it is an ordinary task again: done exactly when its steps are. The
      // answer is the row as settled, not as it was written.
      settleParent(id)
      return getTask(id)
    }
    return r
  })
  const ticket = getTicket(task.ticketId)
  touch(ticket.id)
  const log = (text: string) =>
    logActivity({
      projectId: ticket.projectId,
      actor,
      kind: 'task',
      text,
      refType: 'ticket',
      refId: ticket.id,
    })
  const on = `on #${ticket.id} ${escapeMarkdown(ticket.title)}`
  if (patch.text !== undefined && patch.text !== task.text)
    log(`reworded "${escapeMarkdown(task.text)}" to "${escapeMarkdown(row.text)}" ${on}`)
  if (done !== undefined && done !== task.done)
    log(`${done ? 'completed' : 'reopened'} "${escapeMarkdown(row.text)}" ${on}`)
  if (tag?.blocked && (!task.blocked || tag.blockedReason !== task.blockedReason))
    log(
      `flagged "${escapeMarkdown(row.text)}" as blocked ${on}${tag.blockedReason ? `: ${gist(tag.blockedReason)}` : ''}`,
    )
  if (tag && !tag.blocked && task.blocked)
    log(`cleared the blocked flag on "${escapeMarkdown(row.text)}" ${on}`)
  return row
}

/** Remove a task, its subtasks with it; a parent left with only done subtasks is done. */
export function deleteTask(id: number, actor: string) {
  const task = getTask(id)
  db.transaction(() => {
    db.delete(schema.tasks).where(eq(schema.tasks.id, id)).run()
    if (task.parentId) settleParent(task.parentId)
  })
  touch(task.ticketId)
  const ticket = getTicket(task.ticketId)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'task',
    text: `removed "${escapeMarkdown(task.text)}" from #${ticket.id} ${escapeMarkdown(ticket.title)}`,
    refType: 'ticket',
    refId: ticket.id,
  })
}

// --- workspaces (a worktree, a sub-branch, a subagent's sandbox) ---

export function addWorkspace(
  ticketId: number,
  input: {
    name: string
    branch?: string
    path?: string
    agent?: string
    previewUrl?: string | null
    /** The repo of the ticket its worktree is of; the ticket's primary when left out. */
    repoId?: number | null
  },
  actor: string,
) {
  const ticket = getTicket(ticketId)
  const repos = ticketRepoList(ticket)
  if (input.repoId && !repos.some((r) => r.repoId === input.repoId))
    throw new HttpError(
      400,
      `repo ${input.repoId} is not one of ticket ${ticketId}'s repos (${repos.map((r) => `${r.repoId} ${r.name}`).join(', ') || 'none'})`,
    )
  const preview = previewUrl(input.previewUrl)
  const row = db
    .insert(schema.workspaces)
    .values({
      ticketId,
      name: input.name,
      repoId: input.repoId || repos[0]?.repoId || null,
      branch: input.branch ?? '',
      path: input.path ?? '',
      agent: input.agent ?? actor,
      previewUrl: preview,
    })
    .returning()
    .get()
  touch(ticketId)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'workspace',
    text: `opened workspace ${escapeMarkdown(row.name)}${row.branch ? ` on ${escapeMarkdown(row.branch)}` : ''} for #${ticketId}${preview ? `, preview at ${escapeMarkdown(preview)}` : ''}`,
    refType: 'ticket',
    refId: ticketId,
  })
  return row
}

function getWorkspace(id: number) {
  const ws = db.select().from(schema.workspaces).where(eq(schema.workspaces.id, id)).get()
  if (!ws) throw notFound('workspace')
  return ws
}

/** Set the link where the workspace's branch runs for the human to try, or clear it ('' or null). */
export function setWorkspacePreview(id: number, value: string | null, actor: string) {
  const ws = getWorkspace(id)
  const preview = previewUrl(value)
  const row = db
    .update(schema.workspaces)
    .set({ previewUrl: preview })
    .where(eq(schema.workspaces.id, id))
    .returning()
    .get()
  touch(ws.ticketId)
  const ticket = getTicket(ws.ticketId)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'workspace',
    text: preview
      ? `preview of workspace ${escapeMarkdown(ws.name)} on #${ticket.id} at ${escapeMarkdown(preview)}`
      : `stopped the preview of workspace ${escapeMarkdown(ws.name)} on #${ticket.id}`,
    refType: 'ticket',
    refId: ticket.id,
  })
  return row
}

/**
 * Whether the workspace's preview answers right now (checked on this machine, cached a few seconds;
 * `running: false` without a link), the preview the board runs from it (`managed`, null when it never
 * ran one), and `cannotStart`: why the board would refuse to start one, null when it would.
 * `toolProblem` is set when that is a tool missing on this machine (pnpm or node): the workspace could
 * run one once it is fixed, so the Previews page shows it with the reason.
 */
export async function workspacePreview(id: number) {
  const ws = getWorkspace(id)
  const state: PreviewState = ws.previewUrl
    ? await previewState(ws.previewUrl)
    : { running: false, checkedAt: new Date().toISOString() }
  const refused = cannotStart(id)
  const tools = previewToolProblem()
  return {
    ...state,
    url: ws.previewUrl,
    managed: managedPreview(id),
    cannotStart: refused,
    toolProblem: refused !== null && refused === tools ? tools : null,
  }
}

export type WorkspacePreview = Awaited<ReturnType<typeof workspacePreview>>

export function deleteWorkspace(id: number, actor: string) {
  const ws = getWorkspace(id)
  forgetPreview(id, actor)
  db.delete(schema.workspaces).where(eq(schema.workspaces.id, id)).run()
  const ticket = getTicket(ws.ticketId)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'workspace',
    text: `closed workspace ${escapeMarkdown(ws.name)} on #${ticket.id}`,
    refType: 'ticket',
    refId: ticket.id,
  })
}

/**
 * Live, read-only git state for the ticket's branch and each workspace: its own, then its lanes'
 * (all the way down, each tagged with its lane). A workspace is compared against the branch of the
 * ticket it belongs to, in that ticket's repo. Each branch carries `reach`: whether its work is in
 * the base chain (a lane's parent branch, then dev), so it can be deleted, and `push`: whether it is
 * on origin. Read from the repos' ref and worktree listings of the last few seconds (`repoGit`), and
 * answers kept by the commits they were worked out for: what did not move is not asked of git again.
 */
export async function ticketGit(id: number, repoGit: GitCache = gitCache({ recent: true })) {
  const ticket = getTicket(id)
  const all = db.select().from(schema.tickets).where(eq(schema.tickets.projectId, ticket.projectId)).all()
  const owners = [ticket, ...laneTree(all, id)]
  const rows = db
    .select()
    .from(schema.workspaces)
    .where(
      inArray(
        schema.workspaces.ticketId,
        owners.map((t) => t.id),
      ),
    )
    .all()
  const workspaces = owners.flatMap((owner) =>
    rows
      .filter((w) => w.ticketId === owner.id)
      .map((w) => {
        const r = workspaceRepo(w, owner)
        // In another repo of its ticket than the primary: compared with that repo's branch.
        const entry =
          r && r.id !== ticketRepo(owner)?.id ? ticketRepoList(owner).find((e) => e.repoId === r.id) : null
        return {
          w,
          owner: entry
            ? { ...owner, repoId: r!.id, branch: entry.branch, baseBranch: entry.baseBranch }
            : owner,
          repo: r,
        }
      }),
  )
  const repo = ticketRepo(ticket)
  const entries = ticketRepoList(ticket)
  const byId = new Map(all.map((t) => [t.id, t]))
  // The other repos', each against its own base.
  const othersGit = Promise.all(
    entries.slice(1).map(async (e) => {
      const r = getRepo(e.repoId)
      const subject = { ...ticket, repoId: r.id, branch: e.branch, baseBranch: e.baseBranch }
      const [{ refs }, push] = await Promise.all([
        repoGit(r.repoPath),
        pushStates(r.repoPath, [e.branch], new Map([[e.branch, e.baseBranch]])),
      ])
      const [info, reach] = await Promise.all([
        infoOf(r.repoPath, e.branch, e.baseBranch, refs),
        reachOf(r.repoPath, e.branch, baseChain(subject, byId, r), refs),
      ])
      return { ...info, reach, push: push.get(e.branch) ?? NO_PUSH }
    }),
  )
  const [others, branch, ...wsState] = await Promise.all([
    othersGit,
    (async () => {
      if (!repo) return { ...NO_BRANCH, reach: null, push: NO_PUSH }
      const [{ refs }, push] = await Promise.all([
        repoGit(repo.repoPath),
        pushStates(repo.repoPath, [ticket.branch], new Map([[ticket.branch, ticket.baseBranch]])),
      ])
      const chain = baseChain(ticket, byId, repo)
      const [info, reach] = await Promise.all([
        infoOf(repo.repoPath, ticket.branch, ticket.baseBranch, refs),
        reachOf(repo.repoPath, ticket.branch, chain, refs),
      ])
      return { ...info, reach, push: push.get(ticket.branch) ?? NO_PUSH }
    })(),
    ...workspaces.map(async ({ w, owner, repo: r }) => {
      if (!r) return { info: { ...NO_BRANCH, reach: null, push: NO_PUSH }, worktree: null }
      const [{ refs, worktrees }, push] = await Promise.all([
        repoGit(r.repoPath),
        pushStates(r.repoPath, [w.branch], new Map([[w.branch, owner.baseBranch]])),
      ])
      const chain = baseChain(owner, byId, r)
      const into = w.branch === owner.branch || !owner.branch ? chain : [owner.branch, ...chain]
      const worktree =
        worktrees.find((t) => (w.path && samePath(t.path, w.path)) || (w.branch && t.branch === w.branch)) ??
        null
      const [info, reach] = await Promise.all([
        infoOf(r.repoPath, w.branch, owner.branch || owner.baseBranch, refs),
        reachOf(r.repoPath, w.branch, into, refs),
      ])
      return { info: { ...info, reach, push: push.get(w.branch) ?? NO_PUSH }, worktree }
    }),
  ])
  return {
    repo: repo ? { id: repo.id, name: repo.name } : null,
    branch: ticket.branch,
    baseBranch: ticket.baseBranch,
    info: branch,
    // Every repo of the ticket, the primary (the fields above) first, each with its branch, git state and PR.
    repos: entries.map((e, i) => ({
      repo: { id: e.repoId, name: e.name },
      primary: e.primary,
      branch: e.branch,
      baseBranch: e.baseBranch,
      info: i === 0 ? branch : others[i - 1]!,
      pr: i === 0 ? prForTicket(ticket) : prForTicket({ ...ticket, ...e }),
    })),
    workspaces: workspaces.map(({ w, owner, repo: r }, i) => ({
      ...w,
      repo: r ? { id: r.id, name: r.name } : null,
      ...wsState[i]!,
      // Set on a lane's workspace shown in its parent's panel.
      lane: owner.id === id ? null : { id: owner.id, title: owner.title },
    })),
  }
}

const samePath = (a: string, b: string) =>
  a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

// --- posts (the ticket's feed; stored in `updates`) and their replies ---

/** Who a post is signed with: `actor`, or with `as` one of the project's agents, posted via `actor`. */
function signer(projectId: number, actor: string, as?: string) {
  if (!as) return { author: actor, via: '' }
  return { author: actingAs(projectId, as).name, via: actor }
}

/**
 * The tab of the ticket's feed a new post goes to when its writer names none, by the first rule that
 * fits: a decision card, main; the human's post, main; the summary, main; a progress post or one made
 * as one of the project's agents (`via` set: the review phases, the builder), agents; anything else
 * (a question to the human, an answer), main.
 */
export function tabOf(p: {
  decision: boolean
  human: boolean
  summary: boolean
  progress: boolean
  via: string
}): FeedTab {
  if (p.decision) return 'main'
  if (p.human || p.summary) return 'main'
  if (p.progress || p.via) return 'agents'
  return 'main'
}

/**
 * A post on a ticket. `progress` (the default, what `post_update` means) marks a step of the work: lane
 * summaries and the Daily view pick those out. Without it, it is discussion: a question, an answer.
 * `tab` puts it in that tab of the feed; left out, tabOf picks it. `summary` makes it a new
 * version of the ticket's summary (setSummary), never progress.
 */
export function postUpdate(
  ticketId: number,
  body: string,
  attachmentIds: number[],
  actor: string,
  opts: {
    as?: string
    progress?: boolean
    tab?: FeedTab
    decision?: boolean
    summary?: { change: string; first: boolean }
  } = {},
) {
  const ticket = getTicket(ticketId)
  const { author, via } = signer(ticket.projectId, actor, opts.as)
  const summary = Boolean(opts.summary)
  const progress = !summary && (opts.progress ?? true)
  const tab =
    opts.tab ??
    tabOf({
      decision: opts.decision ?? false,
      human: !via && isHumanName(author),
      summary,
      progress,
      via,
    })
  // A file that is not there or already attached is refused before anything is written, and the post
  // and its files land together: a refused file never leaves a post (a summary's version) behind.
  assertUnattached(attachmentIds)
  const row = db.transaction(() => {
    const inserted = db
      .insert(schema.updates)
      .values({
        ticketId,
        author,
        via,
        body,
        progress,
        tab,
        summary,
        summaryChange: opts.summary?.change ?? '',
      })
      .returning()
      .get()
    attachTo(attachmentIds, { updateId: inserted.id })
    return inserted
  })
  touch(ticketId)
  const on = `#${ticketId} ${escapeMarkdown(ticket.title)}${via ? ` (via ${escapeMarkdown(via)})` : ''}`
  logActivity({
    projectId: ticket.projectId,
    actor: author,
    kind: summary ? 'summary' : progress ? 'update' : 'comment',
    text: opts.summary
      ? `${opts.summary.first ? 'wrote the summary of' : 'updated the summary of'} ${on}: ${opts.summary.change ? excerptMarkdown(opts.summary.change, 200) : gist(body)}`
      : `${progress ? 'posted an update on' : 'posted on'} ${on}: ${gist(body)}`,
    refType: 'ticket',
    refId: ticketId,
  })
  return row
}

/** The longest "what changed" line a summary version keeps. */
export const MAX_SUMMARY_CHANGE = 200

/**
 * Write the ticket's summary: the one post at the top of the feed's main tab that says what the change
 * does, where it stands, each review round's verdict, the PR, the preview and what to try there, and
 * the proofs (files). Each write is a new version, kept with the earlier ones as its history; `change`
 * says in one line what changed since the last one (needed from the second version on). Like a new
 * post by its writer it bumps the ticket and reaches the inboxes, so a rewrite is never silent. It is
 * what the Summary phase the board ticks reads (autoPhases.summaryWritten).
 */
export function setSummary(
  ticketId: number,
  input: { body: string; change?: string; attachmentIds?: number[]; as?: string },
  actor: string,
) {
  getTicket(ticketId)
  const body = input.body.trim()
  if (!body) throw new HttpError(400, 'the summary is empty')
  const change = (input.change ?? '').replace(/\s+/g, ' ').trim()
  if (change.length > MAX_SUMMARY_CHANGE)
    throw new HttpError(400, `say what changed in one line of at most ${MAX_SUMMARY_CHANGE} characters`)
  const first = !db
    .select({ id: schema.updates.id })
    .from(schema.updates)
    .where(and(eq(schema.updates.ticketId, ticketId), eq(schema.updates.summary, true)))
    .get()
  if (!first && !change)
    throw new HttpError(400, 'say what changed since the last version, in change (one line)')
  postUpdate(ticketId, body, input.attachmentIds ?? [], actor, {
    as: input.as,
    progress: false,
    summary: { change, first },
  })
  return getTicketFull(ticketId).summary!
}

/** The first block that says something, as one line of inline markdown cut to `max` visible characters. */
export function gist(body: string, max = 120) {
  return excerptMarkdown(body, max)
}

// --- comments (threads on tickets, updates, PRs, review results) ---

/** The parent types a thread can have. The comments a PR once had stay in the database, unread. */
function assertThreadParent(parentType: string) {
  if (!(COMMENT_PARENTS as readonly string[]).includes(parentType))
    throw new HttpError(400, `${parentType} has no thread`)
}

/**
 * A thread. On a ticket that is its posts, oldest first, shaped like comments (with `progress`); on a
 * post, its replies; on a review result, its comments.
 */
export function listComments(parentType: schema.CommentParent, parentId: number) {
  assertThreadParent(parentType)
  if (parentType === 'ticket') {
    const posts = db
      .select()
      .from(schema.updates)
      .where(eq(schema.updates.ticketId, parentId))
      .orderBy(asc(schema.updates.createdAt), asc(schema.updates.id))
      .all()
    const ids = posts.map((p) => p.id)
    const files = ids.length
      ? db.select().from(schema.attachments).where(inArray(schema.attachments.updateId, ids)).all()
      : []
    return posts.map(({ ticketId, ...p }) => ({
      ...p,
      parentType: 'ticket' as const,
      parentId: ticketId,
      replyTo: null,
      attachments: files.filter((f) => f.updateId === p.id).map((f) => attachmentView(f)),
    }))
  }
  const rows = db
    .select()
    .from(schema.comments)
    .where(and(eq(schema.comments.parentType, parentType), eq(schema.comments.parentId, parentId)))
    .orderBy(asc(schema.comments.createdAt))
    .all()
  const ids = rows.map((c) => c.id)
  const files = ids.length
    ? db.select().from(schema.attachments).where(inArray(schema.attachments.commentId, ids)).all()
    : []
  return rows.map((c) => ({
    ...c,
    attachments: files.filter((f) => f.commentId === c.id).map((f) => attachmentView(f)),
  }))
}

export type ThreadStats = { count: number; lastAuthor: string | null; lastAt: string | null }
const NO_THREAD: ThreadStats = { count: 0, lastAuthor: null, lastAt: null }

/** How many comments hang under each of these parents, and who spoke last. */
function threadStats(parentType: schema.CommentParent, ids: number[]) {
  const out = new Map<number, ThreadStats>()
  if (!ids.length) return out
  const rows = db
    .select({
      parentId: schema.comments.parentId,
      author: schema.comments.author,
      at: schema.comments.createdAt,
    })
    .from(schema.comments)
    .where(and(eq(schema.comments.parentType, parentType), inArray(schema.comments.parentId, ids)))
    .orderBy(asc(schema.comments.createdAt), asc(schema.comments.id))
    .all()
  for (const c of rows) {
    const t = out.get(c.parentId) ?? { ...NO_THREAD }
    out.set(c.parentId, { count: t.count + 1, lastAuthor: c.author, lastAt: c.at })
  }
  return out
}

/**
 * The threads in a project waiting on `actor`: ones they spoke in or whose subject is theirs (a ticket
 * assigned to or opened by them, their update, their review), where someone else spoke last. Threads
 * waiting on one of the project's agents come too, with `as` set to it, for `actor` to answer as that
 * agent. Newest first; `waiting` counts the comments since the actor (or agent) last spoke.
 */
export function listOpenThreads(projectId: number, actor: string, pick?: ThreadPick) {
  return openThreads(projectId, [actor], { agents: true, discussion: false, pick })
}

/**
 * Whether a thread is wanted, from its last comment and its ticket (null off a ticket). It is asked only for
 * the threads the read would return, before one is built: a caller that drops threads (archived ones, the
 * ones older than a cursor, the held ones) says so here, and no title or last line is parsed for them.
 */
type ThreadPick = (last: { parentType: string; createdAt: string }, ticketId: number | null) => boolean

/**
 * The threads in a project waiting on the human, who may sign in under several names (one per
 * device). A ticket's feed counts only its discussion here: progress posts are reports, not
 * questions, and a feed ending on an open decision is left to the decision itself.
 */
export function listHumanThreads(projectId: number, names: string[], pick?: ThreadPick) {
  return openThreads(projectId, names, { agents: false, discussion: true, pick })
}

function openThreads(
  projectId: number,
  me: string[],
  opts: { agents: boolean; discussion: boolean; pick?: ThreadPick },
) {
  getProject(projectId)
  const isMe = (name: string) => me.includes(name)
  const tickets = db
    .select({
      id: schema.tickets.id,
      title: schema.tickets.title,
      prId: schema.tickets.prId,
      assignee: schema.tickets.assignee,
      createdBy: schema.tickets.createdBy,
    })
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, projectId))
    .all()
  const ticketById = new Map(tickets.map((t) => [t.id, t]))
  const updates = tickets.length
    ? db
        .select({
          id: schema.updates.id,
          ticketId: schema.updates.ticketId,
          author: schema.updates.author,
          // A project has megabytes of posts. The agents' read looks for names in them; the human's shows a
          // line of the few it returns, read then (`textOf`).
          body: opts.agents ? schema.updates.body : sql<null>`null`,
          progress: schema.updates.progress,
          decision: schema.updates.decision,
          decidedAt: schema.updates.decidedAt,
          tab: schema.updates.tab,
          createdAt: schema.updates.createdAt,
        })
        .from(schema.updates)
        .where(
          inArray(
            schema.updates.ticketId,
            tickets.map((t) => t.id),
          ),
        )
        .all()
    : []
  const textOf = (u: { id: number; body: string | null }) =>
    u.body ??
    db.select({ body: schema.updates.body }).from(schema.updates).where(eq(schema.updates.id, u.id)).get()
      ?.body ??
    ''
  const reviews = db
    .select({
      id: schema.reviewResults.id,
      prNumber: schema.reviewResults.prNumber,
      verdict: schema.reviewResults.verdict,
      author: schema.reviewResults.author,
    })
    .from(schema.reviewResults)
    .where(eq(schema.reviewResults.projectId, projectId))
    .all()

  // owners: whose subject it is (a ticket's assignee and opener, a post's author). A PR's own ticket is
  // its PR's author's.
  const authors = new Map(
    db
      .select({ id: schema.prs.id, author: schema.prs.author })
      .from(schema.prs)
      .where(eq(schema.prs.projectId, projectId))
      .all()
      .map((p) => [p.id, p.author]),
  )
  // A subject's title is built only when its thread is returned (in `entry` below): a title parses the
  // post's body, and a project has thousands of posts, most of them in no returned thread.
  type Subject = { ticketId: number | null; title: () => string; owners: string[] }
  const subjects = new Map<string, Subject>()
  for (const t of tickets)
    subjects.set(`ticket:${t.id}`, {
      ticketId: t.id,
      title: () => t.title,
      owners: t.prId === null ? [t.assignee, t.createdBy] : [authors.get(t.prId) ?? ''],
    })
  for (const u of updates)
    subjects.set(`update:${u.id}`, {
      ticketId: u.ticketId,
      title: () =>
        `post on #${u.ticketId} ${escapeMarkdown(ticketById.get(u.ticketId)?.title ?? '')}: ${gist(textOf(u), 60)}`,
      owners: [u.author],
    })
  for (const r of reviews)
    subjects.set(`review:${r.id}`, {
      ticketId: null,
      title: () => `review of PR #${r.prNumber} (${r.verdict})`,
      owners: [r.author],
    })

  const parents = { update: updates.map((u) => u.id), review: reviews.map((r) => r.id) }
  const comments = (['update', 'review'] as const).flatMap((type) => {
    const parentIds = parents[type]
    return parentIds.length
      ? db
          .select()
          .from(schema.comments)
          .where(
            and(
              eq(schema.comments.parentType, type),
              // Every post of the project: one parameter for them all, not thousands.
              sql`${schema.comments.parentId} in (select value from json_each(${JSON.stringify(parentIds)}))`,
            ),
          )
          .orderBy(asc(schema.comments.createdAt), asc(schema.comments.id))
          .all()
      : []
  })
  type Said = Pick<schema.Comment, 'id' | 'parentType' | 'parentId' | 'author' | 'createdAt'> & {
    body: string | null
  }
  const threads = new Map<string, Said[]>()
  // A ticket's conversation is its posts, in order; a post's, PR's or review's is its comments.
  const posts = opts.discussion ? updates.filter((u) => !u.progress) : updates
  // A decision card is the human's to answer: its answer is not a comment. A decided one is left out of the posts
  // below; an open one is the decision itself, so a feed ending on it is no thread for the human.
  const decisions = new Map(updates.filter((u) => u.decision).map((u) => [u.id, !!u.decidedAt]))
  // A post by someone else that one of the listed names replied under is answered: the replies carry on as their own
  // threads. A listed name's own post is not: its reply is the name's word on its own thread, and the thread goes by it.
  const postAuthor = new Map(updates.map((u) => [u.id, u.author]))
  const answeredHere = new Set(
    comments
      .filter((c) => c.parentType === 'update' && isMe(c.author) && !isMe(postAuthor.get(c.parentId) ?? ''))
      .map((c) => c.parentId),
  )
  for (const u of [...posts].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)) {
    const key = `ticket:${u.ticketId}`
    const said: Said = {
      id: u.id,
      parentType: 'ticket',
      parentId: u.ticketId,
      author: u.author,
      body: u.body,
      createdAt: u.createdAt,
    }
    threads.set(key, [...(threads.get(key) ?? []), said])
  }
  for (const c of comments) {
    const key = `${c.parentType}:${c.parentId}`
    threads.set(key, [...(threads.get(key) ?? []), c])
  }

  const agents = listAgents(projectId)
  const postTab = new Map(updates.map((u) => [u.id, u.tab]))
  const out = []
  for (const [key, all] of threads) {
    // The board's notes under a post (a run it started under a card) are no word of anyone waiting for the human: the
    // thread goes by the last word of a person or an agent. Its own posts are kept: a notice of the board is a post.
    const list = all.filter((c) => c.parentType === 'ticket' || c.author !== BOARD_NAME)
    if (!list.length) continue
    // The posts still open: not one a listed name answered, and for the human not a decided card. The thread goes by the
    // last of them, so an earlier question still waiting is not hidden by a later one that was answered.
    const open = list.filter(
      (c) =>
        !(
          c.parentType === 'ticket' &&
          (answeredHere.has(c.id) || (opts.discussion && decisions.get(c.id) === true))
        ),
    )
    if (!open.length) continue
    const subject = subjects.get(key)!
    const last = open[open.length - 1]!
    const entry = (who: (name: string) => boolean, as: string | null) => ({
      parentType: last.parentType,
      parentId: last.parentId,
      ticketId: subject.ticketId,
      title: subject.title(),
      // The tab of the ticket's feed it is in: the last post's, or the post a reply is under; null off a ticket.
      tab:
        last.parentType === 'ticket'
          ? (postTab.get(last.id) ?? null)
          : last.parentType === 'update'
            ? (postTab.get(last.parentId) ?? null)
            : null,
      // Set when the thread waits on one of the project's agents: answer with comment as: <that name>.
      as,
      waiting: open.length - 1 - open.map((c) => who(c.author)).lastIndexOf(true),
      // The last line is parsed only when it is read: check_inbox returns no text, and its first poll returns every thread.
      last: {
        id: last.id,
        author: last.author,
        get text() {
          return gist(textOf(last))
        },
        createdAt: last.createdAt,
      },
    })
    const wanted = () => !opts.pick || opts.pick(last, subject.ticketId)
    // An open decision card ends the feed for the human: the card itself is the thread, as it is in Needs you.
    if (opts.discussion && last.parentType === 'ticket' && decisions.has(last.id)) continue
    const spoke = list.some((c) => isMe(c.author))
    // The human's read asks nothing of the names in it: a post's text is then not read at all.
    const named = opts.agents ? mentions(textOf(last)) : []
    const lower = (s: string) => s.toLowerCase()
    // A project agent the last word names, other than the connected one and the one who wrote it, is asked whoever
    // the post is by: a mention wins over an agent that only spoke there or owns the post. A last word that names
    // the connected agent too is asked of it, so the mention does not hand the thread away from it.
    const addressedToMe = me.some((name) => named.includes(lower(name)))
    const mentioned =
      opts.agents && !addressedToMe
        ? agents.find(
            (a) => named.includes(lower(a.name)) && !isMe(a.name) && lower(last.author) !== lower(a.name),
          )
        : undefined
    if (!isMe(last.author) && (spoke || subject.owners.some(isMe)) && !mentioned) {
      if (wanted()) out.push(entry(isMe, null))
      continue
    }
    if (!opts.agents) continue
    // Else it may wait on one of the project's agents: mentioned last, or it spoke there, or it is its subject.
    const agent =
      mentioned ??
      agents.find((a) => {
        const n = lower(a.name)
        if (lower(last.author) === n) return false
        return (
          named.includes(n) ||
          list.some((c) => lower(c.author) === n) ||
          subject.owners.some((o) => lower(o) === n)
        )
      })
    if (agent && wanted()) out.push(entry((name) => name === agent.name, agent.name))
  }
  return out.sort((a, b) => b.last.createdAt.localeCompare(a.last.createdAt))
}

/**
 * The threads waiting on `actor`, from a cursor the caller keeps: with `since` (an ISO time), only the
 * ones whose last word, by someone else, came after it. `cursor` is the newest last word seen, or
 * `since` when nothing new came (null until there is one): pass it as `since` next time. Read-only;
 * nothing is stored per caller.
 */
export function myThreads(projectId: number, actor: string, since?: string | null) {
  const from = since ? sinceTime(since) : null
  // The PR queue's threads are left out while the layout hides that page: a PR's own ticket's, and a
  // PR review's (its review result, no ticket).
  const prQueueHidden = !moduleOn(projectId, 'nav.prs')
  const prTicketIds = prQueueHidden
    ? new Set(
        db
          .select({ id: schema.tickets.id })
          .from(schema.tickets)
          .where(and(eq(schema.tickets.projectId, projectId), isNotNull(schema.tickets.prId)))
          .all()
          .map((t) => t.id),
      )
    : new Set<number>()
  // A thread held back while the queue is hidden is not returned, so the cursor must not pass it: once the
  // queue is shown again, a poll from the cursor has to find it. The cursor is the newest returned thread
  // older than the oldest held one (or `since` when there is none). The pick sees each thread the read would
  // return, before it is built: a thread older than the cursor is left out, and a held one only counted here.
  let heldAt = Infinity
  const threads = listOpenThreads(projectId, actor, (last, ticketId) => {
    if (from !== null && Date.parse(last.createdAt) <= from) return false
    if (prQueueHidden && (last.parentType === 'review' || (ticketId !== null && prTicketIds.has(ticketId)))) {
      heldAt = Math.min(heldAt, Date.parse(last.createdAt))
      return false
    }
    return true
  })
  const cursorThread = threads.find((t) => Date.parse(t.last.createdAt) < heldAt)
  const cursor = cursorThread?.last.createdAt ?? (from === null ? null : new Date(from).toISOString())
  return { cursor, threads }
}

function sinceTime(since: string) {
  const t = Date.parse(since)
  if (Number.isNaN(t)) throw new HttpError(400, `since must be an ISO time, not "${since}"`)
  return t
}

/** The cheap poll for new comments: what myThreads finds, without bodies. */
export function checkInbox(projectId: number, actor: string, since?: string | null) {
  const { cursor, threads } = myThreads(projectId, actor, since)
  return {
    count: threads.length,
    cursor,
    // The project's report, while the board is reminding about it: write it with the human's go-ahead.
    reportDue: reportDueFor(projectId),
    threads: threads.map((t) => ({
      ticketId: t.ticketId,
      title: t.title,
      parentType: t.parentType,
      parentId: t.parentId,
      as: t.as,
      lastAuthor: t.last.author,
      lastAt: t.last.createdAt,
    })),
  }
}

export function addComment(
  input: {
    parentType: schema.CommentParent
    parentId: number
    replyTo?: number | null
    body: string
    attachmentIds?: number[]
    /** One of the project's agents, answering through the connected agent `actor`. */
    as?: string
    /** On a ticket without replyTo, the tab of the feed the post goes to (tabOf when left out). */
    tab?: FeedTab
  },
  actor: string,
): schema.Comment | schema.Update {
  assertThreadParent(input.parentType)
  // On a ticket, a comment is a post (not progress); with replyTo, a reply under that post, in its tab.
  if (input.parentType === 'ticket') {
    if (!input.replyTo)
      return postUpdate(input.parentId, input.body, input.attachmentIds ?? [], actor, {
        as: input.as,
        progress: false,
        tab: input.tab,
      })
    const post = getPost(input.replyTo)
    if (post.ticketId !== input.parentId)
      throw new HttpError(400, `post ${input.replyTo} is not on ticket ${input.parentId}`)
    return addComment({ ...input, parentType: 'update', parentId: post.id, replyTo: null }, actor)
  }
  const projectId = commentProject(input.parentType, input.parentId)
  // A reply nests under a comment of the same thread: one elsewhere would be stored where no thread shows it.
  if (input.replyTo) {
    const to = db.select().from(schema.comments).where(eq(schema.comments.id, input.replyTo)).get()
    if (!to || to.parentType !== input.parentType || to.parentId !== input.parentId)
      throw new HttpError(
        400,
        `comment ${input.replyTo} is not in this thread (${input.parentType} ${input.parentId})`,
      )
  }
  const { author, via } = signer(projectId, actor, input.as)
  // A file that is not there or already attached is refused before anything is written, and the reply
  // and its files land together: a refused file never leaves a reply behind (as postUpdate does).
  assertUnattached(input.attachmentIds ?? [])
  const row = db.transaction(() => {
    const inserted = db
      .insert(schema.comments)
      .values({
        parentType: input.parentType,
        parentId: input.parentId,
        replyTo: input.replyTo ?? null,
        author,
        via,
        body: input.body,
      })
      .returning()
      .get()
    attachTo(input.attachmentIds ?? [], { commentId: inserted.id })
    return inserted
  })
  logActivity({
    projectId,
    actor: author,
    kind: 'comment',
    text: `commented on ${input.parentType} #${input.parentId}${via ? ` (via ${escapeMarkdown(via)})` : ''}: ${gist(input.body)}`,
    refType: input.parentType,
    refId: input.parentId,
  })
  return row
}

/** Files go with the ticket's instructions, alongside what is written there. */
export function attachToTicket(ticketId: number, attachmentIds: number[], actor: string) {
  const ticket = getTicket(ticketId)
  attachTo(attachmentIds, { ticketId })
  touch(ticketId)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'ticket',
    text: `attached ${attachmentIds.length} file${attachmentIds.length === 1 ? '' : 's'} to #${ticketId} ${escapeMarkdown(ticket.title)}`,
    refType: 'ticket',
    refId: ticketId,
  })
  return getTicketFull(ticketId).attachments
}

export async function removeTicketFile(ticketId: number, attachmentId: number, actor: string) {
  const ticket = getTicket(ticketId)
  const a = db.select().from(schema.attachments).where(eq(schema.attachments.id, attachmentId)).get()
  if (!a || a.ticketId !== ticketId) throw notFound('file on this ticket')
  await removeFilesOf([a])
  db.delete(schema.attachments).where(eq(schema.attachments.id, attachmentId)).run()
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'ticket',
    text: `removed ${escapeMarkdown(a.name)} from #${ticketId} ${escapeMarkdown(ticket.title)}`,
    refType: 'ticket',
    refId: ticketId,
  })
}

const REVIEW_ROUND_PHASE = /^(spec|env|verify|hunt(-[\w-]+)?|refute|merge|reviewer|intent)$/

const REVIEW_CARD_WARNING =
  'A review span has not ended on this ticket. Review, its fix passes and the intent check never post a decision card: if this card came from one of them, it is out of place (only the spec step and the build ask). It was created as asked and blocks the ticket unless block is false.'

/**
 * A decision only the human should make, as a post on the ticket: `body` is the question, `options` the
 * answers to pick from (one may be recommended). With `block` (the default) the ticket moves to the
 * project's blocked stage until it is decided; `block: false` leaves it where it is. A card posted while
 * a review-round span of the ticket is unended is still created as asked, but carries a `warning`: review
 * never asks, so it is out of place. A review-round span is a span of phase `review`, or one with a
 * round whose phase is a review round's phase; a build span with a round is not one.
 */
export function askDecision(ticketId: number, input: DecisionInput, actor: string) {
  // Read before the card moves the ticket to blocked. A review span the agent has not ended still counts
  // whether the timeline reads it as open or closed it at the last signal (its lease ran out, or the
  // ticket left its active stage, as a blocking card does): an unended review is still a review.
  const reviewOpen = ticketTimeline(ticketId).timeline.spans.some(
    (s) =>
      (s.open || s.autoClosed === true) &&
      (s.phase.toLowerCase() === 'review' ||
        (s.round != null && REVIEW_ROUND_PHASE.test(s.phase.toLowerCase()))),
  )
  const row = postDecision(ticketId, input, actor)
  if (!reviewOpen) return row
  // The flag is also on the ticket's Main tab, where the human reads: a stray review card shows up there.
  postUpdate(ticketId, REVIEW_CARD_WARNING, [], actor, { progress: false, tab: 'main' })
  return { ...row, warning: REVIEW_CARD_WARNING }
}

type DecisionInput = {
  body: string
  options: schema.DecisionOption[]
  as?: string
  block?: boolean
  tab?: FeedTab
}

/**
 * askDecision, and an archive request's card: `archiveTickets` are the tickets its first option
 * archives, `did` the activity line (asked for a decision, by default).
 */
function postDecision(
  ticketId: number,
  input: DecisionInput,
  actor: string,
  extra: { archiveTickets?: number[]; did?: string } = {},
) {
  // An archived ticket is off the board: a card on it would never show in Needs you, and would move it to blocked.
  if (getTicket(ticketId).archivedAt) throw new HttpError(409, `ticket ${ticketId} is archived`)
  const options = input.options
    // A label is one line: its line breaks and blank lines become one space, so the reply that quotes it stays a paragraph.
    .map((o) => ({ ...o, label: o.label.replace(/\s+/g, ' ').trim(), detail: o.detail?.trim() || undefined }))
    .filter((o) => o.label)
  if (options.length < 2 || options.length > 5) throw new HttpError(400, 'give 2 to 5 options')
  if (options.filter((o) => o.recommended).length > 1)
    throw new HttpError(400, 'recommend at most one option')
  const post = postUpdate(ticketId, input.body, [], actor, {
    as: input.as,
    progress: false,
    decision: true,
    tab: input.tab,
  })
  const row = db
    .update(schema.updates)
    .set({
      decision: options,
      archiveTickets: extra.archiveTickets ?? null,
    })
    .where(eq(schema.updates.id, post.id))
    .returning()
    .get()!
  // An agent's card saves the session its run is in now, while the CLI's record holds the question (resume.ts).
  // A human's card has no agent run that asked it, so nothing is saved for it.
  if (!row.archiveTickets && !row.repoRequest && !isHumanName(post.author)) captureSession(ticketId, row)
  const ticket = getTicket(ticketId)
  const stages = listStages(ticket.projectId)
  const blocked = firstOfKind(stages, 'blocked')
  if ((input.block ?? true) && blocked && ticket.status !== blocked.key) {
    db.update(schema.tickets)
      .set({
        status: blocked.key,
        ...movePatch(stages, ticket.status, blocked.key, ticket.startedAt),
        ...approvalPatch(stages, ticket.status, blocked.key, 'board'),
      })
      .where(eq(schema.tickets.id, ticketId))
      .run()
    noteStageMove(ticketId, ticket.status, blocked.key, BOARD_MOVE)
  }
  logActivity({
    projectId: ticket.projectId,
    actor: post.author,
    kind: 'ticket',
    text:
      extra.did ??
      `asked for a decision on #${ticketId} ${escapeMarkdown(ticket.title)}: ${gist(input.body, 80)}`,
    refType: 'ticket',
    refId: ticketId,
  })
  return row
}

/**
 * The human's answer to a decision: the option picked, and an optional note. It is posted as a reply
 * under the decision too, so the agent that asked finds it in its threads. A blocked ticket goes back
 * to the project's work stage (`workStage`) once no decision on it is left open, except a PR's ticket, which
 * goes to the stage its PR's status gives. Deciding again changes the answer, and drops a relayed one:
 * the card then shows only the human's own decision.
 */
export function decide(
  postId: number,
  option: number,
  note: string,
  actor: string,
  opts: { origin?: string | null } = {},
) {
  const post = getPost(postId)
  if (!post.decision) throw new HttpError(400, `post ${postId} is not a decision`)
  const picked = post.decision[option]
  if (!picked) throw new HttpError(400, `no option ${option}; there are ${post.decision.length}`)
  const changed = post.decidedAt !== null
  const at = new Date().toISOString()
  const row = db
    .update(schema.updates)
    .set({
      decidedOption: option,
      decidedBy: actor,
      decidedAt: at,
      // A change keeps the first answer's time: the wait on the human ended then, and the agent went on.
      firstDecidedAt: post.firstDecidedAt ?? post.decidedAt ?? at,
      relayedBy: '',
      relayedText: '',
    })
    .where(eq(schema.updates.id, postId))
    .returning()
    .get()!
  // An archive request answered Archive archives, every time it is: also when the answer changes to it,
  // and again on a card already answered Archive (a ticket restored since goes back to the archive).
  // Changing it to Keep restores nothing (the human restores from the Archived tab).
  const archive = row.archiveTickets && option === 0 ? archiveRequested(row, actor) : null
  // A repo request's card (one an agent posted before it added repos itself) answered Add adds the repo, every time it is (`opts.origin`: answerOrigin).
  const repo = row.repoRequest && option === 0 ? repoRequested(row, actor, opts.origin) : null
  const words = `${changed ? 'Changed the decision to' : 'Decided'}: **${escapeMarkdown(picked.label)}**${note.trim() ? `\n\n${note.trim()}` : ''}${archiveWords(archive)}${repoWords(repo)}`
  settleDecision(row, actor, words, `decided "${escapeMarkdown(picked.label)}"`)
  // The agent that asked has ended its turn: the board continues the work (resume.ts).
  resumeAfterAnswer(row, words, changed)
  // An agent waiting for this answer (wait_for_answer) gets it now: the resume above saw it registered.
  answerLanded(row.ticketId, row.id)
  return { ...row, archive, repo }
}

/**
 * The orchestrator's record of the human's answer to a decision, given in the chat: the card is decided
 * with the human's pick, `relayedBy` the connected agent `actor` and `relayedText` the words as the
 * human gave them. The board cannot see the chat, so it trusts the connected agent's account of it. The
 * relay is refused to a human, to any call with `as` (one of the project's agents), and to a card
 * already decided, and to a sub-identity (`delegated`: a worker that said who it is). A delegated
 * subagent that calls with the orchestrator's token and names no sub-identity looks the same as the
 * orchestrator here: only the instructions keep it from relaying. The check and the
 * write are one statement, so two relays cannot both land.
 */
export function relayDecision(
  postId: number,
  input: { option: number; words: string; as?: string },
  actor: string,
  opts: { agent: boolean; delegated?: boolean; origin?: string | null },
) {
  if (!opts.agent)
    throw new HttpError(403, 'only a connected agent relays a decision: the human answers the card')
  // A sub-identity (X-Agent-Name, agentName) is a delegated worker, never the session with the human.
  if (opts.delegated) throw new HttpError(403, 'only the session that talks to the human relays an answer')
  if (input.as !== undefined)
    throw new HttpError(403, "a decision is relayed by the orchestrator, not as one of the project's agents")
  const words = input.words.trim()
  if (!words || words.length > 5_000)
    throw new HttpError(400, "give the human's answer as they gave it: 1 to 5000 characters")
  const post = getPost(postId)
  if (!post.decision) throw new HttpError(400, `post ${postId} is not a decision`)
  const picked = post.decision[input.option]
  if (!picked) throw new HttpError(400, `no option ${input.option}; there are ${post.decision.length}`)
  const alreadyDecided = `decision ${postId} is already decided; the human changes it on the card`
  if (post.decidedAt !== null) throw new HttpError(409, alreadyDecided, 'decided')
  const at = new Date().toISOString()
  const row = db
    .update(schema.updates)
    .set({
      decidedOption: input.option,
      decidedBy: '',
      decidedAt: at,
      firstDecidedAt: at,
      relayedBy: actor,
      relayedText: words,
      // The session that asked has it: an edit of this answer starts no second agent (resume.ts).
      answerDelivered: 'chat',
    })
    .where(and(eq(schema.updates.id, postId), isNull(schema.updates.decidedAt)))
    .returning()
    .get()
  // Nothing matched: another answer landed between the read above and this write.
  if (!row) throw new HttpError(409, alreadyDecided, 'decided')
  // The archive is the human's, never the relaying agent's: it goes to the human the board last saw sign in.
  const archive =
    row.archiveTickets && input.option === 0 ? archiveRequested(row, lastHuman() ?? 'human', actor) : null
  // So is a requested repo.
  const repo =
    row.repoRequest && input.option === 0
      ? repoRequested(row, lastHuman() ?? 'human', opts.origin, actor)
      : null
  settleDecision(
    row,
    actor,
    `Decided in chat: **${escapeMarkdown(picked.label)}**\n\n${words}${archiveWords(archive)}${repoWords(repo)}`,
    `relayed the decision "${escapeMarkdown(picked.label)}"`,
  )
  // The session that asked has the answer in chat: its saved session (resume.ts) no longer reads as stopped.
  settleCaptured(row.id, ANSWERED_CHAT, true)
  // A relayed answer is an answer: an agent waiting for it (wait_for_answer) gets it.
  answerLanded(row.ticketId, row.id)
  return { ...row, archive, repo }
}

/** The label a send-back reason reads as in a post: Defect, Misread or New ask. */
const SEND_BACK_REASON_LABEL: Record<SendBackReason, string> = {
  defect: 'Defect',
  misread: 'Misread',
  'new-ask': 'New ask',
}

/**
 * The orchestrator's record of the human's send-back given in the chat: the ticket is moved from a
 * review or approved stage back to an active or open one (the project's work stage unless `status`
 * names another), the send-back is recorded as the human's with the reason and the human's words, and
 * a post on the ticket quotes the words. The board cannot see the chat, so it trusts the connected
 * agent's account of it: refused to a human, to a sub-identity (`delegated`: a worker that said who it
 * is), and to any call with `as` (one of the project's agents). The stage move is the orchestrator's
 * (`how: agent`), the send-back itself is the human's.
 */
export function relaySendBack(
  ticketId: number,
  input: { status?: string; reason: SendBackReason; words: string; as?: string },
  actor: string,
  opts: { agent: boolean; delegated?: boolean },
) {
  if (!opts.agent)
    throw new HttpError(
      403,
      'only a connected agent relays a send-back: the human moves the ticket on the board',
    )
  if (opts.delegated) throw new HttpError(403, 'only the session that talks to the human relays a send-back')
  if (input.as !== undefined)
    throw new HttpError(403, "a send-back is relayed by the orchestrator, not as one of the project's agents")
  const words = input.words.trim()
  if (!words || words.length > 5_000)
    throw new HttpError(400, "give the human's words as they gave them: 1 to 5000 characters")
  const t = getTicket(ticketId)
  const stages = listStages(t.projectId)
  const was = kindOf(stages, t.status)
  if (was !== 'review' && was !== 'approved')
    throw new HttpError(
      400,
      `ticket ${ticketId} is not in a review or approved stage: only a send-back from review is relayed`,
    )
  const target = input.status
    ? resolveStage(stages, input.status, projectWorkStage(t.projectId, stages))
    : projectWorkStage(t.projectId, stages)
  if (!target || target.key === t.status || !isSendBack(stages, t.status, target.key))
    throw new HttpError(
      400,
      `give the active or open stage the ticket goes back to${target ? ` (${target.name} is not one)` : ''}`,
    )
  const byHuman = lastHuman() ?? 'human'
  updateTicket(ticketId, { status: target.key }, actor, {
    agent: true,
    sendBackReason: input.reason,
    relayedBack: { byHuman, relayedBy: actor, relayedText: words },
  })
  const back = sendBacksOf(ticketId).at(-1)!
  logActivity({
    projectId: t.projectId,
    actor,
    kind: 'ticket',
    text: `relayed the human's send-back of #${ticketId} ${escapeMarkdown(t.title)}: ${escapeMarkdown(input.reason)}`,
    refType: 'ticket',
    refId: ticketId,
  })
  addComment(
    {
      parentType: 'ticket',
      parentId: ticketId,
      body: `Relayed send-back from chat: **${SEND_BACK_REASON_LABEL[input.reason]}**\n\n${words}`,
    },
    actor,
  )
  return back
}

/**
 * What answering a decision does once its row is set, for the human's answer and a relayed one alike:
 * the reply under the card (`reply`, by `actor`), a blocked ticket back to the project's first active
 * stage once no decision on it is left open, the touch, and the activity line (`did` is what was done,
 * with the option's label).
 */
function settleDecision(post: { id: number; ticketId: number }, actor: string, reply: string, did: string) {
  addComment({ parentType: 'update', parentId: post.id, body: reply }, actor)
  const ticket = getTicket(post.ticketId)
  backFromBlocked(ticket)
  touch(ticket.id)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'ticket',
    text: `${did} on #${ticket.id} ${escapeMarkdown(ticket.title)}`,
    refType: 'ticket',
    refId: ticket.id,
  })
}

/**
 * A blocked ticket goes back to where its work starts once no decision on it is left open: answering the
 * last card and deleting the last open one both come here.
 */
function backFromBlocked(ticket: ReturnType<typeof getTicket>) {
  const stages = listStages(ticket.projectId)
  const stillOpen = db
    .select({ id: schema.updates.id })
    .from(schema.updates)
    .where(
      and(
        eq(schema.updates.ticketId, ticket.id),
        isNotNull(schema.updates.decision),
        isNull(schema.updates.decidedAt),
      ),
    )
    .get()
  if (!stillOpen && kindOf(stages, ticket.status) === 'blocked') {
    // A PR's ticket goes to the stage its PR's status gives. Otherwise (any other ticket, or the PR's stage or
    // row missing), to where the project's work starts (the first active stage unless it chose one).
    const pr = ticket.prId
      ? db.select().from(schema.prs).where(eq(schema.prs.id, ticket.prId)).get()
      : undefined
    const back = (pr && prTicketStage(stages, prStatus(pr))) ?? projectWorkStage(ticket.projectId, stages)
    if (back && back.key !== ticket.status) {
      db.update(schema.tickets)
        .set({ status: back.key, ...movePatch(stages, ticket.status, back.key, ticket.startedAt) })
        .where(eq(schema.tickets.id, ticket.id))
        .run()
      noteStageMove(ticket.id, ticket.status, back.key, BOARD_MOVE)
    }
  }
}

export function getPost(id: number) {
  const p = db.select().from(schema.updates).where(eq(schema.updates.id, id)).get()
  if (!p) throw notFound('post')
  return p
}

function getComment(id: number) {
  const c = db.select().from(schema.comments).where(eq(schema.comments.id, id)).get()
  if (!c) throw notFound('comment')
  return c
}

/**
 * Its author changes a post or reply (a connected agent also what it posted as one of the project's
 * agents, via it); the human changes anything.
 */
function mayChange(row: { author: string; via: string }, actor: string, human: boolean) {
  if (human || row.author === actor || row.via === actor) return
  throw new HttpError(403, `only ${row.author} or the human can change this`)
}

/** A summary's versions are its history: a new version is written (setSummary), never an edit. */
function keepSummary(post: Post) {
  if (post.summary)
    throw new HttpError(
      409,
      'a version of the summary is kept as it was written: write a new version (set_ticket_summary) instead',
    )
}

/** Its body, whether it is progress, and the tab of the feed it shows in (`tab`: only moved this way). */
export function editPost(
  id: number,
  patch: { body?: string; progress?: boolean; tab?: FeedTab },
  actor: string,
  opts: { human?: boolean } = {},
) {
  const before = getPost(id)
  mayChange(before, actor, opts.human ?? false)
  if (patch.body === undefined && patch.progress === undefined && patch.tab === undefined)
    throw new HttpError(400, 'give the new body, progress or tab')
  if (patch.body !== undefined || patch.progress !== undefined) keepSummary(before)
  // An archive request's card shows the tickets its Archive archives (archiveTickets): its words stay as
  // they were posted, so the card can never name other tickets than the ones it archives.
  if (patch.body !== undefined && before.archiveTickets)
    throw new HttpError(
      409,
      "an archive request's card names the tickets it archives and is not edited: ask again with request_archive instead",
    )
  // So does a repo request's card, with the repo its Add adds.
  if (patch.body !== undefined && before.repoRequest)
    throw new HttpError(
      409,
      "a repo request's card names the repo it adds and is not edited: add the repo with add_repo instead",
    )
  const edited = patch.body !== undefined && patch.body !== before.body
  const row = db
    .update(schema.updates)
    .set({ ...patch, ...(edited ? { editedAt: new Date().toISOString() } : {}) })
    .where(eq(schema.updates.id, id))
    .returning()
    .get()!
  const ticket = getTicket(row.ticketId)
  const mark =
    (patch.progress === undefined || patch.progress === before.progress
      ? ''
      : patch.progress
        ? ' (marked as progress)'
        : ' (no longer progress)') +
    (patch.tab === undefined || patch.tab === before.tab
      ? ''
      : ` (moved to ${patch.tab === 'main' ? 'Main' : 'Agents'})`)
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'update',
    text: `edited a post on #${ticket.id} ${escapeMarkdown(ticket.title)}${mark}`,
    refType: 'ticket',
    refId: ticket.id,
  })
  return row
}

/** The stored files of the uploads these rows hold: removed before the rows are, see `removeFilesOf`. */
async function removeFiles(held: SQL | undefined) {
  await removeFilesOf(
    db.select({ storedAs: schema.attachments.storedAs }).from(schema.attachments).where(held).all(),
  )
}

/** Its replies and files go with it. */
export async function deletePost(id: number, actor: string, opts: { human?: boolean } = {}) {
  const post = getPost(id)
  mayChange(post, actor, opts.human ?? false)
  keepSummary(post)
  await removeFiles(
    or(
      eq(schema.attachments.updateId, id),
      inArray(
        schema.attachments.commentId,
        db
          .select({ id: schema.comments.id })
          .from(schema.comments)
          .where(and(eq(schema.comments.parentType, 'update'), eq(schema.comments.parentId, id))),
      ),
    ),
  )
  db.delete(schema.comments)
    .where(and(eq(schema.comments.parentType, 'update'), eq(schema.comments.parentId, id)))
    .run()
  db.delete(schema.updates).where(eq(schema.updates.id, id)).run()
  const ticket = getTicket(post.ticketId)
  // An open decision card withdrawn: its waits end, and a blocked ticket with no decision left goes back to work.
  if (post.decision && post.decidedAt === null) {
    cardRemoved(ticket.id, post.id)
    backFromBlocked(ticket)
  }
  logActivity({
    projectId: ticket.projectId,
    actor,
    kind: 'update',
    text: `deleted a post by ${escapeMarkdown(post.author)} on #${ticket.id} ${escapeMarkdown(ticket.title)}: ${gist(post.body, 60)}`,
    refType: 'ticket',
    refId: ticket.id,
  })
}

export function editComment(id: number, body: string, actor: string, opts: { human?: boolean } = {}) {
  const before = getComment(id)
  // Checked before the write: a comment on a thread that no longer exists is not changed.
  const projectId = commentProject(before.parentType, before.parentId)
  mayChange(before, actor, opts.human ?? false)
  const row = db
    .update(schema.comments)
    .set({ body, ...(body !== before.body ? { editedAt: new Date().toISOString() } : {}) })
    .where(eq(schema.comments.id, id))
    .returning()
    .get()!
  logActivity({
    projectId,
    actor,
    kind: 'comment',
    text: `edited a reply on ${row.parentType} #${row.parentId}`,
    refType: row.parentType,
    refId: row.parentId,
  })
  return row
}

/** Replies nested under it go with it, and their files. */
export async function deleteComment(id: number, actor: string, opts: { human?: boolean } = {}) {
  const c = getComment(id)
  // Checked before the delete: a comment on a thread that no longer exists is not removed.
  const projectId = commentProject(c.parentType, c.parentId)
  mayChange(c, actor, opts.human ?? false)
  // The replies nested under it at any depth go too, and their files: one left pointing at a reply that is gone is
  // shown nowhere. The files go first (a store that refuses keeps the rows), and the store is awaited, so a reply that
  // comes in meanwhile, under any of them, is found by the next round: each round takes the replies under all that go,
  // and the round that finds none is followed by the delete with no await between them.
  const gone: number[] = []
  let round = [id]
  while (round.length) {
    gone.push(...round)
    await removeFiles(inArray(schema.attachments.commentId, round))
    round = db
      .select({ id: schema.comments.id })
      .from(schema.comments)
      .where(and(inArray(schema.comments.replyTo, gone), notInArray(schema.comments.id, gone)))
      .all()
      .map((r) => r.id)
  }
  db.delete(schema.comments).where(inArray(schema.comments.id, gone)).run()
  logActivity({
    projectId,
    actor,
    kind: 'comment',
    text: `deleted a reply by ${escapeMarkdown(c.author)} on ${c.parentType} #${c.parentId}: ${gist(c.body, 60)}`,
    refType: c.parentType,
    refId: c.parentId,
  })
}

function commentProject(parentType: schema.CommentParent, parentId: number): number {
  switch (parentType) {
    case 'ticket':
      return getTicket(parentId).projectId
    case 'update': {
      const u = db.select().from(schema.updates).where(eq(schema.updates.id, parentId)).get()
      if (!u) throw notFound('update')
      return getTicket(u.ticketId).projectId
    }
    case 'review': {
      const r = db.select().from(schema.reviewResults).where(eq(schema.reviewResults.id, parentId)).get()
      if (!r) throw notFound('review result')
      return r.projectId
    }
    default:
      throw new HttpError(400, 'unknown parent type')
  }
}
