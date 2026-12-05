import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import {
  type ProjectTweaks,
  type TeamHolders,
  readCustomWorkflows,
  readProjectTweaks,
  renameTeamAgentInTweaks,
} from '#/lib/workflow'

/**
 * Carries a Team agent's rename into the project's workflows: the picks stored under its old name (the presets'
 * tweaks and the custom workflows') follow it, and a default holder's steps stay on it. Kept apart from
 * `workflow.ts`, which imports the agents, so the agents can call it.
 */
export function carryAgentRename(projectId: number, from: string, to: string) {
  const row = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!row) return
  const renamed = renameTeamAgentInTweaks(
    { tweaks: readProjectTweaks(row.workflowTweaks), customs: readCustomWorkflows(row.workflowCustom) },
    from,
    to,
  )
  if (!renamed.changed) return
  db.update(schema.projects)
    .set({
      workflowTweaks: Object.keys(renamed.tweaks).length ? renamed.tweaks : null,
      workflowCustom: renamed.customs.length ? renamed.customs : null,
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
  const tweaks = readProjectTweaks(row.workflowTweaks)
  if (!tweaks.holders) return
  const gone = name.trim().toLowerCase()
  const kept = Object.entries(tweaks.holders).filter(([, held]) => held!.trim().toLowerCase() !== gone)
  if (kept.length === Object.keys(tweaks.holders).length) return
  const holders = Object.fromEntries(kept) as TeamHolders
  const next: ProjectTweaks = { ...tweaks }
  if (kept.length) next.holders = holders
  else delete next.holders
  db.update(schema.projects)
    .set({ workflowTweaks: Object.keys(next).length ? next : null })
    .where(eq(schema.projects.id, projectId))
    .run()
}
