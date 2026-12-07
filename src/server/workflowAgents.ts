import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import {
  type CustomWorkflow,
  type ProjectTweaks,
  readProjectTweaks,
  renameTeamAgentInTweaks,
} from '#/lib/workflow'

/**
 * Carries a Team agent's rename into the project's workflows: the picks stored under its old name (the presets' tweaks
 * and the custom workflows') follow it, and a default holder's steps stay on it. The stored JSON is edited in place,
 * entry by entry: only a pick that names the old agent and the holder record change, so every other stored setting
 * (a retired kind's entry, a setting of a step the principal kind does not show) is written back as it was. Kept apart
 * from `workflow.ts`, which imports the agents, so the agents can call it.
 */
export function carryAgentRename(projectId: number, from: string, to: string) {
  const row = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!row) return
  const name = to.trim()
  const holders = renameTeamAgentInTweaks(
    { tweaks: readProjectTweaks(row.workflowTweaks), customs: [] },
    from,
    name,
  ).tweaks.holders
  const stored: unknown = row.workflowTweaks
  const tweaks = isRecord(stored) ? { ...stored } : null
  let changed = false
  if (tweaks) {
    for (const key of Object.keys(tweaks)) {
      if (key === 'holders') continue
      const carried = carryPicks(tweaks[key], from, name)
      if (carried !== tweaks[key]) changed = true
      tweaks[key] = carried
    }
  }
  const before = JSON.stringify(tweaks?.holders ?? null)
  const after = holders ? JSON.stringify(holders) : 'null'
  if (before !== after) changed = true
  const nextTweaks = tweaks ? { ...tweaks } : {}
  if (holders) nextTweaks.holders = holders
  else delete nextTweaks.holders
  const customs: unknown = row.workflowCustom
  const nextCustoms = Array.isArray(customs)
    ? customs.map((c: unknown) => {
        if (!isRecord(c)) return c
        const tweak = carryPicks(c.tweak, from, name)
        const seed = carryPicks(c.seed, from, name)
        if (tweak !== c.tweak || seed !== c.seed) {
          changed = true
          return { ...c, tweak, seed }
        }
        return c
      })
    : null
  if (!changed) return
  db.update(schema.projects)
    .set({
      workflowTweaks: Object.keys(nextTweaks).length ? (nextTweaks as ProjectTweaks) : null,
      workflowCustom: nextCustoms?.length ? (nextCustoms as CustomWorkflow[]) : null,
    })
    .where(eq(schema.projects.id, projectId))
    .run()
}

/**
 * Carries a Team agent's removal into the project's workflows: a default role it held goes back to the Team agent
 * named like the role, or to the built-in agent. The picks stored under its name stay as they are and read as missing.
 */
export function carryAgentDelete(projectId: number, name: string) {
  const row = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!row) return
  const stored: unknown = row.workflowTweaks
  if (!isRecord(stored) || !isRecord(stored.holders)) return
  const gone = name.trim().toLowerCase()
  const holders = stored.holders
  const kept = Object.entries(holders).filter(
    ([, held]) => typeof held !== 'string' || held.trim().toLowerCase() !== gone,
  )
  if (kept.length === Object.keys(holders).length) return
  const next: Record<string, unknown> = { ...stored }
  if (kept.length) next.holders = Object.fromEntries(kept)
  else delete next.holders
  db.update(schema.projects)
    .set({ workflowTweaks: Object.keys(next).length ? next : null })
    .where(eq(schema.projects.id, projectId))
    .run()
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** A stored tweak with its picks of `from` set to `to`, or the same value when no pick names `from`. */
function carryPicks(entry: unknown, from: string, to: string): unknown {
  if (!isRecord(entry) || !isRecord(entry.agents)) return entry
  let touched = false
  const agents: Record<string, unknown> = {}
  for (const [id, picked] of Object.entries(entry.agents)) {
    if (typeof picked === 'string' && sameName(picked, from) && picked !== to) {
      agents[id] = to
      touched = true
    } else agents[id] = picked
  }
  return touched ? { ...entry, agents } : entry
}
