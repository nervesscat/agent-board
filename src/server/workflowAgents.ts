import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { readCustomWorkflows, readProjectTweaks, renameTeamAgentInTweaks } from '#/lib/workflow'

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
