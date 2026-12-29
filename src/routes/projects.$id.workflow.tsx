import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { WorkflowPage } from '#/components/WorkflowPage'
import { ProjectsPage } from '#/components/ProjectsPage'
import { isCombined } from '#/lib/combined'
import { COMPLEXITIES, DEFAULT_COMPLEXITY } from '#/lib/constants'

export const Route = createFileRoute('/projects/$id/workflow')({
  component: WorkflowRoute,
  // Which workflow (a preset or one of the project's own) and complexity the graph shows, so a link can point
  // at one (the project's active workflow and Mid when none is named; one the project does not have is not shown).
  validateSearch: z.object({
    preset: z.string().max(60).optional().catch(undefined),
    complexity: z.enum(COMPLEXITIES).optional().catch(undefined),
  }),
})

function WorkflowRoute() {
  const { id } = Route.useParams()
  return isCombined(id) ? <ProjectsPage scope={id} page="nav.workflow" /> : <Workflow />
}

function Workflow() {
  const { id } = Route.useParams()
  const { preset, complexity } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <WorkflowPage
      projectId={id}
      preset={preset}
      complexity={complexity ?? DEFAULT_COMPLEXITY}
      onView={(next) => navigate({ search: (s) => ({ ...s, preset: next }), replace: true })}
      onComplexity={(level) => navigate({ search: (s) => ({ ...s, complexity: level }), replace: true })}
    />
  )
}
