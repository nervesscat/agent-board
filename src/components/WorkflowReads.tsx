import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { FoldSummary } from '#/components/FoldSummary'
import { PartFailed } from '#/components/LoadProblem'
import { Skeleton } from '#/components/ui/skeleton'
import { get, type WorkflowEffective } from '#/lib/api'
import type { Complexity } from '#/lib/constants'
import { useEntryFlag } from '#/lib/remembered'

/** The query key of the text for a preset and complexity: a save drops all of them. */
export const readsKey = (projectId: string) => ['workflow-text', projectId] as const

/**
 * What the agents read: the exact text `get_workflow` serves for a ticket that follows the preset shown, at the
 * complexity shown (the text the ticket agent is handed, with each step's procedure). Closed until opened, and
 * read from the board only then.
 */
export function WhatAgentsRead({
  projectId,
  preset,
  complexity,
}: {
  projectId: string
  preset: string
  complexity: Complexity
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useEntryFlag(`workflow.reads.${projectId}`)
  const { data, error, refetch } = useQuery({
    queryKey: [...readsKey(projectId), preset, complexity],
    queryFn: () =>
      get<WorkflowEffective>(
        `/api/projects/${projectId}/workflow/effective?preset=${preset}&complexity=${complexity}`,
      ),
    enabled: open,
  })
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-lg border bg-card"
      data-reads
    >
      <FoldSummary className="w-full gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-foreground">
        <h2>{t('workflowReads.title')}</h2>
      </FoldSummary>
      <div className="border-t p-3">
        {error && !data ? (
          <PartFailed error={error} onRetry={refetch} />
        ) : data ? (
          <pre
            aria-label={t('workflowReads.textLabel')}
            tabIndex={0}
            className="max-h-[32rem] overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
          >
            {data.text}
          </pre>
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </div>
    </details>
  )
}
