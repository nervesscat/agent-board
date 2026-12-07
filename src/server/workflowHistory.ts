import { and, desc, eq, gt, isNull, ne, or } from 'drizzle-orm'

import { db, schema } from '#/db'
import type { WorkflowChange } from '#/db/schema'
import { presetIdAsRead } from '#/lib/workflow'
import { logActivity } from './activity'
import { HttpError, notFound } from './http'
import type { Changer } from './instructionsHistory'

/**
 * The history of a project's workflow, the steps its tickets' agents follow: the project's default workflow,
 * its own workflows and their tweaks, the tag map, and a ticket's own workflow. Only the human and an
 * orchestrator change it; a worker (a worker token, or any sub-identity) is refused. An orchestrator's change
 * is kept with the snapshot before and after it, who made it and their role, and applies at once; it stays
 * pending, in the human's Needs you, until they mark it reviewed or revert it. A revert restores the snapshot
 * before the change and is itself a change, pointing at the one it undid. The human's own edits are not kept
 * here: they stay activity lines, as they always were.
 */

/** What a worker hears: the one who may change the workflow is its orchestrator, or the human. */
export const workflowRefusal = (name: string) =>
  `only an orchestrator or the human changes the project's workflow: ask your orchestrator (you are ${name}, a worker)`

/** Refuses a worker, before anything is read or written. */
export function assertMayChangeWorkflow(who: Changer) {
  if (who.role !== 'human' && who.role !== 'orchestrator') throw new HttpError(403, workflowRefusal(who.name))
}

/** What a change is about: the project (ticketId null) or one of its tickets' own workflow. */
export interface Scope {
  projectId: number
  ticketId: number | null
}

/** The project's workflow columns as they are stored, as JSON text; a ticket's own preset as its one column. */
export function snapshotOf(scope: Scope): string {
  if (scope.ticketId !== null) {
    const row = db
      .select({ workflowPreset: schema.tickets.workflowPreset })
      .from(schema.tickets)
      .where(eq(schema.tickets.id, scope.ticketId))
      .get()
    if (!row) throw notFound('ticket')
    return JSON.stringify(row)
  }
  const row = db
    .select({
      workflowPreset: schema.projects.workflowPreset,
      workflowTweaks: schema.projects.workflowTweaks,
      workflowCustom: schema.projects.workflowCustom,
      workflowTags: schema.projects.workflowTags,
    })
    .from(schema.projects)
    .where(eq(schema.projects.id, scope.projectId))
    .get()
  if (!row) throw notFound('project')
  return JSON.stringify(row)
}

/** Writes a snapshot back, columns and all. */
function restoreSnapshot(scope: Scope, value: string) {
  const saved = JSON.parse(value) as Record<string, unknown>
  if (scope.ticketId !== null) {
    db.update(schema.tickets)
      .set({ workflowPreset: presetIdAsRead(saved.workflowPreset) as string | null })
      .where(eq(schema.tickets.id, scope.ticketId))
      .run()
    return
  }
  db.update(schema.projects)
    .set({
      workflowPreset: presetIdAsRead(saved.workflowPreset) as string,
      workflowTweaks: saved.workflowTweaks as schema.Project['workflowTweaks'],
      workflowCustom: saved.workflowCustom as schema.Project['workflowCustom'],
      workflowTags: saved.workflowTags as schema.Project['workflowTags'],
    })
    .where(eq(schema.projects.id, scope.projectId))
    .run()
}

/** One change, kept and logged as a line of the project's activity that points at it. */
function insertChange(
  scope: Scope,
  oldValue: string,
  newValue: string,
  who: Changer,
  text: string,
  revertOf: number | null = null,
): WorkflowChange {
  const orchestrator = who.role === 'orchestrator'
  const change = db
    .insert(schema.workflowChanges)
    .values({
      projectId: scope.projectId,
      ticketId: scope.ticketId,
      oldValue,
      newValue,
      changedBy: who.name,
      role: orchestrator ? 'orchestrator' : 'human',
      state: orchestrator ? 'pending' : 'accepted',
      revertOf,
    })
    .returning()
    .get()
  logActivity({
    projectId: scope.projectId,
    actor: who.name,
    kind: 'project',
    text,
    refType: 'workflow-change',
    refId: change.id,
  })
  return change
}

/**
 * Records an orchestrator's write, given the snapshot taken before it; a write that changed nothing records
 * nothing. The human's writes are not recorded here (the caller logs them as always). Returns the change or null.
 */
export function recordWorkflowWrite(scope: Scope, before: string, who: Changer, text: string) {
  if (who.role !== 'orchestrator') return null
  const after = snapshotOf(scope)
  if (after === before) return null
  return insertChange(scope, before, after, who, text)
}

const t = schema.workflowChanges
const newestFirst = [desc(t.createdAt), desc(t.id)]

/** The scope a change belongs to, as a condition on the history table. */
const sameScope = (change: WorkflowChange) =>
  and(
    eq(t.projectId, change.projectId),
    change.ticketId === null ? isNull(t.ticketId) : eq(t.ticketId, change.ticketId),
  )

