import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'

import { db, schema } from '#/db'
import { DEFAULT_STAGES, STAGE_KINDS, type StageColor, type StageKind } from '#/lib/constants'
import { logActivity } from './activity'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { nextTicketStage } from '#/lib/stages'
import { HttpError, notFound } from './http'
import { byProject, idsIn } from './scope'
import { noteStageMove } from './workTimeline'

export type Stage = schema.Stage

/** Asked for by agents with the old fixed names; they mean open and active (`resolveStage`). */
const KIND_ALIASES: Record<string, StageKind> = { todo: 'open', in_progress: 'active' }

/** A project's stages in board order. A project that has none yet gets the defaults. */
export function listStages(projectId: number): Stage[] {
  const read = () =>
    db
      .select()
      .from(schema.stages)
      .where(eq(schema.stages.projectId, projectId))
      .orderBy(asc(schema.stages.position), asc(schema.stages.id))
      .all()
  const rows = read()
  if (rows.length) return rows
  db.insert(schema.stages)
    .values(DEFAULT_STAGES.map((s, position) => ({ ...s, projectId, position })))
    .onConflictDoNothing()
    .run()
  return read()
}

/** `listStages` of several projects, in one read. */
export function stagesOfProjects(projectIds: readonly number[]): Map<number, Stage[]> {
  const of = byProject(
    db
      .select()
      .from(schema.stages)
      .where(idsIn(schema.stages.projectId, projectIds))
      .orderBy(asc(schema.stages.position), asc(schema.stages.id))
      .all(),
  )
  // One read for the first time has none yet: it gets the defaults.
  return new Map(projectIds.map((id) => [id, of(id).length ? of(id) : listStages(id)]))
}

export const firstOfKind = (stages: Stage[], kind: StageKind) => stages.find((s) => s.kind === kind)

/**
 * The last stage of a kind. A status given as a kind means the first stage of it ("done" is the first
 * done stage, Release in a project that has one before Done); where the board itself finishes work for
 * good (an approval that closes a ticket, a merged PR) it lands in the last.
 */
export const lastOfKind = (stages: Stage[], kind: StageKind) =>
  [...stages].reverse().find((s) => s.kind === kind)

/** The stage a ticket is in; a key no stage has any more reads as the first stage. */
export const stageOf = (stages: Stage[], key: string) => stages.find((s) => s.key === key) ?? stages[0]!

export const kindOf = (stages: Stage[], key: string): StageKind => stageOf(stages, key).kind

/**
 * Where a new ticket starts: the last open stage (the one just before work starts, To do rather than
 * Backlog), else the first stage.
 */
export const startStage = (stages: Stage[]) => nextTicketStage(stages)!

/**
 * Where work starts: the active stage the project chose (`projects.workStage`), else, when it chose
 * none or that stage is gone or no longer active, the first active stage. Claiming a ticket, a status
 * given as `in_progress` or `active`, and the way back from blocked go there.
 */
export function workStage(stages: Stage[], chosen: string | null | undefined): Stage | undefined {
  const pick = chosen ? stages.find((s) => s.key === chosen && s.kind === 'active') : undefined
  return pick ?? firstOfKind(stages, 'active')
}

/** The project's chosen work stage key, as stored (null when it chose none). */
export const chosenWorkStage = (projectId: number): string | null =>
  db
    .select({ workStage: schema.projects.workStage })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .get()?.workStage ?? null

/** Where the project's work starts, from its stages as read. */
export const projectWorkStage = (projectId: number, stages: Stage[]) =>
  workStage(stages, chosenWorkStage(projectId))

/** The kinds of stage a ticket is being worked in: in these a ticket carries over from day to day. */
export const WORKING_KINDS: readonly StageKind[] = ['active', 'blocked', 'review', 'approved']

export const isWorking = (stages: Stage[], key: string) => WORKING_KINDS.includes(kindOf(stages, key))

/**
 * The `startedAt` to write when a ticket moves from `from` (null: it is new) to `to`: now when it enters
 * work from any other kind of stage, or is in work without a start yet; nothing otherwise.
 */
export function startedPatch(
  stages: Stage[],
  from: string | null,
  to: string,
  startedAt: string | null = null,
): { startedAt?: string } {
  if (!isWorking(stages, to)) return {}
  return from === null || !isWorking(stages, from) || !startedAt
    ? { startedAt: new Date().toISOString() }
    : {}
}

/**
 * What to write when a ticket moves from `from` to `to`, besides the status: `startedPatch`, and when
 * the stage changes, the end of its place in the column it leaves: it arrives in the new one unplaced,
 * below the tickets placed there. Every write of a ticket's status goes through this.
 */
export function movePatch(
  stages: Stage[],
  from: string,
  to: string,
  startedAt: string | null,
): { startedAt?: string; rank?: null } {
  return { ...startedPatch(stages, from, to, startedAt), ...(from !== to ? { rank: null } : {}) }
}

/**
 * The approval fields a move writes, so they say whether the ticket has the human's go-ahead whatever
 * moved it. Into an approved-kind stage from any other (`from` null: created there): approved now, by
 * `by` (the human who moved it, or whose act made the board move it), and no longer disapproved. Out of an
 * approved or done stage to one of neither kind: the approval is taken back (it was for the work it
 * closed, or the go-ahead to merge). Approved to done, and a move between two approved-kind stages,
 * keep it. Out of a cancelled stage, the disapproval it was cancelled for is taken back. A ticket with no call of its own (`noCall`: a lane, whose stage is the call, or a PR's own
 * ticket, reviewed on the PR queue) is never given one. The verdict (`setVerdict`) writes its own.
 */
export function approvalPatch(
  stages: Stage[],
  from: string | null,
  to: string,
  by: string,
  opts: { noCall?: boolean } = {},
): {
  approvedAt?: string | null
  approvedBy?: string
  closedByApproval?: boolean
  disapprovedAt?: null
  disapprovedBy?: string
} {
  if (from === to) return {}
  const was = from === null ? null : kindOf(stages, from)
  const is = kindOf(stages, to)
  if (is === 'approved' && was !== 'approved')
    return opts.noCall
      ? {}
      : {
          approvedAt: new Date().toISOString(),
          approvedBy: by,
          closedByApproval: false,
          disapprovedAt: null,
          disapprovedBy: '',
        }
  if ((was === 'approved' || was === 'done') && is !== 'approved' && is !== 'done')
    return { approvedAt: null, approvedBy: '', closedByApproval: false }
  // Reopened from cancelled, the disapproval it was cancelled for is taken back with it.
  if (was === 'cancelled' && is !== 'cancelled') return { disapprovedAt: null, disapprovedBy: '' }
  return {}
}

/**
 * The stage an agent or the UI named: its key, else its name (any casing), else a kind: `open` (and
 * `todo`) is the start stage, `active` (and `in_progress`) the work stage (`work`, the first active
 * stage when not given), and any other kind the first stage of that kind.
 */
export function resolveStage(stages: Stage[], value: string, work?: Stage): Stage {
  const v = value.trim().toLowerCase()
  const kind = KIND_ALIASES[v] ?? (STAGE_KINDS.includes(v as StageKind) ? (v as StageKind) : null)
  const found =
    stages.find((s) => s.key === value) ??
    stages.find((s) => s.key === v || s.name.toLowerCase() === v) ??
    (kind === 'open'
      ? startStage(stages)
      : kind === 'active'
        ? (work ?? firstOfKind(stages, 'active'))
        : kind
          ? firstOfKind(stages, kind)
          : undefined)
  if (!found)
    throw new HttpError(
      400,
      `no stage "${value}"; this project's stages are ${stages.map((s) => s.key).join(', ')}`,
    )
  return found
}

/**
 * The stage keys a status filter means: each value is a key or name, or else a kind, which takes in
 * every stage of that kind. Values that match nothing match no ticket.
 */
export function matchStages(stages: Stage[], values: string[]): Set<string> {
  const out = new Set<string>()
  for (const value of values) {
    const v = value.trim().toLowerCase()
    // A stage's own key first, as a move does (resolveStage): a name that is another stage's key does not take it.
    const one =
      stages.find((s) => s.key === value) ?? stages.find((s) => s.key === v || s.name.toLowerCase() === v)
    if (one) {
      out.add(one.key)
      continue
    }
    const kind = KIND_ALIASES[v] ?? v
    for (const s of stages) if (s.kind === kind) out.add(s.key)
  }
  return out
}