const scopeOf = (change: WorkflowChange): Scope => ({
  projectId: change.projectId,
  ticketId: change.ticketId,
})

/** A change, and whether the human can revert it now. */
export interface PendingWorkflowChange extends WorkflowChange {
  revertable: boolean
}

/**
 * A snapshot as it reads now: a retired kind id in its preset column reads as Standard. A change recorded before the
 * migration that rewrote the column holds the retired id, so it is compared as read, not as written.
 */
const readAs = (snapshot: string): string => {
  const row = JSON.parse(snapshot) as Record<string, unknown>
  if ('workflowPreset' in row) row.workflowPreset = presetIdAsRead(row.workflowPreset)
  return JSON.stringify(row)
}

/** Why the change cannot be reverted now, or null when it can: a later change stands, or the workflow holds something else than it set. */
function revertRefused(change: WorkflowChange, current: string): string | null {
  const later = db
    .select({ id: t.id })
    .from(t)
    .where(and(sameScope(change), gt(t.id, change.id), ne(t.state, 'reverted'), isNull(t.revertOf)))
    .get()
  if (later)
    return 'the workflow changed again since: revert the later change first, or edit it on the Workflow page'
  if (readAs(current) !== readAs(change.newValue))
    return 'the workflow changed since this change (its Team agent was renamed or the workflow was edited): revert it by hand on the Workflow page'
  return null
}

function withRevertable(change: WorkflowChange): PendingWorkflowChange {
  const revertable =
    change.role === 'orchestrator' &&
    change.state !== 'reverted' &&
    !revertRefused(change, snapshotOf(scopeOf(change)))
  return { ...change, revertable }
}

/** Every orchestrator's change of the project's workflow (and of its tickets'), newest first. */
export function listWorkflowChanges(projectId: number): PendingWorkflowChange[] {
  return db
    .select()
    .from(t)
    .where(eq(t.projectId, projectId))
    .orderBy(...newestFirst)
    .all()
    .map(withRevertable)
}

/**
 * Orchestrators' changes the human has not reviewed or reverted yet, newest first. A reviewed change still stays
 * listed while an older pending change of the same workflow waits on it (revertRefused), so the human can undo
 * the chain from here, newest first.
 */
export function pendingWorkflowChanges(projectId: number): PendingWorkflowChange[] {
  const rows = db
    .select()
    .from(t)
    .where(
      and(
        eq(t.projectId, projectId),
        or(eq(t.state, 'pending'), and(eq(t.state, 'accepted'), eq(t.role, 'orchestrator'))),
      ),
    )
    .orderBy(...newestFirst)
    .all()
  const pending = rows.filter((c) => c.state === 'pending')
  return rows
    .filter((c) => c.state === 'pending' || pending.some((p) => p.id < c.id && p.ticketId === c.ticketId))
    .map(withRevertable)
}

export function getWorkflowChange(id: number): WorkflowChange {
  const change = db.select().from(t).where(eq(t.id, id)).get()
  if (!change) throw new HttpError(404, `no workflow change ${id}`)
  return change
}

function settle(id: number, state: 'accepted' | 'reverted', actor: string) {
  return db
    .update(t)
    .set({ state, resolvedBy: actor, resolvedAt: new Date().toISOString() })
    .where(eq(t.id, id))
    .returning()
    .get()!
}

/** The human read it and keeps it: a pending change stops waiting on them; a reverted one cannot be. */
export function reviewWorkflowChange(id: number, actor: string): WorkflowChange {
  const change = getWorkflowChange(id)
  if (change.state === 'reverted') throw new HttpError(409, 'this change was reverted')
  if (change.state === 'accepted') return change
  return settle(id, 'accepted', actor)
}

/**
 * Puts the workflow back to the snapshot before the change, itself recorded as the human's change (accepted,
 * pointing at the change it reverts). Only while no later change stands and the workflow still holds what the
 * change set (409 otherwise), so changes are undone newest first. Reverting a create removes the workflow it
 * made; reverting a delete brings the workflow back with its tweak and seed.
 */
export function revertWorkflowChange(
  id: number,
  actor: string,
): { change: WorkflowChange; revert: WorkflowChange } {
  const change = getWorkflowChange(id)
  if (change.role !== 'orchestrator') throw new HttpError(409, 'only an orchestrator change can be reverted')
  if (change.state === 'reverted') throw new HttpError(409, 'this change was already reverted')
  return db.transaction(() => {
    const scope = scopeOf(change)
    const refused = revertRefused(change, snapshotOf(scope))
    if (refused) throw new HttpError(409, refused)
    restoreSnapshot(scope, change.oldValue)
    const done = settle(id, 'reverted', actor)
    const by = change.changedBy === actor ? 'their own' : `${change.changedBy}'s`
    const revert = insertChange(
      scope,
      change.newValue,
      change.oldValue,
      { name: actor, role: 'human' },
      `reverted ${by} change of the project's workflow`,
      id,
    )
    return { change: done, revert }
  })
}