/** `QA review` → `qa_review`, unique in the project (`qa_review_2`, …). */
function newKey(stages: Stage[], name: string) {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'stage'
  const taken = new Set(stages.map((s) => s.key))
  let key = base
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`
  return key
}

function getStage(projectId: number, id: number) {
  const s = db
    .select()
    .from(schema.stages)
    .where(and(eq(schema.stages.id, id), eq(schema.stages.projectId, projectId)))
    .get()
  if (!s) throw notFound('stage')
  return s
}

const log = (projectId: number, actor: string, text: string) =>
  logActivity({ projectId, actor, kind: 'project', text, refType: 'project', refId: projectId })

/**
 * Tickets per stage key, lanes included, a PR's own ticket left out unless `prTickets` (a stage's removal
 * counts them: it moves them too).
 */
export function stageCounts(projectId: number, opts: { prTickets?: boolean } = {}): Record<string, number> {
  const rows = db
    .select({ status: schema.tickets.status, n: count() })
    .from(schema.tickets)
    .where(
      and(eq(schema.tickets.projectId, projectId), opts.prTickets ? undefined : isNull(schema.tickets.prId)),
    )
    .groupBy(schema.tickets.status)
    .all()
  return Object.fromEntries(rows.map((r) => [r.status, r.n]))
}

export function createStage(
  projectId: number,
  input: { name: string; kind: StageKind; color?: StageColor },
  actor: string,
) {
  const stages = listStages(projectId)
  const row = db
    .insert(schema.stages)
    .values({
      projectId,
      key: newKey(stages, input.name),
      name: input.name.trim(),
      kind: input.kind,
      color: input.color ?? 'gray',
      position: (stages.at(-1)?.position ?? -1) + 1,
    })
    .returning()
    .get()
  log(projectId, actor, `added the stage ${escapeMarkdown(row.name)}`)
  return row
}

export function updateStage(
  projectId: number,
  id: number,
  patch: { name?: string; kind?: StageKind; color?: StageColor },
  actor: string,
) {
  const before = getStage(projectId, id)
  const row = db
    .update(schema.stages)
    .set({ ...patch, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}) })
    .where(eq(schema.stages.id, id))
    .returning()
    .get()!
  const changes: string[] = []
  if (row.name !== before.name) changes.push(`renamed to ${escapeMarkdown(row.name)}`)
  if (row.kind !== before.kind) changes.push(`kind ${before.kind} → ${row.kind}`)
  if (row.color !== before.color) changes.push(`color ${row.color}`)
  if (changes.length)
    log(projectId, actor, `updated the stage ${escapeMarkdown(before.name)} (${changes.join(', ')})`)
  return row
}

/** Put the project's stages in this order; `ids` must be all of them. */
export function reorderStages(projectId: number, ids: number[], actor: string) {
  const stages = listStages(projectId)
  const same = ids.length === stages.length && stages.every((s) => ids.includes(s.id))
  if (!same) throw new HttpError(400, 'give every stage of the project, each once')
  db.transaction((tx) => {
    ids.forEach((id, position) =>
      tx.update(schema.stages).set({ position }).where(eq(schema.stages.id, id)).run(),
    )
  })
  log(projectId, actor, 'reordered the stages')
  return listStages(projectId)
}

/**
 * Remove a stage. Its tickets (lanes, and a PR's own ticket, too) move to `moveTo` first, which is required
 * when there are any; the last stage of a project stays.
 */
export function deleteStage(projectId: number, id: number, opts: { moveTo?: string }, actor: string) {
  const stages = listStages(projectId)
  const stage = getStage(projectId, id)
  if (stages.length === 1) throw new HttpError(409, 'a project needs at least one stage')
  const held = stageCounts(projectId, { prTickets: true })[stage.key] ?? 0
  let target: Stage | undefined
  if (held) {
    if (!opts.moveTo)
      throw new HttpError(409, `${held} ticket${held === 1 ? '' : 's'} in ${stage.name}; say where they go`)
    target = stages.find((s) => s.key === opts.moveTo && s.id !== id)
    if (!target) throw new HttpError(400, `no other stage "${opts.moveTo}" to move them to`)
  }
  const moved = target
    ? db
        .select({ id: schema.tickets.id })
        .from(schema.tickets)
        .where(and(eq(schema.tickets.projectId, projectId), eq(schema.tickets.status, stage.key)))
        .all()
    : []
  db.transaction((tx) => {
    if (target)
      tx.update(schema.tickets)
        .set({
          status: target.key,
          // They arrive unplaced, below the tickets placed in the target's column.
          rank: null,
          updatedAt: new Date().toISOString(),
          // Work starts for them when they go from a stage that is not one of work into one that is.
          ...(isWorking(stages, stage.key) ? {} : startedPatch(stages, stage.key, target.key)),
          // Out of Approved the go-ahead is taken back; into it, only the tickets with a call get one (below).
          ...approvalPatch(stages, stage.key, target.key, actor, { noCall: true }),
        })
        .where(and(eq(schema.tickets.projectId, projectId), eq(schema.tickets.status, stage.key)))
        .run()
    // Into Approved, the one who deleted the stage gave the go-ahead to its top-level tickets.
    const given = target ? approvalPatch(stages, stage.key, target.key, actor) : {}
    if (target && given.approvedAt && moved.length)
      tx.update(schema.tickets)
        .set(given)
        .where(
          and(
            inArray(
              schema.tickets.id,
              moved.map((t) => t.id),
            ),
            isNull(schema.tickets.parentId),
            isNull(schema.tickets.prId),
          ),
        )
        .run()
    tx.delete(schema.stages).where(eq(schema.stages.id, id)).run()
  })
  // The board moved them, for the one who deleted their stage; the stage is gone, so its kind goes with the move.
  for (const t of moved)
    noteStageMove(t.id, stage.key, target!.key, { by: actor, how: 'board', fromKind: stage.kind })
  log(
    projectId,
    actor,
    `deleted the stage ${escapeMarkdown(stage.name)}${target ? ` (moved ${held} ticket${held === 1 ? '' : 's'} to ${escapeMarkdown(target.name)})` : ''}`,
  )
}
